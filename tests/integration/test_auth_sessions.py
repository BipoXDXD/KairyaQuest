"""Sessão HTTP segura e capacidades reais, com PostgreSQL e HTTPS sintético."""

import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_session
from kairyaquest.main import app
from kairyaquest.modules.users import auth_service
from kairyaquest.modules.users.auth_crypto import token_digest
from kairyaquest.modules.users.auth_domain import AccountState, AuthTokenPurpose
from kairyaquest.modules.users.auth_models import (
    AuthRateBucket,
    AuthSession,
    UserCredential,
)
from kairyaquest.modules.users.models import User

NOW = datetime(2026, 12, 5, 12, tzinfo=UTC)
PASSWORD = "uma frase longa e exclusiva"
ORIGIN = "https://study.example.org"
COOKIE = "__Host-kairyaquest-session"
PRE_COOKIE = "__Host-kairyaquest-preauth"


@pytest.fixture
def now() -> list[datetime]:
    return [NOW]


@pytest.fixture
def client(
    session: Session, monkeypatch: pytest.MonkeyPatch, now: list[datetime]
) -> Iterator[TestClient]:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: lambda: now[0]
    try:
        with TestClient(app, base_url=ORIGIN) as result:
            yield result
    finally:
        app.dependency_overrides.pop(get_session, None)
        app.dependency_overrides.pop(get_clock, None)


def csrf(client: TestClient) -> str:
    response = client.get("/api/auth/csrf")
    assert response.status_code == 200, response.text
    return str(response.json()["csrf_token"])


def mutation(
    client: TestClient, path: str, data: Any, *, token: str | None = None
) -> Any:
    return client.post(
        "/api/auth/" + path,
        json=data,
        headers={"Origin": ORIGIN, "X-CSRF-Token": token or csrf(client)},
    )


def active(session: Session, email: str = "person@example.org") -> UserCredential:
    auth_service.register_account(
        session,
        email=email,
        password=PASSWORD,
        display_name="Estudante",
        clock=lambda: NOW,
    )
    credential = session.scalars(
        select(UserCredential).where(UserCredential.canonical_email == email)
    ).one()
    user = session.get(User, credential.user_id)
    assert user is not None
    user.state = AccountState.ACTIVE
    credential.email_verified_at = NOW
    session.flush()
    return credential


def login(client: TestClient, email: str = "person@example.org") -> dict[str, Any]:
    response = mutation(client, "login", {"email": email, "password": PASSWORD})
    assert response.status_code == 200, response.text
    return dict(response.json())


def test_csrf_cookie_seguro_e_prelogin_rotacionado(
    client: TestClient, session: Session
) -> None:
    active(session)
    old_csrf = csrf(client)
    pre = client.cookies[PRE_COOKIE]
    result = mutation(
        client,
        "login",
        {"email": "person@example.org", "password": PASSWORD},
        token=old_csrf,
    )
    assert result.status_code == 200
    for header in result.headers.get_list("set-cookie"):
        assert "Secure" in header and "HttpOnly" in header
        assert "SameSite=lax" in header and "Path=/" in header
        assert "Domain=" not in header
    assert PRE_COOKIE not in client.cookies
    secret = client.cookies[COOKIE]
    assert secret != pre
    row = session.scalars(select(AuthSession)).one()
    assert row.auth_secret_hash == token_digest(secret)
    capacity = result.json()["pending_revocation"]
    assert row.revocation_secret_hash == token_digest(capacity["revocation_token"])
    assert capacity["revocation_token"] != secret
    assert row.expires_at == NOW + timedelta(days=30)
    assert row.idle_expires_at == NOW + timedelta(days=7)
    assert "secret" not in result.text and secret not in result.text
    assert mutation(client, "logout", {}, token=old_csrf).status_code == 403
    assert client.get("/api/me").status_code == 200


