"""`POST /api/me/feedback` com cookie, sessao, CSRF, limite e transacao reais."""

import json
import logging
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from integration.authenticated_client import ORIGIN
from integration.conta_completa import SEGREDO_DE_ABUSO, ContaDeTeste, conta_gravada
from integration.operacao import config_de_operacao, limpar_operacao
from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_engine
from kairyaquest.main import app
from kairyaquest.modules.operations.domain import NotificationKind, Screen
from kairyaquest.modules.operations.models import NotificationEmail, UserFeedback
from kairyaquest.modules.operations.router import get_operations_config
from kairyaquest.modules.users.auth_crypto import token_digest
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE, issue_csrf
from kairyaquest.modules.users.auth_dependencies import get_auth_configuration
from kairyaquest.modules.users.auth_sessions import issue_session_for_user

AGORA = datetime(2026, 12, 12, 15, tzinfo=UTC)
ROTA = "/api/me/feedback"
TEXTO = "CANARIO gostei do diario"
CONFIG = ConfiguracaoDeAuth(
    _env_file=None,
    auth_public_origin=ORIGIN,
    auth_csrf_secret="c" * 32,
    auth_abuse_secret=SEGREDO_DE_ABUSO,
)


class Relogio:
    agora = AGORA

    def __call__(self) -> datetime:
        return self.agora


Entrar = Callable[[ContaDeTeste], TestClient]


@pytest.fixture
def relogio() -> Relogio:
    return Relogio()


@pytest.fixture
def entrar(banco_migrado: Engine, relogio: Relogio) -> Iterator[Entrar]:
    def abrir(conta: ContaDeTeste) -> TestClient:
        with Session(banco_migrado) as s:
            _, cookie, _ = issue_session_for_user(
                s,
                user_id=conta.id,
                credential_generation=1,
                config=CONFIG,
                clock=relogio,
            )
            s.commit()
        cliente = TestClient(app, base_url=ORIGIN)
        cliente.cookies.set(SESSION_COOKIE, cookie, domain="testserver.local", path="/")
        cliente.headers["Origin"] = ORIGIN
        cliente.headers["X-CSRF-Token"] = issue_csrf(
            context="session:" + token_digest(cookie), secret=b"c" * 32, now=AGORA
        )
        return cliente

    limpar_operacao(banco_migrado)
    anteriores = app.dependency_overrides.copy()
    app.dependency_overrides[get_engine] = lambda: banco_migrado
    app.dependency_overrides[get_clock] = lambda: relogio
    app.dependency_overrides[get_auth_configuration] = lambda: CONFIG
    # Lambda: o FastAPI leria os parametros da funcao como parametros da rota.
    app.dependency_overrides[get_operations_config] = lambda: config_de_operacao()
    try:
        yield abrir
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)


@pytest.fixture
def ana(banco_migrado: Engine) -> Iterator[ContaDeTeste]:
    with conta_gravada(
        banco_migrado, email="ana@example.org", agora=AGORA, completa=False
    ) as conta:
        yield conta


@pytest.fixture
def bia(banco_migrado: Engine) -> Iterator[ContaDeTeste]:
    with conta_gravada(
        banco_migrado, email="bia@example.org", agora=AGORA, completa=False
    ) as conta:
        yield conta


@pytest.fixture
def cliente(entrar: Entrar, ana: ContaDeTeste) -> TestClient:
    return entrar(ana)


def _corpo(operacao: UUID | None = None, **troca: Any) -> dict[str, Any]:
    return {
        "operation_id": str(operacao or uuid4()),
        "body": TEXTO,
        "screen": "journal",
        **troca,
    }


def _opinioes(engine: Engine) -> list[UserFeedback]:
    with Session(engine) as s:
        return list(s.scalars(select(UserFeedback).order_by(UserFeedback.created_at)))


def _avisos(engine: Engine) -> list[NotificationEmail]:
    with Session(engine) as s:
        return list(s.scalars(select(NotificationEmail)))


def test_grava_a_opiniao_e_o_aviso_dela(
    cliente: TestClient, ana: ContaDeTeste, banco_migrado: Engine
) -> None:
    r = cliente.post(ROTA, json=_corpo(body=f"  {TEXTO}\n"))
    assert r.status_code == 201, r.text
    assert r.headers.get_list("cache-control") == ["private, no-store"]
    (opiniao,) = _opinioes(banco_migrado)
    assert r.json() == {"id": str(opiniao.id), "created_at": "2026-12-12T15:00:00Z"}
    assert (opiniao.user_id, opiniao.body, opiniao.screen) == (
        ana.id,
        TEXTO,
        Screen.JOURNAL,
    )
    (aviso,) = _avisos(banco_migrado)
    assert (aviso.kind, aviso.feedback_id, aviso.user_id, aviso.dedupe_key) == (
        NotificationKind.FEEDBACK,
        opiniao.id,
        ana.id,
        f"feedback:{opiniao.id}",
    )


def test_reenvio_nao_duplica_nem_gasta_limite(
    cliente: TestClient, banco_migrado: Engine, relogio: Relogio
) -> None:
    operacao = uuid4()
    primeira = cliente.post(ROTA, json=_corpo(operacao))
    relogio.agora += timedelta(minutes=5)
    for _ in range(10):
        repetida = cliente.post(ROTA, json=_corpo(operacao, body=f" {TEXTO} "))
        assert (repetida.status_code, repetida.json()) == (201, primeira.json())
    assert len(_opinioes(banco_migrado)) == len(_avisos(banco_migrado)) == 1
    for _ in range(4):
        assert cliente.post(ROTA, json=_corpo()).status_code == 201


