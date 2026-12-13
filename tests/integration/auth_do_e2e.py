"""Helpers exclusivos do harness E2E para contas verificadas e e-mail em loopback."""

from __future__ import annotations

import os
import re
import threading
from dataclasses import dataclass
from datetime import datetime
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Response, status
from pydantic import BaseModel, ConfigDict
from sqlalchemy import delete, select
from sqlalchemy.orm import Session, sessionmaker

from integration.relogio_do_e2e import RelogioDoE2E
from kairyaquest.core.clock import system_now
from kairyaquest.core.config import ConfiguracaoDeAuth, ConfiguracaoDeEmail
from kairyaquest.core.database import get_engine
from kairyaquest.modules.users.auth_crypto import (
    hash_password,
    normalize_email,
    token_digest,
)
from kairyaquest.modules.users.auth_csrf import issue_csrf
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_errors import (
    GoogleOAuthError,
    GoogleOAuthReason,
    TurnstileVerificationError,
)
from kairyaquest.modules.users.auth_google import GoogleUserIdentity
from kairyaquest.modules.users.auth_models import AuthRateBucket, UserCredential
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.auth_turnstile import TURNSTILE_REGISTER_ACTION
from kairyaquest.modules.users.email_delivery import (
    DeliveryResult,
    DeliveryState,
    DispatchResult,
    EmailMessage,
    dispatch_email_intention,
)
from kairyaquest.modules.users.email_worker import EmailWorker
from kairyaquest.modules.users.models import User

ROTA_DE_EMAILS = "/_e2e/emails"
ROTA_DE_CONTAS = "/_e2e/accounts"
ROTA_DE_LIMITES = "/_e2e/rate-limits"
ROTA_DE_GOOGLE_OAUTH = "/_e2e/google-oauth"
ROTA_DE_TURNSTILE = "/_e2e/turnstile"

DEFAULT_LEGACY_EMAIL = "legacy@e2e.example.org"
DEFAULT_E2E_PASSWORD = "E2eSyntheticPassword!1"

_TOKEN_RE = re.compile(r"#token=([A-Za-z0-9_-]+)")


@dataclass(frozen=True)
class RecordedEmail:
    to: str
    subject: str
    body: str
    token: str | None