def test_me_unico_autenticado_com_dto_completo(
    client: TestClient, session: Session
) -> None:
    assert client.get("/api/me").status_code == 401
    credential = active(session)
    result = login(client)
    me = client.get("/api/me")
    assert me.status_code == 200
    assert me.json() == result["account"]
    assert set(me.json()) == {
        "display_name",
        "locale",
        "account_id",
        "session_id",
        "email",
        "email_verified",
        "offline_until",
    }
    assert me.json()["email"] == "person@example.org"
    assert me.json()["email_verified"] is True
    assert me.json()["offline_until"] == "2026-12-06T12:00:00Z"
    user = session.get(User, credential.user_id)
    assert user is not None and user.id != 1


def test_primeiro_cadastro_http_nao_adota_legado(
    client: TestClient, session: Session
) -> None:
    legacy = session.get(User, 1)
    assert legacy is not None
    legacy_id = legacy.account_id
    response = mutation(
        client,
        "register",
        {"email": "new@example.org", "password": PASSWORD, "display_name": "Nova"},
    )
    assert response.status_code == 202 and response.json() == {"status": "accepted"}
    credential = session.scalars(select(UserCredential)).one()
    assert credential.user_id != 1
    assert legacy.account_id == legacy_id and legacy.state == AccountState.LEGACY
    assert (
        mutation(
            client, "login", {"email": "new@example.org", "password": PASSWORD}
        ).status_code
        == 401
    )
    assert client.get("/api/me").status_code == 401


@pytest.mark.parametrize(
    "origin", [None, "null", "https://evil.example", ORIGIN + "/", ORIGIN + ".evil"]
)
def test_origem_exata_antes_de_escritas(
    client: TestClient, session: Session, origin: str | None
) -> None:
    token = csrf(client)
    headers = {"X-CSRF-Token": token}
    if origin is not None:
        headers["Origin"] = origin
    response = client.post(
        "/api/auth/register",
        json={"email": "new@example.org", "password": PASSWORD, "display_name": "Nova"},
        headers=headers,
    )
    assert response.status_code == 403
    assert session.scalar(select(func.count()).select_from(UserCredential)) == 0
    assert session.scalar(select(func.count()).select_from(AuthRateBucket)) == 0


@pytest.mark.parametrize("token", [None, "bad", "a.b", "x" * 300])
def test_csrf_invalido_recusado(client: TestClient, token: str | None) -> None:
    csrf(client)
    headers = {"Origin": ORIGIN}
    if token is not None:
        headers["X-CSRF-Token"] = token
    assert client.post("/api/auth/logout", json={}, headers=headers).status_code == 403


def test_json_obrigatorio_antes_do_banco(client: TestClient) -> None:
    response = client.post(
        "/api/auth/register",
        content="email=person@example.org",
        headers={"Origin": ORIGIN, "Content-Type": "application/x-www-form-urlencoded"},
    )
    assert response.status_code == 415


def test_pending_logout_a_nao_altera_cookie_ou_sessao_b(
    client: TestClient, session: Session
) -> None:
    active(session)
    active(session, "other@example.org")
    first = login(client)
    second = login(client, "other@example.org")
    cookie_b = client.cookies[COOKIE]
    response = client.post(
        "/api/auth/pending-logout",
        json={
            k: v for k, v in first["pending_revocation"].items() if k != "expires_at"
        },
        headers={
            "Origin": ORIGIN,
            "X-CSRF-Token": "ignored",
            "X-Session-ID": str(uuid4()),
        },
    )
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert response.headers.get_list("set-cookie") == []
    assert client.cookies[COOKIE] == cookie_b
    assert client.get("/api/me").json()["account_id"] == second["account"]["account_id"]
    rows = session.scalars(select(AuthSession)).all()
    assert len(rows) == 2
    revoked = [row for row in rows if row.revoked_at is not None]
    assert [str(row.id) for row in revoked] == [first["account"]["session_id"]]
    repeat = client.post(
        "/api/auth/pending-logout",
        json={
            "session_id": first["account"]["session_id"],
            "revocation_token": first["pending_revocation"]["revocation_token"],
        },
        headers={"Origin": ORIGIN},
    )
    assert repeat.status_code == 200
    assert repeat.headers.get_list("set-cookie") == []


