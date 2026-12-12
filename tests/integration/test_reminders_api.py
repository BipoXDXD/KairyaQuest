"""`/api/me/reminders` com cookie, sessao, CSRF, limite e transacao reais.

So o servico de push e falso. O app usa a propria `get_session` sobre o banco de
teste, para as transacoes serem as de producao.
"""

import json
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select, text, update
from sqlalchemy.orm import Session

from aparelho_de_teste import AparelhoDeTeste, ServicoDePushFalso
from integration.authenticated_client import ORIGIN
from integration.conta_completa import SEGREDO_DE_ABUSO, ContaDeTeste, conta_gravada
from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_engine
from kairyaquest.main import app
from kairyaquest.modules.reminders.dependencies import get_push_sender
from kairyaquest.modules.reminders.domain import encode_base64url
from kairyaquest.modules.reminders.models import PushSubscription, ReminderSettings
from kairyaquest.modules.users.auth_crypto import token_digest
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE, issue_csrf
from kairyaquest.modules.users.auth_dependencies import get_auth_configuration
from kairyaquest.modules.users.auth_models import AuthSession
from kairyaquest.modules.users.auth_sessions import issue_session_for_user
from kairyaquest.modules.users.preferences_service import atualizar_preferencias

# 19:30 em Sao Paulo.
AGORA = datetime(2026, 12, 11, 22, 30, tzinfo=UTC)
ROTA = "/api/me/reminders"
APARELHOS = f"{ROTA}/devices"
FIXTURE = (
    Path(__file__).parents[2] / "frontend/src/features/reminders/contract.fixture.json"
)
CONFIG = ConfiguracaoDeAuth(
    _env_file=None,
    auth_public_origin=ORIGIN,
    auth_csrf_secret="c" * 32,
    auth_abuse_secret=SEGREDO_DE_ABUSO,
    auth_request_email_per_hour=3,
)

Entrar = Callable[[ContaDeTeste], TestClient]


@pytest.fixture
def servico() -> ServicoDePushFalso:
    return ServicoDePushFalso()


@pytest.fixture
def entrar(banco_migrado: Engine, servico: ServicoDePushFalso) -> Iterator[Entrar]:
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
        cliente.headers["Origin"] = ORIGIN
        cliente.headers["X-CSRF-Token"] = issue_csrf(
            context="session:" + token_digest(cookie), secret=b"c" * 32, now=AGORA
        )
        return cliente

    anteriores = app.dependency_overrides.copy()
    sender = servico.sender(lambda: AGORA)
    app.dependency_overrides[get_engine] = lambda: banco_migrado
    app.dependency_overrides[get_clock] = lambda: lambda: AGORA
    app.dependency_overrides[get_auth_configuration] = lambda: CONFIG
    app.dependency_overrides[get_push_sender] = lambda: sender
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


def _ativar(cliente: TestClient, aparelho: AparelhoDeTeste | None = None) -> str:
    corpo = (aparelho or AparelhoDeTeste()).corpo
    r = cliente.post(APARELHOS, json={**corpo, "platform": "ios"})
    assert r.status_code == 200, r.text
    assert r.json().keys() == {"id"}
    return str(r.json()["id"])


def _testar(cliente: TestClient, id_: str) -> Any:
    return cliente.post(f"{APARELHOS}/{id_}/test", json={})


def _desligar(cliente: TestClient, id_: str) -> Any:
    return cliente.delete(
        f"{APARELHOS}/{id_}", headers={"Content-Type": "application/json"}
    )


def _ids(cliente: TestClient) -> list[str]:
    return [a["id"] for a in cliente.get(ROTA).json()["devices"]]


def _recusa(resposta: Any) -> tuple[int, str]:
    assert resposta.headers.get_list("cache-control") == ["private, no-store"]
    assert resposta.json().keys() == {"detail", "code"}
    return resposta.status_code, resposta.json()["code"]


def _sem_chaves() -> None:
    app.dependency_overrides[get_push_sender] = lambda: None


# --- Contrato ---------------------------------------------------------------


