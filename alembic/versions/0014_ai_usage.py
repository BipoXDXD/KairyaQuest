"""Reservas atômicas do orçamento compartilhado de IA.

Revision ID: 0014
Revises: 0013

Somente tabelas aditivas. Nenhuma quota de provedor é presumida ou preenchida.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "ai_usage_buckets",
        sa.Column("key", sa.Text, primary_key=True),
        sa.Column("requests", sa.BigInteger, nullable=False),
        sa.Column("tokens", sa.BigInteger, nullable=False),
        sa.Column("active", sa.BigInteger, nullable=False),
        sa.CheckConstraint(
            "requests >= 0 AND tokens >= 0 AND active >= 0",
            name="ck_ai_usage_buckets_nonnegative",
        ),
    )
    op.create_table(
        "ai_reservations",
        sa.Column("id", sa.Uuid, primary_key=True),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id"), nullable=False),
        sa.Column("kind", sa.Text, nullable=False),
        sa.Column("operation_id", sa.Text, nullable=False),
        sa.Column("fingerprint", sa.Text, nullable=False),
        sa.Column("state", sa.Text, nullable=False),
        sa.Column("estimated_input_tokens", sa.BigInteger, nullable=False),
        sa.Column("max_output_tokens", sa.BigInteger, nullable=False),
        sa.Column("accounted_tokens", sa.BigInteger, nullable=False),
        sa.Column("observed_input_tokens", sa.BigInteger, nullable=True),
        sa.Column("observed_output_tokens", sa.BigInteger, nullable=True),
        sa.Column("day_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("minute_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("dispatched_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("user_id", "id", name="uq_ai_reservations_user_id_id"),
        sa.UniqueConstraint(
            "user_id", "kind", "operation_id", name="uq_ai_reservations_operation"
        ),
        sa.CheckConstraint(
            "kind IN ('chat', 'evaluation', 'card_generation')",
            name="ck_ai_reservations_kind",
        ),
        sa.CheckConstraint(
            "state IN ('reserved', 'dispatching', 'succeeded', 'failed', "
            "'unknown', 'released')",
            name="ck_ai_reservations_state",
        ),
        sa.CheckConstraint(
            "estimated_input_tokens >= 0 AND max_output_tokens >= 0 "
            "AND accounted_tokens >= 0 AND observed_input_tokens >= 0 "
            "AND observed_output_tokens >= 0",
            name="ck_ai_reservations_nonnegative",
        ),
        sa.CheckConstraint(
            "(observed_input_tokens IS NULL) = (observed_output_tokens IS NULL)",
            name="ck_ai_reservations_usage_pair",
        ),
        sa.CheckConstraint("expires_at > created_at", name="ck_ai_reservations_ttl"),
    )
    op.create_index(
        "ix_ai_reservations_state_expires_at",
        "ai_reservations",
        ["state", "expires_at"],
    )


def downgrade() -> None:
    # SQL também no modo offline; não gerar downgrade que perca dados em silêncio.
    op.execute("""
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM ai_reservations)
             OR EXISTS (SELECT 1 FROM ai_usage_buckets
                        WHERE requests <> 0 OR tokens <> 0 OR active <> 0) THEN
            RAISE EXCEPTION '0014: reservas ou consumo de IA impedem downgrade';
          END IF;
        END $$;
    """)
    op.drop_index("ix_ai_reservations_state_expires_at", table_name="ai_reservations")
    op.drop_table("ai_reservations")
    op.drop_table("ai_usage_buckets")
