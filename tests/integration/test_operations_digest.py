"""Contagens gravadas e resumos por e-mail no PostgreSQL real."""

import logging
import re
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session, sessionmaker

from integration.conta_completa import conta_gravada
from integration.operacao import (
    CONTATO,
    Remetente,
    config_de_operacao,
    em,
    limpar_operacao,
)
from integration.palco_da_exclusao import Palco, comeca_com
from kairyaquest.modules.operations.alerts import (
    AlertCounter,
    enqueue_digest,
    purge_notices,
    store_counts,
)
from kairyaquest.modules.operations.domain import NotificationKind, Screen, Signal
from kairyaquest.modules.operations.models import AlertCounter as CounterRow
from kairyaquest.modules.operations.models import NotificationEmail, UserFeedback
from kairyaquest.modules.operations.notifications import (
    dispatch_next_notification,
    enqueue,
)
from kairyaquest.modules.users import email_delivery as delivery
from kairyaquest.modules.users.auth_domain import EmailIntentionState
from kairyaquest.modules.users.email_delivery import DeliveryState, DispatchResult

Fabrica = sessionmaker[Session]
# 12h em Sao Paulo.
T0 = em("2026-12-12T15:00:00Z")


class Cena:
    def __init__(self, fabrica: Fabrica) -> None:
        self._fabrica = fabrica
        self.agora = T0
        self.remetente = Remetente()

    def contar(self, quantos: int = 1, sinal: Signal = Signal.HTTP_5XX) -> None:
        hora = self.agora.replace(minute=0, second=0, microsecond=0)
        with self._fabrica() as s:
            store_counts(s, {(sinal, hora): quantos})
            s.commit()

    def resumir(self) -> UUID | None:
        with self._fabrica() as s:
            novo = enqueue_digest(s, clock=lambda: self.agora)
            s.commit()
            return novo

    def despachar(self) -> DispatchResult:
        return dispatch_next_notification(
            self._fabrica,
            self.remetente,
            config=config_de_operacao(),
            clock=lambda: self.agora,
        )

    def enviar_resumo(self) -> str:
        assert self.resumir() is not None
        assert self.despachar() is DispatchResult.SENT
        return self.remetente.mensagens[-1].body

    def linhas(self) -> list[tuple[int, bool]]:
        with self._fabrica() as s:
            return [
                (linha.count, linha.reported_in is not None)
                for linha in s.scalars(select(CounterRow).order_by(CounterRow.id))
            ]


@pytest.fixture
def cena(
    banco_migrado: Engine, fabrica: Fabrica, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Cena]:
    monkeypatch.setattr(delivery, "_reported_windows", {})
    limpar_operacao(banco_migrado)
    yield Cena(fabrica)
    limpar_operacao(banco_migrado)


def test_erros_seguidos_nao_geram_um_resumo_por_minuto(cena: Cena) -> None:
    for _ in range(10):
        cena.contar(100)
        cena.resumir()
        cena.agora += timedelta(minutes=1)
        if cena.agora == T0 + timedelta(minutes=1):
            # O primeiro minuto ja virou um resumo, ainda na fila.
            assert cena.linhas() == [(100, True)]
    assert cena.linhas() == [(100, True), (900, False)]


def test_mil_erros_em_dez_minutos_geram_um_email_com_o_total(cena: Cena) -> None:
    for _ in range(10):
        cena.contar(100)
        cena.agora += timedelta(minutes=1)
    corpo = cena.enviar_resumo()
    assert "http_5xx: 1000, em 12/12/2026 12h" in corpo
    assert cena.remetente.mensagens[0].recipient == CONTATO
    assert cena.resumir() is None
    assert len(cena.remetente.mensagens) == 1


def test_erro_novo_espera_uma_hora_do_ultimo_resumo(cena: Cena) -> None:
    cena.contar()
    cena.enviar_resumo()
    cena.agora = T0 + timedelta(minutes=59)
    cena.contar(5)
    assert cena.resumir() is None
    cena.agora = T0 + timedelta(minutes=60)
    assert "http_5xx: 5, em 12/12/2026 12h" in cena.enviar_resumo()


def test_setimo_resumo_espera_o_dia_de_sao_paulo_e_leva_a_soma(cena: Cena) -> None:
    for _ in range(6):
        cena.contar()
        cena.enviar_resumo()
        cena.agora += timedelta(hours=1)
    for _ in range(3):
        cena.contar(10)
        cena.agora += timedelta(hours=1)
        assert cena.resumir() is None
    # 02:59 UTC ainda e 23:59 em Sao Paulo.
    cena.agora = em("2026-12-13T02:59:00Z")
    assert cena.resumir() is None
    cena.agora = em("2026-12-13T03:00:00Z")
    assert "http_5xx: 30, de 12/12/2026 18h a 12/12/2026 20h" in cena.enviar_resumo()


def test_resumo_ainda_na_fila_segura_o_proximo(cena: Cena) -> None:
    cena.contar()
    assert cena.resumir() is not None
    cena.agora += timedelta(hours=3)
    cena.contar(2)
    assert cena.resumir() is None
    assert cena.despachar() is DispatchResult.SENT
    assert "http_5xx: 2, " in cena.enviar_resumo()


def test_resumo_que_falha_devolve_as_contagens_sem_somar_duas_vezes(
    cena: Cena,
) -> None:
    cena.contar(7)
    cena.remetente = Remetente(DeliveryState.PERMANENT_FAILURE, DeliveryState.ACCEPTED)
    assert cena.resumir() is not None
    assert cena.despachar() is DispatchResult.FAILED
    assert cena.resumir() is None
    cena.agora += timedelta(hours=1)
    cena.contar(3)
    corpo = cena.enviar_resumo()
    assert "http_5xx: 10, de 12/12/2026 12h a 12/12/2026 13h" in corpo
    cena.agora += timedelta(hours=1)
    assert cena.resumir() is None