def test_sexta_opiniao_na_hora_espera(
    cliente: TestClient,
    entrar: Entrar,
    bia: ContaDeTeste,
    banco_migrado: Engine,
    relogio: Relogio,
) -> None:
    aceita = _corpo()
    assert cliente.post(ROTA, json=aceita).status_code == 201
    for _ in range(4):
        assert cliente.post(ROTA, json=_corpo()).status_code == 201
    r = cliente.post(ROTA, json=_corpo())
    assert (r.status_code, r.json()["code"]) == (429, "auth_rate_limited")
    assert len(_opinioes(banco_migrado)) == 5
    # O reenvio de uma ja aceita e outra conta nao sao afetados.
    assert cliente.post(ROTA, json=aceita).status_code == 201
    assert entrar(bia).post(ROTA, json=_corpo()).status_code == 201
    relogio.agora += timedelta(hours=1)
    assert cliente.post(ROTA, json=_corpo()).status_code == 201


@pytest.mark.parametrize("troca", [{"body": "outro"}, {"screen": "drafts"}])
def test_mesma_operacao_com_outro_conteudo_e_recusada(
    cliente: TestClient, banco_migrado: Engine, troca: dict[str, str]
) -> None:
    operacao = uuid4()
    cliente.post(ROTA, json=_corpo(operacao))
    r = cliente.post(ROTA, json=_corpo(operacao, **troca))
    assert (r.status_code, r.json()["code"]) == (409, "feedback_operation_reused")
    assert TEXTO not in r.text
    (opiniao,) = _opinioes(banco_migrado)
    assert opiniao.body == TEXTO


def test_a_operacao_e_de_cada_conta(
    cliente: TestClient, entrar: Entrar, bia: ContaDeTeste, banco_migrado: Engine
) -> None:
    operacao = uuid4()
    da_ana = cliente.post(ROTA, json=_corpo(operacao)).json()
    da_bia = entrar(bia).post(ROTA, json=_corpo(operacao, body="da bia"))
    assert da_bia.status_code == 201
    assert da_bia.json()["id"] != da_ana["id"]
    assert len(_opinioes(banco_migrado)) == 2


@pytest.mark.parametrize(
    "troca",
    [
        {"body": "  \n\t "},
        {"body": ""},
        {"body": "CANARIO" + "x" * 994},
        {"body": "CANARIO\x00"},
        {"body": "CANARIO\ud800"},
        {"body": 7},
        {"screen": "CANARIO"},
        {"operation_id": "CANARIO"},
        {"email": "CANARIO"},
    ],
)
def test_entrada_invalida_e_recusada_sem_devolver_o_texto(
    cliente: TestClient, banco_migrado: Engine, troca: dict[str, Any]
) -> None:
    r = cliente.post(
        ROTA,
        content=json.dumps(_corpo(**troca)),
        headers={"Content-Type": "application/json"},
    )
    assert r.status_code == 422
    assert "CANARIO" not in r.text
    assert _opinioes(banco_migrado) == []


def test_mil_caracteres_contados_depois_de_aparar(
    cliente: TestClient, banco_migrado: Engine
) -> None:
    texto = "😀" * 1000
    assert cliente.post(ROTA, json=_corpo(body=f" {texto} ")).status_code == 201
    assert _opinioes(banco_migrado)[0].body == texto


def test_envios_simultaneos_gravam_um(
    entrar: Entrar, ana: ContaDeTeste, banco_migrado: Engine
) -> None:
    corpo = _corpo()
    clientes = [entrar(ana) for _ in range(4)]
    with ThreadPoolExecutor(max_workers=4) as executor:
        respostas = list(executor.map(lambda c: c.post(ROTA, json=corpo), clientes))
    assert {r.status_code for r in respostas} == {201}
    assert len({r.text for r in respostas}) == 1
    assert len(_opinioes(banco_migrado)) == len(_avisos(banco_migrado)) == 1


def test_sem_contato_grava_so_a_opiniao(
    cliente: TestClient, banco_migrado: Engine
) -> None:
    app.dependency_overrides[get_operations_config] = lambda: config_de_operacao(
        contact_email=None, alerts_enabled=False
    )
    assert cliente.post(ROTA, json=_corpo()).status_code == 201
    assert len(_opinioes(banco_migrado)) == 1
    assert _avisos(banco_migrado) == []


def test_sem_sessao_401_e_sem_csrf_403(
    cliente: TestClient, banco_migrado: Engine
) -> None:
    del cliente.headers["X-CSRF-Token"]
    assert cliente.post(ROTA, json=_corpo()).status_code == 403
    cliente.cookies.clear()
    assert cliente.post(ROTA, json=_corpo()).status_code == 401
    assert _opinioes(banco_migrado) == []


def test_o_texto_nunca_vai_para_o_log(
    cliente: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    operacao = uuid4()
    for corpo in (
        _corpo(operacao),
        _corpo(operacao),
        _corpo(operacao, body="CANARIO outro"),
        _corpo(body="CANARIO" * 200),
    ):
        cliente.post(ROTA, json=corpo)
    assert caplog.records
    registros = "".join(str(r.__dict__) for r in caplog.records)
    assert "CANARIO" not in registros + caplog.text


def test_configuracao_padrao_vem_do_ambiente(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("KAIRYAQUEST_CONTACT_EMAIL", "avisos@example.org")
    assert get_operations_config().contact_email == "avisos@example.org"
