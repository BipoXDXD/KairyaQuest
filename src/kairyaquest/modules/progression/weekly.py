"""A semana do aluno, comparada com a anterior, e o que pede atencao agora.

O mesmo calculo serve ao painel do Diario e ao contexto da Kairya: os minutos e
o percentual saem daqui ja arredondados, para os dois nunca discordarem.

Importacao estritamente unidirecional (`progression -> missions`,
`progression -> flashcards.models`, `progression -> flashcards.domain`) para
preservar a fronteira entre modulos sem criar ciclo novo.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from enum import StrEnum
from typing import cast

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.flashcards.domain import ReviewResult
from kairyaquest.modules.flashcards.models import FlashcardReview
from kairyaquest.modules.missions.cycle_domain import (
    DIAS_DA_SEMANA,
    FUSO_DO_CICLO,
    dia_de,
    dias_da_semana,
    inicio_do_dia,
    segunda_da_semana,
)
from kairyaquest.modules.missions.domain import (
    FocusSegmentLike,
    MissionState,
    MissionType,
    Veredito,
    prazo_em_utc,
)
from kairyaquest.modules.missions.models import (
    Mission,
    MissionEvaluation,
    MissionFocusSession,
)
from kairyaquest.modules.progression.analytics import repartir_foco_por_dia
from kairyaquest.modules.progression.journal import trecho
from kairyaquest.modules.progression.summary import (
    calcular_retencao,
    contar_cartoes_a_revisar,
    segundos_focados_na_janela,
)
from kairyaquest.modules.quizzes.domain import QuizState
from kairyaquest.modules.quizzes.models import QuizAttempt

FUSO_DA_SEMANA = FUSO_DO_CICLO.key
_UMA_SEMANA = timedelta(days=DIAS_DA_SEMANA)
_VALIDADE_DA_AVALIACAO = timedelta(days=30)
TITULO_MAX = 80
_SEGUNDA_FEIRA = 0


class Semana(StrEnum):
    """Qual semana o painel mostra."""

    CURRENT = "current"
    PREVIOUS = "previous"


@dataclass(frozen=True)
class Janela:
    """Um trecho do tempo, com o inicio dentro e o fim fora."""

    inicio: datetime
    fim: datetime


@dataclass(frozen=True)
class Periodo:
    """Os dias civis de um trecho, com as duas pontas incluidas."""

    inicio: date
    fim: date


@dataclass(frozen=True)
class NumerosDaSemana:
    """Os totais de uma janela. Sem revisao nao ha retencao: nunca vira zero."""

    focus_minutes: int
    missions_completed: int
    flashcards_reviewed: int
    retention_percent: int | None
    quizzes_completed: int = 0


@dataclass(frozen=True)
class ResultadoDosSimulados:
    """As marcas somadas dos simulados concluidos na semana."""

    correct: int
    partial: int
    wrong: int


@dataclass(frozen=True)
class AvaliacaoAReforcar:
    """A avaliacao mais recente que nao atendeu por inteiro."""

    mission_id: int
    titulo: str
    veredito: Veredito


@dataclass(frozen=True)
class Atencao:
    """O que esta aberto agora, qualquer que seja a semana mostrada."""

    atrasadas: int
    cartoes_a_revisar: int
    avaliacao: AvaliacaoAReforcar | None


@dataclass(frozen=True)
class SemanaLida:
    semana: Semana
    periodo: Periodo
    periodo_comparado: Periodo
    totais: NumerosDaSemana
    comparacao: NumerosDaSemana
    # De segunda a domingo; um dia que ainda nao chegou tem zero.
    foco_por_dia: tuple[tuple[date, int], ...]
    atencao: Atencao
    # `None` sem simulado concluido na semana.
    quiz_results: ResultadoDosSimulados | None = None


def semana_inicial(hoje: date) -> Semana:
    """Na segunda-feira a semana atual mal comecou: mostra a que acabou."""
    return Semana.PREVIOUS if hoje.weekday() == _SEGUNDA_FEIRA else Semana.CURRENT


def janelas_da_semana(semana: Semana, agora: datetime) -> tuple[Janela, Janela]:
    """A janela pedida e a comparada, sete dias antes.

    `current` vai da segunda-feira ate agora e se compara com o mesmo trecho,
    para o meio da semana nao parecer queda. `previous` sao duas semanas
    inteiras. A conta e feita na hora civil de Sao Paulo, e nao em horas
    corridas: um dia de 23 ou 25 horas nao desloca a comparacao.
    """
    segunda = inicio_do_dia(segunda_da_semana(dia_de(agora)))
    pedida = (
        Janela(segunda, agora.astimezone(FUSO_DO_CICLO))
        if semana is Semana.CURRENT
        else Janela(segunda - _UMA_SEMANA, segunda)
    )
    return pedida, Janela(pedida.inicio - _UMA_SEMANA, pedida.fim - _UMA_SEMANA)


def em_percentual(taxa: float | None) -> int | None:
    """A taxa em pontos inteiros. Metade sobe, como o `Math.round` dos outros
    paineis: a mesma retencao nao pode aparecer com dois numeros."""
    return None if taxa is None else math.floor(taxa * 100 + 0.5)


def ler_numeros(session: Session, user_id: int, janela: Janela) -> NumerosDaSemana:
    """Os totais do aluno na janela."""
    return _numeros(session, user_id, janela, _ler_foco(session, user_id, janela))


def ler_retencao(session: Session, user_id: int, janela: Janela) -> int | None:
    """So a retencao da janela, em pontos inteiros; `None` sem revisao."""
    revisoes, acertos = _contar_revisoes(session, user_id, janela)
    return em_percentual(calcular_retencao(acertos, revisoes))


def ler_semana(
    session: Session, user_id: int, *, semana: Semana | None, clock: Clock
) -> SemanaLida:
    """A semana pedida, a comparada e o que pede atencao, no mesmo instante."""
    agora = prazo_em_utc(clock())
    hoje = dia_de(agora)
    if semana is None:
        semana = semana_inicial(hoje)
    pedida, comparada = janelas_da_semana(semana, agora)
    dias = dias_da_semana(pedida.inicio.date())
    periodo = Periodo(dias[0], hoje if semana is Semana.CURRENT else dias[-1])
    segmentos = _ler_foco(session, user_id, pedida)
    por_dia = repartir_foco_por_dia(
        segmentos, pedida.fim, primeiro_dia=dias[0], ultimo_dia=dias[-1]
    )
    totais, quiz_results = _numeros_e_simulados(session, user_id, pedida, segmentos)
    return SemanaLida(
        semana=semana,
        periodo=periodo,
        periodo_comparado=Periodo(
            periodo.inicio - _UMA_SEMANA, periodo.fim - _UMA_SEMANA
        ),
        totais=totais,
        comparacao=ler_numeros(session, user_id, comparada),
        foco_por_dia=tuple((dia, por_dia.get(dia, 0) // 60) for dia in dias),
        atencao=_ler_atencao(session, user_id, agora),
        quiz_results=quiz_results,
    )


def _ler_foco(
    session: Session, user_id: int, janela: Janela
) -> Sequence[FocusSegmentLike]:
    """As sessoes de foco que tocam a janela, abertas ou fechadas."""
    return session.execute(
        select(MissionFocusSession.started_at, MissionFocusSession.ended_at).where(
            MissionFocusSession.user_id == user_id,
            MissionFocusSession.started_at < janela.fim,
            or_(
                MissionFocusSession.ended_at.is_(None),
                MissionFocusSession.ended_at > janela.inicio,
            ),
        )
    ).all()


def _numeros_e_simulados(
    session: Session,
    user_id: int,
    janela: Janela,
    segmentos: Sequence[FocusSegmentLike],
) -> tuple[NumerosDaSemana, ResultadoDosSimulados | None]:
    missoes = session.execute(
        select(func.count(Mission.id)).where(
            Mission.user_id == user_id,
            Mission.state == MissionState.CONCLUIDA,
            Mission.completed_at >= janela.inicio,
            Mission.completed_at < janela.fim,
        )
    ).scalar_one()
    revisoes, acertos = _contar_revisoes(session, user_id, janela)
    simulados, resultados = _contar_simulados(session, user_id, janela)
    numeros = NumerosDaSemana(
        focus_minutes=segundos_focados_na_janela(segmentos, janela.inicio, janela.fim)
        // 60,
        missions_completed=missoes,
        flashcards_reviewed=revisoes,
        retention_percent=em_percentual(calcular_retencao(acertos, revisoes)),
        quizzes_completed=simulados,
    )
    return numeros, resultados


def _numeros(
    session: Session,
    user_id: int,
    janela: Janela,
    segmentos: Sequence[FocusSegmentLike],
) -> NumerosDaSemana:
    return _numeros_e_simulados(session, user_id, janela, segmentos)[0]


def _contar_simulados(
    session: Session, user_id: int, janela: Janela
) -> tuple[int, ResultadoDosSimulados | None]:
    """Quantos simulados concluidos na janela e as marcas somadas deles."""
    total, certas, parciais, erradas = session.execute(
        select(
            func.count(QuizAttempt.id),
            func.coalesce(func.sum(QuizAttempt.correct_count), 0),
            func.coalesce(func.sum(QuizAttempt.partial_count), 0),
            func.coalesce(func.sum(QuizAttempt.wrong_count), 0),
        ).where(
            QuizAttempt.user_id == user_id,
            QuizAttempt.state == QuizState.COMPLETED,
            QuizAttempt.completed_at >= janela.inicio,
            QuizAttempt.completed_at < janela.fim,
        )
    ).one()
    if total == 0:
        return 0, None
    return total, ResultadoDosSimulados(
        correct=cast(int, certas),
        partial=cast(int, parciais),
        wrong=cast(int, erradas),
    )


def _contar_revisoes(session: Session, user_id: int, janela: Janela) -> tuple[int, int]:
    """Quantas revisoes valeram na janela, e em quantas a pessoa lembrou."""
    revisoes, acertos = session.execute(
        select(
            func.count(FlashcardReview.id),
            func.count(FlashcardReview.id).filter(
                FlashcardReview.result == ReviewResult.REMEMBERED
            ),
        ).where(
            FlashcardReview.user_id == user_id,
            FlashcardReview.status == "applied",
            FlashcardReview.effective_at.is_not(None),
            FlashcardReview.effective_at >= janela.inicio,
            FlashcardReview.effective_at < janela.fim,
        )
    ).one()
    return revisoes, acertos


def _ler_atencao(session: Session, user_id: int, agora: datetime) -> Atencao:
    return Atencao(
        atrasadas=_contar_atrasadas(session, user_id, agora),
        cartoes_a_revisar=contar_cartoes_a_revisar(session, user_id, agora),
        avaliacao=_ler_avaliacao_a_reforcar(session, user_id, agora),
    )


def _contar_atrasadas(session: Session, user_id: int, agora: datetime) -> int:
    """As avulsas abertas com prazo vencido.

    A mesma regra de `classificar_avulsas_para_checkin`, para o painel e o
    lembrete nao discordarem; um teste compara as duas. Fica repetida aqui para
    nao engrossar o par mutuo `progression <-> tutoring`, que ja existe e e
    conhecido (pendencia 88), e porque a conta em SQL nao carrega as missoes.
    """
    return session.execute(
        select(func.count(Mission.id)).where(
            Mission.user_id == user_id,
            Mission.mission_type == MissionType.AVULSA,
            Mission.state != MissionState.CONCLUIDA,
            Mission.deadline < agora,
        )
    ).scalar_one()


def _ler_avaliacao_a_reforcar(
    session: Session, user_id: int, agora: datetime
) -> AvaliacaoAReforcar | None:
    linha = session.execute(
        select(Mission.id, Mission.instructions, MissionEvaluation.verdict)
        .join(Mission, Mission.id == MissionEvaluation.mission_id)
        .where(
            Mission.user_id == user_id,
            MissionEvaluation.verdict.in_((Veredito.PARCIAL, Veredito.NAO_ATENDE)),
            MissionEvaluation.finished_at >= agora - _VALIDADE_DA_AVALIACAO,
        )
        .order_by(MissionEvaluation.finished_at.desc(), MissionEvaluation.id.desc())
        .limit(1)
    ).one_or_none()
    if linha is None:
        return None
    return AvaliacaoAReforcar(
        mission_id=linha.id,
        titulo=trecho(linha.instructions, TITULO_MAX),
        veredito=linha.verdict,
    )
