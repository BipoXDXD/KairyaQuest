"""Sincronizacao atomica de revisoes com recibos imutaveis e replay consistente."""

from datetime import datetime
from typing import TypedDict
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.flashcards.domain import (
    ReviewResult,
    instante_em_utc,
    schedule_review,
)
from kairyaquest.modules.flashcards.errors import (
    FlashcardNaoEncontradoError,
    FlashcardOperacaoReutilizadaError,
)
from kairyaquest.modules.flashcards.models import (
    Flashcard,
    FlashcardDeck,
    FlashcardReview,
)
from kairyaquest.modules.flashcards.operations import operation_fingerprint
from kairyaquest.modules.flashcards.schemas import (
    CardRead,
    ReviewConflictReason,
    ReviewEvent,
    ReviewReceipt,
    ReviewStatus,
    SyncRead,
)

REVIEWS_UNIQUE_CONSTRAINT = "uq_flashcard_reviews_owner_operation"


class _ReviewInsertValues(TypedDict):
    operation_id: UUID
    card_id: int
    fingerprint: str
    expected_content_version: int
    expected_review_version: int
    result: ReviewResult
    reviewed_at: datetime
    effective_at: datetime | None
    received_at: datetime
    status: ReviewStatus
    reason: ReviewConflictReason | None


def _event_fingerprint(event: ReviewEvent) -> str:
    return operation_fingerprint(
        "review_sync",
        {
            "card_id": event.card_id,
            "expected_content_version": event.expected_content_version,
            "expected_review_version": event.expected_review_version,
            "result": event.result.value,
            "reviewed_at": instante_em_utc(event.reviewed_at).isoformat(),
        },
    )


def _apply_event(
    *,
    card: Flashcard,
    deck_archived: bool,
    event: ReviewEvent,
    fingerprint: str,
    now: datetime,
) -> tuple[ReviewReceipt, _ReviewInsertValues]:
    receipt_status: ReviewStatus
    reason: ReviewConflictReason | None
    effective_at: datetime | None

    if (
        card.archived_at is not None
        or deck_archived
        or event.expected_content_version != card.content_version
    ):
        receipt_status = "conflict"
        reason = "content_changed"
        effective_at = None
    elif event.expected_review_version != card.review_version:
        receipt_status = "conflict"
        reason = "review_changed"
        effective_at = None
    else:
        lower_bound = (
            card.created_at
            if card.last_reviewed_at is None
            else max(card.created_at, card.last_reviewed_at)
        )
        scheduled = schedule_review(
            step=card.step,
            lower_bound=lower_bound,
            result=event.result,
            declared_at=event.reviewed_at,
            received_at=now,
        )
        card.step = scheduled.step
        card.due_at = scheduled.due_at
        card.last_reviewed_at = scheduled.effective_at
        card.review_version += 1
        receipt_status = "applied"
        reason = None
        effective_at = scheduled.effective_at

    receipt = ReviewReceipt(
        operation_id=event.operation_id,
        card_id=event.card_id,
        status=receipt_status,
        reason=reason,
        effective_at=effective_at,
        received_at=now,
    )
    values: _ReviewInsertValues = {
        "operation_id": event.operation_id,
        "card_id": event.card_id,
        "fingerprint": fingerprint,
        "expected_content_version": event.expected_content_version,
        "expected_review_version": event.expected_review_version,
        "result": event.result,
        "reviewed_at": instante_em_utc(event.reviewed_at),
        "effective_at": effective_at,
        "received_at": now,
        "status": receipt_status,
        "reason": reason,
    }
    return receipt, values


def sync_reviews(
    session: Session,
    *,
    user_id: int,
    events: list[ReviewEvent],
    clock: Clock,
) -> SyncRead:
    """Valida lote e propriedade antes de escrever, trava por ID e persiste recibos."""
    if not events:
        raise ValueError("o lote precisa de ao menos um evento")
    if len({event.operation_id for event in events}) != len(events):
        raise ValueError("operation_id repetido no lote")

    card_ids = sorted({event.card_id for event in events})
    rows = session.execute(
        select(Flashcard, FlashcardDeck.archived_at)
        .join(
            FlashcardDeck,
            (FlashcardDeck.id == Flashcard.deck_id)
            & (FlashcardDeck.user_id == Flashcard.user_id),
        )
        .where(Flashcard.user_id == user_id, Flashcard.id.in_(card_ids))
        .order_by(Flashcard.id.asc())
        .with_for_update(of=Flashcard)
    ).all()
    cards_by_id = {card.id: card for card, _ in rows}
    deck_archived_by_card_id = {
        card.id: deck_archived_at is not None for card, deck_archived_at in rows
    }
    if len(cards_by_id) != len(card_ids):
        raise FlashcardNaoEncontradoError(
            f"cartao nao encontrado no lote de sync para usuario {user_id}"
        )

    now = instante_em_utc(clock())
    fingerprints = [_event_fingerprint(event) for event in events]
    existing_rows = list(
        session.scalars(
            select(FlashcardReview).where(
                FlashcardReview.user_id == user_id,
                FlashcardReview.operation_id.in_(
                    [event.operation_id for event in events]
                ),
            )
        )
    )
    existing_by_op = {row.operation_id: row for row in existing_rows}

    for event, fp in zip(events, fingerprints, strict=True):
        existing = existing_by_op.get(event.operation_id)
        if existing is not None and existing.fingerprint != fp:
            raise FlashcardOperacaoReutilizadaError(
                "operation_id ja utilizado em outro pedido"
            )

    receipts: list[ReviewReceipt] = []
    conflict_hit = False
    with session.begin_nested() as savepoint:
        for event, fp in zip(events, fingerprints, strict=True):
            existing = existing_by_op.get(event.operation_id)
            if existing is not None:
                receipts.append(ReviewReceipt.model_validate(existing))
                continue
            card = cards_by_id[event.card_id]
            receipt, values = _apply_event(
                card=card,
                deck_archived=deck_archived_by_card_id[event.card_id],
                event=event,
                fingerprint=fp,
                now=now,
            )
            inserted_id = session.execute(
                insert(FlashcardReview)
                .values(user_id=user_id, **values)
                .on_conflict_do_nothing(constraint=REVIEWS_UNIQUE_CONSTRAINT)
                .returning(FlashcardReview.id)
            ).scalar_one_or_none()
            if inserted_id is None:
                savepoint.rollback()
                conflict_hit = True
                break
            receipts.append(receipt)

    if conflict_hit:
        raise FlashcardOperacaoReutilizadaError(
            "operation_id ja utilizado em outro pedido"
        )

    session.flush()
    current_cards = list(
        session.scalars(
            select(Flashcard)
            .join(
                FlashcardDeck,
                (FlashcardDeck.id == Flashcard.deck_id)
                & (FlashcardDeck.user_id == Flashcard.user_id),
            )
            .where(
                Flashcard.user_id == user_id,
                Flashcard.id.in_(card_ids),
                Flashcard.archived_at.is_(None),
                FlashcardDeck.archived_at.is_(None),
            )
            .order_by(Flashcard.id.asc())
        )
    )
    return SyncRead(
        generated_at=now,
        results=receipts,
        cards=[CardRead.model_validate(card) for card in current_cards],
    )
