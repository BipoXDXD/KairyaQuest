"""Lifespan deve preservar inicialização preguiçosa e finalizar consumidor."""

import threading
from pathlib import Path

import pytest
from sqlalchemy.orm import Session
from starlette.testclient import TestClient

from kairyaquest import main
from kairyaquest.core.config import ConfiguracaoDeEmail
from kairyaquest.core.database import get_engine
from kairyaquest.modules.users import email_worker as worker_module
from kairyaquest.modules.users.email_delivery import (
    EmailMessage,
    ResendEmailSender,
    email_is_configured,
)


def test_desabilitado_nao_resolve_engine_nem_inicia_thread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def no_engine() -> None:
        pytest.fail("e-mail desabilitado tentou resolver banco")

    monkeypatch.setattr(worker_module, "get_engine", no_engine)
    assert worker_module.start_email_worker(ConfiguracaoDeEmail(_env_file=None)) is None
    assert worker_module.start_email_worker() is None


def test_lifespan_para_consumidor_antes_de_descartar_engine(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events: list[str] = []

    class Worker:
        def stop(self) -> bool:
            events.append("stopped")
            return True

    assert hasattr(main, "start_email_worker"), "lifespan ainda não monta consumidor"
    monkeypatch.setattr(main, "start_email_worker", Worker)
    monkeypatch.setattr(main, "descartar_engine", lambda: events.append("disposed"))
    with TestClient(main.app) as client:
        assert client.get("/health").json() == {"status": "ok"}
        assert events == []
    assert events == ["stopped", "disposed"]


def test_consumidor_recusa_poll_apertado_e_prazo_de_join_negativo() -> None:
    config = ConfiguracaoDeEmail(_env_file=None)
    with pytest.raises(ValueError, match="intervalo"):
        worker_module.EmailWorker(
            Session, ResendEmailSender(config), config=config, poll_seconds=0
        )
    worker = worker_module.EmailWorker(
        Session, ResendEmailSender(config), config=config
    )
    with pytest.raises(ValueError, match="parada"):
        worker.stop(join_seconds=-1)
    assert worker.stop()
    worker.start()
    assert worker.stop(join_seconds=2)


def test_lifespan_preserva_pool_cleanup_se_parada_do_consumidor_falhar(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    disposed: list[bool] = []

    class Worker:
        def stop(self) -> bool:
            raise RuntimeError("falha de parada")

    monkeypatch.setattr(main, "start_email_worker", Worker)
    monkeypatch.setattr(main, "descartar_engine", lambda: disposed.append(True))
    with pytest.raises(RuntimeError, match="falha de parada"), TestClient(main.app):
        pass
    assert disposed == [True]


def test_lifespan_sinaliza_envio_ainda_em_voo_e_finaliza_pool(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    disposed: list[bool] = []

    class Worker:
        def stop(self) -> bool:
            return False

    monkeypatch.setattr(main, "start_email_worker", Worker)
    monkeypatch.setattr(main, "descartar_engine", lambda: disposed.append(True))
    with TestClient(main.app):
        pass
    assert disposed == [True]
    assert "ainda em voo; lease preservada" in caplog.text


@pytest.mark.parametrize("alias_case", [None, "lower", "mixed"])
def test_harness_pytest_inerte_com_opt_in_sintetico_e_override_http(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, alias_case: str | None
) -> None:
    """Configuração externa não pode ligar o consumidor no harness geral."""
    monkeypatch.chdir(tmp_path)
    values = {
        "EMAIL_ENABLED": "true",
        "EMAIL_API_KEY": "re_synthetic_inherited",
        "EMAIL_FROM": "inherited@example.org",
        "EMAIL_PUBLIC_BASE_URL": "https://inherited.example.org",
        "EMAIL_DAILY_LIMIT": "5",
        "EMAIL_MONTHLY_LIMIT": "15",
        "EMAIL_MAX_ATTEMPTS": "3",
        "EMAIL_TIMEOUT_SECONDS": "10",
        "EMAIL_LEASE_SECONDS": "60",
    }
    (tmp_path / ".env").write_text(
        "".join(f"KAIRYAQUEST_{name}={value}\n" for name, value in values.items())
    )
    for name, value in values.items():
        monkeypatch.setenv(f"KAIRYAQUEST_{name}", value)
    if alias_case is not None:
        for name, value in values.items():
            full_name = f"KAIRYAQUEST_{name}"
            alias = (
                full_name.lower()
                if alias_case == "lower"
                else "".join(
                    char.lower() if position % 2 == 0 else char.upper()
                    for position, char in enumerate(full_name)
                )
            )
            monkeypatch.setenv(alias, value)
    # env_ignore_empty=True permite fallback ao dotenv; a proteção do harness
    # precisa funcionar mesmo quando limpar somente as credenciais não bastaria.
    for name in ("EMAIL_API_KEY", "EMAIL_FROM", "EMAIL_PUBLIC_BASE_URL"):
        monkeypatch.setenv(f"KAIRYAQUEST_{name}", "")
    assert email_is_configured(ConfiguracaoDeEmail())
    engine_called = threading.Event()
    started: list[bool] = []
    sends: list[bool] = []
    original_start = worker_module.EmailWorker.start

    def runtime_engine() -> None:
        engine_called.set()
        raise RuntimeError("sentinela de banco runtime; nenhuma conexão")

    def start_and_observe(worker: worker_module.EmailWorker) -> None:
        started.append(True)
        original_start(worker)
        assert engine_called.wait(2)

    def no_real_send(_sender: ResendEmailSender, _message: EmailMessage) -> None:
        sends.append(True)
        raise RuntimeError("sentinela de transporte; nenhuma conexão")

    def http_engine() -> None:
        pytest.fail("health não deve resolver engine HTTP")

    monkeypatch.setattr(worker_module, "get_engine", runtime_engine)
    monkeypatch.setattr(worker_module.EmailWorker, "start", start_and_observe)
    monkeypatch.setattr(ResendEmailSender, "send", no_real_send)
    monkeypatch.setitem(main.app.dependency_overrides, get_engine, http_engine)
    with TestClient(main.app) as client:
        assert client.get("/health").status_code == 200
    assert started == []
    assert not engine_called.is_set()
    assert sends == []
