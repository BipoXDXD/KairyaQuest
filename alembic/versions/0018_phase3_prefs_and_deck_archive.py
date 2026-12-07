"""Preferencias de cobranca, arquivamento de flashcards e indices de analytics.

Revision ID: 0018
Revises: 0017

DDL congelado; modelos da aplicacao nao sao importados por migracoes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0018"
down_revision: str | None = "0017"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

_TIPOS_0016 = ("create_deck", "create_cards")
_TIPOS_0018 = ("create_deck", "create_cards", "import_deck")
_INTENSIDADES = ("gentle", "balanced", "firm")


def _lista(valores: Sequence[str]) -> str:
    return ", ".join(f"'{v}'" for v in valores)


def upgrade() -> None:
    op.create_table(
        "user_coaching_preferences",
        sa.Column(
            "user_id",
            sa.Integer,
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
        sa.Column("intensity", sa.Text, server_default="balanced", nullable=False),
        sa.Column(
            "reminders_paused",
            sa.Boolean,
            server_default=sa.text("false"),
            nullable=False,
        ),
        sa.Column("quiet_start_hour", sa.Integer, nullable=True),
        sa.Column("quiet_end_hour", sa.Integer, nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            f"intensity IN ({_lista(_INTENSIDADES)})",
            name="ck_user_coaching_preferences_intensity",
        ),
        sa.CheckConstraint(
            "quiet_start_hour IS NULL OR quiet_start_hour BETWEEN 0 AND 23",
            name="ck_user_coaching_preferences_quiet_start",
        ),
        sa.CheckConstraint(
            "quiet_end_hour IS NULL OR quiet_end_hour BETWEEN 0 AND 23",
            name="ck_user_coaching_preferences_quiet_end",
        ),
        sa.CheckConstraint(
            "(quiet_start_hour IS NULL) = (quiet_end_hour IS NULL)",
            name="ck_user_coaching_preferences_quiet_pair",
        ),
        sa.CheckConstraint(
            "quiet_start_hour IS NULL OR quiet_start_hour <> quiet_end_hour",
            name="ck_user_coaching_preferences_quiet_non_empty",
        ),
    )

    op.add_column(
        "flashcard_decks",
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "flashcards",
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
    )

    op.drop_constraint(
        "ck_flashcard_operations_kind", "flashcard_operations", type_="check"
    )
    op.create_check_constraint(
        "ck_flashcard_operations_kind",
        "flashcard_operations",
        f"kind IN ({_lista(_TIPOS_0018)})",
    )

    op.create_index(
        "ix_flashcard_reviews_user_applied_effective_at",
        "flashcard_reviews",
        ["user_id", "effective_at"],
        postgresql_where=sa.text("status = 'applied' AND effective_at IS NOT NULL"),
    )
    op.create_index(
        "ix_flashcards_user_active_due_at",
        "flashcards",
        ["user_id", "due_at"],
        postgresql_where=sa.text("archived_at IS NULL"),
    )
    op.create_index(
        "ix_flashcard_decks_user_active_id",
        "flashcard_decks",
        ["user_id", "id"],
        postgresql_where=sa.text("archived_at IS NULL"),
    )


def downgrade() -> None:
    conexao = op.get_bind()
    if conexao.execute(
        sa.text("SELECT EXISTS (SELECT 1 FROM user_coaching_preferences)")
    ).scalar_one():
        raise RuntimeError(
            "voltar para 0017 perderia dados de user_coaching_preferences; "
            "remova-os explicitamente antes"
        )
    if conexao.execute(
        sa.text(
            "SELECT EXISTS ("
            "SELECT 1 FROM flashcard_decks WHERE archived_at IS NOT NULL"
            ")"
        )
    ).scalar_one():
        raise RuntimeError(
            "voltar para 0017 perderia estado de arquivamento em flashcard_decks; "
            "remova-o explicitamente antes"
        )
    if conexao.execute(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM flashcards WHERE archived_at IS NOT NULL)"
        )
    ).scalar_one():
        raise RuntimeError(
            "voltar para 0017 perderia estado de arquivamento em flashcards; "
            "remova-o explicitamente antes"
        )
    if conexao.execute(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM flashcard_operations "
            "WHERE kind = 'import_deck')"
        )
    ).scalar_one():
        raise RuntimeError(
            "voltar para 0017 violaria ck_flashcard_operations_kind com "
            "operacoes import_deck existentes; remova-as antes"
        )

    op.drop_index("ix_flashcard_decks_user_active_id", table_name="flashcard_decks")
    op.drop_index("ix_flashcards_user_active_due_at", table_name="flashcards")
    op.drop_index(
        "ix_flashcard_reviews_user_applied_effective_at",
        table_name="flashcard_reviews",
    )
    op.drop_constraint(
        "ck_flashcard_operations_kind", "flashcard_operations", type_="check"
    )
    op.create_check_constraint(
        "ck_flashcard_operations_kind",
        "flashcard_operations",
        f"kind IN ({_lista(_TIPOS_0016)})",
    )
    op.drop_column("flashcards", "archived_at")
    op.drop_column("flashcard_decks", "archived_at")
    op.drop_table("user_coaching_preferences")
