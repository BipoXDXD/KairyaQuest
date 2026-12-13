"""A limpeza diaria em segundo plano: roda na subida, sobrevive a falha e para."""

import json
import logging
import threading
import time
from collections.abc import Callable
from itertools import count

import pytest
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from starlette.testclient import TestClient

from kairyaquest import main
from kairyaquest.core.log import JsonLogFormatter
from kairyaquest.core.request_context import get_entry_point, get_request_id
from kairyaquest.modules.privacy import cleanup_worker as worker_module
from kairyaquest.modules.privacy.cleanup_worker import CleanupWorker

PRAZO = 5
UM_DIA = 24 * 60 * 60


Rodada = Callable[[int], int]


def _sem_nada(_numero: int) -> int:
    return 0


def _limpezas_falsas(
    monkeypatch: pytest.MonkeyPatch,
    *,
    registros: Rodada = _sem_nada,
    limites: Rodada = _sem_nada,
    aparelhos: Rodada = _sem_nada,
    simulados: Rodada = _sem_nada,
) -> None:
    """Troca cada limpeza por uma funcao do numero da rodada, a partir de 1."""

    def falsa(rodada: Rodada) -> Callable[..., int]:
        numeros = count(1)
        return lambda *_args, **_kwargs: rodada(next(numeros))

    monkeypatch.setattr(worker_module, "purge_deletion_records", falsa(registros))
    monkeypatch.setattr(worker_module, "purge_rate_buckets", falsa(limites))
    monkeypatch.setattr(worker_module, "purge_stale_subscriptions", falsa(aparelhos))
    for nome in (
        "abandon_stale_quizzes",
        "purge_quiz_texts",
        "purge_abandoned_quizzes",
    ):
        monkeypatch.setattr(worker_module, nome, falsa(simulados))


