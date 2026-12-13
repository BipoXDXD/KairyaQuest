"""Transporte de contas e sessões; segredos somente em cookie/capacidade limitada."""

import hmac
from typing import cast
from urllib.parse import urlencode
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import RedirectResponse

from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.users import (
    auth_google,
    auth_service,
    auth_sessions,
    auth_turnstile,
)
from kairyaquest.modules.users.auth_crypto import generate_token, token_digest
from kairyaquest.modules.users.auth_csrf import (
    PRE_SESSION_COOKIE,
    SESSION_COOKIE,
    issue_csrf,
)
from kairyaquest.modules.users.auth_dependencies import (
    AuthClock,
    AuthConfig,
    Authenticated,
    clear_secure_cookie,
    csrf_context,
    enforce_auth_limits,
    require_auth_csrf,
    require_auth_origin,
    require_matching_session_context,
    set_secure_cookie,
    trusted_client_ip,
)
from kairyaquest.modules.users.auth_errors import (
    AuthenticationRequiredError,
    GoogleOAuthError,
    GoogleOAuthReason,
    TurnstileVerificationError,
)
from kairyaquest.modules.users.auth_schemas import (
    AuthProvidersRead,
    AuthStatusRead,
    ChangePassword,
    ConfirmEmail,
    CsrfRead,
    EmailRequest,
    EmptyAuthRequest,
    LoginAccount,
    LoginRead,
    PasswordChangeRead,
    PendingLogout,
    PendingRevocationRead,
    RegisterAccount,
    ResetPassword,
    SessionsRead,
)

router = APIRouter(
    prefix="/api/auth", tags=["auth"], dependencies=[Depends(require_auth_origin)]
)
CSRF = [Depends(require_auth_csrf)]
PUBLIC_CSRF = [Depends(require_auth_csrf), Depends(require_matching_session_context)]


@router.get("/csrf", dependencies=[Depends(require_matching_session_context)])
def csrf(
    request: Request, response: Response, config: AuthConfig, clock: AuthClock
) -> CsrfRead:
    if not request.cookies.get(SESSION_COOKIE):
        pre = request.cookies.get(PRE_SESSION_COOKIE) or generate_token()
        set_secure_cookie(
            response, PRE_SESSION_COOKIE, pre, max_age=config.auth_pre_session_seconds
        )
        context = "pre:" + token_digest(pre)
    else:
        context = csrf_context(request)
    assert config.auth_csrf_secret is not None
    response.headers["Cache-Control"] = "no-store"
    return CsrfRead(
        csrf_token=issue_csrf(
            context=context,
            secret=config.auth_csrf_secret.get_secret_value().encode(),
            now=clock(),
        )
    )


def _resolve_turnstile_client(request: Request) -> auth_turnstile.TurnstileClient:
    override = getattr(request.app.state, "turnstile_client", None)
    if override is not None:
        return cast(auth_turnstile.TurnstileClient, override)
    return auth_turnstile.HttpxTurnstileClient()


