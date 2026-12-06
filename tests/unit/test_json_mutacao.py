"""O contrato JSON impede formularios com a credencial Basic do navegador."""

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_engine, get_session
from kairyaquest.main import app
from kairyaquest.modules.tutoring.domain import EstadoDaAcao, TipoDeAcao
from kairyaquest.modules.tutoring.models import TutorAction, TutorMessage

AGORA = datetime(2026, 11, 20, 12, tzinfo=UTC)
RECUSAR = "/api/tutoring/actions/7/reject"


class SessaoSintetica:
    """Objetos reais, sem banco; observa o efeito da recusa real do servico."""

    def __init__(self) -> None:
        self.acao = TutorAction(
            id=7,
            message_id=10,
            user_id=1,
            kind=TipoDeAcao.CRIAR_MISSAO,
            payload={},
            state=EstadoDaAcao.PROPOSTA,
            created_at=AGORA,
            mission_id=None,
            error_code=None,
        )
        self.mensagem = TutorMessage(id=10, user_id=1)
        self.commits = 0

    def scalar(self, consulta: Any) -> TutorAction:
        """O caso JSON usa somente a ação 7 do próprio usuário 1.

        Autorização e consultas reais são exercitadas pela matriz A/B; este
        dublê só permite observar o efeito da recusa e sua idempotência.
        """
        return self.acao

    def flush(self) -> None:
        pass

    def commit(self) -> None:
        self.commits += 1


@pytest.fixture
def sessao() -> SessaoSintetica:
    return SessaoSintetica()


@pytest.fixture
def cliente(
    authenticated_transport: None, sessao: SessaoSintetica
) -> Iterator[TestClient]:
    anteriores = app.dependency_overrides.copy()
    app.dependency_overrides[get_session] = lambda: cast(Session, sessao)
    app.dependency_overrides[get_clock] = lambda: lambda: AGORA
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)


@pytest.mark.parametrize(
    "tipo",
    [
        None,
        "text/plain",
        "text/plain; charset=utf-8",
        "application/x-www-form-urlencoded",
        "multipart/form-data; boundary=probe",
        "application/xml",
        'text/plain; note="application/json"',
        "application/json,text/plain",
        "application/jsonp",
        "text/json",
    ],
)
@pytest.mark.parametrize("origem", [None, "https://attacker.invalid", "null"])
def test_formulario_nao_recusa_a_proposta(
    cliente: TestClient, sessao: SessaoSintetica, tipo: str | None, origem: str | None
) -> None:
    cabecalhos = {}
    if tipo is not None:
        cabecalhos["Content-Type"] = tipo
    if origem is not None:
        cabecalhos["Origin"] = origem
    resposta = cliente.post(RECUSAR, content=b"", headers=cabecalhos)
    assert resposta.status_code == 415
    assert sessao.acao.state is EstadoDaAcao.PROPOSTA
    assert sessao.acao.decided_at is None
    assert sessao.commits == 0


@pytest.mark.parametrize(
    "tipo",
    [
        "application/json",
        "APPLICATION/JSON; charset=UTF-8",
        "application/vnd.kairya+json",
        "application/problem+json; charset=utf-8",
    ],
)
@pytest.mark.parametrize("corpo", [b"", b"{}"])
def test_cliente_json_recusa_e_reenvia_sem_duplicar(
    cliente: TestClient, sessao: SessaoSintetica, tipo: str, corpo: bytes
) -> None:
    primeira = cliente.post(RECUSAR, content=corpo, headers={"Content-Type": tipo})
    assert primeira.status_code == 200
    assert primeira.json()["action"]["state"] == "recusada"
    assert sessao.acao.state is EstadoDaAcao.RECUSADA
    assert sessao.acao.decided_at == AGORA
    assert sessao.commits == 1
    reenvio = cliente.post(RECUSAR, content=corpo, headers={"Content-Type": tipo})
    assert reenvio.status_code == 200
    assert reenvio.json() == primeira.json()
    assert sessao.acao.decided_at == AGORA


@pytest.mark.parametrize(
    ("metodo", "caminho"),
    [
        ("POST", "/api/missions/7/evaluation"),
        ("POST", "/api/missions"),
        ("POST", "/api/plans"),
        ("PATCH", "/api/me"),
    ],
)
def test_a_guarda_e_compartilhada_antes_do_banco(
    cliente: TestClient, metodo: str, caminho: str
) -> None:
    def banco_nao_deve_ser_resolvido() -> None:
        pytest.fail("a entrada sem JSON chegou a dependencia de banco")

    app.dependency_overrides[get_engine] = banco_nao_deve_ser_resolvido
    app.dependency_overrides[get_session] = banco_nao_deve_ser_resolvido
    resposta = cliente.request(
        metodo, caminho, content=b"", headers={"Content-Type": "text/plain"}
    )
    assert resposta.status_code == 415


def test_json_invalido_preserva_o_422(cliente: TestClient) -> None:
    resposta = cliente.post(
        "/api/missions", content=b"{", headers={"Content-Type": "application/json"}
    )
    assert resposta.status_code == 422
    assert resposta.json()["detail"][0]["type"] == "json_invalid"


def test_leitura_continua_sem_content_type(cliente: TestClient) -> None:
    resposta = cliente.get("/health")
    assert resposta.status_code == 200
    assert resposta.json() == {"status": "ok"}


def test_preflight_de_json_externo_nao_autoriza_a_mutacao(
    cliente: TestClient, sessao: SessaoSintetica
) -> None:
    resposta = cliente.options(
        RECUSAR,
        headers={
            "Origin": "https://attacker.invalid",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert resposta.status_code == 405
    assert "access-control-allow-origin" not in resposta.headers
    assert "access-control-allow-headers" not in resposta.headers
    assert sessao.acao.state is EstadoDaAcao.PROPOSTA
    assert sessao.commits == 0


@pytest.mark.parametrize(
    ("tipos", "status", "estado", "commits"),
    [
        (["text/plain", "application/json"], 415, EstadoDaAcao.PROPOSTA, 0),
        (["application/json", "text/plain"], 200, EstadoDaAcao.RECUSADA, 1),
    ],
)
def test_content_type_duplicado_segue_a_mesma_leitura_do_fastapi(
    cliente: TestClient,
    sessao: SessaoSintetica,
    tipos: list[str],
    status: int,
    estado: EstadoDaAcao,
    commits: int,
) -> None:
    # FastAPI usa o primeiro Content-Type para ler JSON. A guarda precisa ler
    # o mesmo cabecalho, sem procurar um fragmento JSON no outro valor.
    resposta = cliente.post(
        RECUSAR, content=b"", headers=[("Content-Type", tipo) for tipo in tipos]
    )
    assert resposta.status_code == status
    assert sessao.acao.state is estado
    assert sessao.commits == commits
