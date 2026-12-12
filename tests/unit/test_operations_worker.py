"""O ritmo e o isolamento da thread de operacao, sem banco."""

import logging
import threading
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy.orm import Session

from integration.operacao import config_de_operacao
from kairyaquest.core.config import ConfiguracaoDeOperacao
from kairyaquest.modules.operations import worker as worker_module
from kairyaquest.modules.operations.alerts import AlertCounter
from kairyaquest.modules.operations.domain import Signal
from kairyaquest.modules.operations.worker import (
    OperationsWorker,
    start_operations_worker,
)

INICIO = datetime(2026, 12, 12, 15, tzinfo=UTC)
CONTAGEM = {(Signal.HTTP_5XX, INICIO): 3}


class Roteiro:
    """Anota as chamadas; `wait` avanca o relogio e para depois de `voltas`."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, voltas: int) -> None:
        self.agora = INICIO
        self.no_ar = 1000.0
        self.voltas = voltas
        self.chamadas: list[tuple[str, datetime]] = []
        self.gravadas: list[dict[Any, int]] = []
        self.can_email: list[bool] = []
        self.can_erase: list[bool] = []
        self.quebrar: set[str] = set()
        monkeypatch.setattr(worker_module, "store_counts", self._gravar)
        monkeypatch.setattr(worker_module, "enqueue_digest", self._fazer("digest"))
        monkeypatch.setattr(worker_module, "purge_notices", self._fazer("purga"))
        monkeypatch.setattr(worker_module, "run_retention_round", self._reter)

    def _anotar(self, nome: str) -> None:
        self.chamadas.append((nome, self.agora))
        if nome in self.quebrar:
            raise RuntimeError("CANARIO ana@example.org")

    def _fazer(self, nome: str) -> Callable[..., None]:
        return lambda *_a, **_o: self._anotar(nome)

    def _gravar(self, _sessao: Session, contagens: dict[Any, int], **_o: Any) -> None:
        self._anotar("gravar")
        self.gravadas.append(dict(contagens))

    def _reter(self, *_a: Any, can_email: bool, can_erase: bool, **_o: Any) -> None:
        self.can_email.append(can_email)
        self.can_erase.append(can_erase)
        self._anotar("retencao")

    def wait(self, segundos: float) -> bool:
        assert segundos == 60
        self.voltas -= 1
        self.agora += timedelta(seconds=segundos)
        self.no_ar += segundos
        return self.voltas <= 0

    def rodar(
        self,
        contador: AlertCounter | None = None,
        config: ConfiguracaoDeOperacao | None = None,
    ) -> None:
        worker = OperationsWorker(
            SessaoFalsa,  # type: ignore[arg-type]
            config=config or config_de_operacao(),
            clock=lambda: self.agora,
            monotonic=lambda: self.no_ar,
            wait=self.wait,
            counter=contador,
        )
        worker.start()
        worker.join(5)
        assert worker.stop()

    def quando(self, nome: str) -> list[datetime]:
        return [instante for chamada, instante in self.chamadas if chamada == nome]


class SessaoFalsa:
    """So o que o worker usa: `with` e `begin`."""

    def __enter__(self) -> SessaoFalsa:
        return self

    def __exit__(self, *_erro: object) -> None:
        return None

    def begin(self) -> SessaoFalsa:
        return self


def test_retencao_ao_subir_e_a_cada_24_horas_e_alertas_por_minuto(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    roteiro = Roteiro(monkeypatch, voltas=24 * 60 + 1)
    roteiro.rodar(AlertCounter())
    dia = [INICIO, INICIO + timedelta(days=1)]
    assert roteiro.quando("retencao") == roteiro.quando("purga") == dia
    assert roteiro.can_email == [True, True]
    assert roteiro.can_erase == [False, True]
    assert len(roteiro.quando("digest")) == 24 * 60 + 1


def test_relogio_que_salta_nao_antecipa_a_exclusao(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Adiantar o relogio do servidor envelheceria todas as contas de uma vez."""
    roteiro = Roteiro(monkeypatch, voltas=24 * 60)
    wait = roteiro.wait

    def saltar(segundos: float) -> bool:
        roteiro.agora += timedelta(days=400)
        return wait(segundos)

    roteiro.wait = saltar  # type: ignore[method-assign]
    roteiro.rodar(AlertCounter())
    assert roteiro.can_erase == [False]


