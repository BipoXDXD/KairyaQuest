"""A thread do lembrete diario: inicia, sobrevive a falha, para e some desligada."""

import logging
import threading
import time
from collections.abc import Callable

import pytest
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from starlette.testclient import TestClient

from aparelho_de_teste import CHAVE_VAPID, ServicoDePushFalso
from kairyaquest import main
from kairyaquest.core.clock import system_now
from kairyaquest.core.config import ConfiguracaoDePush
from kairyaquest.core.request_context import get_entry_point, get_request_id
from kairyaquest.modules.reminders import worker as worker_module
from kairyaquest.modules.reminders.push_sender import (
    PushConfigurationError,
    PushSender,
)
from kairyaquest.modules.reminders.worker import ReminderWorker

PRAZO = 5
LIGADO = ConfiguracaoDePush(
    _env_file=None,
    push_enabled=True,
    push_vapid_private_key=CHAVE_VAPID,
    push_contact_url="https://study.example.org",
)

Rodada = Callable[..., None]


@pytest.fixture
def sender() -> PushSender:
    return ServicoDePushFalso().sender(system_now)


def _rodada_falsa(monkeypatch: pytest.MonkeyPatch, rodada: Rodada) -> None:
    monkeypatch.setattr(worker_module, "run_due_reminders", rodada)


def test_parar_interrompe_a_espera_entre_tentativas(
    monkeypatch: pytest.MonkeyPatch, sender: PushSender
) -> None:
    esperando = threading.Event()
    parou: list[bool] = []

    def rodada(*_args: object, wait: Callable[[float], bool], **_resto: object) -> None:
        esperando.set()
        parou.append(wait(60))

    _rodada_falsa(monkeypatch, rodada)
    worker = ReminderWorker(Session, sender)
    assert worker._interval_seconds == 60
    worker.start()
    assert esperando.wait(PRAZO)
    inicio = time.monotonic()
    assert worker.stop(join_seconds=PRAZO)
    assert time.monotonic() - inicio < PRAZO
    assert parou == [True]


def test_excecao_do_banco_nao_mata_a_thread(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    sender: PushSender,
) -> None:
    segunda = threading.Event()
    contextos: list[tuple[str | None, bool]] = []

    def rodada(*_args: object, **_resto: object) -> None:
        contextos.append((get_entry_point(), get_request_id() is not None))
        if len(contextos) == 1:
            causa = Exception("CANARIO")
            vars(causa)["sqlstate"] = "57P01"
            raise OperationalError("SELECT CANARIO", None, causa)
        segunda.set()

    _rodada_falsa(monkeypatch, rodada)
    worker = ReminderWorker(Session, sender, interval_seconds=0.001)
    with caplog.at_level(logging.DEBUG, logger="kairyaquest"):
        worker.start()
        assert segunda.wait(PRAZO)
        assert worker.stop(join_seconds=PRAZO)
    assert set(contextos) == {("reminder_worker", True)}
    [falha] = [r for r in caplog.records if r.name == worker_module.__name__]
    campos = vars(falha)
    assert (campos["event"], campos["kind"]) == ("reminder_failed", "round")
    assert (campos["error_type"], campos["sqlstate"]) == ("OperationalError", "57P01")
    assert falha.exc_info is None
    assert "CANARIO" not in caplog.text


def test_parar_com_envio_em_andamento_respeita_o_prazo(
    monkeypatch: pytest.MonkeyPatch, sender: PushSender
) -> None:
    rodando, soltar = threading.Event(), threading.Event()

    def rodada(*_args: object, **_resto: object) -> None:
        rodando.set()
        assert soltar.wait(PRAZO)

    _rodada_falsa(monkeypatch, rodada)
    worker = ReminderWorker(Session, sender)
    worker.start()
    try:
        assert rodando.wait(PRAZO)
        assert not worker.stop(join_seconds=0)
    finally:
        soltar.set()
    assert worker.stop(join_seconds=PRAZO)