def test_pending_capacidade_invalida_inexistente_mesma_recusa(
    client: TestClient, session: Session
) -> None:
    active(session)
    result = login(client)
    cookie = client.cookies[COOKIE]
    responses = [
        client.post(
            "/api/auth/pending-logout",
            json={"session_id": identifier, "revocation_token": "invalid"},
            headers={"Origin": ORIGIN},
        )
        for identifier in [result["account"]["session_id"], str(uuid4())]
    ]
    assert responses[0].status_code == responses[1].status_code == 401
    assert responses[0].json() == responses[1].json()
    assert all(response.headers.get_list("set-cookie") == [] for response in responses)
    client.cookies.set(
        COOKIE,
        result["pending_revocation"]["revocation_token"],
        domain="study.example.org",
        path="/",
    )
    assert client.get("/api/me").status_code == 401
    client.cookies.set(COOKIE, cookie, domain="study.example.org", path="/")
    assert client.get("/api/me").status_code == 200


def test_header_de_contexto_nunca_autentica_ou_renova(
    client: TestClient, session: Session, now: list[datetime]
) -> None:
    active(session)
    result = login(client)
    row = session.scalars(select(AuthSession)).one()
    now[0] += timedelta(hours=2)
    for path in ["/api/me", "/api/auth/sessions"]:
        response = client.get(path, headers={"X-Session-ID": str(uuid4())})
        assert (
            response.status_code == 409 and response.json()["code"] == "session_changed"
        )
        assert "person@example.org" not in response.text
    session.refresh(row)
    assert row.last_seen_at == NOW
    client.cookies.clear()
    assert (
        client.get(
            "/api/me", headers={"X-Session-ID": result["account"]["session_id"]}
        ).status_code
        == 401
    )


def test_listagem_e_revogacao_somente_proprias(
    client: TestClient, session: Session
) -> None:
    active(session)
    active(session, "other@example.org")
    first = login(client)
    other = login(client, "other@example.org")
    current = login(client)
    listed = client.get("/api/auth/sessions").json()["sessions"]
    assert {x["session_id"] for x in listed} == {
        first["account"]["session_id"],
        current["account"]["session_id"],
    }
    assert [x["session_id"] for x in listed if x["current"]] == [
        current["account"]["session_id"]
    ]
    assert set(listed[0]) == {
        "session_id",
        "created_at",
        "last_seen_at",
        "idle_expires_at",
        "expires_at",
        "current",
    }
    headers = {
        "Origin": ORIGIN,
        "X-CSRF-Token": csrf(client),
        "Content-Type": "application/json",
    }
    denied = [
        client.delete("/api/auth/sessions/" + sid, headers=headers)
        for sid in [other["account"]["session_id"], str(uuid4())]
    ]
    assert denied[0].status_code == denied[1].status_code == 404
    assert denied[0].json() == denied[1].json()
    assert (
        client.delete(
            "/api/auth/sessions/" + first["account"]["session_id"], headers=headers
        ).status_code
        == 200
    )
    assert len(client.get("/api/auth/sessions").json()["sessions"]) == 1
    assert mutation(client, "logout-all", {}).status_code == 200
    assert client.get("/api/me").status_code == 401


@pytest.mark.parametrize("days", [7, 30])
def test_expiracao_na_fronteira(
    client: TestClient, session: Session, now: list[datetime], days: int
) -> None:
    active(session)
    login(client)
    now[0] += timedelta(days=days)
    assert client.get("/api/me").status_code == 401


