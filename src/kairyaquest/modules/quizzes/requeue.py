"""Trazer os cartoes errados para a revisao de hoje."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.flashcards.models import Flashcard, FlashcardDeck
from kairyaquest.modules.flashcards.schemas import CardRead
from kairyaquest.modules.quizzes.domain import QuizMark, QuizState
from kairyaquest.modules.quizzes.errors import (
    QuizNotCompletedError,
    QuizTextsExpiredError,
)
from kairyaquest.modules.quizzes.models import QuizItem
from kairyaquest.modules.quizzes.schemas import QuizRequeueRead
from kairyaquest.modules.quizzes.state import lock_attempt


def requeue_wrong(
    session: Session, *, user_id: int, quiz_id: int, clock: Clock
) -> QuizRequeueRead:
    """Adianta o vencimento dos errados, uma vez por simulado. Nao commita.

    Etapa, versao e historico ficam iguais: a retencao nao cai e a revisao feita
    offline continua valendo. Repetir so devolve os cartoes como estao agora.
    """
    attempt, now = lock_attempt(session, user_id=user_id, quiz_id=quiz_id, clock=clock)
    if attempt.state is not QuizState.COMPLETED:
        raise QuizNotCompletedError
    marks = {
        card_id: mark
        for card_id, mark in session.execute(
            select(QuizItem.card_id, QuizItem.mark).where(
                QuizItem.user_id == user_id, QuizItem.attempt_id == quiz_id
            )
        )
    }
    if not marks:
        raise QuizTextsExpiredError
    wrong = [card_id for card_id, mark in marks.items() if mark is QuizMark.WRONG]
    cards = session.scalars(
        select(Flashcard)
        .join(
            FlashcardDeck,
            (FlashcardDeck.user_id == Flashcard.user_id)
            & (FlashcardDeck.id == Flashcard.deck_id),
        )
        .where(
            Flashcard.user_id == user_id,
            Flashcard.id.in_(wrong),
            Flashcard.archived_at.is_(None),
            FlashcardDeck.archived_at.is_(None),
        )
        # A ordem e a trava de `flashcards/sync.py`.
        .order_by(Flashcard.id)
        .with_for_update(of=Flashcard)
        .execution_options(populate_existing=True)
    ).all()
    if attempt.requeued_at is None:
        for card in cards:
            card.due_at = min(card.due_at, now)
        attempt.requeued_at = now
        session.flush()
    return QuizRequeueRead(
        requeued=len(cards),
        skipped=len(wrong) - len(cards),
        generated_at=now,
        cards=[CardRead.model_validate(card) for card in cards],
    )
