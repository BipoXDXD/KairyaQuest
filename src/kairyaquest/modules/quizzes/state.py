"""A porta de toda alteracao de um simulado."""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.quizzes.domain import QuizState, effective_state
from kairyaquest.modules.quizzes.errors import QuizNotFoundError
from kairyaquest.modules.quizzes.models import QuizAttempt


def lock_attempt(
    session: Session, *, user_id: int, quiz_id: int, clock: Clock
) -> tuple[QuizAttempt, datetime]:
    """Trava o simulado e devolve tambem a hora lida depois da trava. Nao commita.

    Com o tempo esgotado, grava a entrega no instante do prazo. E a primeira trava
    da transacao: depois dela vem os cartoes, por `id`, e por fim `users`.
    """
    attempt = session.scalars(
        select(QuizAttempt)
        .where(
            QuizAttempt.user_id == user_id,
            QuizAttempt.id == quiz_id,
            QuizAttempt.state != QuizState.ABANDONED,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    ).one_or_none()
    if attempt is None:
        raise QuizNotFoundError
    now = clock()
    state = effective_state(attempt.state, attempt.deadline_at, now)
    if state is not attempt.state:
        attempt.state = state
        attempt.answers_closed_at = attempt.deadline_at
        session.flush()
    return attempt, now