def test_renovacao_idle_limita_offline_a_absoluta(
    client: TestClient, session: Session, now: list[datetime]
) -> None:
    active(session)
    login(client)
    row = session.scalars(select(AuthSession)).one()
    for day in [6, 12, 18, 24, 29]:
        now[0] = NOW + timedelta(days=day, hours=23)
        response = client.get("/api/me")
        assert response.status_code == 200
    assert response.json()["offline_until"] == "2027-01-04T12:00:00Z"
    session.refresh(row)
    assert row.idle_expires_at == row.expires_at
    now[0] = NOW + timedelta(days=30)
    assert client.get("/api/me").status_code == 401


def test_reset_http_revoga_todas_sessoes_sem_login_automatico(
    client: TestClient, session: Session
) -> None:
    cred = active(session)
    login(client)
    login(client)
    token = auth_service.issue_token(
        session,
        user_id=cred.user_id,
        purpose=AuthTokenPurpose.PASSWORD_RESET,
        credential_generation=1,
        clock=lambda: NOW,
    )
    assert token is not None
    response = mutation(
        client,
        "password-reset/confirm",
        {"token": token, "password": "outra frase longa e exclusiva"},
    )
    assert response.status_code == 200
    assert client.get("/api/me").status_code == 401
    assert all(x.revoked_at == NOW for x in session.scalars(select(AuthSession)))
    assert (
        mutation(
            client, "password-reset/confirm", {"token": token, "password": PASSWORD}
        ).status_code
        == 400
    )


def test_abuso_login_persistido_mesmo_com_credencial_errada(
    client: TestClient, session: Session
) -> None:
    active(session)
    for _ in range(5):
        assert (
            mutation(
                client,
                "login",
                {"email": "person@example.org", "password": "senha incorreta extensa"},
            ).status_code
            == 401
        )
    response = mutation(
        client, "login", {"email": "person@example.org", "password": PASSWORD}
    )
    assert response.status_code == 429 and response.headers["Retry-After"] == "60"
    assert response.json()["code"] == "auth_rate_limited"
    assert session.scalar(select(func.count()).select_from(AuthSession)) == 0
    assert (
        session.scalar(
            select(AuthRateBucket.count).where(AuthRateBucket.scope == "login.email")
        )
        == 5
    )


@pytest.mark.parametrize(
    "path,body",
    [
        ("login", {"email": "PRIVATE_EMAIL", "password": "PRIVATE_PASSWORD"}),
        (
            "register",
            {
                "email": "person@example.org",
                "password": "P" * 129,
                "display_name": "Nova",
                "PRIVATE_EXTRA": "PRIVATE_VALUE",
            },
        ),
        ("password-reset/confirm", {"token": "PRIVATE_TOKEN", "password": "short"}),
        (
            "pending-logout",
            {
                "session_id": "PRIVATE_SESSION",
                "revocation_token": "PRIVATE_CAPABILITY",
                "csrf": "PRIVATE_CSRF",
            },
        ),
    ],
)
def test_422_auth_nao_ecoa_entradas_ou_contexto(
    client: TestClient, path: str, body: dict[str, Any]
) -> None:
    response = mutation(client, path, body)
    assert response.status_code == 422
    assert all(
        x not in response.text
        for x in [
            "PRIVATE_",
            "person@example.org",
            "P" * 129,
            "short",
            '"input"',
            '"ctx"',
        ]
    )


def test_json_malformado_nao_ecoa_corpo(client: TestClient) -> None:
    response = client.post(
        "/api/auth/login",
        content='{"PRIVATE_BODY":',
        headers={
            "Content-Type": "application/json",
            "Origin": ORIGIN,
            "X-CSRF-Token": csrf(client),
        },
    )
    assert response.status_code == 422 and "PRIVATE_BODY" not in response.text


