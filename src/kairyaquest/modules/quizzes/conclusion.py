"""Conclusao do simulado, isolada de `progression` para manter a fronteira.

Trava o simulado com `lock_attempt` e fecha as contagens em `flush`, sem
commitar: a transacao termina em `progression/quiz_router.py`.
"""

from collections import Counter
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.quizzes.domain import QuizMark, QuizState
from kairyaquest.modules.quizzes.errors import (
    QuizMarksIncompleteError,
    QuizNotGradingError,
)
from kairyaquest.modules.quizzes.models import QuizAttempt, QuizItem
from kairyaquest.modules.quizzes.schemas import QuizCompletedRead, QuizGradedItemRead
from kairyaquest.modules.quizzes.state import lock_attempt


def conclude_attempt(
    session: Session, *, user_id: int, quiz_id: int, clock: Clock
) -> tuple[QuizAttempt, bool]:
    """Conclui o simulado na primeira vez e devolve `(simulado, True)`.

    O reenvio (inclusive em concorrencia) espera a trava e devolve `(simulado,
    False)` sem mexer nos numeros ja gravados.
    """
    attempt, now = lock_attempt(session, user_id=user_id, quiz_id=quiz_id, clock=clock)
    if attempt.state is QuizState.COMPLETED:
        return attempt, False
    if attempt.state is not QuizState.GRADING:
        raise QuizNotGradingError
    items = session.scalars(
        select(QuizItem)
        .where(QuizItem.user_id == user_id, QuizItem.attempt_id == quiz_id)
        .order_by(QuizItem.position)
        .execution_options(populate_existing=True)
    ).all()
    missing = [item.position for item in items if item.mark is None]
    if missing:
        raise QuizMarksIncompleteError(missing=missing)
    counts = Counter(item.mark for item in items)
    attempt.state = QuizState.COMPLETED
    attempt.completed_at = now
    attempt.correct_count = counts[QuizMark.CORRECT]
    attempt.partial_count = counts[QuizMark.PARTIAL]
    attempt.wrong_count = counts[QuizMark.WRONG]
    session.flush()
    return attempt, True


def read_completed(
    session: Session, attempt: QuizAttempt, now: datetime
) -> QuizCompletedRead:
    """Leitura do simulado concluido; `items` sai vazio depois dos 30 dias."""
    items = session.scalars(
        select(QuizItem)
        .where(
            QuizItem.user_id == attempt.user_id,
            QuizItem.attempt_id == attempt.id,
        )
        .order_by(QuizItem.position)
        .execution_options(populate_existing=True)
    ).all()
    return QuizCompletedRead.model_validate(
        {
            "id": attempt.id,
            "subject_id": attempt.subject_id,
            "subject_title": attempt.subject_title,
            "question_count": attempt.question_count,
            "started_at": attempt.started_at,
            "deadline_at": attempt.deadline_at,
            "server_now": now,
            "items": [
                QuizGradedItemRead(
                    position=item.position,
                    question=item.question,
                    response=item.response,
                    answer=item.answer,
                    mark=item.mark,
                )
                for item in items
            ],
            "completed_at": attempt.completed_at,
            "requeued_at": attempt.requeued_at,
            "counts": {
                "correct": attempt.correct_count,
                "partial": attempt.partial_count,
                "wrong": attempt.wrong_count,
            },
        }
    )
