"""Horario do lembrete e aparelhos inscritos para receber avisos.

Revision ID: 0023
Revises: 0022

DDL congelado; modelos da aplicacao nao sao importados por migracoes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0023"
down_revision: str | None = "0022"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "reminder_settings",
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column(
            "reminder_hour",
            sa.SmallInteger(),
            server_default=sa.text("19"),
            nullable=False,
        ),
        sa.Column("last_run_on", sa.Date(), nullable=True),
        sa.Column("offer_dismissed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("user_id"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.CheckConstraint(
            "reminder_hour BETWEEN 6 AND 22", name="ck_reminder_settings_hour"
        ),
    )
    op.create_table(
        "push_subscriptions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("session_id", sa.Uuid(), nullable=False),
        sa.Column("endpoint", sa.Text(), nullable=False),
        sa.Column("p256dh", sa.LargeBinary(), nullable=False),
        sa.Column("auth_secret", sa.LargeBinary(), nullable=False),
        sa.Column("platform", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_opened_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["session_id"], ["auth_sessions.id"], ondelete="CASCADE"
        ),
        sa.UniqueConstraint("endpoint", name="uq_push_subscriptions_endpoint"),
        sa.CheckConstraint(
            "octet_length(endpoint) BETWEEN 1 AND 1024",
            name="ck_push_subscriptions_endpoint",
        ),
        sa.CheckConstraint(
            "octet_length(p256dh) = 65", name="ck_push_subscriptions_p256dh"
        ),
        sa.CheckConstraint(
            "octet_length(auth_secret) = 16",
            name="ck_push_subscriptions_auth_secret",
        ),
        sa.CheckConstraint(
            "platform IN ('ios', 'android', 'macos', 'windows', 'linux', 'other')",
            name="ck_push_subscriptions_platform",
        ),
    )
    op.create_index("ix_push_subscriptions_user_id", "push_subscriptions", ["user_id"])
    op.create_index(
        "ix_push_subscriptions_session_id", "push_subscriptions", ["session_id"]
    )


def downgrade() -> None:
    conexao = op.get_bind()
    # Antes das contagens: sem isto, uma linha gravada entre a contagem e o DDL
    # passaria pela guarda. Na ordem em que o app trava as duas.
    op.execute(
        "LOCK TABLE reminder_settings, push_subscriptions IN ACCESS EXCLUSIVE MODE"
    )
    for tabela in ("reminder_settings", "push_subscriptions"):
        linhas = conexao.execute(sa.text(f"SELECT count(*) FROM {tabela}")).scalar_one()
        if linhas:
            raise RuntimeError(
                f"{linhas} linha(s) em {tabela}: voltar para 0022 perderia os "
                "lembretes dos alunos; remova-as de proposito antes"
            )
    op.drop_table("push_subscriptions")
    op.drop_table("reminder_settings")