def test_o_corpo_so_tem_sinal_numero_e_hora(cena: Cena) -> None:
    contador = AlertCounter()
    registro = logging.LogRecord(
        "x", logging.INFO, "", 0, "CANARIO %s", ("ana@example.org",), None
    )
    registro.created = T0.timestamp()
    registro.__dict__.update(
        event="http_request_completed",
        status=500,
        path="/api/me/CANARIO",
        account_id="CANARIO",
    )
    contador.handle(registro)
    with cena._fabrica() as s:
        store_counts(s, contador.drain())
        s.commit()
    cabecalho, _, linhas = cena.enviar_resumo().partition("\n\n")
    assert "CANARIO" not in cabecalho + linhas
    assert re.fullmatch(r"http_5xx: 1, em 12/12/2026 12h", linhas)


def test_dois_processos_gravam_a_mesma_hora_sem_perder(
    cena: Cena, fabrica: Fabrica
) -> None:
    """A ordem das chaves e trocada: gravar fora de ordem daria deadlock."""
    chaves = [(sinal, T0) for sinal in Signal]

    def gravar(contagens: dict[tuple[Signal, datetime], int]) -> None:
        for _ in range(20):
            with fabrica() as s:
                store_counts(s, contagens)
                s.commit()

    with ThreadPoolExecutor(max_workers=2) as executor:
        for futuro in [
            executor.submit(gravar, dict.fromkeys(chaves, 1)),
            executor.submit(gravar, dict.fromkeys(reversed(chaves), 1)),
        ]:
            futuro.result(30)
    assert cena.linhas() == [(40, False)] * len(chaves)


def test_dois_processos_criam_um_resumo_so(cena: Cena, banco_migrado: Engine) -> None:
    cena.contar()
    with Palco(banco_migrado) as palco:
        primeiro = palco.entrar(
            lambda s: enqueue_digest(s, clock=lambda: T0),
            parar_em=comeca_com("INSERT INTO notification_emails"),
        )
        segundo = palco.entrar(lambda s: enqueue_digest(s, clock=lambda: T0))
        palco.esperar_bloqueio(segundo, primeiro.pid)
        primeiro.seguir.set()
        assert primeiro.resultado() is not None
        assert segundo.resultado() is None
    assert cena.linhas() == [(1, True)]


def test_chave_da_hora_ja_usada_nao_perde_as_contagens(
    cena: Cena, fabrica: Fabrica
) -> None:
    """So acontece se o relogio voltar; as contagens seguem abertas."""
    with fabrica() as s:
        s.add(
            NotificationEmail(
                kind=NotificationKind.ALERT_DIGEST,
                dedupe_key="alerts:2026-12-12T15",
                state=EmailIntentionState.SENT,
                attempts=1,
                created_at=T0 - timedelta(days=2),
                available_at=T0,
                sent_at=T0,
            )
        )
        s.commit()
    cena.contar()
    assert cena.resumir() is None
    assert cena.linhas() == [(1, False)]


def test_noventa_dias_depois_saem_contagens_e_avisos_encerrados(
    cena: Cena, fabrica: Fabrica, banco_migrado: Engine
) -> None:
    with conta_gravada(
        banco_migrado, email="ana@example.org", agora=T0, completa=False
    ) as conta:
        with fabrica() as s:
            opiniao = UserFeedback(
                user_id=conta.id,
                operation_id=conta.account_id,
                body="Fica",
                screen=Screen.DRAFTS,
                created_at=T0,
            )
            s.add(opiniao)
            s.flush()
            enqueue(
                s,
                kind=NotificationKind.FEEDBACK,
                dedupe_key="feedback:1",
                user_id=conta.id,
                feedback_id=opiniao.id,
                clock=lambda: T0,
            )
            retencao = enqueue(
                s,
                kind=NotificationKind.RETENTION_FIRST,
                dedupe_key="retention-1:x",
                user_id=conta.id,
                clock=lambda: T0,
            )
            s.commit()
        cena.contar()
        # A retencao e cancelada (chave de outro periodo); os outros dois saem.
        assert cena.despachar() is DispatchResult.EXPIRED
        cena.enviar_resumo()
        assert cena.despachar() is DispatchResult.SENT
        cena.agora += timedelta(minutes=1)
        cena.contar()

        def purgar(quando: datetime) -> None:
            purge_notices(fabrica, clock=lambda: quando)

        purgar(T0 + timedelta(days=90))
        assert len(cena.linhas()) == 2
        purgar(T0 + timedelta(days=90, seconds=1))
        # O aviso some sem reabrir a contagem dele, que viraria alerta de novo.
        assert cena.linhas() == []
        with fabrica() as s:
            assert s.scalars(select(NotificationEmail.id)).all() == [retencao]
            assert s.scalars(select(UserFeedback.body)).all() == ["Fica"]


def test_aviso_velho_ainda_na_fila_nao_e_purgado(cena: Cena, fabrica: Fabrica) -> None:
    cena.contar()
    cena.resumir()
    purge_notices(fabrica, clock=lambda: T0 + timedelta(days=200))
    assert cena.linhas() == [(1, True)]


def test_contar_nao_abre_conexao(cena: Cena, banco_migrado: Engine) -> None:
    """`emit` roda dentro de qualquer log, inclusive com o banco travado."""
    contador = AlertCounter()
    with banco_migrado.connect() as conexao:
        conexao.execute(text("LOCK TABLE alert_counters IN ACCESS EXCLUSIVE MODE"))
        contador.handle(
            logging.makeLogRecord({"event": "reminder_failed", "created": 0.0})
        )
    assert list(contador.drain().values()) == [1]