def test_logout_idempotente_cookie_expirado_e_inexistente(
    client: TestClient, session: Session
) -> None:
    active(session)
    result = login(client)
    secret = client.cookies[COOKIE]
    first = mutation(client, "logout", {})
    assert first.status_code == 200 and COOKIE not in client.cookies
    row = session.get(AuthSession, UUID(result["account"]["session_id"]))
    assert row is not None and row.revoked_at == NOW
    client.cookies.set(COOKIE, secret, domain="study.example.org", path="/")
    assert mutation(client, "logout", {}).status_code == 200
    assert mutation(client, "logout", {}).status_code == 200
    assert row.revoked_at == NOW


def test_delete_atual_limpa_cookie_e_repetir_revogacao_propria_e_idempotente(
    client: TestClient, session: Session
) -> None:
    active(session)
    first = login(client)
    second = login(client)
    headers = {
        "Origin": ORIGIN,
        "X-CSRF-Token": csrf(client),
        "Content-Type": "application/json",
    }
    old_url = "/api/auth/sessions/" + first["account"]["session_id"]
    assert client.delete(old_url, headers=headers).status_code == 200
    assert client.delete(old_url, headers=headers).status_code == 200
    response = client.delete(
        "/api/auth/sessions/" + second["account"]["session_id"], headers=headers
    )
    assert response.status_code == 200
    assert COOKIE not in client.cookies
    assert client.get("/api/me").status_code == 401


def test_confirmacao_http_e_reenvios_genericos(
    client: TestClient, session: Session
) -> None:
    mutation(
        client,
        "register",
        {
            "email": "person@example.org",
            "password": PASSWORD,
            "display_name": "Estudante",
        },
    )
    cred = session.scalars(select(UserCredential)).one()
    for path in ["email-verification/request", "password-reset/request"]:
        known = mutation(client, path, {"email": "person@example.org"})
        unknown = mutation(client, path, {"email": "unknown@example.org"})
        assert known.status_code == unknown.status_code == 202
        assert known.json() == unknown.json() == {"status": "accepted"}
    token = auth_service.issue_token(
        session,
        user_id=cred.user_id,
        purpose=AuthTokenPurpose.EMAIL_VERIFICATION,
        credential_generation=1,
        clock=lambda: NOW,
    )
    assert token is not None
    confirmed = mutation(client, "email-verification/confirm", {"token": token})
    assert confirmed.status_code == 200 and confirmed.json() == {"status": "ok"}
    assert COOKIE not in client.cookies
    assert client.get("/api/me").status_code == 401
    assert (
        mutation(client, "email-verification/confirm", {"token": token}).status_code
        == 400
    )
    assert login(client)["account"]["email_verified"] is True


def test_sem_cookie_csrf_nao_cria_recursos(
    client: TestClient, session: Session
) -> None:
    response = client.post(
        "/api/auth/register",
        json={
            "email": "person@example.org",
            "password": PASSWORD,
            "display_name": "Estudante",
        },
        headers={"Origin": ORIGIN, "X-CSRF-Token": "anything"},
    )
    assert response.status_code == 403
    assert session.scalar(select(func.count()).select_from(AuthRateBucket)) == 0


@pytest.mark.parametrize("variant", ["future", "expired", "timestamp", "forged"])
def test_csrf_prazo_e_assinatura_reais(
    client: TestClient, now: list[datetime], variant: str
) -> None:
    token = csrf(client)
    if variant == "future":
        now[0] -= timedelta(seconds=1)
    elif variant == "expired":
        now[0] += timedelta(seconds=1800)
    elif variant == "timestamp":
        token = "bad." + token.split(".", 1)[1]
    else:
        token = token[:-1] + ("0" if token[-1] != "0" else "1")
    assert (
        mutation(
            client,
            "register",
            {
                "email": "person@example.org",
                "password": PASSWORD,
                "display_name": "Nova",
            },
            token=token,
        ).status_code
        == 403
    )


