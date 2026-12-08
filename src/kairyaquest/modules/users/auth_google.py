"""Login e vínculo de conta via Google OAuth 2.0 + PKCE (S256), 100% server-side."""

import base64
import hashlib
import hmac
import json
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Protocol
from urllib.parse import urlencode

import httpx2
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.modules.users.auth_crypto import normalize_email
from kairyaquest.modules.users.auth_domain import AccountState, OAuthProvider
from kairyaquest.modules.users.auth_errors import GoogleOAuthError
from kairyaquest.modules.users.auth_models import (
    AuthSession,
    UserCredential,
    UserOAuthIdentity,
)
from kairyaquest.modules.users.auth_sessions import issue_session_for_user
from kairyaquest.modules.users.models import User

OAUTH_COOKIE = "__Host-kairyaquest_oauth"
OAUTH_COOKIE_LIFETIME_SECONDS = 600
GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
_VALID_ISSUERS = frozenset({"https://accounts.google.com", "accounts.google.com"})
_COOKIE_DOMAIN_TAG = b"kairyaquest-google-oauth:"


def google_oauth_is_configured(config: ConfiguracaoDeAuth) -> bool:
    """Verdadeiro apenas com Google OAuth, origem e segredos configurados."""
    return bool(
        config.auth_google_enabled
        and config.auth_google_client_id is not None
        and config.auth_google_client_secret is not None
        and config.auth_public_origin is not None
        and config.auth_csrf_secret is not None
        and config.auth_abuse_secret is not None
    )


def google_redirect_uri(config: ConfiguracaoDeAuth) -> str:
    assert config.auth_public_origin is not None
    origin = str(config.auth_public_origin).removesuffix("/")
    return f"{origin}/api/auth/google/callback"


def sanitize_return_to(raw: str | None) -> str:
    """Permite somente path relativo interno seguro, prevenindo open redirect."""
    if raw is None:
        return "/headquarters"
    candidate = raw.strip()
    if (
        not candidate
        or len(candidate) > 200
        or not candidate.startswith("/")
        or candidate.startswith(("//", "/\\"))
        or any(ord(ch) <= 0x20 or ord(ch) >= 0x7F or ch == "\\" for ch in candidate)
    ):
        return "/headquarters"
    return candidate


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> bytes:
    padding = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(encoded + padding)


def _sign_payload(payload_b64: str, secret: bytes) -> str:
    return _b64url_encode(
        hmac.new(
            secret, _COOKIE_DOMAIN_TAG + payload_b64.encode("ascii"), hashlib.sha256
        ).digest()
    )


@dataclass(frozen=True)
class OAuthCookieState:
    state: str = field(repr=False)
    nonce: str = field(repr=False)
    code_verifier: str = field(repr=False)
    return_to: str
    expires_at: int


def encode_oauth_cookie(payload: OAuthCookieState, *, secret: bytes) -> str:
    body = json.dumps(
        {
            "state": payload.state,
            "nonce": payload.nonce,
            "code_verifier": payload.code_verifier,
            "return_to": payload.return_to,
            "exp": payload.expires_at,
        },
        separators=(",", ":"),
    ).encode("utf-8")
    body_b64 = _b64url_encode(body)
    return f"{body_b64}.{_sign_payload(body_b64, secret)}"


def decode_oauth_cookie(
    raw: str | None, *, secret: bytes, now: datetime
) -> OAuthCookieState:
    if not raw or "." not in raw:
        raise GoogleOAuthError("failed")
    body_b64, signature = raw.split(".", 1)
    expected = _sign_payload(body_b64, secret)
    if not hmac.compare_digest(signature, expected):
        raise GoogleOAuthError("failed")
    try:
        parsed = json.loads(_b64url_decode(body_b64).decode("utf-8"))
    except ValueError, UnicodeDecodeError:
        raise GoogleOAuthError("failed") from None
    if not isinstance(parsed, dict):
        raise GoogleOAuthError("failed")
    state = parsed.get("state")
    nonce = parsed.get("nonce")
    code_verifier = parsed.get("code_verifier")
    return_to = parsed.get("return_to")
    exp = parsed.get("exp")
    if (
        not isinstance(state, str)
        or not isinstance(nonce, str)
        or not isinstance(code_verifier, str)
        or not isinstance(return_to, str)
        or not isinstance(exp, int)
        or isinstance(exp, bool)
        or exp <= int(now.timestamp())
    ):
        raise GoogleOAuthError("failed")
    return OAuthCookieState(
        state=state,
        nonce=nonce,
        code_verifier=code_verifier,
        return_to=sanitize_return_to(return_to),
        expires_at=exp,
    )


