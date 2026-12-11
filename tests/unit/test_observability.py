"""Testes unitarios de observabilidade, contexto, JSON log e pool timeout."""

from __future__ import annotations

import json
import logging
import math
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy.pool import NullPool, QueuePool

from kairyaquest.core import database
from kairyaquest.core.config import ConfiguracaoDeLog, Settings
from kairyaquest.core.log import configurar_logging
from kairyaquest.core.request_context import (
    bind_request_context,
    get_entry_point,
    get_request_id,
    sanitize_request_id,
)
from kairyaquest.main import app
from kairyaquest.modules.ai_usage.domain import AIRequestKind
from kairyaquest.modules.users.email_delivery import (
    DeliveryResult,
    DeliveryState,
    EmailMessage,
)
from kairyaquest.modules.users.email_worker import EmailWorker

RAIZ = Path(__file__).resolve().parents[2]


@contextmanager
def _raiz_limpa() -> Iterator[logging.Logger]:
    raiz = logging.getLogger()
    app_logger = logging.getLogger("kairyaquest")
    handlers, nivel_da_raiz = raiz.handlers[:], raiz.level
    nivel_do_app = app_logger.level
    raiz.handlers = []
    raiz.setLevel(logging.WARNING)
    try:
        yield raiz
    finally:
        for handler in raiz.handlers:
            handler.close()
        raiz.handlers = handlers
        raiz.setLevel(nivel_da_raiz)
        app_logger.setLevel(nivel_do_app)


class _ObjetoSecreto:
    def __repr__(self) -> str:
        return "CANARY_SECRET_REPR"


@pytest.mark.parametrize(
    "valor",
    ["a", "req-123_ABC.xyz", "x" * 64],
)
def test_sanitize_request_id_aceita_valores_validos(valor: str) -> None:
    assert sanitize_request_id(valor) == valor


@pytest.mark.parametrize(
    "valor",
    [
        None,
        "",
        "x" * 65,
        "req with space",
        "req\ninjected",
        "req\rinjected",
        "req123\n",
        "req\x00null",
        "req/slash",
        "req=equals",
        "req:colon",
        "reqçunicode",
    ],
)
def test_sanitize_request_id_gera_uuid_hex_quando_invalido(valor: str | None) -> None:
    resultado = sanitize_request_id(valor)
    assert len(resultado) == 32
    assert all(c in "0123456789abcdef" for c in resultado)
    assert resultado != valor


def test_bind_request_context_define_e_restaura_mesmo_em_erro() -> None:
    assert get_request_id() is None
    assert get_entry_point() is None

    with bind_request_context(request_id="req-1", entry_point="http"):
        assert get_request_id() == "req-1"
        assert get_entry_point() == "http"
        with bind_request_context(request_id="req-2"):
            assert get_request_id() == "req-2"
            assert get_entry_point() == "http"
        assert get_request_id() == "req-1"
        assert get_entry_point() == "http"

    assert get_request_id() is None
    assert get_entry_point() is None

    with bind_request_context(entry_point="worker"):
        assert get_request_id() is None
        assert get_entry_point() == "worker"

    assert get_request_id() is None
    assert get_entry_point() is None

    with (
        pytest.raises(RuntimeError, match="boom"),
        bind_request_context(entry_point="email_worker"),
    ):
        assert get_request_id() is None
        assert get_entry_point() == "email_worker"
        raise RuntimeError("boom")

    assert get_request_id() is None
    assert get_entry_point() is None


