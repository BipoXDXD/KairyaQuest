"""Identidade autenticada e estados persistidos das contas."""

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from uuid import UUID


class AccountState(StrEnum):
    LEGACY = "legacy"
    PENDING_VERIFICATION = "pending_verification"
    ACTIVE = "active"
    DISABLED = "disabled"


class AuthTokenPurpose(StrEnum):
    EMAIL_VERIFICATION = "email_verification"
    PASSWORD_RESET = "password_reset"


class EmailIntentionState(StrEnum):
    PENDING = "pending"
    SENDING = "sending"
    SENT = "sent"
    FAILED = "failed"
    EXPIRED = "expired"
    CANCELLED = "cancelled"


class OAuthProvider(StrEnum):
    GOOGLE = "google"


@dataclass(frozen=True)
class AuthenticatedAccount:
    user_id: int
    account_id: UUID
    session_id: UUID
    offline_until: datetime