class LoopbackEmailStore:
    """Transporte de e-mail em memoria exclusivo do E2E (opt-in, zero rede externa)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._messages: list[RecordedEmail] = []

    def send(self, message: EmailMessage) -> DeliveryResult:
        match = _TOKEN_RE.search(message.body)
        token = match.group(1) if match is not None else None
        recorded = RecordedEmail(
            to=message.recipient,
            subject=message.subject,
            body=message.body,
            token=token,
        )
        with self._lock:
            self._messages.append(recorded)
        return DeliveryResult(state=DeliveryState.ACCEPTED, provider_id=uuid4())

    def snapshot(self, *, to: str | None = None) -> list[dict[str, str | None]]:
        target = to.strip().lower() if to is not None else None
        with self._lock:
            return [
                {
                    "to": item.to,
                    "subject": item.subject,
                    "body": item.body,
                    "token": item.token,
                }
                for item in self._messages
                if target is None or item.to.strip().lower() == target
            ]

    def clear(self) -> None:
        with self._lock:
            self._messages.clear()


def loopback_email_config() -> ConfiguracaoDeEmail:
    """Configuracao sintetica em loopback para o fake email in-memory opt-in."""
    public_origin = os.environ.get(
        "KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", "https://127.0.0.1:5273"
    ).rstrip("/")
    return ConfiguracaoDeEmail(
        _env_file=None,
        email_enabled=True,
        email_api_key="e2e-fake-loopback-never-resend",
        email_from="noreply@e2e.example.org",
        email_public_base_url=public_origin,
        email_daily_limit=1000,
        email_monthly_limit=10_000,
    )


def create_loopback_email_worker(
    email_store: LoopbackEmailStore,
    relogio: RelogioDoE2E,
) -> EmailWorker:
    """Constroi e inicia o EmailWorker apontado apenas ao LoopbackEmailStore."""
    factory = sessionmaker(bind=get_engine(), expire_on_commit=False)
    worker = EmailWorker(
        factory,
        email_store,
        config=loopback_email_config(),
        clock=relogio,
        poll_seconds=0.1,
    )
    worker.start()
    return worker


class SeedAccountRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["legacy", "fresh"] = "fresh"
    email: str | None = None
    password: str | None = None
    display_name: str | None = None
    locale: Literal["pt-BR", "en"] | None = None
    issue_session: bool = True


class SeedAccountResponse(BaseModel):
    user_id: int
    account_id: str
    email: str
    password: str
    display_name: str
    locale: Literal["pt-BR", "en"] | None
    session_id: str | None
    session_cookie: str | None
    revocation_token: str | None
    csrf_token: str | None


class GoogleOAuthConfigRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = True
    subject: str = "e2e-google-subject"
    email: str = "google.e2e@example.org"
    display_name: str = "Estudante Google"
    email_verified: bool = True
    fail_reason: Literal["failed", "cancelled", "unavailable"] | None = None


class LoopbackGoogleOAuthClient:
    """Stub loopback resetável para o fluxo Google OAuth PKCE nos testes E2E."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._identity = GoogleUserIdentity(
            subject="e2e-google-subject",
            email="google.e2e@example.org",
            display_name="Estudante Google",
            email_verified=True,
        )
        self._fail_reason: GoogleOAuthReason | None = None

    def configure(self, req: GoogleOAuthConfigRequest) -> None:
        with self._lock:
            self._identity = GoogleUserIdentity(
                subject=req.subject,
                email=req.email,
                display_name=req.display_name,
                email_verified=req.email_verified,
            )
            self._fail_reason = req.fail_reason
        if req.enabled:
            os.environ["KAIRYAQUEST_AUTH_GOOGLE_ENABLED"] = "true"
            os.environ["KAIRYAQUEST_AUTH_GOOGLE_CLIENT_ID"] = "e2e-google-client-id"
            os.environ["KAIRYAQUEST_AUTH_GOOGLE_CLIENT_SECRET"] = (
                "e2e-google-client-secret"
            )
        else:
            self.reset()

    def reset(self) -> None:
        os.environ["KAIRYAQUEST_AUTH_GOOGLE_ENABLED"] = "false"
        os.environ.pop("KAIRYAQUEST_AUTH_GOOGLE_CLIENT_ID", None)
        os.environ.pop("KAIRYAQUEST_AUTH_GOOGLE_CLIENT_SECRET", None)
        with self._lock:
            self._fail_reason = None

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
        with self._lock:
            fail_reason = self._fail_reason
            identity = self._identity
        if fail_reason is not None:
            raise GoogleOAuthError(fail_reason)
        return identity


class TurnstileConfigRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = True
    site_key: str = "e2e-turnstile-site-key"
    accept_tokens: list[str] | None = None
    fail: bool = False