def test_expected_session_antes_do_patch_e_revogacao(
    client: TestClient, session: Session, now: list[datetime]
) -> None:
    cred = active(session)
    result = login(client)
    now[0] += timedelta(hours=1)
    headers = {
        "Origin": ORIGIN,
        "X-CSRF-Token": csrf(client),
        "Content-Type": "application/json",
        "X-Session-ID": str(uuid4()),
    }
    assert (
        client.patch("/api/me", json={"locale": "en"}, headers=headers).status_code
        == 409
    )
    assert (
        client.delete(
            "/api/auth/sessions/" + result["account"]["session_id"], headers=headers
        ).status_code
        == 409
    )
    assert client.post("/api/auth/logout", json={}, headers=headers).status_code == 409
    row = session.scalars(select(AuthSession)).one()
    session.refresh(row)
    assert row.last_seen_at == NOW and row.revoked_at is None
    user = session.get(User, cred.user_id)
    assert user is not None and user.locale is None
    me = client.get(
        "/api/me", headers={"X-Session-ID": result["account"]["session_id"]}
    )
    assert me.status_code == 200


def test_cookie_muito_grande_nao_autentica(client: TestClient) -> None:
    client.cookies.set(COOKIE, "x" * 129, domain="study.example.org", path="/")
    assert client.get("/api/me").status_code == 401


def test_login_desconhecido_desabilitado_e_nao_verificado_genericos(
    client: TestClient, session: Session
) -> None:
    unknown = mutation(
        client, "login", {"email": "unknown@example.org", "password": PASSWORD}
    )
    cred = active(session)
    user = session.get(User, cred.user_id)
    assert user is not None
    user.state = AccountState.DISABLED
    disabled = mutation(
        client, "login", {"email": "person@example.org", "password": PASSWORD}
    )
    user.state = AccountState.ACTIVE
    cred.email_verified_at = None
    unverified = mutation(
        client, "login", {"email": "person@example.org", "password": PASSWORD}
    )
    assert unknown.status_code == disabled.status_code == unverified.status_code == 401
    assert unknown.json() == disabled.json() == unverified.json()
    assert session.scalar(select(func.count()).select_from(AuthSession)) == 0


@pytest.mark.parametrize("change", ["generation", "disabled", "unverified"])
def test_sessao_inelegivel_recusada(
    client: TestClient, session: Session, change: str
) -> None:
    cred = active(session)
    login(client)
    if change == "generation":
        cred.security_generation += 1
    elif change == "unverified":
        cred.email_verified_at = None
    else:
        user = session.get(User, cred.user_id)
        assert user is not None
        user.state = AccountState.DISABLED
    session.flush()
    assert client.get("/api/me").status_code == 401


def test_pending_capacidade_expirada_recusada_sem_cookie(
    client: TestClient, session: Session, now: list[datetime]
) -> None:
    active(session)
    result = login(client)
    now[0] += timedelta(days=30)
    response = client.post(
        "/api/auth/pending-logout",
        json={
            "session_id": result["account"]["session_id"],
            "revocation_token": result["pending_revocation"]["revocation_token"],
        },
        headers={"Origin": ORIGIN},
    )
    assert response.status_code == 401
    assert response.headers.get_list("set-cookie") == []
    assert session.scalars(select(AuthSession)).one().revoked_at is None


def test_listagem_omite_sessoes_expiradas(
    client: TestClient, session: Session, now: list[datetime]
) -> None:
    active(session)
    first = login(client)
    now[0] += timedelta(days=7)
    second = login(client)
    listed = client.get("/api/auth/sessions").json()["sessions"]
    assert [x["session_id"] for x in listed] == [second["account"]["session_id"]]
    assert first["account"]["session_id"] not in str(listed)


