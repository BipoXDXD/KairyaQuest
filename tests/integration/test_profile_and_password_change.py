"""B1.3: `PATCH /api/me` (display_name + locale) e `POST /api/auth/password/change`."""

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_session
from kairyaquest.main import app
from kairyaquest.modules.users import auth_service
from kairyaquest.modules.users.auth_crypto import verify_password
from kairyaquest.modules.users.auth_dependencies import get_auth_configuration
from kairyaquest.modules.users.auth_domain import AccountState, AuthTokenPurpose
from kairyaquest.modules.users.auth_models import UserCredential
from kairyaquest.modules.users.models import User

AGORA = datetime(2026, 12, 6, 15, 0, tzinfo=UTC)
ORIGEM = "https://study.example.org"
SENHA_ATUAL = "frase longa inicial da conta"
NOVA_SENHA = "frase longa renovada da conta"


class Relogio:
    def __init__(self, inicial: datetime) -> None:
        self.atual = inicial

    def __call__(self) -> datetime:
        return self.atual


@pytest.fixture
def relogio() -> Relogio:
    return Relogio(AGORA)


@pytest.fixture
def auth_config() -> ConfiguracaoDeAuth:
    return ConfiguracaoDeAuth(
        _env_file=None,
        auth_public_origin=ORIGEM,
        auth_csrf_secret="c" * 32,
        auth_abuse_secret="a" * 32,
        auth_request_email_per_hour=3,
        auth_request_origin_per_hour=20,
    )


@pytest.fixture
def conta_ativa(session: Session) -> UserCredential:
    auth_service.register_account(
        session,
        email="perfil@example.org",
        password=SENHA_ATUAL,
        display_name="Estudante",
        clock=lambda: AGORA,
    )
    cred = session.scalars(
        select(UserCredential).where(
            UserCredential.canonical_email == "perfil@example.org"
        )
    ).one()
    user = session.get(User, cred.user_id)
    assert user is not None
    user.state = AccountState.ACTIVE
    cred.email_verified_at = AGORA
    session.flush()
    return cred


def _novo_cliente(
    session: Session, relogio: Relogio, config: ConfiguracaoDeAuth
) -> TestClient:
    c = TestClient(app, base_url=ORIGEM)
    c.headers.update({"Origin": ORIGEM})
    return c


def _login_cliente(
    c: TestClient, *, email: str = "perfil@example.org", password: str = SENHA_ATUAL
) -> dict[str, Any]:
    csrf = c.get("/api/auth/csrf").json()["csrf_token"]
    resp = c.post(
        "/api/auth/login",
        json={"email": email, "password": password},
        headers={"Origin": ORIGEM, "X-CSRF-Token": csrf},
    )
    assert resp.status_code == 200, resp.text
    c.headers["X-CSRF-Token"] = resp.json()["csrf_token"]
    return dict(resp.json())


@pytest.fixture
def overrides(
    session: Session, relogio: Relogio, auth_config: ConfiguracaoDeAuth
) -> Iterator[None]:
    anteriores = app.dependency_overrides.copy()
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: relogio
    app.dependency_overrides[get_auth_configuration] = lambda: auth_config
    try:
        yield
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)


# ---------------------------------------------------------------------------
# PATCH /api/me (display_name + locale)
# ---------------------------------------------------------------------------


def test_patch_me_atualiza_display_name_so_e_com_locale(
    overrides: None,
    conta_ativa: UserCredential,
    session: Session,
    relogio: Relogio,
    auth_config: ConfiguracaoDeAuth,
) -> None:
    with _novo_cliente(session, relogio, auth_config) as c:
        _login_cliente(c)

        # So display_name (com espacos para trim; locale segue null)
        r1 = c.patch("/api/me", json={"display_name": "  Ana Silva  "})
        assert r1.status_code == 200, r1.text
        assert r1.json() == {"display_name": "Ana Silva", "locale": None}

        # So locale (preserva display_name)
        r2 = c.patch("/api/me", json={"locale": "en"})
        assert r2.status_code == 200, r2.text
        assert r2.json() == {"display_name": "Ana Silva", "locale": "en"}

        # Ambos juntos no limite de 80 caracteres apos trim
        nome_80 = "A" * 80
        r3 = c.patch(
            "/api/me",
            json={"display_name": f"  {nome_80}  ", "locale": "pt-BR"},
        )
        assert r3.status_code == 200, r3.text
        assert r3.json() == {"display_name": nome_80, "locale": "pt-BR"}
        assert c.get("/api/me").json()["display_name"] == nome_80


