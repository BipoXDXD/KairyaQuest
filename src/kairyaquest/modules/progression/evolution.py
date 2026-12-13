"""O historico recente do aluno, como a Kairya o recebe no contexto.

Os numeros saem das mesmas funcoes do painel do Diario (`weekly.py`): os dois
nunca discordam. Aqui so entram numeros, titulos, vereditos e o texto da
avaliacao; a evidencia entregue, os cartoes e a conta nao sao nem consultados.
"""

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import cast

from sqlalchemy import select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.missions.cycle_domain import dia_de
from kairyaquest.modules.missions.domain import (
    MissionState,
    MissionType,
    Veredito,
    prazo_em_utc,
)
from kairyaquest.modules.missions.models import Mission, MissionEvaluation
from kairyaquest.modules.progression.journal import trecho
from kairyaquest.modules.progression.summary import contar_cartoes_a_revisar
from kairyaquest.modules.progression.weekly import (
    TITULO_MAX,
    Janela,
    NumerosDaSemana,
    Semana,
    janelas_da_semana,
    ler_numeros,
    ler_retencao,
)
from kairyaquest.modules.quizzes.domain import QuizState
from kairyaquest.modules.quizzes.models import QuizAttempt

_TRINTA_DIAS = timedelta(days=30)
_MAX_MISSOES = 6
_MAX_FEEDBACKS = 2
_MAX_SIMULADOS = 3
_TEXTO_MAX = 350
_SEM_ATIVIDADE = NumerosDaSemana(0, 0, 0, None, 0)


@dataclass(frozen=True)
class MissaoRecente:
    title: str
    type: MissionType
    completed_on: date
    verdict: Veredito | None


@dataclass(frozen=True)
class FeedbackRecente:
    title: str
    verdict: Veredito
    text: str


@dataclass(frozen=True)
class SimuladoRecente:
    subject: str
    completed_on: date
    correct: int
    partial: int
    wrong: int


@dataclass(frozen=True)
class Evolucao:
    """As listas vao do mais novo para o mais antigo."""

    current: NumerosDaSemana
    previous_same_span: NumerosDaSemana
    previous: NumerosDaSemana
    due_now: int
    retention_30d_percent: int | None
    missions: tuple[MissaoRecente, ...]
    feedback: tuple[FeedbackRecente, ...]
    quizzes: tuple[SimuladoRecente, ...] = ()


def ler_evolucao(session: Session, user_id: int, *, clock: Clock) -> Evolucao | None:
    """A evolucao do aluno neste instante, ou `None` sem historico nenhum."""
    agora = prazo_em_utc(clock())
    atual, mesmo_trecho = janelas_da_semana(Semana.CURRENT, agora)
    passada, _ = janelas_da_semana(Semana.PREVIOUS, agora)
    trinta_dias = Janela(agora - _TRINTA_DIAS, agora)
    evolucao = Evolucao(
        current=ler_numeros(session, user_id, atual),
        previous_same_span=ler_numeros(session, user_id, mesmo_trecho),
        previous=ler_numeros(session, user_id, passada),
        due_now=contar_cartoes_a_revisar(session, user_id, agora),
        retention_30d_percent=ler_retencao(session, user_id, trinta_dias),
        missions=_ler_missoes(session, user_id, trinta_dias),
        feedback=_ler_feedback(session, user_id, agora),
        quizzes=_ler_simulados(session, user_id, trinta_dias),
    )
    vazia = Evolucao(
        current=_SEM_ATIVIDADE,
        previous_same_span=_SEM_ATIVIDADE,
        previous=_SEM_ATIVIDADE,
        due_now=0,
        retention_30d_percent=None,
        missions=(),
        feedback=(),
        quizzes=(),
    )
    return None if evolucao == vazia else evolucao


def _ler_missoes(
    session: Session, user_id: int, janela: Janela
) -> tuple[MissaoRecente, ...]:
    linhas = session.execute(
        select(
            Mission.instructions,
            Mission.mission_type,
            Mission.completed_at,
            MissionEvaluation.verdict,
        )
        .outerjoin(MissionEvaluation, MissionEvaluation.mission_id == Mission.id)
        .where(
            Mission.user_id == user_id,
            Mission.state == MissionState.CONCLUIDA,
            Mission.completed_at >= janela.inicio,
            Mission.completed_at < janela.fim,
        )
        .order_by(Mission.completed_at.desc(), Mission.id.desc())
        .limit(_MAX_MISSOES)
    ).all()
    return tuple(
        MissaoRecente(
            title=trecho(linha.instructions, TITULO_MAX),
            type=linha.mission_type,
            completed_on=dia_de(linha.completed_at),
            verdict=linha.verdict,
        )
        for linha in linhas
    )


def _ler_feedback(
    session: Session, user_id: int, agora: datetime
) -> tuple[FeedbackRecente, ...]:
    linhas = session.execute(
        select(
            Mission.instructions,
            MissionEvaluation.verdict,
            MissionEvaluation.feedback,
        )
        .join(Mission, Mission.id == MissionEvaluation.mission_id)
        .where(
            Mission.user_id == user_id,
            MissionEvaluation.verdict.is_not(None),
            MissionEvaluation.finished_at <= agora,
        )
        .order_by(MissionEvaluation.finished_at.desc(), MissionEvaluation.id.desc())
        .limit(_MAX_FEEDBACKS)
    ).all()
    return tuple(
        FeedbackRecente(
            title=trecho(linha.instructions, TITULO_MAX),
            verdict=linha.verdict,
            # O banco exige texto onde ha veredito.
            text=trecho(linha.feedback, _TEXTO_MAX),
        )
        for linha in linhas
    )


def _ler_simulados(
    session: Session, user_id: int, janela: Janela
) -> tuple[SimuladoRecente, ...]:
    linhas = session.execute(
        select(
            QuizAttempt.subject_title,
            QuizAttempt.completed_at,
            QuizAttempt.correct_count,
            QuizAttempt.partial_count,
            QuizAttempt.wrong_count,
        )
        .where(
            QuizAttempt.user_id == user_id,
            QuizAttempt.state == QuizState.COMPLETED,
            QuizAttempt.completed_at >= janela.inicio,
            QuizAttempt.completed_at <= janela.fim,
        )
        .order_by(QuizAttempt.completed_at.desc(), QuizAttempt.id.desc())
        .limit(_MAX_SIMULADOS)
    ).all()
    return tuple(
        SimuladoRecente(
            subject=trecho(linha.subject_title, TITULO_MAX),
            # O CHECK `ck_quiz_attempts_state_data` garante estes quatro campos.
            completed_on=dia_de(cast(datetime, linha.completed_at)),
            correct=cast(int, linha.correct_count),
            partial=cast(int, linha.partial_count),
            wrong=cast(int, linha.wrong_count),
        )
        for linha in linhas
    )