def test_recusa_intervalo_e_prazo_invalidos_e_para_sem_ter_iniciado(
    sender: PushSender,
) -> None:
    with pytest.raises(ValueError, match="intervalo"):
        ReminderWorker(Session, sender, interval_seconds=0)
    worker = ReminderWorker(Session, sender)
    with pytest.raises(ValueError, match="parada"):
        worker.stop(join_seconds=-1)
    assert worker.stop()


def test_desligado_nao_inicia_nem_resolve_o_banco(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        worker_module, "get_engine", lambda: pytest.fail("resolveu o banco")
    )
    assert worker_module.start_reminder_worker() is None
    desligado = ConfiguracaoDePush(_env_file=None)
    assert worker_module.start_reminder_worker(desligado) is None


def test_a_partida_nao_espera_o_banco(monkeypatch: pytest.MonkeyPatch) -> None:
    pediu, soltar = threading.Event(), threading.Event()

    def banco_pendurado() -> None:
        pediu.set()
        soltar.wait(PRAZO)
        raise RuntimeError("banco fora")

    monkeypatch.setattr(worker_module, "get_engine", banco_pendurado)
    worker = worker_module.start_reminder_worker(LIGADO)
    assert worker is not None
    try:
        assert pediu.wait(PRAZO)
    finally:
        soltar.set()
        assert worker.stop(join_seconds=PRAZO)


class _Parado:
    def __init__(self, nome: str, eventos: list[str], resultado: bool) -> None:
        self._nome = nome
        self._eventos = eventos
        self._resultado = resultado

    def stop(self) -> bool:
        self._eventos.append(self._nome)
        return self._resultado


def _montar(monkeypatch: pytest.MonkeyPatch, *, lembretes: bool = True) -> list[str]:
    eventos: list[str] = []
    for nome, parou in (
        ("email", True),
        ("operations", True),
        ("cleanup", True),
        ("reminder", lembretes),
    ):
        worker = _Parado(nome, eventos, parou)
        monkeypatch.setattr(main, f"start_{nome}_worker", lambda w=worker, **_: w)
    monkeypatch.setattr(main, "descartar_engine", lambda: eventos.append("engine"))
    return eventos


@pytest.mark.parametrize("parou", [True, False])
def test_desligar_o_app_para_os_lembretes_antes_do_pool(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, parou: bool
) -> None:
    eventos = _montar(monkeypatch, lembretes=parou)
    with TestClient(main.app):
        assert eventos == []
    assert eventos == ["email", "operations", "cleanup", "reminder", "engine"]
    assert ("lembrete ainda em envio" in caplog.text) is not parou


def test_ligado_sem_chave_valida_a_api_nao_sobe_e_os_outros_param(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    eventos = _montar(monkeypatch)
    monkeypatch.setattr(
        main, "start_reminder_worker", worker_module.start_reminder_worker
    )
    monkeypatch.setenv("KAIRYAQUEST_PUSH_ENABLED", "true")
    with pytest.raises(PushConfigurationError), TestClient(main.app):
        pytest.fail("a API subiu sem chave valida")
    assert eventos == ["email", "operations", "cleanup", "engine"]


def test_falha_ao_ligar_o_contador_de_alertas_restaura_o_log(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    eventos = _montar(monkeypatch)
    raiz, app_logger = logging.getLogger(), logging.getLogger("kairyaquest")
    intruso = logging.NullHandler()

    def falhar() -> None:
        raiz.addHandler(intruso)
        raise RuntimeError("falha do contador")

    monkeypatch.setattr(main, "attach_alert_counter", falhar)
    monkeypatch.setenv("KAIRYAQUEST_LOG_LEVEL", "DEBUG")
    handlers, nivel = raiz.handlers[:], app_logger.level
    try:
        with pytest.raises(RuntimeError, match="contador"), TestClient(main.app):
            pytest.fail("a API subiu sem o contador")
        assert raiz.handlers == handlers
        assert app_logger.level == nivel
    finally:
        raiz.handlers[:] = handlers
        app_logger.setLevel(nivel)
    assert eventos == ["engine"]
