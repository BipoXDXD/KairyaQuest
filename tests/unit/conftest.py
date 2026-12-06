"""Isolamento opt-in de transporte; autenticação real está na integração."""

from collections.abc import Iterator
from datetime import UTC, datetime
from uuid import UUID

import pytest

from kairyaquest.main import app
from kairyaquest.modules.users.auth_dependencies import (
    get_authenticated_account,
    require_auth_csrf,
)
from kairyaquest.modules.users.auth_domain import AuthenticatedAccount


@pytest.fixture
def authenticated_transport() -> Iterator[None]:
    """Só contratos unitários de JSON/erro/limite sem banco ou credencial.

    Não é consumida pela matriz A/B, sessões ou testes de integração. Cada
    fronteira de autenticação/CSRF permanece coberta por HTTP e banco reais.
    """
    previous = app.dependency_overrides.copy()
    app.dependency_overrides[get_authenticated_account] = lambda: AuthenticatedAccount(
        1, UUID(int=1), UUID(int=2), datetime(2026, 12, 6, tzinfo=UTC)
    )
    app.dependency_overrides[require_auth_csrf] = lambda: None
    try:
        yield
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
