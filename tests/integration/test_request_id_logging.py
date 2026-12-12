"""Integracao de X-Request-ID, JSON logging HTTP e eventos estruturados de IA."""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import Request
from fastapi.responses import Response
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session
from starlette.routing import Route

from integration.authenticated_client import authenticated_client
from kairyaquest.core.database import get_session
from kairyaquest.core.log import configurar_logging
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.main import app
from kairyaquest.modules.ai_usage import service as ai_service
from kairyaquest.modules.ai_usage.domain import (
    AIObservedUsage,
    AIOutcome,
    AIPolicy,
    AIRequestKind,
)
from kairyaquest.modules.ai_usage.errors import (
    AILimitExceededError,
    AIReservationConflictError,
    AIUnavailableError,
)


@contextmanager
def _capturar_json_logs(nivel: str = "INFO") -> Iterator[list[str]]:
    raiz = logging.getLogger()
    app_logger = logging.getLogger("kairyaquest")
    handlers, nivel_da_raiz = raiz.handlers[:], raiz.level
    nivel_do_app = app_logger.level
    linhas: list[str] = []

    class _Captura(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            linhas.append(self.format(record))

    raiz.handlers = []
    raiz.setLevel(logging.WARNING)
    try:
        configurar_logging(nivel, formato="json")
        captura = _Captura()
        assert raiz.handlers[0].formatter is not None
        captura.setFormatter(raiz.handlers[0].formatter)
        raiz.addHandler(captura)
        yield linhas
    finally:
        for handler in raiz.handlers:
            handler.close()
        raiz.handlers = handlers
        raiz.setLevel(nivel_da_raiz)
        app_logger.setLevel(nivel_do_app)


def test_http_request_id_ecoado_sanitizado_e_logado_sem_pii(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_LOG_FORMAT", "json")

    async def boom(_request: Request) -> Response:
        raise RuntimeError("falha-interna-para-teste")

    routes_originais = app.router.routes[:]
    app.router.routes.append(Route("/api/_obs_boom", boom))
    try:
        with (
            _capturar_json_logs("INFO") as linhas,
            TestClient(app, raise_server_exceptions=False) as client,
        ):
            # 1. Sem X-Request-ID -> gera UUID hex e inclui em /health (200)
            resp_health = client.get("/health")
            assert resp_health.status_code == 200
            rid_health = resp_health.headers["X-Request-ID"]
            assert len(rid_health) == 32
            assert all(c in "0123456789abcdef" for c in rid_health)

            # 2. X-Request-ID valido ecoado em 404 com query string sensivel
            resp_404 = client.get(
                "/api/rota-inexistente?token=CANARY_QUERY_TOKEN&email=leak@example.org",
                headers={
                    "X-Request-ID": "trace-abc_1.2",
                    "Authorization": "Bearer CANARY_AUTH_HEADER",
                    "Cookie": "__Host-kairyaquest-session=CANARY_COOKIE_VAL",
                },
            )
            assert resp_404.status_code == 404
            assert resp_404.headers["X-Request-ID"] == "trace-abc_1.2"
            assert resp_404.headers["Cache-Control"] == "private, no-store"

            # 3. X-Request-ID invalido (log injection) -> substituido por UUID hex
            resp_inj = client.get(
                "/health",
                headers={"X-Request-ID": "bad\ninjected=true"},
            )
            assert resp_inj.status_code == 200
            rid_inj = resp_inj.headers["X-Request-ID"]
            assert len(rid_inj) == 32
            assert rid_inj != "bad\ninjected=true"

            # 4. Erro 500 nao tratado recebe X-Request-ID e log de conclusao
            resp_500 = client.get(
                "/api/_obs_boom",
                headers={"X-Request-ID": "req-500-check"},
            )
            assert resp_500.status_code == 500
            assert resp_500.headers["X-Request-ID"] == "req-500-check"
            assert resp_500.headers["Cache-Control"] == "private, no-store"
    finally:
        app.router.routes[:] = routes_originais

    eventos = [json.loads(linha) for linha in linhas]
    http_events = [e for e in eventos if e.get("event") == "http_request_completed"]
    assert len(http_events) == 4

    ev_health, ev_404, ev_inj, ev_500 = http_events
    assert ev_health["request_id"] == rid_health
    assert ev_health["entry_point"] == "http"
    assert ev_health["method"] == "GET"
    assert ev_health["path"] == "/health"
    assert ev_health["status"] == 200
    assert isinstance(ev_health["duration_ms"], int | float)

    assert ev_404["request_id"] == "trace-abc_1.2"
    assert ev_404["path"] == "/api/rota-inexistente"
    assert ev_404["status"] == 404

    assert ev_inj["request_id"] == rid_inj
    assert ev_inj["status"] == 200

    assert ev_500["request_id"] == "req-500-check"
    assert ev_500["path"] == "/api/_obs_boom"
    assert ev_500["status"] == 500

    tudo = "\n".join(linhas)
    for proibido in (
        "CANARY_QUERY_TOKEN",
        "leak@example.org",
        "CANARY_AUTH_HEADER",
        "CANARY_COOKIE_VAL",
        "injected=true",
    ):
        assert proibido not in tudo


def test_request_id_com_rota_parametrizada_autenticada_loga_template(
    banco_migrado: Engine,
    session: Session,
    legacy_account: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_LOG_FORMAT", "json")
    app.dependency_overrides[get_session] = lambda: session
    try:
        with (
            _capturar_json_logs("INFO") as linhas,
            authenticated_client(app, auth_engine=banco_migrado) as client,
        ):
            resp = client.get(
                "/api/missions?limit=5",
                headers={"X-Request-ID": "auth-req-01"},
            )
            assert resp.status_code == 200
            assert resp.headers["X-Request-ID"] == "auth-req-01"

            resp_422 = client.get(
                "/api/missions?secret=CANARY_MISSION_QUERY",
                headers={"X-Request-ID": "auth-req-422"},
            )
            assert resp_422.status_code == 422
            assert resp_422.headers["X-Request-ID"] == "auth-req-422"

            resp_404 = client.post(
                "/api/missions/9999999/start",
                json={"operation_id": "op-obs-404"},
                headers={"X-Request-ID": "auth-req-02"},
            )
            assert resp_404.status_code == 404
            assert resp_404.headers["X-Request-ID"] == "auth-req-02"
    finally:
        app.dependency_overrides.clear()

    eventos = [json.loads(linha) for linha in linhas]
    http_events = [e for e in eventos if e.get("event") == "http_request_completed"]
    assert any(
        e["request_id"] == "auth-req-01"
        and e["path"] == "/api/missions"
        and e["status"] == 200
        for e in http_events
    )
    assert any(
        e["request_id"] == "auth-req-422"
        and e["path"] == "/api/missions"
        and e["status"] == 422
        for e in http_events
    )
    assert any(
        e["request_id"] == "auth-req-02"
        and e["path"] == "/api/missions/{mission_id}/start"
        and e["status"] == 404
        for e in http_events
    )
    assert "CANARY_MISSION_QUERY" not in "\n".join(linhas)


def test_ai_usage_service_emite_eventos_estruturados_sem_pii(
    session: Session,
    legacy_account: None,
) -> None:
    now = datetime(2026, 12, 6, 12, 0, tzinfo=UTC)
    policy = AIPolicy(1, 10, 1000, 10000, 10, 10000, 2, 10, 60)

    with _capturar_json_logs("INFO") as linhas:
        with pytest.raises(AIUnavailableError):
            ai_service.reserve_ai_request(
                session,
                user_id=USUARIO_UNICO,
                kind=AIRequestKind.CHAT,
                operation_id="CANARY_OP_UNAVAIL",
                fingerprint="CANARY_FINGERPRINT_SECRET",
                estimated_input_tokens=10,
                max_output_tokens=20,
                policy=AIPolicy(0, 0, 0, 0, 0, 0, 0, 0, 60),
                clock=lambda: now,
            )

        res = ai_service.reserve_ai_request(
            session,
            user_id=USUARIO_UNICO,
            kind=AIRequestKind.CHAT,
            operation_id="CANARY_OP_MAIN",
            fingerprint="CANARY_FINGERPRINT_SECRET",
            estimated_input_tokens=10,
            max_output_tokens=20,
            policy=policy,
            clock=lambda: now,
        )
        # Replay
        ai_service.reserve_ai_request(
            session,
            user_id=USUARIO_UNICO,
            kind=AIRequestKind.CHAT,
            operation_id="CANARY_OP_MAIN",
            fingerprint="CANARY_FINGERPRINT_SECRET",
            estimated_input_tokens=10,
            max_output_tokens=20,
            policy=policy,
            clock=lambda: now,
        )
        # Conflict
        with pytest.raises(AIReservationConflictError):
            ai_service.reserve_ai_request(
                session,
                user_id=USUARIO_UNICO,
                kind=AIRequestKind.CHAT,
                operation_id="CANARY_OP_MAIN",
                fingerprint="OTHER_FINGERPRINT",
                estimated_input_tokens=10,
                max_output_tokens=20,
                policy=policy,
                clock=lambda: now,
            )
        # Limit exceeded
        with pytest.raises(AILimitExceededError):
            ai_service.reserve_ai_request(
                session,
                user_id=USUARIO_UNICO,
                kind=AIRequestKind.CHAT,
                operation_id="CANARY_OP_LIMIT",
                fingerprint="CANARY_FINGERPRINT_SECRET",
                estimated_input_tokens=10,
                max_output_tokens=20,
                policy=policy,
                clock=lambda: now,
            )
        ai_service.mark_ai_dispatched(
            session,
            reservation_id=res.id,
            clock=lambda: now,
            response_window=timedelta(seconds=84),
        )
        ai_service.finalize_ai_request(
            session,
            reservation_id=res.id,
            outcome=AIOutcome.SUCCEEDED,
            observed_usage=AIObservedUsage(input_tokens=8, output_tokens=12),
            clock=lambda: now,
        )

    eventos = [json.loads(linha) for linha in linhas]
    nomes = [e.get("event") for e in eventos]
    assert "ai_reservation_unavailable" in nomes
    assert "ai_request_reserved" in nomes
    assert "ai_reservation_conflict" in nomes
    assert "ai_limit_exceeded" in nomes
    assert "ai_request_dispatched" in nomes
    assert "ai_request_finalized" in nomes

    joined = "\n".join(linhas)
    assert "CANARY_FINGERPRINT_SECRET" not in joined
    assert "CANARY_OP_MAIN" not in joined
    assert "CANARY_OP_LIMIT" not in joined
