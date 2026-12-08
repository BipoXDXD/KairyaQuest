"""Suporte a identidades OAuth (Google) e senha opcional em `user_credentials`.

Revision ID: 0021
Revises: 0020

DDL congelado; modelos da aplicacao nao sao importados por migracoes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0021"
down_revision: str | None = "0020"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.alter_column(
        "user_credentials",
        "password_hash",
        existing_type=sa.Text(),
        nullable=True,
    )
    op.create_table(
        "user_oauth_identities",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("provider", sa.Text(), nullable=False),
        sa.Column("provider_subject", sa.Text(), nullable=False),
        sa.Column("email", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "provider",
            "provider_subject",
            name="uq_user_oauth_identities_provider_subject",
        ),
        sa.UniqueConstraint(
            "user_id",
            "provider",
            name="uq_user_oauth_identities_user_provider",
        ),
        sa.CheckConstraint(
            "provider IN ('google')",
            name="ck_user_oauth_identities_provider",
        ),
    )
    op.create_index(
        "ix_user_oauth_identities_user_id",
        "user_oauth_identities",
        ["user_id"],
        unique=False,
    )


def downgrade() -> None:
    conexao = op.get_bind()
    identidades = conexao.execute(
        sa.text("SELECT count(*) FROM user_oauth_identities")
    ).scalar_one()
    if identidades:
        raise RuntimeError(
            f"{identidades} identidade(s) OAuth em user_oauth_identities: "
            "voltar para 0020 perderia esses vinculos; remova-os de proposito antes"
        )
    sem_senha = conexao.execute(
        sa.text("SELECT count(*) FROM user_credentials WHERE password_hash IS NULL")
    ).scalar_one()
    if sem_senha:
        raise RuntimeError(
            f"{sem_senha} credencial(is) sem senha local em user_credentials: "
            "voltar para 0020 quebraria NOT NULL; defina ou remova-as antes"
        )
    op.drop_index(
        "ix_user_oauth_identities_user_id", table_name="user_oauth_identities"
    )
    op.drop_table("user_oauth_identities")
    op.alter_column(
        "user_credentials",
        "password_hash",
        existing_type=sa.Text(),
        nullable=False,
    )
