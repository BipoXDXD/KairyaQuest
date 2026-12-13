"""Testes de integração do Turnstile em `/api/auth/providers` e `/api/auth/register`."""

from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_session
from kairyaquest.main import app
from kairyaquest.modules.users.auth_errors import TurnstileVerificationError
from kairyaquest.modules.users.auth_models import EmailIntention, UserCredential

NOW = datetime(2026, 12, 13, 12, 0, tzinfo=UTC)
ORIGIN = "https://study.example.org"
SITEKEY = "0x4AAAAAAA_integration_sitekey"
SECRET = "turnstile-integration-secret"
PASSWORD = "CredencialEstudoForte!1"


class FakeTurnstileClient:
    def __init__(self, *, reject: bool = False) -> None:
        self.reject = reject
        self.calls: list[dict[str, object]] = []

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
        self.calls.append(
            {
                "token": token,
                "secret": secret,
                "expected_hostname": expected_hostname,
                "expected_action": expected_action,
                "remote_ip": remote_ip,
                "timeout_seconds": timeout_seconds,
            }
        )
        if self.reject:
            raise TurnstileVerificationError


@pytest.fixture
def turnstile_client(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> Iterator[TestClient]:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_TRUSTED_PROXY_IPS", '["172.16.13.200"]')
    monkeypatch.setenv("KAIRYAQUEST_AUTH_TURNSTILE_ENABLED", "true")
    monkeypatch.setenv("KAIRYAQUEST_AUTH_TURNSTILE_SITE_KEY", SITEKEY)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_TURNSTILE_SECRET_KEY", SECRET)
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: lambda: NOW
    try:
        with TestClient(
            app, base_url=ORIGIN, client=("172.16.13.200", 50000)
        ) as client:
            yield client
    finally:
        app.dependency_overrides.pop(get_session, None)
        app.dependency_overrides.pop(get_clock, None)
        if hasattr(app.state, "turnstile_client"):
            delattr(app.state, "turnstile_client")


def _csrf(client: TestClient) -> str:
    res = client.get("/api/auth/csrf")
    assert res.status_code == 200
    return str(res.json()["csrf_token"])


def test_providers_expoe_sitekey_sem_segredo_e_desligado_aceita_sem_token(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_TURNSTILE_ENABLED", "false")
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: lambda: NOW
    try:
        with TestClient(app, base_url=ORIGIN) as client:
            providers = client.get("/api/auth/providers")
            assert providers.status_code == 200
            assert providers.json() == {"google": False, "turnstile_site_key": None}

            csrf = _csrf(client)
            res = client.post(
                "/api/auth/register",
                headers={"Origin": ORIGIN, "X-CSRF-Token": csrf},
                json={
                    "email": "sem.turnstile@example.org",
                    "password": PASSWORD,
                    "display_name": "Sem Turnstile",
                },
            )
            assert res.status_code == 202
            assert res.json() == {"status": "accepted"}
            assert len(session.scalars(select(UserCredential)).all()) == 1
    finally:
        app.dependency_overrides.pop(get_session, None)
        app.dependency_overrides.pop(get_clock, None)


def test_providers_com_turnstile_ligado_expoe_apenas_sitekey(
    turnstile_client: TestClient, session: Session
) -> None:
    res = turnstile_client.get("/api/auth/providers")
    assert res.status_code == 200
    assert res.json() == {"google": False, "turnstile_site_key": SITEKEY}
    assert SECRET not in res.text

    # Sem override em app.state, HttpxTurnstileClient opera fail-closed no loopback
    csrf = _csrf(turnstile_client)
    blocked = turnstile_client.post(
        "/api/auth/register",
        headers={"Origin": ORIGIN, "X-CSRF-Token": csrf},
        json={
            "email": "padrao@example.org",
            "password": PASSWORD,
            "display_name": "Padrao",
            "turnstile_token": "token-sem-override",
        },
    )
    assert blocked.status_code == 403
    assert blocked.json()["code"] == "turnstile_failed"
    assert session.scalars(select(UserCredential)).all() == []


def test_register_turnstile_ligado_recusa_sem_token_sem_criar_conta(
    turnstile_client: TestClient, session: Session
) -> None:
    fake = FakeTurnstileClient()
    app.state.turnstile_client = fake
    csrf = _csrf(turnstile_client)
    res = turnstile_client.post(
        "/api/auth/register",
        headers={"Origin": ORIGIN, "X-CSRF-Token": csrf},
        json={
            "email": "sem.token@example.org",
            "password": PASSWORD,
            "display_name": "Sem Token",
        },
    )
    assert res.status_code == 403
    assert res.json()["code"] == "turnstile_failed"
    assert fake.calls == []
    assert session.scalars(select(UserCredential)).all() == []
    assert session.scalars(select(EmailIntention)).all() == []


def test_register_turnstile_falha_fail_closed_nao_cria_conta_nem_email(
    turnstile_client: TestClient, session: Session
) -> None:
    fake = FakeTurnstileClient(reject=True)
    app.state.turnstile_client = fake
    csrf = _csrf(turnstile_client)
    res = turnstile_client.post(
        "/api/auth/register",
        headers={
            "Origin": ORIGIN,
            "X-CSRF-Token": csrf,
            "X-Forwarded-For": "198.51.100.77",
        },
        json={
            "email": "rejeitado@example.org",
            "password": PASSWORD,
            "display_name": "Rejeitado",
            "turnstile_token": "tok-rejeitado",
        },
    )
    assert res.status_code == 403
    assert res.json()["code"] == "turnstile_failed"
    assert len(fake.calls) == 1
    assert fake.calls[0]["remote_ip"] == "198.51.100.77"
    assert session.scalars(select(UserCredential)).all() == []
    assert session.scalars(select(EmailIntention)).all() == []


def test_register_turnstile_valido_cria_conta_e_passa_parametros_corretos(
    turnstile_client: TestClient, session: Session
) -> None:
    fake = FakeTurnstileClient(reject=False)
    app.state.turnstile_client = fake
    csrf = _csrf(turnstile_client)
    res = turnstile_client.post(
        "/api/auth/register",
        headers={
            "Origin": ORIGIN,
            "X-CSRF-Token": csrf,
            "X-Forwarded-For": "198.51.100.88",
        },
        json={
            "email": "aprovado@example.org",
            "password": PASSWORD,
            "display_name": "Aprovado",
            "turnstile_token": "exemplo-aprovado",
        },
    )
    assert res.status_code == 202
    assert res.json() == {"status": "accepted"}
    assert fake.calls == [
        {
            "token": "exemplo-aprovado",
            "secret": SECRET,
            "expected_hostname": "study.example.org",
            "expected_action": "register",
            "remote_ip": "198.51.100.88",
            "timeout_seconds": 5.0,
        }
    ]
    assert len(session.scalars(select(UserCredential)).all()) == 1
    assert len(session.scalars(select(EmailIntention)).all()) == 1


def test_turnstile_recusado_preserva_cota_email_e_limite_origem_barra_antes(
    turnstile_client: TestClient,
    session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_REQUEST_EMAIL_PER_HOUR", "2")
    monkeypatch.setenv("KAIRYAQUEST_AUTH_REQUEST_ORIGIN_PER_HOUR", "4")
    fake = FakeTurnstileClient(reject=True)
    app.state.turnstile_client = fake
    csrf = _csrf(turnstile_client)
    alvo = "vitima@example.org"

    # 3 falhas Turnstile (acima da cota 2/h de e-mail) nao consomem cota por e-mail
    for idx in range(3):
        res = turnstile_client.post(
            "/api/auth/register",
            headers={"Origin": ORIGIN, "X-CSRF-Token": csrf},
            json={
                "email": alvo,
                "password": PASSWORD,
                "display_name": "Vitima",
                "turnstile_token": f"token-invalido-{idx}",
            },
        )
        assert res.status_code == 403
        assert res.json()["code"] == "turnstile_failed"

    assert len(fake.calls) == 3

    # Na 4a tentativa (ainda dentro de origin=4/h), o token valido cria a conta
    fake.reject = False
    ok_res = turnstile_client.post(
        "/api/auth/register",
        headers={"Origin": ORIGIN, "X-CSRF-Token": csrf},
        json={
            "email": alvo,
            "password": PASSWORD,
            "display_name": "Vitima",
            "turnstile_token": "exemplo-aprovado",
        },
    )
    assert ok_res.status_code == 202
    assert len(fake.calls) == 4
    assert len(session.scalars(select(UserCredential)).all()) == 1

    # Na 5a tentativa, limite de origem barra com 429 ANTES de chamar Turnstile.verify
    limited = turnstile_client.post(
        "/api/auth/register",
        headers={"Origin": ORIGIN, "X-CSRF-Token": csrf},
        json={
            "email": "outro@example.org",
            "password": PASSWORD,
            "display_name": "Outro",
            "turnstile_token": "exemplo-aprovado",
        },
    )
    assert limited.status_code == 429
    assert len(fake.calls) == 4


def test_peer_nao_confiavel_ignora_xff_ao_enviar_remote_ip(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_TRUSTED_PROXY_IPS", '["172.16.13.200"]')
    monkeypatch.setenv("KAIRYAQUEST_AUTH_TURNSTILE_ENABLED", "true")
    monkeypatch.setenv("KAIRYAQUEST_AUTH_TURNSTILE_SITE_KEY", SITEKEY)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_TURNSTILE_SECRET_KEY", SECRET)
    fake = FakeTurnstileClient(reject=False)
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: lambda: NOW
    app.state.turnstile_client = fake
    try:
        with TestClient(
            app, base_url=ORIGIN, client=("198.51.100.5", 50000)
        ) as untrusted_client:
            csrf = _csrf(untrusted_client)
            res = untrusted_client.post(
                "/api/auth/register",
                headers={
                    "Origin": ORIGIN,
                    "X-CSRF-Token": csrf,
                    "X-Forwarded-For": "203.0.113.99",
                },
                json={
                    "email": "spoof@example.org",
                    "password": PASSWORD,
                    "display_name": "Spoof",
                    "turnstile_token": "exemplo-aprovado",
                },
            )
            assert res.status_code == 202
            assert fake.calls[0]["remote_ip"] == "198.51.100.5"
    finally:
        app.dependency_overrides.pop(get_session, None)
        app.dependency_overrides.pop(get_clock, None)
        if hasattr(app.state, "turnstile_client"):
            delattr(app.state, "turnstile_client")
