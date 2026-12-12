"""Lifespan deve preservar inicialização preguiçosa e finalizar consumidor."""

import logging
import threading
from collections.abc import Callable
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError
from sqlalchemy.orm import Session
from starlette.testclient import TestClient

from kairyaquest import main
from kairyaquest.core.clock import system_now
from kairyaquest.core.config import ConfiguracaoDeEmail, ConfiguracaoDeOperacao
from kairyaquest.core.database import get_engine
from kairyaquest.modules.operations.alerts import signal_of
from kairyaquest.modules.operations.domain import Signal
from kairyaquest.modules.operations.notifications import dispatch_next_notification
from kairyaquest.modules.users import email_worker as worker_module
from kairyaquest.modules.users.email_delivery import (
    DispatchResult,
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
    monkeypatch.setattr(main, "start_email_worker", lambda **_: Worker())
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

    monkeypatch.setattr(main, "start_email_worker", lambda **_: Worker())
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

    monkeypatch.setattr(main, "start_email_worker", lambda **_: Worker())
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


class _Parado:
    """Um worker que registra a parada e responde o que o teste mandar."""

    def __init__(self, nome: str, eventos: list[str], resposta: Any = True) -> None:
        self._nome, self._eventos, self._resposta = nome, eventos, resposta

    def stop(self) -> bool:
        self._eventos.append(self._nome)
        if isinstance(self._resposta, Exception):
            raise self._resposta
        return bool(self._resposta)


def _montar(monkeypatch: pytest.MonkeyPatch, *, operacao: Any = True) -> list[str]:
    eventos: list[str] = []

    def partida(nome: str, resposta: Any = True) -> Callable[..., _Parado]:
        return lambda **_: _Parado(nome, eventos, resposta)

    monkeypatch.setattr(main, "start_email_worker", partida("email"))
    monkeypatch.setattr(main, "start_operations_worker", partida("operacao", operacao))
    monkeypatch.setattr(main, "start_cleanup_worker", partida("limpeza"))
    monkeypatch.setattr(main, "start_reminder_worker", partida("lembrete"))
    monkeypatch.setattr(
        main, "attach_alert_counter", lambda: partial(eventos.append, "alertas")
    )
    monkeypatch.setattr(main, "descartar_engine", partial(eventos.append, "engine"))
    return eventos


PARADA = ["email", "operacao", "limpeza", "lembrete", "engine", "alertas"]


@pytest.mark.parametrize("parou", [True, False])
def test_ordem_de_parada(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, parou: bool
) -> None:
    eventos = _montar(monkeypatch, operacao=parou)
    with TestClient(main.app):
        assert eventos == []
    assert eventos == PARADA
    assert ("operacao ainda em andamento" in caplog.text) is not parou


def test_falha_ao_parar_a_operacao_nao_pula_o_resto(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    eventos = _montar(monkeypatch, operacao=RuntimeError("falha de parada"))
    with pytest.raises(RuntimeError, match="falha de parada"), TestClient(main.app):
        pass
    assert eventos == PARADA


@pytest.mark.parametrize("ips", ["[]", '["127.0.0.1"]'])
def test_a_partida_cai_com_lista_de_proxy_ruim(
    monkeypatch: pytest.MonkeyPatch, ips: str
) -> None:
    eventos = _montar(monkeypatch)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_REQUIRE_TRUSTED_PROXY", "true")
    monkeypatch.setenv("KAIRYAQUEST_AUTH_TRUSTED_PROXY_IPS", ips)
    with (
        pytest.raises(ValidationError, match="auth_trusted_proxy_ips"),
        TestClient(main.app),
    ):
        pytest.fail("a API subiu sem proxy confiavel")
    assert eventos == []


def test_a_partida_liga_os_avisos_ao_consumidor_de_email(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recebidos: list[dict[str, Any]] = []
    monkeypatch.setattr(
        main, "start_email_worker", lambda **opcoes: recebidos.append(opcoes)
    )
    with TestClient(main.app):
        pass
    assert recebidos == [{"when_idle": dispatch_next_notification}]


@pytest.mark.parametrize(
    ("conta", "chamadas"), [(DispatchResult.IDLE, 1), (DispatchResult.SENT, 0)]
)
def test_aviso_so_sai_com_a_fila_de_conta_vazia(
    monkeypatch: pytest.MonkeyPatch, conta: DispatchResult, chamadas: int
) -> None:
    rodou, avisou = threading.Event(), threading.Event()
    avisos: list[tuple[Any, ...]] = []
    config = ConfiguracaoDeOperacao(_env_file=None)
    sender = ResendEmailSender(config)

    def despachar_conta(*_args: Any, **_opcoes: Any) -> DispatchResult:
        rodou.set()
        return conta

    def despachar_aviso(*args: Any, **opcoes: Any) -> DispatchResult:
        avisos.append((*args, opcoes))
        avisou.set()
        return DispatchResult.IDLE

    monkeypatch.setattr(worker_module, "dispatch_email_intention", despachar_conta)
    worker = worker_module.EmailWorker(
        Session, sender, config=config, poll_seconds=60, when_idle=despachar_aviso
    )
    worker.start()
    # Parar antes impediria o aviso: sem esperar por ele, o teste correria.
    assert (avisou if chamadas else rodou).wait(5)
    assert worker.stop(join_seconds=5)
    esperado = (Session, sender, {"config": config, "clock": system_now})
    assert avisos == [esperado] * chamadas


def test_consumidor_iniciado_leva_a_configuracao_de_operacao_aos_avisos(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """O despacho de avisos precisa do contato, que a de e-mail nao tem."""
    recebida: list[ConfiguracaoDeEmail] = []
    chamado = threading.Event()

    def despachar_aviso(*_args: Any, config: ConfiguracaoDeEmail, **_: Any) -> Any:
        recebida.append(config)
        chamado.set()
        return DispatchResult.IDLE

    monkeypatch.setattr(worker_module, "email_is_configured", lambda _config: True)
    monkeypatch.setattr(
        worker_module,
        "dispatch_email_intention",
        lambda *_args, **_opcoes: DispatchResult.IDLE,
    )
    worker = worker_module.start_email_worker(when_idle=despachar_aviso)
    assert worker is not None
    try:
        assert chamado.wait(5)
    finally:
        assert worker.stop(join_seconds=5)
    assert isinstance(recebida[0], ConfiguracaoDeOperacao)


def test_parada_durante_os_emails_de_conta_nao_comeca_um_aviso(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Logo depois da parada a engine e descartada: o aviso abriria outra."""
    consultando, soltar = threading.Event(), threading.Event()

    def despachar_conta(*_args: Any, **_opcoes: Any) -> DispatchResult:
        consultando.set()
        assert soltar.wait(5)
        return DispatchResult.IDLE

    avisos: list[bool] = []

    def despachar_aviso(*_args: Any, **_opcoes: Any) -> DispatchResult:
        avisos.append(True)
        return DispatchResult.IDLE

    monkeypatch.setattr(worker_module, "dispatch_email_intention", despachar_conta)
    config = ConfiguracaoDeOperacao(_env_file=None)
    worker = worker_module.EmailWorker(
        Session, ResendEmailSender(config), config=config, when_idle=despachar_aviso
    )
    worker.start()
    try:
        assert consultando.wait(5)
        assert not worker.stop(join_seconds=0)
    finally:
        soltar.set()
    assert worker.stop(join_seconds=5)
    assert avisos == []


@pytest.mark.parametrize(
    ("quem", "evento"),
    [("conta", "email_dispatch_failed"), ("aviso", "notification_dispatch_failed")],
)
def test_falha_no_aviso_tem_evento_proprio_e_nao_leva_a_mensagem(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    quem: str,
    evento: str,
) -> None:
    """Os dois eventos separados: so o dos e-mails de conta vira alerta."""
    segunda = threading.Event()
    rodadas: list[str] = []

    def falhar() -> DispatchResult:
        rodadas.append(quem)
        if len(rodadas) == 2:
            segunda.set()
        raise RuntimeError("CANARIO ana@example.org")

    monkeypatch.setattr(
        worker_module,
        "dispatch_email_intention",
        lambda *_a, **_o: falhar() if quem == "conta" else DispatchResult.IDLE,
    )
    config = ConfiguracaoDeOperacao(_env_file=None)
    worker = worker_module.EmailWorker(
        Session,
        ResendEmailSender(config),
        config=config,
        poll_seconds=0.001,
        when_idle=lambda *_a, **_o: falhar(),
    )
    worker.start()
    try:
        # A segunda rodada prova que a falha nao derruba o consumidor.
        assert segunda.wait(5)
    finally:
        assert worker.stop(join_seconds=5)
    falhas = [r for r in caplog.records if "failed" in str(r.__dict__.get("event"))]
    assert {r.__dict__["event"] for r in falhas} == {evento}
    assert {r.__dict__["error_type"] for r in falhas} == {"RuntimeError"}
    assert "CANARIO" not in caplog.text


@pytest.mark.parametrize(
    ("quem", "evento"),
    [("conta", "email_dispatch_failed"), ("aviso", "notification_dispatch_failed")],
)
def test_entrega_que_falha_de_vez_e_registrada_como_falha(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    quem: str,
    evento: str,
) -> None:
    """A recusa do servidor e um resultado, nao uma excecao: com a senha SMTP
    errada, todo cadastro falharia sem nenhum alerta."""
    caplog.set_level(logging.INFO)
    respondeu = threading.Event()

    def recusado(*_a: Any, **_o: Any) -> DispatchResult:
        respondeu.set()
        return DispatchResult.FAILED

    monkeypatch.setattr(
        worker_module,
        "dispatch_email_intention",
        recusado if quem == "conta" else lambda *_a, **_o: DispatchResult.IDLE,
    )
    config = ConfiguracaoDeOperacao(_env_file=None)
    worker = worker_module.EmailWorker(
        Session, ResendEmailSender(config), config=config, when_idle=recusado
    )
    worker.start()
    try:
        assert respondeu.wait(5)
    finally:
        assert worker.stop(join_seconds=5)
    (falha,) = [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert (falha.__dict__["event"], falha.__dict__["outcome"]) == (evento, "failed")
    assert "email_dispatch_completed" not in caplog.text
    contado = signal_of(falha)
    assert contado is (Signal.EMAIL_FAILED if quem == "conta" else None)