def test_csrf_e_login_recusam_contexto_de_outra_sessao_antes_de_dados(
    client: TestClient, session: Session
) -> None:
    active(session)
    login(client)
    headers = {"X-Session-ID": str(uuid4())}
    response = client.get("/api/auth/csrf", headers=headers)
    assert response.status_code == 409
    assert "csrf_token" not in response.text
    token = csrf(client)
    response = client.post(
        "/api/auth/login",
        json={"email": "person@example.org", "password": PASSWORD},
        headers={**headers, "Origin": ORIGIN, "X-CSRF-Token": token},
    )
    assert response.status_code == 409
    assert session.scalar(select(func.count()).select_from(AuthSession)) == 1
    assert (
        session.scalar(
            select(AuthRateBucket.count).where(AuthRateBucket.scope == "login.email")
        )
        == 1
    )


def test_senha_unicode_invalida_e_422_sem_eco(client: TestClient) -> None:
    response = client.post(
        "/api/auth/register",
        content=json.dumps(
            {
                "email": "person@example.org",
                "password": "PRIVATE_PASSWORD" + "\ud800",
                "display_name": "Nova",
            }
        ),
        headers={
            "Origin": ORIGIN,
            "Content-Type": "application/json",
            "X-CSRF-Token": csrf(client),
        },
    )
    assert response.status_code == 422
    assert "PRIVATE_PASSWORD" not in response.text


def test_csrf_com_contexto_correto_nao_renova_e_header_sem_cookie_nao_autentica(
    client: TestClient, session: Session, now: list[datetime]
) -> None:
    active(session)
    result = login(client)
    now[0] += timedelta(hours=1)
    response = client.get(
        "/api/auth/csrf", headers={"X-Session-ID": result["account"]["session_id"]}
    )
    assert response.status_code == 200
    assert session.scalars(select(AuthSession)).one().last_seen_at == NOW
    client.cookies.clear()
    assert (
        client.get(
            "/api/auth/csrf", headers={"X-Session-ID": result["account"]["session_id"]}
        ).status_code
        == 401
    )


def test_csrf_sessao_nao_vence_no_prazo_da_pre_sessao(
    client: TestClient, session: Session, now: list[datetime]
) -> None:
    active(session)
    result = login(client)
    now[0] += timedelta(hours=1)
    assert mutation(client, "logout", {}, token=result["csrf_token"]).status_code == 200


def test_limites_request_por_email_e_origem_nao_confiavel(
    client: TestClient, session: Session
) -> None:
    for _ in range(3):
        assert (
            mutation(
                client, "password-reset/request", {"email": "person@example.org"}
            ).status_code
            == 202
        )
    response = mutation(
        client, "password-reset/request", {"email": "person@example.org"}
    )
    assert response.status_code == 429 and response.headers["Retry-After"] == "3600"
    # Um X-Forwarded-For arbitrário não reinicia o orçamento da conexão real.
    for i in range(16):
        assert (
            client.post(
                "/api/auth/password-reset/request",
                json={"email": f"other{i}@example.org"},
                headers={
                    "Origin": ORIGIN,
                    "X-CSRF-Token": csrf(client),
                    "X-Forwarded-For": f"203.0.113.{i + 1}",
                },
            ).status_code
            == 202
        )
    response = mutation(client, "password-reset/request", {"email": "last@example.org"})
    assert response.status_code == 429
    assert session.scalar(select(func.count()).select_from(UserCredential)) == 0
    buckets = session.scalars(select(AuthRateBucket)).all()
    assert all("example.org" not in row.key_hash for row in buckets)


