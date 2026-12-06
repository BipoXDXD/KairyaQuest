"""Harness explícito de contratos legados, com autenticação real de teste."""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Any, cast
from urllib.parse import urlsplit
from uuid import UUID

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete
from sqlalchemy.orm import Session

from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.modules.users.auth_crypto import hash_password, token_digest
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE, issue_csrf
from kairyaquest.modules.users.auth_dependencies import (
    get_auth_configuration,
    get_auth_cookie,
    get_authenticated_account,
)
from kairyaquest.modules.users.auth_domain import AccountState, AuthenticatedAccount
from kairyaquest.modules.users.auth_models import AuthSession, UserCredential
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.models import User

ORIGIN = "https://testserver"
PASSWORD = "frase longa exclusiva dos testes de legado"
_legacy_engine: Engine | None = None
_session_ids: list[UUID] = []


@lru_cache(maxsize=1)
def password_hash() -> str:
    return hash_password(PASSWORD)


@pytest.fixture
def legacy_account(banco_migrado: Engine) -> Iterator[None]:
    """Opt-in anterior às transações do negócio; nenhuma migração o herda.

    A credencial é commitada para que streams em outra conexão não esperem
    uma atualização de User da preparação. A limpeza vem após os rollbacks.
    """
    global _legacy_engine
    assert _legacy_engine is None and not _session_ids
    now = datetime.now(UTC)
    with Session(banco_migrado) as setup:
        user = setup.get(User, 1)
        assert user is not None and setup.get(UserCredential, 1) is None
        previous_state = user.state
        user.state = AccountState.ACTIVE
        setup.add(
            UserCredential(
                user_id=1,
                canonical_email="legacy-test@example.org",
                delivery_email="legacy-test@example.org",
                password_hash=password_hash(),
                email_verified_at=now,
                security_generation=1,
                created_at=now,
                updated_at=now,
            )
        )
        setup.commit()
    _legacy_engine = banco_migrado
    try:
        yield
    finally:
        _legacy_engine = None
        with Session(banco_migrado) as cleanup:
            cleanup.execute(delete(AuthSession).where(AuthSession.id.in_(_session_ids)))
            cleanup.execute(
                delete(UserCredential).where(
                    UserCredential.user_id == 1,
                    UserCredential.canonical_email == "legacy-test@example.org",
                )
            )
            user = cleanup.get(User, 1)
            assert user is not None
            user.state = previous_state
            cleanup.commit()
        _session_ids.clear()


class AuthenticatedTestClient(TestClient):
    """Emite prova CSRF real vinculada ao cookie e relógio do cenário."""

    def __init__(
        self,
        app: FastAPI,
        *,
        auth_config: ConfiguracaoDeAuth,
        issued: AuthSession,
        **kwargs: Any,
    ) -> None:
        super().__init__(app, **kwargs)
        self.auth_config = auth_config
        self.issued = issued
        self.last_seen = issued.last_seen_at

    def build_request(self, method: str, url: Any, **kwargs: Any) -> Any:
        app = cast(FastAPI, self.app)
        clock = app.dependency_overrides.get(get_clock, get_clock)()
        now = clock()
        path = urlsplit(str(url)).path
        private = path.startswith("/api/") and not path.startswith("/api/auth/")
        if private:
            deadline = min(
                self.issued.expires_at,
                self.last_seen
                + timedelta(seconds=self.auth_config.auth_session_idle_seconds),
            )
            if now < self.issued.created_at or now >= deadline:
                # O cenário antigo mede negócio através de saltos de tempo.
                # Senha conhecida autentica de novo; nenhum prazo é estendido.
                assert _legacy_engine is not None
                with Session(_legacy_engine, expire_on_commit=False) as setup:
                    row, raw, _ = create_session(
                        setup,
                        email="legacy-test@example.org",
                        password=PASSWORD,
                        config=self.auth_config,
                        clock=lambda: now,
                    )
                    _session_ids.append(row.id)
                    setup.commit()
                self.issued = row
                self.cookies.set(
                    SESSION_COOKIE, raw, domain="testserver.local", path="/"
                )
            self.last_seen = max(self.issued.last_seen_at, now)
        if method.upper() in {"POST", "PUT", "PATCH", "DELETE"}:
            self.headers["X-CSRF-Token"] = issue_csrf(
                context="session:" + token_digest(self.cookies[SESSION_COOKIE]),
                secret=b"c" * 32,
                now=now,
            )
        return super().build_request(method, url, **kwargs)


@contextmanager
def authenticated_client(
    app: FastAPI, *, auth_engine: Engine | None = None, **kwargs: Any
) -> Iterator[TestClient]:
    """Cookie/sessão/CSRF passam pelas verificações reais da aplicação.

    A matriz A/B não usa o helper. auth_engine é exclusivo dos testes que
    injetam defeito na conexão de negócio; autentica pela função real antes
    dessa injeção, no mesmo banco e com a mesma configuração/relógio/cookie.
    """
    assert _legacy_engine is not None, "declare a fixture legacy_account"
    config = ConfiguracaoDeAuth(
        _env_file=None,
        auth_public_origin=ORIGIN,
        auth_csrf_secret="c" * 32,
        auth_abuse_secret="a" * 32,
    )
    clock = app.dependency_overrides.get(get_clock, get_clock)()
    # Transação independente, no relógio corrente, sem modificar User.
    with Session(_legacy_engine, expire_on_commit=False) as setup:
        row, raw, _ = create_session(
            setup,
            email="legacy-test@example.org",
            password=PASSWORD,
            config=config,
            clock=clock,
        )
        _session_ids.append(row.id)
        setup.commit()
    previous_auth = app.dependency_overrides.get(get_auth_configuration)
    previous_principal = app.dependency_overrides.get(get_authenticated_account)
    app.dependency_overrides[get_auth_configuration] = lambda: config
    if auth_engine is not None:

        def authenticate_before_fault(request: Request) -> AuthenticatedAccount:
            with Session(auth_engine) as auth_session:
                return get_authenticated_account(
                    request,
                    config,
                    get_auth_cookie(request),
                    auth_session,
                    app.dependency_overrides.get(get_clock, get_clock)(),
                )

        app.dependency_overrides[get_authenticated_account] = authenticate_before_fault
    try:
        with AuthenticatedTestClient(
            app, auth_config=config, issued=row, base_url=ORIGIN, **kwargs
        ) as client:
            client.cookies.set(SESSION_COOKIE, raw, domain="testserver.local", path="/")
            client.headers["Origin"] = ORIGIN
            yield client
    finally:
        if auth_engine is not None:
            if previous_principal is None:
                app.dependency_overrides.pop(get_authenticated_account, None)
            else:
                app.dependency_overrides[get_authenticated_account] = previous_principal
        if previous_auth is None:
            app.dependency_overrides.pop(get_auth_configuration, None)
        else:
            app.dependency_overrides[get_auth_configuration] = previous_auth
