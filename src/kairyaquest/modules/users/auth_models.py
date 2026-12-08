"""Persistencia de credenciais, sessoes e intencoes sem segredos brutos."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

import kairyaquest.modules.users.models  # noqa: F401
from kairyaquest.core.base import Base
from kairyaquest.core.texto_de_enum import TextoDeEnum
from kairyaquest.modules.users.auth_domain import (
    AuthTokenPurpose,
    EmailIntentionState,
    OAuthProvider,
)

_PURPOSES = ", ".join(f"'{p.value}'" for p in AuthTokenPurpose)
_EMAIL_STATES = ", ".join(f"'{s.value}'" for s in EmailIntentionState)
_OAUTH_PROVIDERS = ", ".join(f"'{p.value}'" for p in OAuthProvider)


class UserCredential(Base):
    __tablename__ = "user_credentials"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    canonical_email: Mapped[str] = mapped_column(Text)
    delivery_email: Mapped[str] = mapped_column(Text)
    password_hash: Mapped[str | None] = mapped_column(Text, default=None)
    email_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    security_generation: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint("canonical_email", name="uq_user_credentials_canonical_email"),
        CheckConstraint(
            "security_generation > 0", name="ck_user_credentials_generation"
        ),
        CheckConstraint(
            "updated_at >= created_at", name="ck_user_credentials_timestamps"
        ),
    )


class AuthSession(Base):
    __tablename__ = "auth_sessions"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    auth_secret_hash: Mapped[str] = mapped_column(Text)
    revocation_secret_hash: Mapped[str] = mapped_column(Text)
    credential_generation: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    idle_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )

    __table_args__ = (
        UniqueConstraint("auth_secret_hash", name="uq_auth_sessions_auth_secret_hash"),
        UniqueConstraint(
            "revocation_secret_hash", name="uq_auth_sessions_revocation_secret_hash"
        ),
        CheckConstraint(
            "auth_secret_hash <> revocation_secret_hash",
            name="ck_auth_sessions_separate_secrets",
        ),
        CheckConstraint(
            "credential_generation > 0", name="ck_auth_sessions_generation"
        ),
        CheckConstraint(
            "created_at <= last_seen_at AND last_seen_at < idle_expires_at "
            "AND idle_expires_at <= expires_at",
            name="ck_auth_sessions_timestamps",
        ),
        Index("ix_auth_sessions_user_id_created_at", "user_id", "created_at"),
    )


class AuthToken(Base):
    __tablename__ = "auth_tokens"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    purpose: Mapped[AuthTokenPurpose] = mapped_column(TextoDeEnum(AuthTokenPurpose))
    token_hash: Mapped[str] = mapped_column(Text)
    credential_generation: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    consumed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )

    __table_args__ = (
        UniqueConstraint("token_hash", name="uq_auth_tokens_token_hash"),
        CheckConstraint(f"purpose IN ({_PURPOSES})", name="ck_auth_tokens_purpose"),
        CheckConstraint("credential_generation > 0", name="ck_auth_tokens_generation"),
        CheckConstraint("expires_at > created_at", name="ck_auth_tokens_timestamps"),
        Index("ix_auth_tokens_user_id_purpose", "user_id", "purpose"),
    )


class AuthRateBucket(Base):
    __tablename__ = "auth_rate_buckets"

    scope: Mapped[str] = mapped_column(Text, primary_key=True)
    key_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    window_start: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), primary_key=True
    )
    count: Mapped[int] = mapped_column(Integer)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        CheckConstraint("count >= 0", name="ck_auth_rate_buckets_count"),
        CheckConstraint(
            "expires_at > window_start", name="ck_auth_rate_buckets_timestamps"
        ),
        Index("ix_auth_rate_buckets_expires_at", "expires_at"),
    )


class EmailIntention(Base):
    __tablename__ = "email_intentions"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    purpose: Mapped[AuthTokenPurpose] = mapped_column(TextoDeEnum(AuthTokenPurpose))
    credential_generation: Mapped[int] = mapped_column(Integer)
    state: Mapped[EmailIntentionState] = mapped_column(TextoDeEnum(EmailIntentionState))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    available_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    attempts: Mapped[int] = mapped_column(Integer)
    lease_id: Mapped[UUID | None] = mapped_column(Uuid, default=None)
    lease_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    last_error_code: Mapped[str | None] = mapped_column(Text, default=None)
    sent_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )

    __table_args__ = (
        CheckConstraint(
            f"purpose IN ({_PURPOSES})", name="ck_email_intentions_purpose"
        ),
        CheckConstraint(
            f"state IN ({_EMAIL_STATES})", name="ck_email_intentions_state"
        ),
        CheckConstraint(
            "credential_generation > 0", name="ck_email_intentions_generation"
        ),
        CheckConstraint(
            "attempts BETWEEN 0 AND 3", name="ck_email_intentions_attempts"
        ),
        CheckConstraint(
            "expires_at > created_at AND available_at >= created_at",
            name="ck_email_intentions_timestamps",
        ),
        CheckConstraint(
            "(state = 'sending' AND lease_id IS NOT NULL "
            "AND lease_expires_at IS NOT NULL) OR (state <> 'sending' "
            "AND lease_id IS NULL AND lease_expires_at IS NULL)",
            name="ck_email_intentions_lease",
        ),
        CheckConstraint(
            "(state = 'sent') = (sent_at IS NOT NULL)",
            name="ck_email_intentions_sent_at",
        ),
        Index("ix_email_intentions_dispatch", "state", "available_at"),
        Index("ix_email_intentions_user_id_purpose", "user_id", "purpose"),
    )


class UserOAuthIdentity(Base):
    __tablename__ = "user_oauth_identities"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    provider: Mapped[OAuthProvider] = mapped_column(TextoDeEnum(OAuthProvider))
    provider_subject: Mapped[str] = mapped_column(Text)
    email: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint(
            "provider",
            "provider_subject",
            name="uq_user_oauth_identities_provider_subject",
        ),
        UniqueConstraint(
            "user_id",
            "provider",
            name="uq_user_oauth_identities_user_provider",
        ),
        CheckConstraint(
            f"provider IN ({_OAUTH_PROVIDERS})",
            name="ck_user_oauth_identities_provider",
        ),
        Index("ix_user_oauth_identities_user_id", "user_id"),
    )