def test_recusa_http_persiste_abuso_em_transacao_separada(
    client: TestClient, banco_migrado: Engine
) -> None:
    from sqlalchemy import delete

    from kairyaquest.modules.users.auth_abuse import pseudonymize_identifier

    email = f"missing-{uuid4().hex}@example.org"
    origin = "192.0.2.123"
    email_key = pseudonymize_identifier(email, secret=b"a" * 32)
    origin_key = pseudonymize_identifier(origin, secret=b"a" * 32)
    prior = app.dependency_overrides[get_session]

    def request_session() -> Iterator[Session]:
        with Session(bind=banco_migrado, expire_on_commit=False) as unit:
            yield unit

    app.dependency_overrides[get_session] = request_session
    try:
        with TestClient(app, base_url=ORIGIN, client=(origin, 4321)) as http:
            assert (
                mutation(
                    http, "login", {"email": email, "password": PASSWORD}
                ).status_code
                == 401
            )
        with Session(bind=banco_migrado) as verification:
            bucket = verification.scalar(
                select(AuthRateBucket).where(
                    AuthRateBucket.scope == "login.email",
                    AuthRateBucket.key_hash == email_key,
                )
            )
            assert bucket is not None and bucket.count == 1
            assert (
                verification.scalar(
                    select(UserCredential).where(
                        UserCredential.canonical_email == email
                    )
                )
                is None
            )
    finally:
        app.dependency_overrides[get_session] = prior
        with Session(bind=banco_migrado) as cleanup:
            cleanup.execute(
                delete(AuthRateBucket).where(
                    AuthRateBucket.scope.in_(["login.email", "login.origin"]),
                    AuthRateBucket.key_hash.in_([email_key, origin_key]),
                )
            )
            cleanup.commit()


@pytest.mark.parametrize(
    "kind", ["unknown", "disabled", "pending", "unverified", "wrong", "valid"]
)
def test_login_tem_uma_verificacao_kdf_real_por_tentativa(
    client: TestClient, session: Session, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    from argon2 import PasswordHasher, extract_parameters

    credential = active(session)
    user = session.get(User, credential.user_id)
    assert user is not None
    if kind == "disabled":
        user.state = AccountState.DISABLED
    elif kind == "pending":
        user.state = AccountState.PENDING_VERIFICATION
        credential.email_verified_at = None
    elif kind == "unverified":
        credential.email_verified_at = None
    session.flush()
    hashes: list[str] = []
    verifications: list[tuple[int, int, int, int, int, int, str]] = []
    real_hash = PasswordHasher.hash
    real_verify = PasswordHasher.verify

    def observe_hash(
        hasher: PasswordHasher, password: str | bytes, *, salt: bytes | None = None
    ) -> str:
        hashes.append("hash")
        return real_hash(hasher, password, salt=salt)

    def observe_verify(
        hasher: PasswordHasher, encoded: str | bytes, password: str | bytes
    ) -> bool:
        params = extract_parameters(
            encoded.decode("ascii") if isinstance(encoded, bytes) else encoded
        )
        verifications.append(
            (
                params.version,
                params.memory_cost,
                params.time_cost,
                params.parallelism,
                params.salt_len,
                params.hash_len,
                params.type.name,
            )
        )
        # Executa a derivação/verificação Argon2 verdadeira, inclusive a falha.
        return real_verify(hasher, encoded, password)

    monkeypatch.setattr(PasswordHasher, "hash", observe_hash)
    monkeypatch.setattr(PasswordHasher, "verify", observe_verify)
    email = "unknown@example.org" if kind == "unknown" else "person@example.org"
    password = "outra frase longa incorreta" if kind == "wrong" else PASSWORD
    response = mutation(client, "login", {"email": email, "password": password})
    assert response.status_code == (200 if kind == "valid" else 401)
    if kind != "valid":
        assert response.json() == {
            "detail": "autenticacao necessaria",
            "code": "authentication_required",
        }
        assert email not in response.text and password not in response.text
    count = session.scalar(select(func.count()).select_from(AuthSession))
    assert count == (1 if kind == "valid" else 0)
    buckets = session.scalars(
        select(AuthRateBucket).where(
            AuthRateBucket.scope.in_(["login.email", "login.origin"])
        )
    ).all()
    assert len(buckets) == 2 and [x.count for x in buckets] == [1, 1]
    assert verifications == [(19, 19456, 2, 1, 16, 32, "ID")]
    assert hashes == []
