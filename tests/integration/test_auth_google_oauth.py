"""Testes de integração de Google OAuth 2.0 + PKCE no PostgreSQL real."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_session
from kairyaquest.main import app
from kairyaquest.modules.users import auth_google, auth_service
from kairyaquest.modules.users.auth_domain import AccountState, OAuthProvider
from kairyaquest.modules.users.auth_errors import GoogleOAuthError
from kairyaquest.modules.users.auth_google import GoogleUserIdentity
from kairyaquest.modules.users.auth_models import (
    AuthSession,
    UserCredential,
    UserOAuthIdentity,
)
from kairyaquest.modules.users.models import User

NOW = datetime(2026, 12, 7, 19, 0, tzinfo=UTC)
ORIGIN = "https://study.example.org"
SESSION_COOKIE = "__Host-kairyaquest-session"
PRE_COOKIE = "__Host-kairyaquest-preauth"


class FakeGoogleClient:
    def __init__(self, outcome: GoogleUserIdentity | Exception) -> None:
        self.outcome = outcome
        self.calls: list[dict[str, object]] = []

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
        self.calls.append(
            {
                "code": code,
                "code_verifier": code_verifier,
                "expected_nonce": expected_nonce,
                "redirect_uri": redirect_uri,
                "client_id": client_id,
                "client_secret": client_secret,
                "now": now,
            }
        )
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome


@pytest.fixture
def now() -> list[datetime]:
    return [NOW]


@pytest.fixture
def google_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_GOOGLE_ENABLED", "true")
    monkeypatch.setenv(
        "KAIRYAQUEST_AUTH_GOOGLE_CLIENT_ID", "123-abc.apps.googleusercontent.com"
    )
    monkeypatch.setenv(
        "KAIRYAQUEST_AUTH_GOOGLE_CLIENT_SECRET", "google-secret-integration-test"
    )


@pytest.fixture
def client(
    session: Session,
    monkeypatch: pytest.MonkeyPatch,
    now: list[datetime],
    google_env: None,
) -> Iterator[TestClient]:
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: lambda: now[0]
    try:
        with TestClient(app, base_url=ORIGIN) as result:
            yield result
    finally:
        app.dependency_overrides.pop(get_session, None)
        app.dependency_overrides.pop(get_clock, None)
        if hasattr(app.state, "google_oauth_client"):
            delattr(app.state, "google_oauth_client")


def test_providers_reflete_configuracao_google(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)
    app.dependency_overrides[get_session] = lambda: session
    try:
        monkeypatch.setenv("KAIRYAQUEST_AUTH_GOOGLE_ENABLED", "false")
        with TestClient(app, base_url=ORIGIN) as c:
            res = c.get("/api/auth/providers")
            assert res.status_code == 200
            assert "no-store" in res.headers["cache-control"]
            assert res.json() == {"google": False, "turnstile_site_key": None}

        monkeypatch.setenv("KAIRYAQUEST_AUTH_GOOGLE_ENABLED", "true")
        monkeypatch.setenv("KAIRYAQUEST_AUTH_GOOGLE_CLIENT_ID", "cid")
        monkeypatch.setenv("KAIRYAQUEST_AUTH_GOOGLE_CLIENT_SECRET", "csec")
        with TestClient(app, base_url=ORIGIN) as c:
            res = c.get("/api/auth/providers")
            assert res.status_code == 200
            assert res.json() == {"google": True, "turnstile_site_key": None}
    finally:
        app.dependency_overrides.pop(get_session, None)


def test_google_start_e_callback_redirecionam_unavailable_quando_desabilitado(
    session: Session, monkeypatch: pytest.MonkeyPatch, now: list[datetime]
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_GOOGLE_ENABLED", "false")
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: lambda: now[0]
    try:
        with TestClient(app, base_url=ORIGIN) as c:
            start_res = c.get("/api/auth/google/start", follow_redirects=False)
            assert start_res.status_code == 303
            assert (
                start_res.headers["location"]
                == "/account/login?oauth_error=unavailable"
            )

            cb_res = c.get(
                "/api/auth/google/callback?code=x&state=y", follow_redirects=False
            )
            assert cb_res.status_code == 303
            assert (
                cb_res.headers["location"] == "/account/login?oauth_error=unavailable"
            )
    finally:
        app.dependency_overrides.pop(get_session, None)
        app.dependency_overrides.pop(get_clock, None)


def test_google_oauth_cria_conta_sem_senha_e_autentica_retorno_mesmo_subject(
    client: TestClient, session: Session
) -> None:
    fake = FakeGoogleClient(
        GoogleUserIdentity(
            subject="google-sub-novo-1",
            email="Nova.Aluna@example.org",
            display_name="Nova Aluna",
            email_verified=True,
        )
    )
    app.state.google_oauth_client = fake

    csrf_setup = client.get("/api/auth/csrf")
    assert csrf_setup.status_code == 200
    assert PRE_COOKIE in client.cookies
    start = client.get(
        "/api/auth/google/start?return_to=/journal", follow_redirects=False
    )
    assert start.status_code == 303
    assert auth_google.OAUTH_COOKIE in client.cookies
    location = urlparse(start.headers["location"])
    params = parse_qs(location.query)
    state = params["state"][0]

    cb = client.get(
        f"/api/auth/google/callback?code=auth-code-1&state={state}",
        follow_redirects=False,
    )
    assert cb.status_code == 303
    assert cb.headers["location"] == "/journal"
    assert SESSION_COOKIE in client.cookies
    assert auth_google.OAUTH_COOKIE not in client.cookies
    assert PRE_COOKIE not in client.cookies
    assert len(fake.calls) == 1

    me = client.get("/api/me")
    assert me.status_code == 200
    assert me.json()["display_name"] == "Nova Aluna"

    cred = session.scalar(
        select(UserCredential).where(
            UserCredential.canonical_email == "nova.aluna@example.org"
        )
    )
    assert cred is not None
    assert cred.password_hash is None
    assert cred.email_verified_at is not None

    oauth_row = session.scalar(
        select(UserOAuthIdentity).where(
            UserOAuthIdentity.provider == OAuthProvider.GOOGLE,
            UserOAuthIdentity.provider_subject == "google-sub-novo-1",
        )
    )
    assert oauth_row is not None and oauth_row.user_id == cred.user_id

    # Login por senha em conta Google-only falha sem quebrar e sem abrir sessão
    csrf = client.get("/api/auth/csrf").json()["csrf_token"]
    bad_login = client.post(
        "/api/auth/login",
        json={"email": "nova.aluna@example.org", "password": "SenhaForte!1"},
        headers={"Origin": ORIGIN, "X-CSRF-Token": csrf},
    )
    assert bad_login.status_code == 401

    # Troca de senha em conta sem senha atual retorna 400 password_not_configured
    bad_pw_change = client.post(
        "/api/auth/password/change",
        json={"current_password": "SenhaForte!1", "new_password": "OutraForte!2"},
        headers={"Origin": ORIGIN, "X-CSRF-Token": csrf},
    )
    assert bad_pw_change.status_code == 400
    assert bad_pw_change.json()["code"] == "password_not_configured"

    # Retorno com mesmo subject autentica o usuário existente sem duplicar conta
    start2 = client.get("/api/auth/google/start", follow_redirects=False)
    state2 = parse_qs(urlparse(start2.headers["location"]).query)["state"][0]
    cb2 = client.get(
        f"/api/auth/google/callback?code=auth-code-2&state={state2}",
        follow_redirects=False,
    )
    assert cb2.status_code == 303
    assert cb2.headers["location"] == "/headquarters"
    assert (
        session.scalar(
            select(func.count(UserCredential.user_id)).where(
                UserCredential.canonical_email == "nova.aluna@example.org"
            )
        )
        == 1
    )
    assert (
        session.scalar(
            select(func.count(AuthSession.id)).where(
                AuthSession.user_id == cred.user_id
            )
        )
        == 2
    )


def test_google_oauth_vincula_conta_ativa_verificada_e_recusa_subject_diferente(
    client: TestClient, session: Session
) -> None:
    auth_service.register_account(
        session,
        email="ativa@example.org",
        password="SenhaForte!1",
        display_name="Ativa",
        clock=lambda: NOW,
    )
    cred = session.scalar(
        select(UserCredential).where(
            UserCredential.canonical_email == "ativa@example.org"
        )
    )
    assert cred is not None
    user = session.get(User, cred.user_id)
    assert user is not None
    user.state = AccountState.ACTIVE
    cred.email_verified_at = NOW
    session.commit()

    app.state.google_oauth_client = FakeGoogleClient(
        GoogleUserIdentity(
            subject="google-sub-ativa",
            email="ativa@example.org",
            display_name="Ativa Google",
            email_verified=True,
        )
    )
    start = client.get("/api/auth/google/start", follow_redirects=False)
    state = parse_qs(urlparse(start.headers["location"]).query)["state"][0]
    cb = client.get(
        f"/api/auth/google/callback?code=c1&state={state}", follow_redirects=False
    )
    assert cb.status_code == 303
    assert cb.headers["location"] == "/headquarters"
    assert SESSION_COOKIE in client.cookies

    # Tentar vincular outro Google subject no mesmo email falha com oauth_error=failed
    app.state.google_oauth_client = FakeGoogleClient(
        GoogleUserIdentity(
            subject="google-sub-invasor",
            email="ativa@example.org",
            display_name="Invasor",
            email_verified=True,
        )
    )
    start2 = client.get("/api/auth/google/start", follow_redirects=False)
    state2 = parse_qs(urlparse(start2.headers["location"]).query)["state"][0]
    cb2 = client.get(
        f"/api/auth/google/callback?code=c2&state={state2}", follow_redirects=False
    )
    assert cb2.status_code == 303
    assert cb2.headers["location"] == "/account/login?oauth_error=failed"


@pytest.mark.parametrize(
    "account_state", [AccountState.PENDING_VERIFICATION, AccountState.DISABLED]
)
def test_google_oauth_recusa_vincular_conta_pendente_ou_desabilitada(
    client: TestClient, session: Session, account_state: AccountState
) -> None:
    email = f"{account_state.value}@example.org"
    auth_service.register_account(
        session,
        email=email,
        password="SenhaForte!1",
        display_name="Conta",
        clock=lambda: NOW,
    )
    cred = session.scalar(
        select(UserCredential).where(UserCredential.canonical_email == email)
    )
    assert cred is not None
    user = session.get(User, cred.user_id)
    assert user is not None
    user.state = account_state
    session.commit()

    app.state.google_oauth_client = FakeGoogleClient(
        GoogleUserIdentity(
            subject="google-sub-" + account_state.value,
            email=email,
            display_name="Conta",
            email_verified=True,
        )
    )
    start = client.get("/api/auth/google/start", follow_redirects=False)
    state = parse_qs(urlparse(start.headers["location"]).query)["state"][0]
    cb = client.get(
        f"/api/auth/google/callback?code=c1&state={state}", follow_redirects=False
    )
    assert cb.status_code == 303
    assert cb.headers["location"] == "/account/login?oauth_error=failed"


def test_google_callback_erros_cancelamento_state_cookie_e_subject_desabilitado(
    client: TestClient, session: Session, now: list[datetime]
) -> None:
    # ?error= sem cookie/state válidos não limpa cookie nem aceita cancelamento forjado
    start_cancel = client.get("/api/auth/google/start", follow_redirects=False)
    state_cancel = parse_qs(urlparse(start_cancel.headers["location"]).query)["state"][
        0
    ]
    forged_cancel = client.get(
        "/api/auth/google/callback?error=access_denied", follow_redirects=False
    )
    assert forged_cancel.status_code == 303
    assert forged_cancel.headers["location"] == "/account/login?oauth_error=failed"
    assert auth_google.OAUTH_COOKIE in client.cookies

    cancelled = client.get(
        f"/api/auth/google/callback?error=access_denied&state={state_cancel}",
        follow_redirects=False,
    )
    assert cancelled.status_code == 303
    assert cancelled.headers["location"] == "/account/login?oauth_error=cancelled"
    assert auth_google.OAUTH_COOKIE not in client.cookies

    no_cookie = client.get(
        "/api/auth/google/callback?code=c&state=s", follow_redirects=False
    )
    assert no_cookie.status_code == 303
    assert no_cookie.headers["location"] == "/account/login?oauth_error=failed"

    start = client.get("/api/auth/google/start", follow_redirects=False)
    state = parse_qs(urlparse(start.headers["location"]).query)["state"][0]
    bad_state = client.get(
        "/api/auth/google/callback?code=c&state=errado", follow_redirects=False
    )
    assert bad_state.status_code == 303
    assert bad_state.headers["location"] == "/account/login?oauth_error=failed"

    start2 = client.get("/api/auth/google/start", follow_redirects=False)
    state2 = parse_qs(urlparse(start2.headers["location"]).query)["state"][0]
    now[0] = NOW + timedelta(minutes=11)
    expired = client.get(
        f"/api/auth/google/callback?code=c&state={state2}", follow_redirects=False
    )
    assert expired.status_code == 303
    assert expired.headers["location"] == "/account/login?oauth_error=failed"

    now[0] = NOW
    app.state.google_oauth_client = FakeGoogleClient(GoogleOAuthError("failed"))
    start3 = client.get("/api/auth/google/start", follow_redirects=False)
    state3 = parse_qs(urlparse(start3.headers["location"]).query)["state"][0]
    client_fail = client.get(
        f"/api/auth/google/callback?code=c&state={state3}", follow_redirects=False
    )
    assert client_fail.status_code == 303
    assert client_fail.headers["location"] == "/account/login?oauth_error=failed"

    # Subject existente vinculado a conta DISABLED não pode autenticar
    app.state.google_oauth_client = FakeGoogleClient(
        GoogleUserIdentity(
            subject="google-sub-disabled-login",
            email="disableme@example.org",
            display_name="Desativar",
            email_verified=True,
        )
    )
    start4 = client.get("/api/auth/google/start", follow_redirects=False)
    state4 = parse_qs(urlparse(start4.headers["location"]).query)["state"][0]
    cb4 = client.get(
        f"/api/auth/google/callback?code=c&state={state4}", follow_redirects=False
    )
    assert cb4.status_code == 303 and cb4.headers["location"] == "/headquarters"
    row = session.scalar(
        select(UserOAuthIdentity).where(
            UserOAuthIdentity.provider_subject == "google-sub-disabled-login"
        )
    )
    assert row is not None
    user = session.get(User, row.user_id)
    assert user is not None
    user.state = AccountState.DISABLED
    session.commit()

    start5 = client.get("/api/auth/google/start", follow_redirects=False)
    state5 = parse_qs(urlparse(start5.headers["location"]).query)["state"][0]
    cb5 = client.get(
        f"/api/auth/google/callback?code=c&state={state5}", follow_redirects=False
    )
    assert cb5.status_code == 303
    assert cb5.headers["location"] == "/account/login?oauth_error=failed"

    assert state != state2


def test_authenticate_or_register_google_validacoes_e_concorrencia(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    config = ConfiguracaoDeAuth(
        _env_file=None,
        database_url="postgresql+psycopg://u:p@localhost:55432/d",
        auth_public_origin="https://study.example.org",
        auth_csrf_secret="c" * 32,
        auth_abuse_secret="a" * 32,
    )
    with pytest.raises(GoogleOAuthError):
        auth_google.authenticate_or_register_google(
            session,
            identity=GoogleUserIdentity(
                subject="s1",
                email="ok@example.org",
                display_name="Ok",
                email_verified=False,
            ),
            config=config,
            clock=lambda: NOW,
        )
    with pytest.raises(GoogleOAuthError):
        auth_google.authenticate_or_register_google(
            session,
            identity=GoogleUserIdentity(
                subject="s1",
                email="invalid-email",
                display_name="Ok",
                email_verified=True,
            ),
            config=config,
            clock=lambda: NOW,
        )

    real_flush = session.flush

    def fail_on_oauth_flush() -> None:
        if any(isinstance(obj, UserOAuthIdentity) for obj in session.new):
            raise IntegrityError("stmt", {}, Exception("dup"))
        real_flush()

    monkeypatch.setattr(session, "flush", fail_on_oauth_flush)
    with pytest.raises(GoogleOAuthError):
        auth_google.authenticate_or_register_google(
            session,
            identity=GoogleUserIdentity(
                subject="sub-race",
                email="race@example.org",
                display_name="Race",
                email_verified=True,
            ),
            config=config,
            clock=lambda: NOW,
        )

    # Também cobre IntegrityError no vínculo de conta existente
    session.rollback()
    auth_service.register_account(
        session,
        email="race-link@example.org",
        password="SenhaForte!1",
        display_name="Race Link",
        clock=lambda: NOW,
    )
    cred_link = session.scalar(
        select(UserCredential).where(
            UserCredential.canonical_email == "race-link@example.org"
        )
    )
    assert cred_link is not None
    user_link = session.get(User, cred_link.user_id)
    assert user_link is not None
    user_link.state = AccountState.ACTIVE
    cred_link.email_verified_at = NOW
    session.commit()
    with pytest.raises(GoogleOAuthError):
        auth_google.authenticate_or_register_google(
            session,
            identity=GoogleUserIdentity(
                subject="sub-race-link",
                email="race-link@example.org",
                display_name="Race Link",
                email_verified=True,
            ),
            config=config,
            clock=lambda: NOW,
        )


def test_callback_usa_cliente_httpx_real_quando_nao_ha_override(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def boom(*args: object, **kwargs: object) -> GoogleUserIdentity:
        raise GoogleOAuthError("failed")

    monkeypatch.setattr(auth_google.HttpxGoogleOAuthClient, "exchange_and_verify", boom)
    start = client.get("/api/auth/google/start", follow_redirects=False)
    state = parse_qs(urlparse(start.headers["location"]).query)["state"][0]
    cb = client.get(
        f"/api/auth/google/callback?code=c&state={state}", follow_redirects=False
    )
    assert cb.status_code == 303
    assert cb.headers["location"] == "/account/login?oauth_error=failed"