def test_roda_na_subida_e_o_encerramento_nao_espera_um_dia(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rodou = threading.Event()
    rodadas: list[int] = []

    def limites(numero: int) -> int:
        rodadas.append(numero)
        rodou.set()
        return 0

    _limpezas_falsas(monkeypatch, limites=limites)
    worker = CleanupWorker(Session)
    assert worker._interval_seconds == UM_DIA
    worker.start()
    assert rodou.wait(PRAZO)
    inicio = time.monotonic()
    assert worker.stop(join_seconds=PRAZO)
    assert time.monotonic() - inicio < PRAZO
    assert rodadas == [1]


def test_falha_de_uma_limpeza_nao_impede_as_outras_nem_a_proxima_rodada(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """E o log leva so quantidades, o tipo do erro e o SQLSTATE."""
    caplog.set_level(logging.INFO, logger="kairyaquest")
    terceira = threading.Event()
    linhas: list[str] = []

    class Escritor(logging.Handler):
        # Formata na thread da limpeza: o contexto da rodada so existe nela.
        def emit(self, record: logging.LogRecord) -> None:
            linhas.append(JsonLogFormatter().format(record))

    def registros(numero: int) -> int:
        assert get_entry_point() == "privacy_cleanup"
        assert get_request_id() is not None
        if numero == 1:
            raise RuntimeError("postgresql://user:CANARIO@host/db ana@example.org")
        return 3

    def limites(numero: int) -> int:
        if numero == 2:
            causa = Exception("CANARIO")
            vars(causa)["sqlstate"] = "57014"
            raise OperationalError("DELETE ... CANARIO", None, causa)
        return 40

    def aparelhos(numero: int) -> int:
        if numero == 2:
            raise RuntimeError("https://push.example/CANARIO")
        if numero == 3:
            terceira.set()
        return 5

    def simulados(numero: int) -> int:
        if numero == 1:
            raise RuntimeError("CANARIO")
        return 7

    _limpezas_falsas(
        monkeypatch,
        registros=registros,
        limites=limites,
        aparelhos=aparelhos,
        simulados=simulados,
    )
    worker = CleanupWorker(Session, interval_seconds=0.001)
    escritor = Escritor()
    logger = logging.getLogger(worker_module.__name__)
    logger.addHandler(escritor)
    try:
        worker.start()
        assert terceira.wait(PRAZO)
        assert worker.stop(join_seconds=PRAZO)
    finally:
        logger.removeHandler(escritor)

    todos = [json.loads(linha) for linha in linhas]
    falhou, concluiu = "privacy_cleanup_failed", "privacy_cleanup_completed"
    dos_simulados = ["stale_quizzes", "quiz_texts", "abandoned_quizzes"]
    assert [(e["kind"], e["event"]) for e in todos if "quiz" in e["kind"]][:6] == [
        *((kind, falhou) for kind in dos_simulados),
        *((kind, concluiu) for kind in dos_simulados),
    ]
    eventos = [e for e in todos if "quiz" not in e["kind"]][:9]
    assert [(e["kind"], e["event"]) for e in eventos] == [
        ("deletion_records", falhou),
        ("rate_buckets", concluiu),
        ("push_subscriptions", concluiu),
        ("deletion_records", concluiu),
        ("rate_buckets", falhou),
        ("push_subscriptions", falhou),
        ("deletion_records", concluiu),
        ("rate_buckets", concluiu),
        ("push_subscriptions", concluiu),
    ]
    assert (eventos[0]["level"], eventos[0]["error_type"]) == (
        "WARNING",
        "RuntimeError",
    )
    assert eventos[4]["sqlstate"] == "57014"
    assert "40 linha(s)" in eventos[1]["message"]
    assert "5 linha(s)" in eventos[2]["message"]
    assert "3 linha(s)" in eventos[3]["message"]
    assert {e["entry_point"] for e in eventos} == {"privacy_cleanup"}
    tudo = "".join(linhas) + caplog.text
    assert "CANARIO" not in tudo
    assert "ana@example.org" not in tudo


def test_parar_com_a_limpeza_em_andamento_respeita_o_prazo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rodando, soltar = threading.Event(), threading.Event()

    def registros(_numero: int) -> int:
        rodando.set()
        assert soltar.wait(PRAZO)
        return 0

    _limpezas_falsas(monkeypatch, registros=registros)
    worker = CleanupWorker(Session)
    worker.start()
    try:
        assert rodando.wait(PRAZO)
        assert not worker.stop(join_seconds=0)
    finally:
        soltar.set()
    assert worker.stop(join_seconds=PRAZO)


def test_recusa_intervalo_e_prazo_invalidos_e_para_sem_ter_iniciado() -> None:
    with pytest.raises(ValueError, match="intervalo"):
        CleanupWorker(Session, interval_seconds=0)
    worker = CleanupWorker(Session)
    with pytest.raises(ValueError, match="parada"):
        worker.stop(join_seconds=-1)
    assert worker.stop()


def test_a_subida_nao_espera_o_banco(monkeypatch: pytest.MonkeyPatch) -> None:
    """Com o banco pendurado, `start_cleanup_worker` volta e o app atende."""
    pediu, soltar = threading.Event(), threading.Event()

    def banco_pendurado() -> None:
        pediu.set()
        soltar.wait(PRAZO)
        raise RuntimeError("banco fora")

    monkeypatch.setattr(worker_module, "get_engine", banco_pendurado)
    monkeypatch.setattr(
        main, "start_cleanup_worker", worker_module.start_cleanup_worker
    )
    try:
        with TestClient(main.app) as client:
            assert pediu.wait(PRAZO)
            assert client.get("/health").json() == {"status": "ok"}
            soltar.set()
    finally:
        soltar.set()


class _Parado:
    """Um worker que registra a parada e responde o que o teste mandar."""

    def __init__(
        self, nome: str, eventos: list[str], resposta: bool | Exception = True
    ) -> None:
        self._nome, self._eventos, self._resposta = nome, eventos, resposta

    def stop(self) -> bool:
        self._eventos.append(self._nome)
        if isinstance(self._resposta, Exception):
            raise self._resposta
        return self._resposta


def _montar(
    monkeypatch: pytest.MonkeyPatch,
    *,
    email: bool | Exception = True,
    limpeza: bool | Exception = True,
) -> list[str]:
    eventos: list[str] = []
    monkeypatch.setattr(
        main, "start_email_worker", lambda **_: _Parado("email", eventos, email)
    )
    monkeypatch.setattr(
        main, "start_cleanup_worker", lambda: _Parado("limpeza", eventos, limpeza)
    )
    monkeypatch.setattr(main, "descartar_engine", lambda: eventos.append("engine"))
    return eventos


def test_o_app_para_a_limpeza_antes_de_fechar_o_pool(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    eventos = _montar(monkeypatch, limpeza=False)
    with TestClient(main.app):
        assert eventos == []
    assert eventos == ["email", "limpeza", "engine"]
    assert "limpeza diaria ainda em andamento" in caplog.text


@pytest.mark.parametrize("quem", ["email", "limpeza"])
def test_falha_ao_parar_um_consumidor_nao_pula_o_resto(
    monkeypatch: pytest.MonkeyPatch, quem: str
) -> None:
    falha = RuntimeError("falha de parada")
    eventos = (
        _montar(monkeypatch, email=falha)
        if quem == "email"
        else _montar(monkeypatch, limpeza=falha)
    )
    with pytest.raises(RuntimeError, match="falha de parada"), TestClient(main.app):
        pass
    assert eventos == ["email", "limpeza", "engine"]


def test_a_suite_nao_liga_a_limpeza(monkeypatch: pytest.MonkeyPatch) -> None:
    """Os testes sobem o app contra um banco que outros testes estao usando."""

    def proibido(_worker: CleanupWorker) -> None:
        pytest.fail("a suite iniciou a limpeza diaria")

    monkeypatch.setattr(CleanupWorker, "start", proibido)
    with TestClient(main.app) as client:
        assert client.get("/health").status_code == 200
