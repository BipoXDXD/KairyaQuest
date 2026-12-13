"""Credito de XP do primeiro simulado concluido no dia civil de Sao Paulo."""

from datetime import datetime
from typing import cast

from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.missions.cycle_domain import dia_de
from kairyaquest.modules.progression.domain import (
    FONTE_SIMULADO,
    XP_DO_SIMULADO,
    nivel_do_saldo,
)
from kairyaquest.modules.progression.models import XpEntry
from kairyaquest.modules.progression.service import (
    Recompensa,
    _saldo_antes,
    _travar_usuario,
)
from kairyaquest.modules.quizzes.conclusion import conclude_attempt
from kairyaquest.modules.quizzes.models import QuizAttempt


def complete_quiz(
    session: Session, *, user_id: int, quiz_id: int, clock: Clock
) -> tuple[QuizAttempt, Recompensa | None]:
    """Conclui o simulado e credita os 20 XP se for o primeiro do dia em SP."""
    attempt, concluido_agora = conclude_attempt(
        session, user_id=user_id, quiz_id=quiz_id, clock=clock
    )
    if concluido_agora:
        creditar_simulado(session, attempt)
    return attempt, recompensa_do_simulado(session, attempt)


def creditar_simulado(session: Session, attempt: QuizAttempt) -> None:
    """Tenta lancar o XP do dia de conclusao; o indice unico decide sem erro."""
    _travar_usuario(session, attempt.user_id)
    # O CHECK `ck_quiz_attempts_state_data` garante `completed_at` no concluido.
    concluido_em = cast(datetime, attempt.completed_at)
    session.execute(
        pg_insert(XpEntry)
        .values(
            user_id=attempt.user_id,
            quiz_attempt_id=attempt.id,
            credited_on=dia_de(concluido_em),
            amount=XP_DO_SIMULADO,
            source=FONTE_SIMULADO,
            credited_at=concluido_em,
        )
        .on_conflict_do_nothing(
            index_elements=[XpEntry.user_id, XpEntry.credited_on],
            index_where=text(f"source = '{FONTE_SIMULADO}'"),
        )
    )
    session.flush()


def recompensa_do_simulado(session: Session, attempt: QuizAttempt) -> Recompensa | None:
    """Recompensa reconstruida do livro-razao, ou `None` sem XP para este simulado."""
    entrada = session.scalars(
        select(XpEntry).where(
            XpEntry.user_id == attempt.user_id,
            XpEntry.quiz_attempt_id == attempt.id,
            XpEntry.source == FONTE_SIMULADO,
        )
    ).one_or_none()
    if entrada is None:
        return None
    antes = _saldo_antes(session, entrada)
    total = antes + entrada.amount
    return Recompensa(
        xp_awarded=entrada.amount,
        xp_total=total,
        level_before=nivel_do_saldo(antes),
        level_after=nivel_do_saldo(total),
        achievements_unlocked=(),
    )