def build_google_authorize_url(
    config: ConfiguracaoDeAuth, *, now: datetime, return_to: str | None
) -> tuple[str, str]:
    assert config.auth_google_client_id is not None
    assert config.auth_csrf_secret is not None
    state = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(32)
    code_verifier = secrets.token_urlsafe(64)
    challenge = _b64url_encode(hashlib.sha256(code_verifier.encode("ascii")).digest())
    safe_return = sanitize_return_to(return_to)
    expires_at = int(
        (now + timedelta(seconds=OAUTH_COOKIE_LIFETIME_SECONDS)).timestamp()
    )
    cookie_value = encode_oauth_cookie(
        OAuthCookieState(
            state=state,
            nonce=nonce,
            code_verifier=code_verifier,
            return_to=safe_return,
            expires_at=expires_at,
        ),
        secret=config.auth_csrf_secret.get_secret_value().encode(),
    )
    query = urlencode(
        {
            "client_id": config.auth_google_client_id,
            "redirect_uri": google_redirect_uri(config),
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "nonce": nonce,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "prompt": "select_account",
        }
    )
    return f"{GOOGLE_AUTH_URL}?{query}", cookie_value


@dataclass(frozen=True)
class GoogleUserIdentity:
    subject: str
    email: str = field(repr=False)
    display_name: str
    email_verified: bool


class GoogleOAuthClient(Protocol):
    def exchange_and_verify(
        self,
        *,
        code: str,
        code_verifier: str,
        expected_nonce: str,
        redirect_uri: str,
        client_id: str,
        client_secret: str,
        now: datetime,
    ) -> GoogleUserIdentity: ...


def _decode_jwt_claims(id_token: str) -> dict[str, object]:
    parts = id_token.split(".")
    if len(parts) != 3:
        raise GoogleOAuthError("failed")
    try:
        claims = json.loads(_b64url_decode(parts[1]).decode("utf-8"))
    except ValueError, UnicodeDecodeError:
        raise GoogleOAuthError("failed") from None
    if not isinstance(claims, dict):
        raise GoogleOAuthError("failed")
    return {str(k): v for k, v in claims.items()}


class HttpxGoogleOAuthClient:
    """Troca code PKCE via TLS direto com o Google sem redirects ou proxy ambiente."""

    def __init__(self, *, transport: httpx2.BaseTransport | None = None) -> None:
        self._transport = (
            transport
            if transport is not None
            else httpx2.HTTPTransport(retries=0, trust_env=False)
        )

    def exchange_and_verify(
        self,
        *,
        code: str,
        code_verifier: str,
        expected_nonce: str,
        redirect_uri: str,
        client_id: str,
        client_secret: str,
        now: datetime,
    ) -> GoogleUserIdentity:
        try:
            with httpx2.Client(
                transport=self._transport,
                timeout=10.0,
                trust_env=False,
                follow_redirects=False,
            ) as client:
                token_resp = client.post(
                    GOOGLE_TOKEN_URL,
                    data={
                        "grant_type": "authorization_code",
                        "code": code,
                        "code_verifier": code_verifier,
                        "redirect_uri": redirect_uri,
                        "client_id": client_id,
                        "client_secret": client_secret,
                    },
                )
                if not token_resp.is_success:
                    raise GoogleOAuthError("failed")
                token_data = token_resp.json()
                if not isinstance(token_data, dict):
                    raise GoogleOAuthError("failed")
                access_token = token_data.get("access_token")
                id_token = token_data.get("id_token")
                if not isinstance(access_token, str) or not isinstance(id_token, str):
                    raise GoogleOAuthError("failed")

                claims = _decode_jwt_claims(id_token)
                iss = claims.get("iss")
                aud = claims.get("aud")
                exp = claims.get("exp")
                nonce = claims.get("nonce")
                sub = claims.get("sub")
                email_verified = claims.get("email_verified")
                email = claims.get("email")
                if (
                    iss not in _VALID_ISSUERS
                    or aud != client_id
                    or not isinstance(exp, int)
                    or isinstance(exp, bool)
                    or exp <= int(now.astimezone(UTC).timestamp())
                    or not isinstance(nonce, str)
                    or not hmac.compare_digest(nonce, expected_nonce)
                    or not isinstance(sub, str)
                    or not sub
                    or email_verified is not True
                    or not isinstance(email, str)
                ):
                    raise GoogleOAuthError("failed")

                userinfo_resp = client.get(
                    GOOGLE_USERINFO_URL,
                    headers={"Authorization": f"Bearer {access_token}"},
                )
                if not userinfo_resp.is_success:
                    raise GoogleOAuthError("failed")
                userinfo = userinfo_resp.json()
                if not isinstance(userinfo, dict):
                    raise GoogleOAuthError("failed")
                userinfo_email = userinfo.get("email")
                if (
                    userinfo.get("sub") != sub
                    or userinfo.get("email_verified") is not True
                    or not isinstance(userinfo_email, str)
                    or userinfo_email.casefold() != email.casefold()
                ):
                    raise GoogleOAuthError("failed")
                raw_name = userinfo.get("name") or claims.get("name")
                display_name = raw_name if isinstance(raw_name, str) else ""
                return GoogleUserIdentity(
                    subject=sub,
                    email=userinfo_email,
                    display_name=display_name,
                    email_verified=True,
                )
        except GoogleOAuthError:
            raise
        except httpx2.HTTPError, ValueError:
            raise GoogleOAuthError("failed") from None


