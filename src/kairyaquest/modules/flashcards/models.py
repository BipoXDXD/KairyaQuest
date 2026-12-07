"""Conteudo privado e recibos duraveis; nenhuma tabela concede XP."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

# Os alvos reais das FKs precisam estar registrados mesmo quando a feature e
# importada isoladamente; a ordem de coleta dos testes nao pode completar o elo.
import kairyaquest.modules.ai_usage.models  # noqa: F401
import kairyaquest.modules.missions.models  # noqa: F401
from kairyaquest.core.base import Base
from kairyaquest.core.texto_de_enum import TextoDeEnum
from kairyaquest.modules.flashcards.domain import ReviewResult


class FlashcardDeck(Base):
    __tablename__ = "flashcard_decks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id"))
    title: Mapped[str] = mapped_column(Text)
    mission_id: Mapped[int | None] = mapped_column(Integer)
    content_version: Mapped[int] = mapped_column(Integer, server_default="1")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    archived_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    __table_args__ = (
        UniqueConstraint("user_id", "id", name="uq_flashcard_decks_user_id_id"),
        ForeignKeyConstraint(
            ["user_id", "mission_id"],
            ["missions.user_id", "missions.id"],
            name="fk_flashcard_decks_mission_owner",
        ),
        CheckConstraint(
            "char_length(title) BETWEEN 1 AND 120", name="ck_flashcard_decks_title"
        ),
        CheckConstraint(
            "content_version >= 1", name="ck_flashcard_decks_content_version"
        ),
        Index("ix_flashcard_decks_user_id_id", "user_id", "id"),
        Index(
            "ix_flashcard_decks_user_active_id",
            "user_id",
            "id",
            postgresql_where=text("archived_at IS NULL"),
        ),
    )


class Flashcard(Base):
    __tablename__ = "flashcards"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id"))
    deck_id: Mapped[int] = mapped_column(Integer)
    question: Mapped[str] = mapped_column(Text)
    answer: Mapped[str] = mapped_column(Text)
    subject: Mapped[str] = mapped_column(Text)
    content_version: Mapped[int] = mapped_column(Integer, server_default="1")
    review_version: Mapped[int] = mapped_column(Integer, server_default="0")
    step: Mapped[int] = mapped_column(Integer, server_default="0")
    due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    last_reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    archived_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    __table_args__ = (
        UniqueConstraint("user_id", "id", name="uq_flashcards_user_id_id"),
        ForeignKeyConstraint(
            ["user_id", "deck_id"],
            ["flashcard_decks.user_id", "flashcard_decks.id"],
            name="fk_flashcards_deck_owner",
        ),
        CheckConstraint(
            "char_length(question) BETWEEN 1 AND 500", name="ck_flashcards_question"
        ),
        CheckConstraint(
            "char_length(answer) BETWEEN 1 AND 4000", name="ck_flashcards_answer"
        ),
        CheckConstraint(
            "char_length(subject) BETWEEN 1 AND 120", name="ck_flashcards_subject"
        ),
        CheckConstraint("content_version >= 1", name="ck_flashcards_content_version"),
        CheckConstraint("review_version >= 0", name="ck_flashcards_review_version"),
        CheckConstraint("step BETWEEN 0 AND 5", name="ck_flashcards_step"),
        CheckConstraint(
            "last_reviewed_at IS NULL OR last_reviewed_at >= created_at",
            name="ck_flashcards_last_reviewed_at",
        ),
        Index("ix_flashcards_owner_deck_due", "user_id", "deck_id", "due_at", "id"),
        Index(
            "ix_flashcards_user_active_due_at",
            "user_id",
            "due_at",
            postgresql_where=text("archived_at IS NULL"),
        ),
    )


class FlashcardReview(Base):
    """Uma pratica e seu recibo; revisao/edicao inserem, nunca reescrevem."""

    __tablename__ = "flashcard_reviews"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id"))
    operation_id: Mapped[UUID] = mapped_column(Uuid)
    card_id: Mapped[int] = mapped_column(Integer)
    fingerprint: Mapped[str] = mapped_column(Text)
    expected_content_version: Mapped[int] = mapped_column(Integer)
    expected_review_version: Mapped[int] = mapped_column(Integer)
    result: Mapped[ReviewResult] = mapped_column(TextoDeEnum(ReviewResult))
    reviewed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    effective_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(Text)
    reason: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        UniqueConstraint(
            "user_id", "operation_id", name="uq_flashcard_reviews_owner_operation"
        ),
        ForeignKeyConstraint(
            ["user_id", "card_id"],
            ["flashcards.user_id", "flashcards.id"],
            name="fk_flashcard_reviews_card_owner",
        ),
        CheckConstraint(
            "fingerprint ~ '^[0-9a-f]{64}$'", name="ck_flashcard_reviews_fingerprint"
        ),
        CheckConstraint(
            "expected_content_version >= 1", name="ck_flashcard_reviews_content_version"
        ),
        CheckConstraint(
            "expected_review_version >= 0", name="ck_flashcard_reviews_review_version"
        ),
        CheckConstraint(
            "result IN ('again', 'remembered')", name="ck_flashcard_reviews_result"
        ),
        CheckConstraint(
            "status IN ('applied', 'conflict')", name="ck_flashcard_reviews_status"
        ),
        CheckConstraint(
            "reason IN ('content_changed', 'review_changed')",
            name="ck_flashcard_reviews_reason",
        ),
        CheckConstraint(
            (
                "(status = 'applied' AND reason IS NULL AND effective_at IS "
                "NOT NULL) OR (status = 'conflict' AND reason IS NOT NULL "
                "AND effective_at IS NULL)"
            ),
            name="ck_flashcard_reviews_receipt",
        ),
        CheckConstraint(
            "effective_at IS NULL OR effective_at <= received_at",
            name="ck_flashcard_reviews_effective_at",
        ),
        Index("ix_flashcard_reviews_owner_card", "user_id", "card_id"),
        Index(
            "ix_flashcard_reviews_user_applied_effective_at",
            "user_id",
            "effective_at",
            postgresql_where=text("status = 'applied' AND effective_at IS NOT NULL"),
        ),
    )


class FlashcardOperation(Base):
    """Recibo sem validade de 24h; result_ids guarda baralho ou lote criado."""

    __tablename__ = "flashcard_operations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id"))
    operation_id: Mapped[UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(Text)
    fingerprint: Mapped[str] = mapped_column(Text)
    result_ids: Mapped[list[int]] = mapped_column(JSONB)

    __table_args__ = (
        UniqueConstraint(
            "user_id", "operation_id", name="uq_flashcard_operations_owner_operation"
        ),
        CheckConstraint(
            "kind IN ('create_deck', 'create_cards', 'import_deck')",
            name="ck_flashcard_operations_kind",
        ),
        CheckConstraint(
            "fingerprint ~ '^[0-9a-f]{64}$'", name="ck_flashcard_operations_fingerprint"
        ),
        CheckConstraint(
            (
                "jsonb_typeof(result_ids) = 'array' AND "
                "jsonb_array_length(result_ids) BETWEEN 1 AND 100"
            ),
            name="ck_flashcard_operations_result_ids",
        ),
    )


class FlashcardSuggestion(Base):
    """Resultado da geracao fica na feature; reserva de IA guarda so uso."""

    __tablename__ = "flashcard_suggestions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id"))
    operation_id: Mapped[UUID] = mapped_column(Uuid)
    fingerprint: Mapped[str] = mapped_column(Text)
    candidates: Mapped[list[dict[str, str]] | None] = mapped_column(
        JSONB(none_as_null=True)
    )
    state: Mapped[str] = mapped_column(Text)
    reservation_id: Mapped[UUID | None] = mapped_column(Uuid)

    __table_args__ = (
        UniqueConstraint(
            "user_id", "operation_id", name="uq_flashcard_suggestions_owner_operation"
        ),
        ForeignKeyConstraint(
            ["user_id", "reservation_id"],
            ["ai_reservations.user_id", "ai_reservations.id"],
            name="fk_flashcard_suggestions_reservation_owner",
        ),
        CheckConstraint(
            "fingerprint ~ '^[0-9a-f]{64}$'",
            name="ck_flashcard_suggestions_fingerprint",
        ),
        CheckConstraint(
            "state IN ('reserved', 'generating', 'ready', 'failed', 'unknown')",
            name="ck_flashcard_suggestions_state",
        ),
        CheckConstraint(
            "(state = 'ready') = (candidates IS NOT NULL)",
            name="ck_flashcard_suggestions_ready",
        ),
        CheckConstraint(
            (
                "candidates IS NULL OR (jsonb_typeof(candidates) = 'array' "
                "AND jsonb_array_length(candidates) BETWEEN 1 AND 10)"
            ),
            name="ck_flashcard_suggestions_candidates",
        ),
    )