def test_resposta_segue_o_contrato(cliente: TestClient) -> None:
    exemplo = json.loads(FIXTURE.read_text(encoding="utf-8"))
    id_ = _ativar(cliente)
    r = cliente.get(ROTA)
    assert r.status_code == 200
    assert r.headers.get_list("cache-control") == ["private, no-store"]
    corpo = r.json()
    assert corpo.keys() == exemplo.keys()
    assert corpo["devices"] == [
        {
            "id": id_,
            "platform": "ios",
            "created_at": "2026-12-11T22:30:00Z",
            "last_opened_at": "2026-12-11T22:30:00Z",
        }
    ]
    assert corpo["devices"][0].keys() == exemplo["devices"][0].keys()


def test_leitura_de_quem_nunca_usou_nao_grava(
    cliente: TestClient, ana: ContaDeTeste, banco_migrado: Engine
) -> None:
    corpo = cliente.get(ROTA).json()
    assert (corpo["available"], corpo["show_offer"]) == (True, True)
    assert (corpo["reminder_hour"], corpo["devices"]) == (19, [])
    with Session(banco_migrado) as s:
        assert s.get(ReminderSettings, ana.id) is None


def test_mudar_o_horario_devolve_o_mesmo_corpo_da_leitura(cliente: TestClient) -> None:
    r = cliente.patch(ROTA, json={"reminder_hour": 21})
    assert r.status_code == 200
    assert r.json()["reminder_hour"] == 21
    assert r.json() == cliente.get(ROTA).json()


def test_dispensar_e_ativar_encerram_a_oferta(
    cliente: TestClient, entrar: Entrar, bia: ContaDeTeste
) -> None:
    r = cliente.patch(ROTA, json={"offer_dismissed": True})
    assert r.json()["show_offer"] is False
    outro = entrar(bia)
    assert outro.get(ROTA).json()["show_offer"] is True
    assert _desligar(outro, _ativar(outro)).status_code == 204
    assert outro.get(ROTA).json()["show_offer"] is False


def test_renovar_e_desligar(cliente: TestClient) -> None:
    id_ = _ativar(cliente)
    r = cliente.patch(f"{APARELHOS}/{id_}", json=AparelhoDeTeste().corpo)
    assert (r.status_code, r.content) == (204, b"")
    assert _ids(cliente) == [id_]
    r = _desligar(cliente, id_)
    assert (r.status_code, r.content) == (204, b"")
    assert _ids(cliente) == []


# --- Recusas ----------------------------------------------------------------


@pytest.mark.parametrize(
    "troca",
    [
        {"endpoint": "https://127.0.0.1/CANARIO"},
        {"p256dh": encode_base64url(b"\x04" * 65)},
        {"auth": "CANARIO"},
        {"CANARIO": "CANARIO"},
    ],
)
def test_422_nao_devolve_endereco_nem_chaves(
    cliente: TestClient, troca: dict[str, str]
) -> None:
    corpo = {**AparelhoDeTeste().corpo, **troca}
    for r in (
        cliente.post(APARELHOS, json={**corpo, "platform": "ios"}),
        cliente.patch(f"{APARELHOS}/{uuid4()}", json=corpo),
    ):
        assert r.status_code == 422
        assert r.json().keys() == {"detail"}
        assert "CANARIO" not in r.text
        for campo in ("endpoint", "p256dh", "auth"):
            assert campo not in r.text
            assert corpo[campo] not in r.text


@pytest.mark.parametrize(
    "corpo", [{}, {"reminder_hour": 5}, {"offer_dismissed": False}]
)
def test_mudanca_invalida_e_422(cliente: TestClient, corpo: dict[str, object]) -> None:
    assert cliente.patch(ROTA, json=corpo).status_code == 422


def test_sem_sessao_e_401_e_sem_csrf_e_403(cliente: TestClient) -> None:
    anonimo = TestClient(app, base_url=ORIGIN)
    assert _recusa(anonimo.get(ROTA)) == (401, "authentication_required")
    assert _recusa(anonimo.post(APARELHOS, json={})) == (401, "authentication_required")
    del cliente.headers["X-CSRF-Token"]
    for r in (
        cliente.patch(ROTA, json={"reminder_hour": 20}),
        cliente.post(APARELHOS, json={}),
        cliente.patch(f"{APARELHOS}/{uuid4()}", json={}),
        _desligar(cliente, str(uuid4())),
        _testar(cliente, str(uuid4())),
    ):
        assert _recusa(r) == (403, "csrf_rejected")


