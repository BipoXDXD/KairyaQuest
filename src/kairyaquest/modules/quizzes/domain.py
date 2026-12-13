"""Estados, marcas e prazos do simulado."""

from datetime import datetime, timedelta
from enum import StrEnum


class QuizState(StrEnum):
    ANSWERING = "answering"
    GRADING = "grading"
    COMPLETED = "completed"
    ABANDONED = "abandoned"


class QuizMark(StrEnum):
    """A marca que o proprio aluno da a cada resposta."""

    CORRECT = "correct"
    PARTIAL = "partial"
    WRONG = "wrong"


MIN_CARDS = 5
MAX_QUESTIONS = 30
SECONDS_PER_QUESTION = 60
RESPONSE_MAX = 2_000
# O ultimo salvamento sai do navegador no fim do tempo e ainda precisa chegar.
ANSWER_GRACE = timedelta(seconds=10)
STALE_AFTER = timedelta(days=7)
TEXT_RETENTION = timedelta(days=30)


def effective_state(
    state: QuizState, deadline_at: datetime | None, now: datetime
) -> QuizState:
    """O estado de agora: o tempo entrega o simulado sem ninguem gravar nada."""
    if (
        state is QuizState.ANSWERING
        and deadline_at is not None
        and now >= deadline_at + ANSWER_GRACE
    ):
        return QuizState.GRADING
    return state
