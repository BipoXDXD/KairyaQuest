"""Montagem consistente do snapshot de baralho para uso offline."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.flashcards.domain import instante_em_utc
from kairyaquest.modules.flashcards.errors import FlashcardNaoEncontradoError
from kairyaquest.modules.flashcards.models import Flashcard, FlashcardDeck
from kairyaquest.modules.flashcards.schemas import CardRead, DeckRead, DeckSnapshot
from kairyaquest.modules.users.auth_domain import AuthenticatedAccount


def build_deck_snapshot(
    session: Session,
    *,
    account: AuthenticatedAccount,
    deck_id: int,
    clock: Clock,
) -> DeckSnapshot:
    """Le baralho e cartoes em uma unica consulta consistente do proprietario."""
    rows = session.execute(
        select(FlashcardDeck, Flashcard)
        .outerjoin(
            Flashcard,
            (Flashcard.deck_id == FlashcardDeck.id)
            & (Flashcard.user_id == FlashcardDeck.user_id)
            & Flashcard.archived_at.is_(None),
        )
        .where(
            FlashcardDeck.id == deck_id,
            FlashcardDeck.user_id == account.user_id,
            FlashcardDeck.archived_at.is_(None),
        )
        .order_by(Flashcard.due_at.asc(), Flashcard.id.asc())
    ).all()
    if not rows:
        raise FlashcardNaoEncontradoError(
            f"baralho {deck_id} nao encontrado para usuario {account.user_id}"
        )
    deck = rows[0][0]
    cards = [CardRead.model_validate(card) for _, card in rows if card is not None]
    return DeckSnapshot(
        account_id=account.account_id,
        generated_at=instante_em_utc(clock()),
        deck=DeckRead.model_validate(deck),
        cards=cards,
    )