def test_aparelho_alheio_e_inexistente_dao_o_mesmo_404(
    cliente: TestClient, entrar: Entrar, bia: ContaDeTeste, servico: ServicoDePushFalso
) -> None:
    da_bia = entrar(bia)
    alheio = _ativar(da_bia)
    pedidos: list[Callable[[str], Any]] = [
        lambda id_: cliente.patch(f"{APARELHOS}/{id_}", json=AparelhoDeTeste().corpo),
        lambda id_: _desligar(cliente, id_),
        lambda id_: _testar(cliente, id_),
    ]
    for pedir in pedidos:
        respostas = [pedir(alheio), pedir(str(uuid4()))]
        assert [_recusa(r) for r in respostas] == [(404, "device_not_found")] * 2
        assert respostas[0].content == respostas[1].content
    assert _ids(da_bia) == [alheio]
    assert servico.pedidos == []


def test_ativar_e_testar_tem_limites_separados_de_dez_por_hora(
    cliente: TestClient,
) -> None:
    """E nao mudam o limite de 3 das rotas da Fase 8."""
    ids = [_ativar(cliente) for _ in range(10)]
    corpo = {**AparelhoDeTeste().corpo, "platform": "ios"}
    assert _recusa(cliente.post(APARELHOS, json=corpo)) == (429, "auth_rate_limited")
    testes = [_testar(cliente, ids[-1]) for _ in range(11)]
    assert [r.status_code for r in testes] == [204] * 10 + [429]
    assert int(testes[-1].headers["retry-after"]) > 0
    exportacoes = [cliente.get("/api/me/export").status_code for _ in range(4)]
    assert exportacoes == [200, 200, 200, 429]


def test_renovar_tem_limite_proprio_de_trinta_por_hora(cliente: TestClient) -> None:
    """Tentativa com `id` inexistente conta, e o `429` mantem o aparelho."""
    aparelho = AparelhoDeTeste()
    id_ = _ativar(cliente, aparelho)
    for numero in range(30):
        alvo, esperado = (id_, 204) if numero % 2 else (str(uuid4()), 404)
        r = cliente.patch(f"{APARELHOS}/{alvo}", json=aparelho.corpo)
        assert r.status_code == esperado
    r = cliente.patch(f"{APARELHOS}/{id_}", json=aparelho.corpo)
    assert _recusa(r) == (429, "auth_rate_limited")
    assert int(r.headers["retry-after"]) > 0
    assert _ids(cliente) == [id_]
    assert _ativar(cliente, aparelho) == id_
    assert _testar(cliente, id_).status_code == 204


def test_sem_chaves_so_da_para_ver_mudar_e_desligar(
    cliente: TestClient, ana: ContaDeTeste, banco_migrado: Engine
) -> None:
    id_ = _ativar(cliente)
    _sem_chaves()
    corpo = cliente.get(ROTA).json()
    assert (corpo["available"], corpo["public_key"]) == (False, None)
    assert corpo["show_offer"] is False
    aparelho = AparelhoDeTeste().corpo
    for _ in range(11):
        r = cliente.post(APARELHOS, json={**aparelho, "platform": "ios"})
        assert _recusa(r) == (503, "push_unavailable")
    assert _recusa(cliente.patch(f"{APARELHOS}/{id_}", json=aparelho)) == (
        503,
        "push_unavailable",
    )
    assert _recusa(_testar(cliente, id_)) == (503, "push_unavailable")
    assert cliente.patch(ROTA, json={"reminder_hour": 20}).status_code == 200
    assert _desligar(cliente, id_).status_code == 204


def test_sem_configuracao_o_app_responde_sem_chaves(cliente: TestClient) -> None:
    """A dependencia real, com o push desligado no ambiente da suite."""
    del app.dependency_overrides[get_push_sender]
    assert cliente.get(ROTA).json()["available"] is False


# --- Envio de teste ---------------------------------------------------------