def test_config_log_format_e_pool_timeout_defaults_e_validacao(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.chdir(tmp_path)
    for chave in (
        "KAIRYAQUEST_LOG_FORMAT",
        "KAIRYAQUEST_DATABASE_POOL_TIMEOUT_SECONDS",
    ):
        monkeypatch.delenv(chave, raising=False)

    log_cfg = ConfiguracaoDeLog(_env_file=None)
    assert log_cfg.log_format == "text"

    json_cfg = ConfiguracaoDeLog(_env_file=None, log_format="json")
    assert json_cfg.log_format == "json"

    settings = Settings(
        _env_file=None, database_url="postgresql+psycopg://u:p@h:55432/d"
    )
    assert settings.log_format == "text"
    assert settings.database_pool_timeout_seconds == 10

    custom = Settings(
        _env_file=None,
        database_url="postgresql+psycopg://u:p@h:55432/d",
        log_format="json",
        database_pool_timeout_seconds=7,
    )
    assert custom.log_format == "json"
    assert custom.database_pool_timeout_seconds == 7

    bad_log: dict[str, Any] = {"log_format": "xml"}
    with pytest.raises(ValidationError) as erro_fmt:
        ConfiguracaoDeLog(_env_file=None, **bad_log)
    assert erro_fmt.value.errors()[0]["loc"] == ("log_format",)
    assert "input_value" not in str(erro_fmt.value)

    for invalido in (0, -1, True, False, 1.5, "abc"):
        bad_pool: dict[str, Any] = {"database_pool_timeout_seconds": invalido}
        with pytest.raises(ValidationError) as erro_pool:
            Settings(
                _env_file=None,
                database_url="postgresql+psycopg://u:p@h:55432/d",
                **bad_pool,
            )
        assert erro_pool.value.errors()[0]["loc"] == ("database_pool_timeout_seconds",)
        assert "input_value" not in str(erro_pool.value)


def test_env_example_e_api_dockerfile_declaram_observabilidade_e_pool() -> None:
    env_example = (RAIZ / ".env.example").read_text(encoding="utf-8").splitlines()
    assert "KAIRYAQUEST_LOG_FORMAT=text" in env_example
    assert "KAIRYAQUEST_DATABASE_POOL_TIMEOUT_SECONDS=10" in env_example

    dockerfile = (RAIZ / "docker/api.Dockerfile").read_text(encoding="utf-8")
    assert "KAIRYAQUEST_LOG_FORMAT=json" in dockerfile


def test_database_aplica_pool_timeout_do_settings_e_parametro(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    url = "postgresql+psycopg://u:p@127.0.0.1:55432/d"
    direct = database.create_engine_from_url(url, pool_timeout=7)
    try:
        assert isinstance(direct.pool, QueuePool)
        assert direct.pool.timeout() == 7
    finally:
        direct.dispose()

    null_pool = database.create_engine_from_url(url, poolclass=NullPool, pool_timeout=7)
    try:
        assert isinstance(null_pool.pool, NullPool)
    finally:
        null_pool.dispose()

    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("KAIRYAQUEST_DATABASE_URL", url)
    monkeypatch.delenv("KAIRYAQUEST_DATABASE_POOL_TIMEOUT_SECONDS", raising=False)
    monkeypatch.setattr(database, "_engine", None)
    try:
        default_engine = database.get_engine()
        assert isinstance(default_engine.pool, QueuePool)
        assert default_engine.pool.timeout() == 10
    finally:
        database.descartar_engine()

    monkeypatch.setenv("KAIRYAQUEST_DATABASE_POOL_TIMEOUT_SECONDS", "12")
    try:
        custom_engine = database.get_engine()
        assert isinstance(custom_engine.pool, QueuePool)
        assert custom_engine.pool.timeout() == 12
    finally:
        database.descartar_engine()


def test_json_formatter_emite_campos_permitidos_e_bloqueia_pii_e_segredos() -> None:
    uuid_val = uuid4()
    with _raiz_limpa() as raiz:
        configurar_logging("INFO", formato="json")
        assert len(raiz.handlers) == 1
        formatter = raiz.handlers[0].formatter
        assert formatter is not None

        with bind_request_context(request_id="req-json-1", entry_point="http"):
            record = logging.LogRecord(
                "kairyaquest.main",
                logging.INFO,
                __file__,
                1,
                "http_request_completed",
                None,
                None,
            )
            record.event = "http_request_completed"
            record.method = "GET"
            record.path = "/api/missions"
            record.status = 200
            record.duration_ms = 12.5
            record.kind = AIRequestKind.CHAT
            record.reservation_id = uuid_val
            record.account_id = uuid_val
            record.replay = False
            record.nan_field = math.nan  # not in allowlist
            record.input_tokens = math.nan  # in allowlist, non-finite -> omitted/None
            record.arbitrary = _ObjetoSecreto()  # not in allowlist
            record.state = _ObjetoSecreto()  # in allowlist, unsafe object -> ignored
            # Disallowed PII / secrets
            record.password = "CANARY_PASSWORD"
            record.token = "CANARY_TOKEN"
            record.cookie = "CANARY_COOKIE"
            record.authorization = "Bearer CANARY_AUTH"
            record.query_string = "token=CANARY_QUERY"
            record.email = "canary@example.org"
            formatted = formatter.format(record)

        # Switching back to text on the same owned handler keeps 1 handler.
        configurar_logging("DEBUG", formato="text")
        assert len(raiz.handlers) == 1
        text_formatter = raiz.handlers[0].formatter
        assert text_formatter is not None
        plain = logging.LogRecord(
            "kairyaquest.x", logging.INFO, __file__, 1, "texto", None, None
        )
        assert text_formatter.format(plain).endswith(" INFO kairyaquest.x: texto")

    assert "\n" not in formatted
    payload = json.loads(formatted)
    assert payload["level"] == "INFO"
    assert payload["logger"] == "kairyaquest.main"
    assert payload["message"] == "http_request_completed"
    assert payload["event"] == "http_request_completed"
    assert payload["request_id"] == "req-json-1"
    assert payload["entry_point"] == "http"
    assert payload["method"] == "GET"
    assert payload["path"] == "/api/missions"
    assert payload["account_id"] == str(uuid_val)
    assert payload["status"] == 200
    assert payload["duration_ms"] == 12.5
    assert payload["kind"] == "chat"
    assert payload["reservation_id"] == str(uuid_val)
    assert payload["replay"] is False
    assert "state" not in payload
    assert "input_tokens" not in payload
    ts = datetime.fromisoformat(payload["timestamp"].replace("Z", "+00:00"))
    assert ts.tzinfo == UTC
    for canary in (
        "CANARY_PASSWORD",
        "CANARY_TOKEN",
        "CANARY_COOKIE",
        "CANARY_AUTH",
        "CANARY_QUERY",
        "canary@example.org",
        "CANARY_SECRET_REPR",
        "password",
        "token",
        "cookie",
        "authorization",
        "query_string",
        "email",
    ):
        assert canary not in formatted


def test_lifespan_aplica_log_format_json_e_restaura_ao_sair(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_LOG_FORMAT", "json")
    with _raiz_limpa() as raiz:
        with TestClient(app) as client:
            resp = client.get("/health")
            assert resp.status_code == 200
            assert len(raiz.handlers) == 1
            formatter = raiz.handlers[0].formatter
            assert formatter is not None
            rec = logging.LogRecord(
                "kairyaquest.x", logging.INFO, __file__, 1, "linha\nnova", None, None
            )
            rendered = formatter.format(rec)
            parsed = json.loads(rendered)
            assert parsed["message"] == "linha\nnova"
            assert "\n" not in rendered
            assert "event" not in parsed
            assert "request_id" not in parsed
            assert "entry_point" not in parsed
        assert raiz.handlers == []


def test_email_worker_loga_eventos_estruturados_sem_pii(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from kairyaquest.core.config import ConfiguracaoDeEmail
    from kairyaquest.modules.users import email_worker as worker_module
    from kairyaquest.modules.users.email_delivery import DispatchResult

    captured: list[str] = []

    class _ListHandler(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            captured.append(self.format(record))

    class _FakeSender:
        def send(self, message: EmailMessage) -> DeliveryResult:
            return DeliveryResult(DeliveryState.ACCEPTED)

    config = ConfiguracaoDeEmail(
        _env_file=None,
        email_enabled=True,
        email_api_key="re_canary_secret_key",
        email_from="noreply@example.org",
        email_public_base_url="https://study.example.org",
        email_daily_limit=10,
        email_monthly_limit=100,
    )

    outcomes: Iterator[DispatchResult | Exception] = iter(
        [
            DispatchResult.SENT,
            DispatchResult.IDLE,
            RuntimeError("postgresql://user:CANARY_DB_PASS@host/db"),
        ]
    )

    worker = EmailWorker(
        lambda: None,  # type: ignore[arg-type,return-value]
        _FakeSender(),
        config=config,
        poll_seconds=0.001,
    )

    def _fake_dispatch(*_args: object, **_kwargs: object) -> DispatchResult:
        item = next(outcomes)
        if isinstance(item, Exception):
            worker._stop.set()
            raise item
        assert get_entry_point() == "email_worker"
        req_id = get_request_id()
        assert req_id is not None and len(req_id) == 32
        return item

    monkeypatch.setattr(worker_module, "dispatch_email_intention", _fake_dispatch)

    with _raiz_limpa() as raiz:
        configurar_logging("DEBUG", formato="json")
        assert raiz.handlers[0].formatter is not None
        list_handler = _ListHandler()
        list_handler.setFormatter(raiz.handlers[0].formatter)
        raiz.addHandler(list_handler)
        worker._consume()

    events = [json.loads(line) for line in captured]
    assert any(
        e.get("event") == "email_dispatch_completed"
        and e.get("outcome") == "sent"
        and e.get("entry_point") == "email_worker"
        and e.get("request_id")
        for e in events
    )
    assert any(
        e.get("event") == "email_worker_poll"
        and e.get("outcome") == "idle"
        and e.get("entry_point") == "email_worker"
        for e in events
    )
    assert any(
        e.get("event") == "email_dispatch_failed"
        and e.get("outcome") == "error"
        and e.get("error_type") == "RuntimeError"
        and e.get("entry_point") == "email_worker"
        for e in events
    )
    joined = "\n".join(captured)
    assert "CANARY_DB_PASS" not in joined
    assert "re_canary_secret_key" not in joined