def _sanitize_display_name(raw_name: str, delivery_email: str) -> str:
    cleaned = "".join(
        ch for ch in raw_name if ord(ch) >= 0x20 and not (0x7F <= ord(ch) <= 0x9F)
    ).strip()
    if cleaned:
        return cleaned[:80]
    fallback = delivery_email.split("@", 1)[0].strip()
    return fallback[:80]


def authenticate_or_register_google(
    session: Session,
    *,
    identity: GoogleUserIdentity,
    config: ConfiguracaoDeAuth,
    clock: Clock,
) -> tuple[AuthSession, str, str]:
    """Autentica vínculo Google existente ou cria conta verificada sem senha."""
    if not identity.email_verified or not identity.subject:
        raise GoogleOAuthError("failed")
    try:
        canonical, delivery = normalize_email(identity.email)
    except ValueError:
        raise GoogleOAuthError("failed") from None

    now = clock()
    oauth_row = session.scalar(
        select(UserOAuthIdentity).where(
            UserOAuthIdentity.provider == OAuthProvider.GOOGLE,
            UserOAuthIdentity.provider_subject == identity.subject,
        )
    )
    if oauth_row is not None:
        credential = session.get(
            UserCredential,
            oauth_row.user_id,
            with_for_update=True,
            populate_existing=True,
        )
        user = session.get(User, oauth_row.user_id, populate_existing=True)
        if (
            credential is None
            or user is None
            or user.state != AccountState.ACTIVE
            or credential.email_verified_at is None
        ):
            raise GoogleOAuthError("failed")
        return issue_session_for_user(
            session,
            user_id=user.id,
            credential_generation=credential.security_generation,
            config=config,
            clock=clock,
        )

    credential = session.scalar(
        select(UserCredential)
        .where(UserCredential.canonical_email == canonical)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if credential is not None:
        user = session.get(User, credential.user_id, populate_existing=True)
        if (
            user is None
            or user.state != AccountState.ACTIVE
            or credential.email_verified_at is None
        ):
            raise GoogleOAuthError("failed")
        existing_for_user = session.scalar(
            select(UserOAuthIdentity.id).where(
                UserOAuthIdentity.user_id == user.id,
                UserOAuthIdentity.provider == OAuthProvider.GOOGLE,
            )
        )
        if existing_for_user is not None:
            raise GoogleOAuthError("failed")
        try:
            with session.begin_nested():
                session.add(
                    UserOAuthIdentity(
                        user_id=user.id,
                        provider=OAuthProvider.GOOGLE,
                        provider_subject=identity.subject,
                        email=delivery,
                        created_at=now,
                    )
                )
                session.flush()
        except IntegrityError:
            raise GoogleOAuthError("failed") from None
        return issue_session_for_user(
            session,
            user_id=user.id,
            credential_generation=credential.security_generation,
            config=config,
            clock=clock,
        )

    try:
        with session.begin_nested():
            user = User(
                display_name=_sanitize_display_name(identity.display_name, delivery),
                created_at=now,
                state=AccountState.ACTIVE,
            )
            session.add(user)
            session.flush()
            session.add(
                UserCredential(
                    user_id=user.id,
                    canonical_email=canonical,
                    delivery_email=delivery,
                    password_hash=None,
                    email_verified_at=now,
                    security_generation=1,
                    created_at=now,
                    updated_at=now,
                )
            )
            session.add(
                UserOAuthIdentity(
                    user_id=user.id,
                    provider=OAuthProvider.GOOGLE,
                    provider_subject=identity.subject,
                    email=delivery,
                    created_at=now,
                )
            )
            session.flush()
    except IntegrityError:
        raise GoogleOAuthError("failed") from None

    return issue_session_for_user(
        session,
        user_id=user.id,
        credential_generation=1,
        config=config,
        clock=clock,
    )