@pytest.mark.parametrize(
    "corpo",
    [
        {},
        {"display_name": ""},
        {"display_name": "   "},
        {"display_name": None},
        {"display_name": 123},
        {"display_name": "A" * 81},
        {"display_name": "Ana\nSilva"},
        {"display_name": "Ana\tSilva"},
        {"display_name": "Ana\x00Silva"},
        {"display_name": "Ana\x7fSilva"},
        {"display_name": "\rAna"},
        {"locale": None, "display_name": "Ana"},
    ],
)
def test_patch_me_rejeita_payload_invalido_com_422(
    overrides: None,
    conta_ativa: UserCredential,
    session: Session,
    relogio: Relogio,
    auth_config: ConfiguracaoDeAuth,
    corpo: dict[str, Any],
) -> None:
    with _novo_cliente(session, relogio, auth_config) as c:
        _login_cliente(c)
        resp = c.patch("/api/me", json=corpo)
        assert resp.status_code == 422


def test_patch_me_rejeita_campo_desconhecido_com_400(
    overrides: None,
    conta_ativa: UserCredential,
    session: Session,
    relogio: Relogio,
    auth_config: ConfiguracaoDeAuth,
) -> None:
    with _novo_cliente(session, relogio, auth_config) as c:
        _login_cliente(c)
        resp = c.patch("/api/me", json={"display_name": "Ana", "role": "admin"})
        assert resp.status_code == 400
        assert resp.json() == {
            "detail": "campo desconhecido no corpo",
            "code": "campo_desconhecido",
        }


# ---------------------------------------------------------------------------
# POST /api/auth/password/change
# ---------------------------------------------------------------------------


def test_troca_de_senha_atualiza_hash_rotaciona_geracao_e_revoga_outras_sessoes(
    overrides: None,
    conta_ativa: UserCredential,
    session: Session,
    relogio: Relogio,
    auth_config: ConfiguracaoDeAuth,
) -> None:
    with (
        _novo_cliente(session, relogio, auth_config) as atual,
        _novo_cliente(session, relogio, auth_config) as outra_1,
        _novo_cliente(session, relogio, auth_config) as outra_2,
    ):
        login_atual = _login_cliente(atual)
        _login_cliente(outra_1)
        _login_cliente(outra_2)

        # Token antigo de password reset emitido na geracao 1 deve invalidar
        token_antigo = auth_service.issue_token(
            session,
            user_id=conta_ativa.user_id,
            purpose=AuthTokenPurpose.PASSWORD_RESET,
            credential_generation=1,
            clock=relogio,
        )
        assert token_antigo is not None
        session.flush()

        resp = atual.post(
            "/api/auth/password/change",
            json={
                "current_password": SENHA_ATUAL,
                "new_password": NOVA_SENHA,
            },
        )
        assert resp.status_code == 200, resp.text
        assert resp.headers.get_list("cache-control") == ["private, no-store"]
        corpo = resp.json()
        assert corpo["status"] == "ok"
        assert corpo["revoked_sessions"] == 2
        assert corpo["csrf_token"] != atual.headers["X-CSRF-Token"]

        session.refresh(conta_ativa)
        assert conta_ativa.security_generation == 2
        assert verify_password(NOVA_SENHA, conta_ativa.password_hash)

        # Outras sessoes foram revogadas
        assert outra_1.get("/api/me").status_code == 401
        assert outra_2.get("/api/me").status_code == 401

        # Sessao atual continua valida e novo CSRF funciona
        assert atual.get("/api/me").status_code == 200
        atual.headers["X-CSRF-Token"] = corpo["csrf_token"]
        me_patch = atual.patch("/api/me", json={"display_name": "Atualizada"})
        assert me_patch.status_code == 200
        assert me_patch.json()["display_name"] == "Atualizada"

        # Sessoes ativas listadas = somente a atual
        sessoes = atual.get("/api/auth/sessions").json()["sessions"]
        assert len(sessoes) == 1
        assert sessoes[0]["session_id"] == login_atual["account"]["session_id"]

        # Token antigo nao funciona mais pois security_generation avancou
        csrf_pub = outra_1.get("/api/auth/csrf").json()["csrf_token"]
        r_token = outra_1.post(
            "/api/auth/password-reset/confirm",
            json={"token": token_antigo, "password": "outra frase muito longa"},
            headers={"Origin": ORIGEM, "X-CSRF-Token": csrf_pub},
        )
        assert r_token.status_code == 400

        # Login com senha antiga falha; com nova senha funciona
        csrf_login = outra_2.get("/api/auth/csrf").json()["csrf_token"]
        assert (
            outra_2.post(
                "/api/auth/login",
                json={"email": "perfil@example.org", "password": SENHA_ATUAL},
                headers={"Origin": ORIGEM, "X-CSRF-Token": csrf_login},
            ).status_code
            == 401
        )
        assert (
            outra_2.post(
                "/api/auth/login",
                json={"email": "perfil@example.org", "password": NOVA_SENHA},
                headers={"Origin": ORIGEM, "X-CSRF-Token": csrf_login},
            ).status_code
            == 200
        )