class LoopbackTurnstileClient:
    """Stub loopback resetável para verificação Turnstile nos testes E2E."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._accept_tokens: tuple[str, ...] | None = None
        self._fail = False

    def configure(self, req: TurnstileConfigRequest) -> None:
        with self._lock:
            self._accept_tokens = (
                tuple(req.accept_tokens) if req.accept_tokens is not None else None
            )
            self._fail = req.fail
        if req.enabled:
            os.environ["KAIRYAQUEST_AUTH_TURNSTILE_ENABLED"] = "true"
            os.environ["KAIRYAQUEST_AUTH_TURNSTILE_SITE_KEY"] = req.site_key
            os.environ["KAIRYAQUEST_AUTH_TURNSTILE_SECRET_KEY"] = "e2e-turnstile-secret"
        else:
            self.reset()

    def reset(self) -> None:
        os.environ["KAIRYAQUEST_AUTH_TURNSTILE_ENABLED"] = "false"
        os.environ.pop("KAIRYAQUEST_AUTH_TURNSTILE_SITE_KEY", None)
        os.environ.pop("KAIRYAQUEST_AUTH_TURNSTILE_SECRET_KEY", None)
        with self._lock:
            self._accept_tokens = None
            self._fail = False

    def verify(
        self,
        *,
        token: str,
        secret: str,
        expected_hostname: str,
        expected_action: str,
        remote_ip: str | None,
        timeout_seconds: float,
    ) -> None:
        del secret, expected_hostname, remote_ip, timeout_seconds
        with self._lock:
            fail = self._fail
            accept_tokens = self._accept_tokens
        if (
            fail
            or not token.strip()
            or expected_action != TURNSTILE_REGISTER_ACTION
            or (accept_tokens is not None and token not in accept_tokens)
        ):
            raise TurnstileVerificationError


def _ensure_legacy_user(
    session: Session,
    *,
    email: str,
    password: str,
    locale_override: bool,
    locale: str | None,
    now_factory: RelogioDoE2E,
) -> User:
    now = now_factory()
    canonical, delivery = normalize_email(email)
    user = session.get(User, 1, with_for_update=True, populate_existing=True)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="identidade legada id=1 ausente no banco de teste",
        )
    credential = session.get(UserCredential, 1, populate_existing=True)
    if user.state == AccountState.LEGACY:
        if credential is not None or (
            session.scalar(
                select(UserCredential.user_id).where(
                    UserCredential.canonical_email == canonical
                )
            )
            is not None
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="credencial ou e-mail legado em conflito",
            )
        session.add(
            UserCredential(
                user_id=1,
                canonical_email=canonical,
                delivery_email=delivery,
                password_hash=hash_password(password),
                email_verified_at=now,
                security_generation=1,
                created_at=now,
                updated_at=now,
            )
        )
        user.state = AccountState.ACTIVE
    elif credential is None or credential.canonical_email != canonical:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="conta legada ja associada a outro e-mail",
        )
    if locale_override:
        user.locale = locale
    session.flush()
    return user


def _create_fresh_user(
    session: Session,
    *,
    email: str,
    password: str,
    display_name: str,
    locale: str | None,
    now_factory: RelogioDoE2E,
) -> User:
    now = now_factory()
    canonical, delivery = normalize_email(email)
    existing = session.scalar(
        select(UserCredential.user_id).where(
            UserCredential.canonical_email == canonical
        )
    )
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="e-mail ja cadastrado",
        )
    user = User(display_name=display_name, state=AccountState.ACTIVE, locale=locale)
    session.add(user)
    session.flush()
    session.add(
        UserCredential(
            user_id=user.id,
            canonical_email=canonical,
            delivery_email=delivery,
            password_hash=hash_password(password),
            email_verified_at=now,
            security_generation=1,
            created_at=now,
            updated_at=now,
        )
    )
    session.flush()
    return user


def roteador_de_auth_do_e2e(
    relogio: RelogioDoE2E,
    email_store: LoopbackEmailStore,
    *,
    fake_email_enabled: bool,
    google_oauth: LoopbackGoogleOAuthClient | None = None,
    turnstile: LoopbackTurnstileClient | None = None,
) -> APIRouter:
    """Rotas exclusivamente E2E em `/_e2e/*` para seeding e inbox sintetica."""
    router = APIRouter()

    @router.get(ROTA_DE_EMAILS)
    def listar_emails(
        to: str | None = Query(default=None),
        flush: bool = Query(default=True),
    ) -> dict[str, list[dict[str, str | None]]]:
        if fake_email_enabled and flush:
            factory = sessionmaker(bind=get_engine(), expire_on_commit=False)
            email_config = loopback_email_config()
            while (
                dispatch_email_intention(
                    factory,
                    email_store,
                    config=email_config,
                    clock=relogio,
                )
                == DispatchResult.SENT
            ):
                pass
        return {"emails": email_store.snapshot(to=to)}

    @router.delete(ROTA_DE_EMAILS, status_code=status.HTTP_204_NO_CONTENT)
    def limpar_emails() -> Response:
        email_store.clear()
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @router.post(ROTA_DE_CONTAS, status_code=status.HTTP_201_CREATED)
    def seed_account(body: SeedAccountRequest) -> SeedAccountResponse:
        config = ConfiguracaoDeAuth()
        assert config.auth_csrf_secret is not None
        password = body.password or DEFAULT_E2E_PASSWORD
        with Session(get_engine()) as session:
            if body.mode == "legacy":
                email = body.email or DEFAULT_LEGACY_EMAIL
                user = _ensure_legacy_user(
                    session,
                    email=email,
                    password=password,
                    locale_override="locale" in body.model_fields_set,
                    locale=body.locale,
                    now_factory=relogio,
                )
            else:
                email = body.email or f"e2e-{uuid4()}@e2e.example.org"
                user = _create_fresh_user(
                    session,
                    email=email,
                    password=password,
                    display_name=body.display_name or "Estudante E2E",
                    locale=body.locale,
                    now_factory=relogio,
                )

            session_id: str | None = None
            session_cookie: str | None = None
            revocation_token: str | None = None
            csrf_token: str | None = None
            if body.issue_session:
                auth_session, raw_cookie, revocation = create_session(
                    session,
                    email=email,
                    password=password,
                    config=config,
                    clock=system_now,
                )
                session_id = str(auth_session.id)
                session_cookie = raw_cookie
                revocation_token = revocation
                csrf_token = issue_csrf(
                    context="session:" + token_digest(raw_cookie),
                    secret=config.auth_csrf_secret.get_secret_value().encode(),
                    now=relogio(),
                )
            session.commit()
            user_locale = user.locale
            locale_value: Literal["pt-BR", "en"] | None
            if user_locale == "pt-BR":
                locale_value = "pt-BR"
            elif user_locale == "en":
                locale_value = "en"
            else:
                locale_value = None
            return SeedAccountResponse(
                user_id=user.id,
                account_id=str(user.account_id),
                email=email,
                password=password,
                display_name=user.display_name,
                locale=locale_value,
                session_id=session_id,
                session_cookie=session_cookie,
                revocation_token=revocation_token,
                csrf_token=csrf_token,
            )

    @router.delete(ROTA_DE_LIMITES, status_code=status.HTTP_204_NO_CONTENT)
    def limpar_limites() -> Response:
        with Session(get_engine()) as session:
            session.execute(delete(AuthRateBucket))
            session.commit()
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    if google_oauth is not None:

        @router.put(ROTA_DE_GOOGLE_OAUTH, status_code=status.HTTP_204_NO_CONTENT)
        def configurar_google_oauth(body: GoogleOAuthConfigRequest) -> Response:
            google_oauth.configure(body)
            return Response(status_code=status.HTTP_204_NO_CONTENT)

        @router.delete(ROTA_DE_GOOGLE_OAUTH, status_code=status.HTTP_204_NO_CONTENT)
        def limpar_google_oauth() -> Response:
            google_oauth.reset()
            return Response(status_code=status.HTTP_204_NO_CONTENT)

    if turnstile is not None:

        @router.put(ROTA_DE_TURNSTILE, status_code=status.HTTP_204_NO_CONTENT)
        def configurar_turnstile(body: TurnstileConfigRequest) -> Response:
            turnstile.configure(body)
            return Response(status_code=status.HTTP_204_NO_CONTENT)

        @router.delete(ROTA_DE_TURNSTILE, status_code=status.HTTP_204_NO_CONTENT)
        def limpar_turnstile() -> Response:
            turnstile.reset()
            return Response(status_code=status.HTTP_204_NO_CONTENT)

    return router
