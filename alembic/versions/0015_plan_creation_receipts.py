"""Impressão original do plano; legado sem prova permanece nulo.

Revision ID: 0015
Revises: 0014
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "weekly_plans", sa.Column("creation_fingerprint", sa.Text, nullable=True)
    )
    op.create_check_constraint(
        "ck_weekly_plans_creation_fingerprint",
        "weekly_plans",
        "creation_fingerprint ~ '^[0-9a-f]{64}$'",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_weekly_plans_creation_fingerprint", "weekly_plans", type_="check"
    )
    op.drop_column("weekly_plans", "creation_fingerprint")