def test_troca_de_senha_recusa_senha_atual_errada_igual_curta_csrf_e_rate_limit(
    overrides: None,
    conta_ativa: UserCredential,
    session: Session,
    relogio: Relogio,
    auth_config: ConfiguracaoDeAuth,
) -> None:
    with _novo_cliente(session, relogio, auth_config) as c:
        _login_cliente(c)

        # Sem CSRF -> 403
        r_csrf = c.post(
            "/api/auth/password/change",
            json={"current_password": SENHA_ATUAL, "new_password": NOVA_SENHA},
            headers={"Origin": ORIGEM, "X-CSRF-Token": "invalido"},
        )
        assert r_csrf.status_code == 403

        # Nova igual a atual -> 422 (sem vazar segredos)
        r_igual = c.post(
            "/api/auth/password/change",
            json={"current_password": SENHA_ATUAL, "new_password": SENHA_ATUAL},
        )
        assert r_igual.status_code == 422
        assert SENHA_ATUAL not in r_igual.text

        # Nova curta -> 422
        r_curta = c.post(
            "/api/auth/password/change",
            json={"current_password": SENHA_ATUAL, "new_password": "curta"},
        )
        assert r_curta.status_code == 422

        # Campo extra -> 422 (AuthInput extra="forbid")
        r_extra = c.post(
            "/api/auth/password/change",
            json={
                "current_password": SENHA_ATUAL,
                "new_password": NOVA_SENHA,
                "extra": 1,
            },
        )
        assert r_extra.status_code == 422

        # 3 tentativas com senha atual errada -> 401; 4a -> 429 rate-limit
        for _ in range(3):
            r_err = c.post(
                "/api/auth/password/change",
                json={
                    "current_password": "senha atual errada longa",
                    "new_password": NOVA_SENHA,
                },
            )
            assert r_err.status_code == 401
            assert r_err.json()["code"] == "authentication_required"

        r_limit = c.post(
            "/api/auth/password/change",
            json={"current_password": SENHA_ATUAL, "new_password": NOVA_SENHA},
        )
        assert r_limit.status_code == 429
        assert r_limit.json()["code"] == "auth_rate_limited"
        assert "Retry-After" in r_limit.headers


def test_change_password_direto_recusa_sessao_inexistente_ou_revogada(
    conta_ativa: UserCredential, session: Session, relogio: Relogio
) -> None:
    from uuid import uuid4

    from kairyaquest.modules.users.auth_domain import AuthenticatedAccount
    from kairyaquest.modules.users.auth_errors import AuthenticationRequiredError

    fake = AuthenticatedAccount(
        user_id=conta_ativa.user_id,
        account_id=uuid4(),
        session_id=uuid4(),
        offline_until=AGORA,
    )
    with pytest.raises(AuthenticationRequiredError):
        auth_service.change_password(
            session,
            account=fake,
            current_password=SENHA_ATUAL,
            new_password=NOVA_SENHA,
            clock=relogio,
        )


def test_atualizar_perfil_sem_campos_recusa(session: Session) -> None:
    from kairyaquest.core.usuario_unico import USUARIO_UNICO
    from kairyaquest.modules.users.service import atualizar_perfil

    with pytest.raises(ValueError, match="ao menos um campo"):
        atualizar_perfil(session, USUARIO_UNICO)
