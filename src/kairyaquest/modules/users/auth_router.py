"""Transporte de contas e sessões; segredos somente em cookie/capacidade limitada."""

from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response

from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.users import auth_service, auth_sessions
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
)
from kairyaquest.modules.users.auth_errors import AuthenticationRequiredError
from kairyaquest.modules.users.auth_schemas import (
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


@router.post("/register", status_code=202, dependencies=PUBLIC_CSRF)
def register(
    body: RegisterAccount,
    request: Request,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> AuthStatusRead:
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