def test_teste_sai_mesmo_em_pausa_e_em_silencio(
    cliente: TestClient,
    ana: ContaDeTeste,
    banco_migrado: Engine,
    servico: ServicoDePushFalso,
) -> None:
    aparelho = AparelhoDeTeste()
    id_ = _ativar(cliente, aparelho)
    with Session(banco_migrado) as s:
        atualizar_preferencias(
            s,
            ana.id,
            reminders_paused=True,
            update_quiet_hours=True,
            quiet_start_hour=18,
            quiet_end_hour=7,
            now=AGORA,
        )
        s.commit()
    assert cliente.get(ROTA).json()["blocked_by"] == "paused"
    r = _testar(cliente, id_)
    assert (r.status_code, r.content) == (204, b"")
    [pedido] = servico.pedidos
    assert (pedido.headers["ttl"], pedido.headers["topic"]) == ("60", "kairya-test")
    assert json.loads(aparelho.abrir(pedido.content)) == {
        "body": "Teste: é assim que eu aviso quando houver algo pendente.",
        "target": "headquarters",
        "kind": "test",
    }


def test_aparelho_morto_e_apagado(
    cliente: TestClient, servico: ServicoDePushFalso
) -> None:
    id_ = _ativar(cliente)
    servico.responde(410)
    assert _recusa(_testar(cliente, id_)) == (410, "device_expired")
    assert _ids(cliente) == []


@pytest.mark.parametrize("status", [503, 400])
def test_falha_do_servico_de_push_e_502_e_mantem_o_aparelho(
    cliente: TestClient, servico: ServicoDePushFalso, status: int
) -> None:
    id_ = _ativar(cliente)
    servico.responde(status)
    assert _recusa(_testar(cliente, id_)) == (502, "push_failed")
    assert _ids(cliente) == [id_]
    assert len(servico.pedidos) == 1


def test_aparelho_que_saiu_da_conta_nao_recebe_teste(
    cliente: TestClient,
    entrar: Entrar,
    ana: ContaDeTeste,
    banco_migrado: Engine,
    servico: ServicoDePushFalso,
) -> None:
    id_ = _ativar(entrar(ana))
    with Session(banco_migrado) as s:
        s.execute(
            update(AuthSession)
            .where(
                AuthSession.id == select(PushSubscription.session_id).scalar_subquery()
            )
            .values(revoked_at=AGORA)
        )
        s.commit()
    assert _recusa(_testar(cliente, id_)) == (404, "device_not_found")
    assert servico.pedidos == []


def test_nenhuma_transacao_aberta_durante_a_chamada_de_rede(
    cliente: TestClient, banco_migrado: Engine, servico: ServicoDePushFalso
) -> None:
    id_ = _ativar(cliente)
    abertas: list[int] = []

    def contar() -> None:
        with banco_migrado.connect() as observador:
            abertas.append(
                observador.scalars(
                    text(
                        "SELECT count(*) FROM pg_stat_activity "
                        "WHERE datname = current_database() "
                        "AND backend_type = 'client backend' "
                        "AND xact_start IS NOT NULL AND pid <> pg_backend_pid()"
                    )
                ).one()
            )

    servico.responde(201, depois=contar)
    assert _testar(cliente, id_).status_code == 204
    assert abertas == [0]


def test_conta_excluida_no_meio_e_401(
    cliente: TestClient, ana: ContaDeTeste, banco_migrado: Engine
) -> None:
    """A sessao passou, a conta sumiu: nao sobra aparelho nem erro 500."""
    sender = app.dependency_overrides[get_push_sender]()

    def excluir_antes() -> object:
        with banco_migrado.begin() as conexao:
            conexao.execute(
                text("DELETE FROM user_credentials WHERE user_id=:u"), {"u": ana.id}
            )
            conexao.execute(text("DELETE FROM users WHERE id=:u"), {"u": ana.id})
        return sender

    app.dependency_overrides[get_push_sender] = excluir_antes
    corpo = {**AparelhoDeTeste().corpo, "platform": "ios"}
    assert _recusa(cliente.post(APARELHOS, json=corpo)) == (
        401,
        "authentication_required",
    )
    with Session(banco_migrado) as s:
        assert s.scalar(select(func.count()).select_from(PushSubscription)) == 0
