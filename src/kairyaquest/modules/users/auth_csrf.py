"""Provas HMAC vinculadas à pré-sessão ou ao segredo opaco autenticado."""

import hashlib
import hmac
from datetime import datetime

from kairyaquest.modules.users.auth_crypto import generate_token
from kairyaquest.modules.users.auth_errors import CsrfRejectedError

SESSION_COOKIE = "__Host-kairyaquest-session"
PRE_SESSION_COOKIE = "__Host-kairyaquest-preauth"


def issue_csrf(*, context: str, secret: bytes, now: datetime) -> str:
    payload = f"{int(now.timestamp())}.{generate_token()}"
    signature = hmac.new(
        secret, f"{context}:{payload}".encode(), hashlib.sha256
    ).hexdigest()
    return f"{payload}.{signature}"


def verify_csrf(
    token: str, *, context: str, secret: bytes, now: datetime, lifetime_seconds: int
) -> None:
    if len(token) > 256:
        raise CsrfRejectedError
    parts = token.split(".")
    if len(parts) != 3:
        raise CsrfRejectedError
    timestamp, nonce, signature = parts
    if not timestamp.isascii() or not timestamp.isdecimal() or len(timestamp) > 12:
        raise CsrfRejectedError
    age = now.timestamp() - int(timestamp)
    if not 0 <= age < lifetime_seconds:
        raise CsrfRejectedError
    expected = hmac.new(
        secret, f"{context}:{timestamp}.{nonce}".encode(), hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(signature.encode(), expected.encode()):
        raise CsrfRejectedError