def test_sem_contador_nao_ha_rodada_de_alertas(monkeypatch: pytest.MonkeyPatch) -> None:
    roteiro = Roteiro(monkeypatch, voltas=2)
    roteiro.rodar(None, config_de_operacao(alerts_enabled=False, email_enabled=False))
    assert roteiro.quando("digest") == []
    assert roteiro.can_email == [False]


def test_banco_fora_guarda_as_contagens_e_a_rodada_seguinte_grava(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    roteiro = Roteiro(monkeypatch, voltas=2)
    roteiro.quebrar = {"gravar"}
    contador = AlertCounter()
    contador.restore(CONTAGEM)
    wait = roteiro.wait

    def voltar(segundos: float) -> bool:
        roteiro.quebrar = set()
        return wait(segundos)

    roteiro.wait = voltar  # type: ignore[method-assign]
    roteiro.rodar(contador)
    assert roteiro.gravadas == [CONTAGEM]
    (falha,) = [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert falha.__dict__["event"] == "alert_round_failed"
    assert falha.__dict__["error_type"] == "RuntimeError"
    assert "CANARIO" not in caplog.text


@pytest.mark.parametrize(
    ("quebra", "evento"),
    [
        ("digest", "alert_round_failed"),
        ("purga", "retention_failed"),
        ("retencao", "retention_failed"),
    ],
)
def test_a_falha_de_uma_parte_nao_impede_as_outras(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    quebra: str,
    evento: str,
) -> None:
    roteiro = Roteiro(monkeypatch, voltas=1)
    roteiro.quebrar = {quebra}
    roteiro.rodar(AlertCounter())
    assert {nome for nome, _ in roteiro.chamadas} == {"digest", "purga", "retencao"}
    falhas = [r.__dict__["event"] for r in caplog.records if r.levelname == "WARNING"]
    assert falhas == [evento]
    assert "CANARIO" not in caplog.text


def test_a_parada_grava_o_que_sobrou(monkeypatch: pytest.MonkeyPatch) -> None:
    roteiro = Roteiro(monkeypatch, voltas=1)
    contador = AlertCounter()
    wait = roteiro.wait

    def falhar_durante_a_espera(segundos: float) -> bool:
        contador.restore(CONTAGEM)
        return wait(segundos)

    roteiro.wait = falhar_durante_a_espera  # type: ignore[method-assign]
    roteiro.rodar(contador)
    assert roteiro.gravadas == [CONTAGEM]


def test_parar_interrompe_a_espera_de_verdade(monkeypatch: pytest.MonkeyPatch) -> None:
    rodou = threading.Event()
    Roteiro(monkeypatch, voltas=1)
    monkeypatch.setattr(
        worker_module, "run_retention_round", lambda *_a, **_o: rodou.set()
    )
    worker = OperationsWorker(
        SessaoFalsa,  # type: ignore[arg-type]
        config=config_de_operacao(),
    )
    assert worker.stop()
    worker.start()
    assert not rodou.wait(0.05)
    assert worker.stop(join_seconds=5)

    outro = OperationsWorker(
        SessaoFalsa,  # type: ignore[arg-type]
        config=config_de_operacao(),
    )
    outro.start()
    assert rodou.wait(5)
    assert outro.stop(join_seconds=5)


@pytest.mark.parametrize("ligado", ["ALERTS_ENABLED", "RETENTION_ENABLED", None])
def test_inicia_com_um_dos_dois_ligados_ou_so_com_o_contato(
    monkeypatch: pytest.MonkeyPatch, ligado: str | None
) -> None:
    Roteiro(monkeypatch, voltas=1)
    engine = object()
    monkeypatch.setattr(worker_module, "get_engine", lambda: engine)
    rodou = threading.Event()
    binds: list[object] = []

    def reter(factory: Callable[[], Session], **_o: Any) -> None:
        binds.append(factory().bind)
        rodou.set()

    monkeypatch.setattr(worker_module, "run_retention_round", reter)
    monkeypatch.setattr(worker_module, "Session", SessaoComBind)
    if ligado is not None:
        monkeypatch.setenv(f"KAIRYAQUEST_{ligado}", "true")
    monkeypatch.setenv("KAIRYAQUEST_CONTACT_EMAIL", "avisos@example.org")
    worker = start_operations_worker()
    assert worker is not None
    try:
        assert rodou.wait(5)
    finally:
        assert worker.stop(join_seconds=5)
    assert binds == [engine]


class SessaoComBind(SessaoFalsa):
    def __init__(self, *, bind: object, expire_on_commit: bool) -> None:
        self.bind = bind
        assert expire_on_commit is False


def test_desligado_nao_inicia() -> None:
    assert start_operations_worker() is None