@router.post("/register", status_code=202, dependencies=PUBLIC_CSRF)
def register(
    body: RegisterAccount,
    request: Request,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> AuthStatusRead:
    if auth_turnstile.turnstile_is_configured(config):
        enforce_auth_limits(request, session, config, clock, purpose="register")
        if body.turnstile_token is None:
            raise TurnstileVerificationError
        assert config.auth_turnstile_secret_key is not None
        _resolve_turnstile_client(request).verify(
            token=body.turnstile_token,
            secret=config.auth_turnstile_secret_key.get_secret_value(),
            expected_hostname=auth_turnstile.expected_turnstile_hostname(config),
            expected_action=auth_turnstile.TURNSTILE_REGISTER_ACTION,
            remote_ip=trusted_client_ip(request, config),
            timeout_seconds=config.auth_turnstile_timeout_seconds,
        )
        enforce_auth_limits(
            request,
            session,
            config,
            clock,
            purpose="register",
            email=body.email,
            include_origin=False,
        )
    else:
        enforce_auth_limits(
            request, session, config, clock, purpose="register", email=body.email
        )
    auth_service.register_account(
        session,
        email=body.email,
        password=body.password,
        display_name=body.display_name,
        clock=clock,
    )
    session.commit()
    return AuthStatusRead(status="accepted")


@router.post("/login", dependencies=PUBLIC_CSRF)
def login(
    body: LoginAccount,
    request: Request,
    response: Response,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> LoginRead:
    enforce_auth_limits(
        request, session, config, clock, purpose="login", email=body.email
    )
    row, raw, revocation = auth_sessions.create_session(
        session, email=body.email, password=body.password, config=config, clock=clock
    )
    principal = auth_sessions.authenticate_session(
        session, raw=raw, expected_session_id=None, config=config, clock=clock
    )
    account = auth_sessions.read_me(session, principal)
    session.commit()
    set_secure_cookie(
        response, SESSION_COOKIE, raw, max_age=config.auth_session_absolute_seconds
    )
    clear_secure_cookie(response, PRE_SESSION_COOKIE)
    assert config.auth_csrf_secret is not None
    response.headers["Cache-Control"] = "no-store"
    return LoginRead(
        account=account,
        csrf_token=issue_csrf(
            context="session:" + token_digest(raw),
            secret=config.auth_csrf_secret.get_secret_value().encode(),
            now=clock(),
        ),
        pending_revocation=PendingRevocationRead(
            session_id=row.id, revocation_token=revocation, expires_at=row.expires_at
        ),
    )


@router.post("/email-verification/request", status_code=202, dependencies=PUBLIC_CSRF)
def request_verification(
    body: EmailRequest,
    request: Request,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> AuthStatusRead:
    enforce_auth_limits(
        request, session, config, clock, purpose="email_verification", email=body.email
    )
    auth_service.request_email_verification(session, email=body.email, clock=clock)
    session.commit()
    return AuthStatusRead(status="accepted")


@router.post("/password-reset/request", status_code=202, dependencies=PUBLIC_CSRF)
def request_reset(
    body: EmailRequest,
    request: Request,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> AuthStatusRead:
    enforce_auth_limits(
        request, session, config, clock, purpose="password_reset", email=body.email
    )
    auth_service.request_password_reset(session, email=body.email, clock=clock)
    session.commit()
    return AuthStatusRead(status="accepted")


@router.post("/email-verification/confirm", dependencies=PUBLIC_CSRF)
def confirm_verification(
    body: ConfirmEmail,
    request: Request,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> AuthStatusRead:
    enforce_auth_limits(request, session, config, clock, purpose="email_confirmation")
    auth_service.confirm_email(session, token=body.token, clock=clock)
    session.commit()
    return AuthStatusRead(status="ok")


@router.post("/password-reset/confirm", dependencies=PUBLIC_CSRF)
def confirm_reset(
    body: ResetPassword,
    request: Request,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> AuthStatusRead:
    enforce_auth_limits(
        request, session, config, clock, purpose="password_confirmation"
    )
    auth_service.reset_password(
        session, token=body.token, password=body.password, clock=clock
    )
    session.commit()
    return AuthStatusRead(status="ok")


@router.post("/password/change", dependencies=CSRF)
def change_password(
    body: ChangePassword,
    account: Authenticated,
    request: Request,
    response: Response,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> PasswordChangeRead:
    enforce_auth_limits(
        request,
        session,
        config,
        clock,
        purpose="password_change",
        email=str(account.account_id),
    )
    revoked_sessions = auth_service.change_password(
        session,
        account=account,
        current_password=body.current_password,
        new_password=body.new_password,
        clock=clock,
    )
    session.commit()
    assert config.auth_csrf_secret is not None
    response.headers["Cache-Control"] = "private, no-store"
    return PasswordChangeRead(
        status="ok",
        revoked_sessions=revoked_sessions,
        csrf_token=issue_csrf(
            context=csrf_context(request),
            secret=config.auth_csrf_secret.get_secret_value().encode(),
            now=clock(),
        ),
    )


@router.get("/sessions")
def sessions(
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
    response: Response,
) -> SessionsRead:
    response.headers["Cache-Control"] = "no-store"
    return SessionsRead(
        sessions=auth_sessions.list_sessions(session, account, clock=clock)
    )


@router.delete("/sessions/{session_id}", dependencies=CSRF)
def revoke(
    session_id: UUID,
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
    response: Response,
) -> AuthStatusRead:
    auth_sessions.revoke_session(session, account, session_id, clock=clock)
    session.commit()
    if session_id == account.session_id:
        clear_secure_cookie(response, SESSION_COOKIE)
    return AuthStatusRead(status="ok")


@router.post("/logout", dependencies=CSRF)
def logout(
    body: EmptyAuthRequest,
    request: Request,
    response: Response,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> AuthStatusRead:
    raw = request.cookies.get(SESSION_COOKIE)
    if raw:
        try:
            principal = auth_sessions.authenticate_session(
                session,
                raw=raw,
                expected_session_id=request.headers.get("x-session-id"),
                config=config,
                clock=clock,
                renew=False,
            )
        except AuthenticationRequiredError:
            session.rollback()
        else:
            auth_sessions.revoke_session(
                session, principal, principal.session_id, clock=clock
            )
            session.commit()
    clear_secure_cookie(response, SESSION_COOKIE)
    clear_secure_cookie(response, PRE_SESSION_COOKIE)
    return AuthStatusRead(status="ok")


@router.post("/logout-all", dependencies=CSRF)
def logout_all(
    body: EmptyAuthRequest,
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
    response: Response,
) -> AuthStatusRead:
    auth_sessions.revoke_all_sessions(session, account, clock=clock)
    session.commit()
    clear_secure_cookie(response, SESSION_COOKIE)
    clear_secure_cookie(response, PRE_SESSION_COOKIE)
    return AuthStatusRead(status="ok")


@router.post("/pending-logout")
def pending_logout(
    body: PendingLogout,
    request: Request,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> AuthStatusRead:
    # Único autorizador é a capacidade: nenhum cookie, CSRF ou X-Session-ID.
    enforce_auth_limits(request, session, config, clock, purpose="pending_logout")
    auth_sessions.pending_logout(
        session,
        session_id=body.session_id,
        revocation_token=body.revocation_token,
        clock=clock,
    )
    session.commit()
    return AuthStatusRead(status="ok")


def _oauth_login_redirect(
    reason: GoogleOAuthReason, *, clear_oauth_cookie: bool = True
) -> RedirectResponse:
    query = urlencode({"oauth_error": reason})
    response = RedirectResponse(url=f"/account/login?{query}", status_code=303)
    if clear_oauth_cookie:
        clear_secure_cookie(response, auth_google.OAUTH_COOKIE)
    response.headers["Cache-Control"] = "no-store"
    return response


def _resolve_google_client(request: Request) -> auth_google.GoogleOAuthClient:
    override = getattr(request.app.state, "google_oauth_client", None)
    if override is not None:
        return cast(auth_google.GoogleOAuthClient, override)
    return auth_google.HttpxGoogleOAuthClient()


@router.get("/providers")
def auth_providers(response: Response, config: AuthConfig) -> AuthProvidersRead:
    response.headers["Cache-Control"] = "no-store"
    return AuthProvidersRead(
        google=auth_google.google_oauth_is_configured(config),
        turnstile_site_key=auth_turnstile.turnstile_site_key(config),
    )


@router.get("/google/start")
def google_start(
    request: Request,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
    return_to: str | None = None,
) -> RedirectResponse:
    if not auth_google.google_oauth_is_configured(config):
        return _oauth_login_redirect("unavailable")
    enforce_auth_limits(request, session, config, clock, purpose="google_oauth_start")
    url, cookie_value = auth_google.build_google_authorize_url(
        config, now=clock(), return_to=return_to
    )
    response = RedirectResponse(url=url, status_code=303)
    set_secure_cookie(
        response,
        auth_google.OAUTH_COOKIE,
        cookie_value,
        max_age=auth_google.OAUTH_COOKIE_LIFETIME_SECONDS,
    )
    response.headers["Cache-Control"] = "no-store"
    return response


@router.get("/google/callback")
def google_callback(
    request: Request,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    if not auth_google.google_oauth_is_configured(config):
        return _oauth_login_redirect("unavailable")
    assert config.auth_csrf_secret is not None
    assert config.auth_google_client_id is not None
    assert config.auth_google_client_secret is not None
    now = clock()
    enforce_auth_limits(
        request, session, config, clock, purpose="google_oauth_callback"
    )
    valid_cookie_and_state = False
    try:
        cookie_state = auth_google.decode_oauth_cookie(
            request.cookies.get(auth_google.OAUTH_COOKIE),
            secret=config.auth_csrf_secret.get_secret_value().encode(),
            now=now,
        )
        if state and hmac.compare_digest(state, cookie_state.state):
            valid_cookie_and_state = True
        if error is not None:
            raise GoogleOAuthError("cancelled" if valid_cookie_and_state else "failed")
        if not valid_cookie_and_state or not code:
            raise GoogleOAuthError("failed")
        google_client = _resolve_google_client(request)
        identity = google_client.exchange_and_verify(
            code=code,
            code_verifier=cookie_state.code_verifier,
            expected_nonce=cookie_state.nonce,
            redirect_uri=auth_google.google_redirect_uri(config),
            client_id=config.auth_google_client_id,
            client_secret=config.auth_google_client_secret.get_secret_value(),
            now=now,
        )
        _row, raw, _revocation = auth_google.authenticate_or_register_google(
            session, identity=identity, config=config, clock=clock
        )
        session.commit()
    except GoogleOAuthError as exc:
        session.rollback()
        return _oauth_login_redirect(
            exc.reason, clear_oauth_cookie=valid_cookie_and_state
        )

    response = RedirectResponse(url=cookie_state.return_to, status_code=303)
    set_secure_cookie(
        response, SESSION_COOKIE, raw, max_age=config.auth_session_absolute_seconds
    )
    clear_secure_cookie(response, PRE_SESSION_COOKIE)
    clear_secure_cookie(response, auth_google.OAUTH_COOKIE)
    response.headers["Cache-Control"] = "no-store"
    return response
