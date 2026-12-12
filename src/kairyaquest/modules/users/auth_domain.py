"""Identidade autenticada e estados persistidos das contas."""

from collections.abc import Mapping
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
    ACCOUNT_DELETION = "account_deletion"


_ALLOWED_STATES: Mapping[AuthTokenPurpose, frozenset[AccountState]] = {
    AuthTokenPurpose.EMAIL_VERIFICATION: frozenset({AccountState.PENDING_VERIFICATION}),
    AuthTokenPurpose.PASSWORD_RESET: frozenset(
        {AccountState.PENDING_VERIFICATION, AccountState.ACTIVE}
    ),
    AuthTokenPurpose.ACCOUNT_DELETION: frozenset({AccountState.ACTIVE}),
}


def purpose_allows(purpose: AuthTokenPurpose, state: AccountState) -> bool:
    """Regra única do pedido, da emissão, do envio e da confirmação."""
    return state in _ALLOWED_STATES[purpose]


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
