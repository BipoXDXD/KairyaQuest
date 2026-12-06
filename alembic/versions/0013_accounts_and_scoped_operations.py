"""Contas publicas e chaves de operacao por proprietario, sem mover legado.

Revision ID: 0013
Revises: 0012

Os valores sao congelados: nenhuma importacao dos modelos da aplicacao.
As guardas SQL tambem sao emitidas no modo offline, sem pular protecoes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

_AUTH_TABLES = (
    "user_credentials",
    "auth_sessions",
    "auth_tokens",
    "auth_rate_buckets",
    "email_intentions",
)
_SCOPED_UNIQUES = (
    ("mission_operations", "uq_mission_operations_operation_id", ["operation_id"]),
    (
        "mission_operations",
        "uq_mission_operations_vinculo",
        ["operation_id", "mission_id", "kind"],
    ),
    ("mission_reschedules", "uq_mission_reschedules_operation_id", ["operation_id"]),
    ("tutor_messages", "uq_tutor_messages_client_message_id", ["client_message_id"]),
    ("tutor_actions", "uq_tutor_actions_operation_id", ["operation_id"]),
)


def upgrade() -> None:
    op.execute("""
        DO $$ BEGIN
          IF EXISTS (
            SELECT 1 FROM tutor_messages r JOIN tutor_messages p ON p.id = r.reply_to_id
            WHERE r.user_id <> p.user_id
          ) OR EXISTS (
            SELECT 1 FROM tutor_actions a JOIN tutor_messages m ON m.id = a.message_id
            LEFT JOIN missions mi ON mi.id = a.mission_id
            LEFT JOIN weekly_plans p ON p.id = a.plan_id
            WHERE mi.user_id <> m.user_id OR p.user_id <> m.user_id
          ) THEN
            RAISE EXCEPTION '0013: vinculos legados cruzam contas';
          END IF;
        END $$;
    """)
    op.add_column(
        "users",
        sa.Column(
            "account_id",
            sa.Uuid,
            nullable=False,
            server_default=sa.text("gen_random_uuid()"),
        ),
    )
    op.add_column(
        "users", sa.Column("state", sa.Text, nullable=False, server_default="legacy")
    )
    op.alter_column("users", "state", server_default="pending_verification")
    op.create_unique_constraint("uq_users_account_id", "users", ["account_id"])
    op.create_check_constraint(
        "ck_users_state",
        "users",
        "state IN ('legacy', 'pending_verification', 'active', 'disabled')",
    )
    op.create_unique_constraint("uq_missions_user_id_id", "missions", ["user_id", "id"])
    op.create_unique_constraint(
        "uq_tutor_messages_user_id_id", "tutor_messages", ["user_id", "id"]
    )

    for tabela, origem, coluna in (
        ("mission_operations", "missions", "mission_id"),
        ("mission_reschedules", "missions", "mission_id"),
        ("tutor_actions", "tutor_messages", "message_id"),
    ):
        op.add_column(tabela, sa.Column("user_id", sa.Integer, nullable=True))
        op.execute(
            f"UPDATE {tabela} child SET user_id = parent.user_id "
            f"FROM {origem} parent WHERE parent.id = child.{coluna}"
        )
        op.alter_column(tabela, "user_id", nullable=False)

    op.drop_constraint(
        "fk_mission_reschedules_operacao", "mission_reschedules", type_="foreignkey"
    )
    for tabela, nome, campos in _SCOPED_UNIQUES:
        op.drop_constraint(nome, tabela, type_="unique")
        op.create_unique_constraint(nome, tabela, ["user_id", *campos])

    for tabela in ("mission_operations", "mission_reschedules"):
        op.drop_constraint(f"{tabela}_mission_id_fkey", tabela, type_="foreignkey")
        op.create_foreign_key(
            f"fk_{tabela}_mission_owner",
            tabela,
            "missions",
            ["user_id", "mission_id"],
            ["user_id", "id"],
            ondelete="CASCADE",
        )
    op.create_foreign_key(
        "fk_mission_reschedules_operacao",
        "mission_reschedules",
        "mission_operations",
        ["user_id", "operation_id", "mission_id", "operation_kind"],
        ["user_id", "operation_id", "mission_id", "kind"],
        ondelete="CASCADE",
    )
    op.drop_constraint(
        "tutor_messages_reply_to_id_fkey", "tutor_messages", type_="foreignkey"
    )
    op.create_foreign_key(
        "fk_tutor_messages_reply_owner",
        "tutor_messages",
        "tutor_messages",
        ["user_id", "reply_to_id"],
        ["user_id", "id"],
        ondelete="CASCADE",
    )
    for coluna, alvo, alvo_coluna, cascata in (
        ("message_id", "tutor_messages", "message", "CASCADE"),
        ("mission_id", "missions", "mission", None),
        ("plan_id", "weekly_plans", "plan", None),
    ):
        op.drop_constraint(
            f"tutor_actions_{coluna}_fkey", "tutor_actions", type_="foreignkey"
        )
        op.create_foreign_key(
            f"fk_tutor_actions_{alvo_coluna}_owner",
            "tutor_actions",
            alvo,
            ["user_id", coluna],
            ["user_id", "id"],
            ondelete=cascata,
        )

    op.execute("""
      CREATE TABLE user_credentials (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        canonical_email TEXT NOT NULL,
        delivery_email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        email_verified_at TIMESTAMPTZ,
        security_generation INTEGER NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        CONSTRAINT uq_user_credentials_canonical_email UNIQUE(canonical_email),
        CONSTRAINT ck_user_credentials_generation CHECK(security_generation > 0),
        CONSTRAINT ck_user_credentials_timestamps CHECK(updated_at >= created_at)
      );
      CREATE TABLE auth_sessions (
        id UUID PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        auth_secret_hash TEXT NOT NULL,
        revocation_secret_hash TEXT NOT NULL,
        credential_generation INTEGER NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ NOT NULL,
        idle_expires_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        CONSTRAINT uq_auth_sessions_auth_secret_hash UNIQUE(auth_secret_hash),
        CONSTRAINT uq_auth_sessions_revocation_secret_hash
          UNIQUE(revocation_secret_hash),
        CONSTRAINT ck_auth_sessions_separate_secrets CHECK(auth_secret_hash <>
          revocation_secret_hash),
        CONSTRAINT ck_auth_sessions_generation CHECK(credential_generation > 0),
        CONSTRAINT ck_auth_sessions_timestamps CHECK(created_at <= last_seen_at AND
          last_seen_at < idle_expires_at AND idle_expires_at <= expires_at)
      );
      CREATE INDEX ix_auth_sessions_user_id_created_at ON auth_sessions(user_id,
        created_at);
      CREATE TABLE auth_tokens (
        id UUID PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        purpose TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        credential_generation INTEGER NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ,
        CONSTRAINT uq_auth_tokens_token_hash UNIQUE(token_hash),
        CONSTRAINT ck_auth_tokens_purpose CHECK(purpose IN ('email_verification',
          'password_reset')),
        CONSTRAINT ck_auth_tokens_generation CHECK(credential_generation > 0),
        CONSTRAINT ck_auth_tokens_timestamps CHECK(expires_at > created_at)
      );
      CREATE INDEX ix_auth_tokens_user_id_purpose ON auth_tokens(user_id, purpose);
      CREATE TABLE auth_rate_buckets (
        scope TEXT NOT NULL,
        key_hash TEXT NOT NULL,
        window_start TIMESTAMPTZ NOT NULL,
        count INTEGER NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY(scope, key_hash, window_start),
        CONSTRAINT ck_auth_rate_buckets_count CHECK(count >= 0),
        CONSTRAINT ck_auth_rate_buckets_timestamps CHECK(expires_at > window_start)
      );
      CREATE INDEX ix_auth_rate_buckets_expires_at ON auth_rate_buckets(expires_at);
      CREATE TABLE email_intentions (
        id UUID PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        purpose TEXT NOT NULL,
        credential_generation INTEGER NOT NULL,
        state TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        available_at TIMESTAMPTZ NOT NULL,
        attempts INTEGER NOT NULL,
        lease_id UUID,
        lease_expires_at TIMESTAMPTZ,
        last_error_code TEXT,
        sent_at TIMESTAMPTZ,
        CONSTRAINT ck_email_intentions_purpose CHECK(purpose IN ('email_verification',
          'password_reset')),
        CONSTRAINT ck_email_intentions_state CHECK(state IN ('pending', 'sending',
          'sent', 'failed', 'expired', 'cancelled')),
        CONSTRAINT ck_email_intentions_generation CHECK(credential_generation > 0),
        CONSTRAINT ck_email_intentions_attempts CHECK(attempts BETWEEN 0 AND 3),
        CONSTRAINT ck_email_intentions_timestamps CHECK(expires_at > created_at AND
          available_at >= created_at),
        CONSTRAINT ck_email_intentions_lease CHECK((state = 'sending' AND lease_id IS
          NOT NULL AND lease_expires_at IS NOT NULL) OR (state <> 'sending' AND
          lease_id IS NULL AND lease_expires_at IS NULL)),
        CONSTRAINT ck_email_intentions_sent_at CHECK((state = 'sent') = (sent_at IS
          NOT NULL))
      );
      CREATE INDEX ix_email_intentions_dispatch ON email_intentions(state,
        available_at);
      CREATE INDEX ix_email_intentions_user_id_purpose ON email_intentions(user_id,
        purpose);
    """)


def downgrade() -> None:
    op.execute("""
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM users WHERE state <> 'legacy')
          OR EXISTS (SELECT 1 FROM user_credentials)
          OR EXISTS (SELECT 1 FROM auth_sessions)
          OR EXISTS (SELECT 1 FROM auth_tokens)
          OR EXISTS (SELECT 1 FROM auth_rate_buckets)
          OR EXISTS (SELECT 1 FROM email_intentions)
          OR EXISTS (SELECT 1 FROM mission_operations GROUP BY operation_id HAVING
            count(*) > 1)
          OR EXISTS (SELECT 1 FROM mission_reschedules GROUP BY operation_id HAVING
            count(*) > 1)
          OR EXISTS (SELECT 1 FROM tutor_messages WHERE client_message_id IS NOT NULL
            GROUP BY client_message_id HAVING count(*) > 1)
          OR EXISTS (SELECT 1 FROM tutor_actions WHERE operation_id IS NOT NULL GROUP
            BY operation_id HAVING count(*) > 1)
          THEN RAISE EXCEPTION '0013: dados novos impedem downgrade';
          END IF;
        END $$;
    """)
    for tabela in reversed(_AUTH_TABLES):
        op.drop_table(tabela)
    for coluna, alvo, alvo_coluna, cascata in (
        ("message_id", "tutor_messages", "message", "CASCADE"),
        ("mission_id", "missions", "mission", None),
        ("plan_id", "weekly_plans", "plan", None),
    ):
        op.drop_constraint(
            f"fk_tutor_actions_{alvo_coluna}_owner", "tutor_actions", type_="foreignkey"
        )
        op.create_foreign_key(
            f"tutor_actions_{coluna}_fkey",
            "tutor_actions",
            alvo,
            [coluna],
            ["id"],
            ondelete=cascata,
        )
    op.drop_constraint(
        "fk_tutor_messages_reply_owner", "tutor_messages", type_="foreignkey"
    )
    op.create_foreign_key(
        "tutor_messages_reply_to_id_fkey",
        "tutor_messages",
        "tutor_messages",
        ["reply_to_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.drop_constraint(
        "fk_mission_reschedules_operacao", "mission_reschedules", type_="foreignkey"
    )
    for tabela, nome, campos in _SCOPED_UNIQUES:
        op.drop_constraint(nome, tabela, type_="unique")
        op.create_unique_constraint(nome, tabela, campos)
    for tabela in ("mission_operations", "mission_reschedules"):
        op.drop_constraint(f"fk_{tabela}_mission_owner", tabela, type_="foreignkey")
        op.create_foreign_key(
            f"{tabela}_mission_id_fkey",
            tabela,
            "missions",
            ["mission_id"],
            ["id"],
            ondelete="CASCADE",
        )
    op.create_foreign_key(
        "fk_mission_reschedules_operacao",
        "mission_reschedules",
        "mission_operations",
        ["operation_id", "mission_id", "operation_kind"],
        ["operation_id", "mission_id", "kind"],
        ondelete="CASCADE",
    )
    for tabela in ("tutor_actions", "mission_reschedules", "mission_operations"):
        op.drop_column(tabela, "user_id")
    op.drop_constraint("uq_tutor_messages_user_id_id", "tutor_messages", type_="unique")
    op.drop_constraint("uq_missions_user_id_id", "missions", type_="unique")
    op.drop_constraint("ck_users_state", "users", type_="check")
    op.drop_constraint("uq_users_account_id", "users", type_="unique")
    op.drop_column("users", "state")
    op.drop_column("users", "account_id")
