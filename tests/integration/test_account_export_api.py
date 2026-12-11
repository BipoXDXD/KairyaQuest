"""`GET /api/me/export` com cookie, sessao, limite e transacao reais.

O app usa a propria `get_session` sobre o banco de teste, e nao uma sessao com
rollback: a exportacao escolhe o isolamento, o que exige transacao nova.
"""

import logging
import re
from collections.abc import Callable, Iterator
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from integration.authenticated_client import ORIGIN
from integration.conta_completa import (
    PERGUNTA,
    SEGREDO_DE_ABUSO,
    ContaDeTeste,
    conta_gravada,
)
from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_engine
from kairyaquest.main import app
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE
from kairyaquest.modules.users.auth_dependencies import get_auth_configuration
from kairyaquest.modules.users.auth_sessions import issue_session_for_user

AGORA = datetime(2026, 12, 11, 12, tzinfo=UTC)
CONFIG = ConfiguracaoDeAuth(
    _env_file=None,
    auth_public_origin=ORIGIN,
    auth_csrf_secret="c" * 32,
    auth_abuse_secret=SEGREDO_DE_ABUSO,
    auth_request_email_per_hour=3,
    auth_request_origin_per_hour=20,
)

Entrar = Callable[[ContaDeTeste], TestClient]


@pytest.fixture
def entrar(banco_migrado: Engine) -> Iterator[Entrar]:
    """Um cliente novo com a sessao da conta, emitida pela funcao de producao."""

    def abrir(conta: ContaDeTeste) -> TestClient:
        with Session(banco_migrado) as s:
            _, cookie, _ = issue_session_for_user(
                s,
                user_id=conta.id,
                credential_generation=1,
                config=CONFIG,
                clock=lambda: AGORA,
            )
            s.commit()
        cliente = TestClient(app, base_url=ORIGIN)
        cliente.cookies.set(SESSION_COOKIE, cookie, domain="testserver.local", path="/")
        return cliente

    anteriores = app.dependency_overrides.copy()
    app.dependency_overrides[get_engine] = lambda: banco_migrado
    app.dependency_overrides[get_clock] = lambda: lambda: AGORA
    app.dependency_overrides[get_auth_configuration] = lambda: CONFIG
    try:
        yield abrir
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)


@pytest.fixture
def conta(banco_migrado: Engine) -> Iterator[ContaDeTeste]:
    with conta_gravada(banco_migrado, email="ana@example.org", agora=AGORA) as criada:
        yield criada


@pytest.fixture
def cliente(entrar: Entrar, conta: ContaDeTeste) -> TestClient:
    return entrar(conta)


def test_exporta_como_anexo_privado(cliente: TestClient, conta: ContaDeTeste) -> None:
    r = cliente.get("/api/me/export")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/json"
    assert re.fullmatch(
        r'attachment; filename="kairyaquest-export-\d{4}-\d\d-\d\d\.json"',
        r.headers["content-disposition"],
    )
    assert r.headers.get_list("cache-control") == ["private, no-store"]
    assert r.json()["schema_version"] == 1
    assert r.json()["account"]["account_id"] == str(conta.account_id)


def test_sem_sessao_e_401(entrar: Entrar) -> None:
    r = TestClient(app, base_url=ORIGIN).get("/api/me/export")
    assert r.status_code == 401
    assert r.json()["code"] == "authentication_required"
    assert r.headers["cache-control"] == "private, no-store"


def test_quarta_exportacao_na_hora_e_429(cliente: TestClient) -> None:
    respostas = [cliente.get("/api/me/export") for _ in range(4)]
    assert [r.status_code for r in respostas] == [200, 200, 200, 429]
    recusa = respostas[-1]
    assert recusa.json()["code"] == "auth_rate_limited"
    assert int(recusa.headers["retry-after"]) > 0
    assert recusa.headers["cache-control"] == "private, no-store"


def test_limite_e_por_conta(
    cliente: TestClient, entrar: Entrar, banco_migrado: Engine
) -> None:
    codigos = [cliente.get("/api/me/export").status_code for _ in range(4)]
    assert codigos[-1] == 429
    with conta_gravada(
        banco_migrado, email="bia@example.org", agora=AGORA, completa=False
    ) as outra:
        r = entrar(outra).get("/api/me/export")
        assert r.status_code == 200
        assert r.json()["account"]["email"] == "bia@example.org"


def test_contas_na_mesma_rede_nao_dividem_o_limite(
    cliente: TestClient, entrar: Entrar, banco_migrado: Engine
) -> None:
    app.dependency_overrides[get_auth_configuration] = lambda: CONFIG.model_copy(
        update={"auth_request_origin_per_hour": 1}
    )
    with conta_gravada(
        banco_migrado, email="bia@example.org", agora=AGORA, completa=False
    ) as outra:
        assert entrar(outra).get("/api/me/export").status_code == 200
        codigos = [cliente.get("/api/me/export").status_code for _ in range(4)]
    assert codigos == [200, 200, 200, 429]


def test_log_nao_leva_conteudo(
    cliente: TestClient, conta: ContaDeTeste, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG, logger="kairyaquest"):
        assert cliente.get("/api/me/export").status_code == 200
    registros = [f"{r.getMessage()} {r.__dict__}" for r in caplog.records]
    # Prova que o log da requisicao foi capturado, e nao que ha silencio.
    assert any("/api/me/export" in r for r in registros)
    for proibido in (conta.email, PERGUNTA, repr(PERGUNTA), "O que é"):
        assert not [r for r in registros if proibido in r], proibido
