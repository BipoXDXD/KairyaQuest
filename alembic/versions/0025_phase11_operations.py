"""Opinioes dos alunos, fila de avisos por e-mail e contagem de alertas.

Revision ID: 0025
Revises: 0024

DDL congelado; modelos da aplicacao nao sao importados por migracoes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0025"
down_revision: str | None = "0024"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    # As FKs travam `users`: com um aluno no meio de uma gravacao longa, desistir
    # e melhor que segurar a fila inteira atras desta migracao.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "user_feedback",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("operation_id", sa.Uuid(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("screen", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.UniqueConstraint(
            "user_id", "operation_id", name="uq_user_feedback_user_id_operation_id"
        ),
        sa.CheckConstraint(
            "char_length(body) BETWEEN 1 AND 1000", name="ck_user_feedback_body"
        ),
        sa.CheckConstraint(
            "screen IN ('headquarters', 'campaigns', 'subjects', 'flashcards', "
            "'journal', 'drafts', 'sessions')",
            name="ck_user_feedback_screen",
        ),
    )
    op.create_table(
        "notification_emails",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("dedupe_key", sa.Text(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=True),
        sa.Column("feedback_id", sa.Uuid(), nullable=True),
        sa.Column("state", sa.Text(), nullable=False),
        sa.Column("attempts", sa.SmallInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("available_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("lease_id", sa.Uuid(), nullable=True),
        sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error_code", sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["feedback_id"], ["user_feedback.id"], ondelete="CASCADE"
        ),
        sa.UniqueConstraint("dedupe_key", name="uq_notification_emails_dedupe_key"),
        sa.CheckConstraint(
            "kind IN ('retention_first', 'retention_second', 'alert_digest', "
            "'feedback')",
            name="ck_notification_emails_kind",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'sending', 'sent', 'failed', 'expired', 'cancelled')",
            name="ck_notification_emails_state",
        ),
        sa.CheckConstraint(
            "(kind = 'alert_digest') = (user_id IS NULL)",
            name="ck_notification_emails_owner",
        ),
        sa.CheckConstraint(
            "(kind = 'feedback') = (feedback_id IS NOT NULL)",
            name="ck_notification_emails_feedback",
        ),
        sa.CheckConstraint(
            "attempts BETWEEN 0 AND 3", name="ck_notification_emails_attempts"
        ),
        sa.CheckConstraint(
            "available_at >= created_at", name="ck_notification_emails_timestamps"
        ),
        sa.CheckConstraint(
            "(state = 'sending' AND lease_id IS NOT NULL "
            "AND lease_expires_at IS NOT NULL) OR (state <> 'sending' "
            "AND lease_id IS NULL AND lease_expires_at IS NULL)",
            name="ck_notification_emails_lease",
        ),
        sa.CheckConstraint(
            "(state = 'sent') = (sent_at IS NOT NULL)",
            name="ck_notification_emails_sent_at",
        ),
    )
    op.create_index(
        "ix_notification_emails_user_id", "notification_emails", ["user_id"]
    )
    op.create_index(
        "ix_notification_emails_feedback_id", "notification_emails", ["feedback_id"]
    )
    op.create_index(
        "ix_notification_emails_dispatch",
        "notification_emails",
        ["available_at"],
        postgresql_where=sa.text("state IN ('pending', 'sending')"),
    )
    op.create_table(
        "alert_counters",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("signal", sa.Text(), nullable=False),
        sa.Column("hour_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.Column("reported_in", sa.Uuid(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(
            ["reported_in"], ["notification_emails.id"], ondelete="SET NULL"
        ),
        sa.CheckConstraint(
            "signal IN ('http_5xx', 'ai_exhausted', 'email_budget', 'email_failed', "
            "'worker_failed', 'untrusted_proxy')",
            name="ck_alert_counters_signal",
        ),
        sa.CheckConstraint("count > 0", name="ck_alert_counters_count"),
    )
    op.create_index("ix_alert_counters_reported_in", "alert_counters", ["reported_in"])
    op.create_index(
        "uq_alert_counters_open",
        "alert_counters",
        ["signal", "hour_start"],
        unique=True,
        postgresql_where=sa.text("reported_in IS NULL"),
    )


def downgrade() -> None:
    conexao = op.get_bind()
    # Antes das contagens: uma linha gravada entre a contagem e o DDL passaria pela
    # guarda. As contagens de alerta nao sao dados de aluno e podem se perder.
    # `account_deletions` e a primeira tabela que a exclusao de conta le: na frente,
    # a espera por uma exclusao em andamento nao segura nada de que ela precise.
    op.execute(
        "LOCK TABLE account_deletions, user_feedback, notification_emails, "
        "alert_counters IN ACCESS EXCLUSIVE MODE"
    )
    for tabela in ("user_feedback", "notification_emails"):
        linhas = conexao.execute(sa.text(f"SELECT count(*) FROM {tabela}")).scalar_one()
        if linhas:
            raise RuntimeError(
                f"{linhas} linha(s) em {tabela}: voltar para 0024 perderia "
                "opinioes dos alunos ou avisos ja enviados; remova-as de "
                "proposito antes"
            )
    op.drop_table("alert_counters")
    op.drop_table("notification_emails")
    op.drop_table("user_feedback")
