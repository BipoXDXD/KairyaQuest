"""Baralhos privados e recibos duraveis de flashcards.

Revision ID: 0016
Revises: 0015

DDL congelado; modelos da aplicacao nao sao importados por migracoes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0016"
down_revision: str | None = "0015"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "flashcard_decks",
        sa.Column("id", sa.Integer, primary_key=True, nullable=False),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id"), nullable=False),
        sa.Column("title", sa.Text, nullable=False),
        sa.Column("mission_id", sa.Integer, nullable=True),
        sa.Column("content_version", sa.Integer, server_default="1", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.UniqueConstraint("user_id", "id", name="uq_flashcard_decks_user_id_id"),
        sa.ForeignKeyConstraint(
            ["user_id", "mission_id"],
            ["missions.user_id", "missions.id"],
            name="fk_flashcard_decks_mission_owner",
        ),
        sa.CheckConstraint(
            "char_length(title) BETWEEN 1 AND 120", name="ck_flashcard_decks_title"
        ),
        sa.CheckConstraint(
            "content_version >= 1", name="ck_flashcard_decks_content_version"
        ),
    )
    op.create_table(
        "flashcards",
        sa.Column("id", sa.Integer, primary_key=True, nullable=False),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id"), nullable=False),
        sa.Column("deck_id", sa.Integer, nullable=False),
        sa.Column("question", sa.Text, nullable=False),
        sa.Column("answer", sa.Text, nullable=False),
        sa.Column("subject", sa.Text, nullable=False),
        sa.Column("content_version", sa.Integer, server_default="1", nullable=False),
        sa.Column("review_version", sa.Integer, server_default="0", nullable=False),
        sa.Column("step", sa.Integer, server_default="0", nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("last_reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("user_id", "id", name="uq_flashcards_user_id_id"),
        sa.ForeignKeyConstraint(
            ["user_id", "deck_id"],
            ["flashcard_decks.user_id", "flashcard_decks.id"],
            name="fk_flashcards_deck_owner",
        ),
        sa.CheckConstraint(
            "char_length(question) BETWEEN 1 AND 500", name="ck_flashcards_question"
        ),
        sa.CheckConstraint(
            "char_length(answer) BETWEEN 1 AND 4000", name="ck_flashcards_answer"
        ),
        sa.CheckConstraint(
            "char_length(subject) BETWEEN 1 AND 120", name="ck_flashcards_subject"
        ),
        sa.CheckConstraint(
            "content_version >= 1", name="ck_flashcards_content_version"
        ),
        sa.CheckConstraint("review_version >= 0", name="ck_flashcards_review_version"),
        sa.CheckConstraint("step BETWEEN 0 AND 5", name="ck_flashcards_step"),
        sa.CheckConstraint(
            "last_reviewed_at IS NULL OR last_reviewed_at >= created_at",
            name="ck_flashcards_last_reviewed_at",
        ),
    )
    op.create_table(
        "flashcard_reviews",
        sa.Column("id", sa.Integer, primary_key=True, nullable=False),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id"), nullable=False),
        sa.Column("operation_id", sa.Uuid, nullable=False),
        sa.Column("card_id", sa.Integer, nullable=False),
        sa.Column("fingerprint", sa.Text, nullable=False),
        sa.Column("expected_content_version", sa.Integer, nullable=False),
        sa.Column("expected_review_version", sa.Integer, nullable=False),
        sa.Column("result", sa.Text, nullable=False),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("effective_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.Text, nullable=False),
        sa.Column("reason", sa.Text, nullable=True),
        sa.UniqueConstraint(
            "user_id", "operation_id", name="uq_flashcard_reviews_owner_operation"
        ),
        sa.ForeignKeyConstraint(
            ["user_id", "card_id"],
            ["flashcards.user_id", "flashcards.id"],
            name="fk_flashcard_reviews_card_owner",
        ),
        sa.CheckConstraint(
            "fingerprint ~ '^[0-9a-f]{64}$'", name="ck_flashcard_reviews_fingerprint"
        ),
        sa.CheckConstraint(
            "expected_content_version >= 1", name="ck_flashcard_reviews_content_version"
        ),
        sa.CheckConstraint(
            "expected_review_version >= 0", name="ck_flashcard_reviews_review_version"
        ),
        sa.CheckConstraint(
            "result IN ('again', 'remembered')", name="ck_flashcard_reviews_result"
        ),
        sa.CheckConstraint(
            "status IN ('applied', 'conflict')", name="ck_flashcard_reviews_status"
        ),
        sa.CheckConstraint(
            "reason IN ('content_changed', 'review_changed')",
            name="ck_flashcard_reviews_reason",
        ),
        sa.CheckConstraint(
            (
                "(status = 'applied' AND reason IS NULL AND effective_at IS "
                "NOT NULL) OR (status = 'conflict' AND reason IS NOT NULL "
                "AND effective_at IS NULL)"
            ),
            name="ck_flashcard_reviews_receipt",
        ),
        sa.CheckConstraint(
            "effective_at IS NULL OR effective_at <= received_at",
            name="ck_flashcard_reviews_effective_at",
        ),
    )
    op.create_table(
        "flashcard_operations",
        sa.Column("id", sa.Integer, primary_key=True, nullable=False),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id"), nullable=False),
        sa.Column("operation_id", sa.Uuid, nullable=False),
        sa.Column("kind", sa.Text, nullable=False),
        sa.Column("fingerprint", sa.Text, nullable=False),
        sa.Column("result_ids", postgresql.JSONB, nullable=False),
        sa.UniqueConstraint(
            "user_id", "operation_id", name="uq_flashcard_operations_owner_operation"
        ),
        sa.CheckConstraint(
            "kind IN ('create_deck', 'create_cards')",
            name="ck_flashcard_operations_kind",
        ),
        sa.CheckConstraint(
            "fingerprint ~ '^[0-9a-f]{64}$'", name="ck_flashcard_operations_fingerprint"
        ),
        sa.CheckConstraint(
            (
                "jsonb_typeof(result_ids) = 'array' AND "
                "jsonb_array_length(result_ids) BETWEEN 1 AND 100"
            ),
            name="ck_flashcard_operations_result_ids",
        ),
    )
    op.create_table(
        "flashcard_suggestions",
        sa.Column("id", sa.Integer, primary_key=True, nullable=False),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id"), nullable=False),
        sa.Column("operation_id", sa.Uuid, nullable=False),
        sa.Column("fingerprint", sa.Text, nullable=False),
        sa.Column("candidates", postgresql.JSONB(none_as_null=True), nullable=True),
        sa.Column("state", sa.Text, nullable=False),
        sa.Column("reservation_id", sa.Uuid, nullable=True),
        sa.UniqueConstraint(
            "user_id", "operation_id", name="uq_flashcard_suggestions_owner_operation"
        ),
        sa.ForeignKeyConstraint(
            ["user_id", "reservation_id"],
            ["ai_reservations.user_id", "ai_reservations.id"],
            name="fk_flashcard_suggestions_reservation_owner",
        ),
        sa.CheckConstraint(
            "fingerprint ~ '^[0-9a-f]{64}$'",
            name="ck_flashcard_suggestions_fingerprint",
        ),
        sa.CheckConstraint(
            "state IN ('reserved', 'generating', 'ready', 'failed', 'unknown')",
            name="ck_flashcard_suggestions_state",
        ),
        sa.CheckConstraint(
            "(state = 'ready') = (candidates IS NOT NULL)",
            name="ck_flashcard_suggestions_ready",
        ),
        sa.CheckConstraint(
            (
                "candidates IS NULL OR (jsonb_typeof(candidates) = 'array' "
                "AND jsonb_array_length(candidates) BETWEEN 1 AND 10)"
            ),
            name="ck_flashcard_suggestions_candidates",
        ),
    )
    op.create_index(
        "ix_flashcard_decks_user_id_id", "flashcard_decks", ["user_id", "id"]
    )
    op.create_index(
        "ix_flashcards_owner_deck_due",
        "flashcards",
        ["user_id", "deck_id", "due_at", "id"],
    )
    op.create_index(
        "ix_flashcard_reviews_owner_card", "flashcard_reviews", ["user_id", "card_id"]
    )


def downgrade() -> None:
    conexao = op.get_bind()
    if conexao.execute(
        sa.text("SELECT EXISTS (SELECT 1 FROM flashcard_decks)")
    ).scalar_one():
        raise RuntimeError(
            "voltar para 0015 perderia dados de flashcard_decks; "
            "remova-os explicitamente antes"
        )
    if conexao.execute(
        sa.text("SELECT EXISTS (SELECT 1 FROM flashcards)")
    ).scalar_one():
        raise RuntimeError(
            "voltar para 0015 perderia dados de flashcards; remova-os "
            "explicitamente antes"
        )
    if conexao.execute(
        sa.text("SELECT EXISTS (SELECT 1 FROM flashcard_reviews)")
    ).scalar_one():
        raise RuntimeError(
            "voltar para 0015 perderia dados de flashcard_reviews; "
            "remova-os explicitamente antes"
        )
    if conexao.execute(
        sa.text("SELECT EXISTS (SELECT 1 FROM flashcard_operations)")
    ).scalar_one():
        raise RuntimeError(
            "voltar para 0015 perderia dados de flashcard_operations; "
            "remova-os explicitamente antes"
        )
    if conexao.execute(
        sa.text("SELECT EXISTS (SELECT 1 FROM flashcard_suggestions)")
    ).scalar_one():
        raise RuntimeError(
            "voltar para 0015 perderia dados de flashcard_suggestions; "
            "remova-os explicitamente antes"
        )
    op.drop_table("flashcard_suggestions")
    op.drop_table("flashcard_operations")
    op.drop_table("flashcard_reviews")
    op.drop_table("flashcards")
    op.drop_table("flashcard_decks")
