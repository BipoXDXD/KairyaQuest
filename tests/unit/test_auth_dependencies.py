"""Fronteira de autenticação: origem confiável, guarda da conta e redação do 422."""

import json
import logging
from collections.abc import Generator, Iterator
from datetime import UTC, datetime
from typing import Any, cast
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient
from sqlalchemy.exc import (
    IntegrityError,
    NoResultFound,
    OperationalError,
    SQLAlchemyError,
)
from sqlalchemy.orm import Session
from sqlalchemy.orm.exc import StaleDataError
from starlette.requests import Request

from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_session
from kairyaquest.main import _validacao_da_requisicao
from kairyaquest.modules.users import auth_dependencies
from kairyaquest.modules.users.auth_dependencies import (
    Authenticated,
    account_guard,
    client_network,
    email_available,
    get_authenticated_account,
    trusted_client_origin,
)
from kairyaquest.modules.users.auth_domain import AuthenticatedAccount
from kairyaquest.modules.users.auth_errors import (
    AuthenticationRequiredError,
    CsrfRejectedError,
)


@pytest.mark.parametrize(
    "peer,forwarded,proxies,expected",
    [
        ("10.0.0.1", "203.0.113.1", (), "10.0.0.1"),
        (None, "203.0.113.1", (), "unknown"),
        ("10.0.0.1", None, ("10.0.0.1",), "10.0.0.1"),
        ("10.0.0.1", "203.0.113.1, 10.0.0.2", ("10.0.0.1", "10.0.0.2"), "203.0.113.1"),
        ("10.0.0.1", "198.51.100.9, 203.0.113.1", ("10.0.0.1",), "203.0.113.1"),
        ("10.0.0.1", "10.0.0.2", ("10.0.0.1", "10.0.0.2"), "10.0.0.2"),
    ],
)
def test_origem_de_abuso_confiavel(
    peer: str | None, forwarded: str | None, proxies: tuple[str, ...], expected: str
) -> None:
    assert _origem(peer, forwarded, proxies) == expected


def _origem(peer: str | None, forwarded: str | None, proxies: tuple[str, ...]) -> str:
    scope: dict[str, Any] = {
        "type": "http",
        "client": None if peer is None else (peer, 1234),
        "headers": []
        if forwarded is None
        else [(b"x-forwarded-for", forwarded.encode())],
    }
    config = ConfiguracaoDeAuth(_env_file=None, auth_trusted_proxy_ips=proxies)
    return trusted_client_origin(Request(scope), config)


@pytest.mark.parametrize(
    ("endereco", "rede"),
    [
        ("203.0.113.7", "203.0.113.7"),
        ("::ffff:203.0.113.7", "203.0.113.7"),
        ("2001:db8:1:2::a", "2001:db8:1:2::/64"),
        ("2001:db8:1:2:ffff::b", "2001:db8:1:2::/64"),
        ("2001:DB8::A", "2001:db8::/64"),
        ("unknown", "unknown"),
    ],
)
def test_rede_do_cliente(endereco: str, rede: str) -> None:
    assert client_network(endereco) == rede


@pytest.mark.parametrize("peer", ["10.0.0.1", "2001:db8:1:2::c"])
def test_origem_ipv6_vira_a_rede(peer: str) -> None:
    """Vale para o que o proxy informa e para quem chega sem passar por ele."""
    proxies = ("10.0.0.1",)
    assert _origem(peer, "2001:db8:1:2::a", proxies) == "2001:db8:1:2::/64"


def test_lista_confiavel_compara_o_endereco_inteiro() -> None:
    """Um vizinho no mesmo /64 do proxy nao herda a confianca dele."""
    proxies = ("2001:db8:9:9::1",)

    assert _origem("2001:db8:9:9::1", "203.0.113.1", proxies) == "203.0.113.1"
    assert _origem("2001:db8:9:9::2", "203.0.113.1", proxies) == "2001:db8:9:9::/64"


def _avisos_de_proxy(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.__dict__.get("event") == "untrusted_proxy"]


def test_forwarding_de_par_nao_confiavel_avisa_uma_vez_por_hora(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    agora = 100.0
    monkeypatch.setattr(auth_dependencies, "monotonic", lambda: agora)
    monkeypatch.setattr(auth_dependencies, "_ultimo_aviso_de_proxy", None)

    with caplog.at_level(logging.WARNING):
        for _ in range(2):
            _origem("198.51.100.77", "203.0.113.66", ("10.0.0.1",))
        assert len(_avisos_de_proxy(caplog)) == 1

        agora += 3599
        _origem("198.51.100.77", "203.0.113.66", ("10.0.0.1",))
        assert len(_avisos_de_proxy(caplog)) == 1

        agora += 1
        _origem("198.51.100.77", "203.0.113.66", ("10.0.0.1",))
        assert len(_avisos_de_proxy(caplog)) == 2

    for registro in _avisos_de_proxy(caplog):
        assert registro.levelno == logging.WARNING
        assert "198.51.100.77" not in str(registro.__dict__)
        assert "203.0.113.66" not in str(registro.__dict__)


@pytest.mark.parametrize(
    ("peer", "forwarded"), [("10.0.0.1", "203.0.113.1"), ("198.51.100.77", None)]
)
def test_proxy_confiavel_ou_acesso_direto_nao_avisam(
    peer: str,
    forwarded: str | None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(auth_dependencies, "_ultimo_aviso_de_proxy", None)
    with caplog.at_level(logging.WARNING):
        _origem(peer, forwarded, ("10.0.0.1",))

    assert _avisos_de_proxy(caplog) == []


def test_header_invalido_de_proxy_recusado() -> None:
    request = Request(
        {
            "type": "http",
            "client": ("10.0.0.1", 1234),
            "headers": [(b"x-forwarded-for", b"not-an-ip")],
        }
    )
    with pytest.raises(CsrfRejectedError):
        trusted_client_origin(
            request,
            ConfiguracaoDeAuth(_env_file=None, auth_trusted_proxy_ips=("10.0.0.1",)),
        )


class _SessaoFalsa:
    """So o que a guarda usa: o rollback e a consulta da conta."""

    def __init__(
        self,
        *,
        conta_existe: bool,
        falha_no_rollback: SQLAlchemyError | None = None,
        falha_na_consulta: SQLAlchemyError | None = None,
    ) -> None:
        self.conta_existe = conta_existe
        self.falha_no_rollback = falha_no_rollback
        self.falha_na_consulta = falha_na_consulta
        self.chamadas: list[str] = []

    def rollback(self) -> None:
        self.chamadas.append("rollback")
        if self.falha_no_rollback is not None:
            raise self.falha_no_rollback

    def scalar(self, _consulta: object) -> int | None:
        self.chamadas.append("consulta")
        if self.falha_na_consulta is not None:
            raise self.falha_na_consulta
        return CONTA.user_id if self.conta_existe else None


CONTA = AuthenticatedAccount(
    7, UUID(int=7), UUID(int=8), datetime(2026, 12, 11, tzinfo=UTC)
)


def _erros_de_conta_ausente() -> list[Exception]:
    return [
        IntegrityError("INSERT", {}, Exception("fk")),
        StaleDataError("0 linhas"),
        NoResultFound("nenhuma linha"),
        AssertionError(),
    ]


def _guarda(sessao: _SessaoFalsa) -> Generator[AuthenticatedAccount]:
    guarda = cast(
        Generator[AuthenticatedAccount], account_guard(CONTA, cast(Session, sessao))
    )
    assert next(guarda) is CONTA
    return guarda


@pytest.mark.parametrize(
    "erro", _erros_de_conta_ausente(), ids=lambda e: type(e).__name__
)
def test_guarda_converte_quando_a_conta_sumiu(erro: Exception) -> None:
    sessao = _SessaoFalsa(conta_existe=False)
    with pytest.raises(AuthenticationRequiredError) as saiu:
        _guarda(sessao).throw(erro)
    assert saiu.value.__cause__ is erro
    # A transacao abortada recusaria a consulta: o rollback vem antes.
    assert sessao.chamadas == ["rollback", "consulta"]


@pytest.mark.parametrize(
    "erro", _erros_de_conta_ausente(), ids=lambda e: type(e).__name__
)
def test_guarda_preserva_o_erro_com_a_conta_viva(erro: Exception) -> None:
    with pytest.raises(type(erro)) as saiu:
        _guarda(_SessaoFalsa(conta_existe=True)).throw(erro)
    assert saiu.value is erro


def test_guarda_nao_consulta_a_conta_por_outro_erro() -> None:
    sessao = _SessaoFalsa(conta_existe=False)
    erro = RuntimeError("defeito")
    with pytest.raises(RuntimeError) as saiu:
        _guarda(sessao).throw(erro)
    assert saiu.value is erro
    assert sessao.chamadas == []


def test_guarda_nao_consulta_a_conta_no_sucesso() -> None:
    sessao = _SessaoFalsa(conta_existe=False)
    guarda = _guarda(sessao)
    with pytest.raises(StopIteration):
        next(guarda)
    assert sessao.chamadas == []


@pytest.mark.parametrize("onde", ["falha_no_rollback", "falha_na_consulta"])
def test_falha_da_verificacao_nao_mascara_o_erro_original(onde: str) -> None:
    queda = OperationalError("SELECT", {}, Exception("conexao perdida"))
    sessao = _SessaoFalsa(conta_existe=False, **{onde: queda})
    erro = AssertionError("invariante")
    with pytest.raises(AssertionError) as saiu:
        _guarda(sessao).throw(erro)
    assert saiu.value is erro


def test_guarda_termina_antes_do_stream() -> None:
    """Depois do primeiro byte nao ha mais `401` a dar.

    Se a guarda ainda estivesse aberta, trocaria o erro do stream por um que o
    Starlette nao consegue responder, e usaria a sessao no meio da transmissao.
    """
    sessao = _SessaoFalsa(conta_existe=False)
    erro = AssertionError("falha no meio do stream")
    app = FastAPI()
    app.dependency_overrides[get_authenticated_account] = lambda: CONTA
    app.dependency_overrides[get_session] = lambda: sessao

    @app.get("/stream")
    def transmitir(account: Authenticated) -> StreamingResponse:
        def pedacos() -> Iterator[str]:
            yield str(account.user_id)
            raise erro

        return StreamingResponse(pedacos())

    with pytest.raises(AssertionError) as saiu:
        TestClient(app).get("/stream")
    assert saiu.value is erro
    assert sessao.chamadas == []


_EMAIL_LIGADO: dict[str, Any] = {
    "email_enabled": True,
    "email_api_key": "chave-ficticia",
    "email_from": "kairya@example.org",
    "email_public_base_url": "https://example.org",
    "email_daily_limit": 1,
    "email_monthly_limit": 1,
}


@pytest.mark.parametrize("ligado", [True, False])
def test_email_disponivel_segue_a_configuracao_de_envio(ligado: bool) -> None:
    config = ConfiguracaoDeAuth(
        _env_file=None, **(_EMAIL_LIGADO | {"email_enabled": ligado})
    )
    assert email_available(config) is ligado


@pytest.mark.parametrize(
    ("caminho", "mensagem"),
    [
        (
            "/api/auth/email-verification/confirm",
            "entrada de autenticacao invalida",
        ),
        ("/api/account-deletion/confirm", "entrada de autenticacao invalida"),
        ("/api/me/reminders/devices", "entrada invalida"),
        ("/api/me/feedback", "entrada invalida"),
    ],
)
def test_422_de_rota_com_segredo_nao_devolve_a_entrada(
    caminho: str, mensagem: str
) -> None:
    resposta = _recusa_de_validacao(caminho)
    assert resposta == {
        "detail": [
            {
                "type": "value_error",
                "loc": ["body"],
                "msg": mensagem,
            }
        ]
    }


def test_422_das_outras_rotas_segue_dizendo_o_campo() -> None:
    assert _recusa_de_validacao("/api/missions")["detail"][0]["input"] == "SEGREDO"


def _recusa_de_validacao(caminho: str) -> dict[str, Any]:
    request = Request(
        {"type": "http", "method": "POST", "path": caminho, "headers": []}
    )
    erro = RequestValidationError(
        [{"type": "x", "loc": ("body", "token"), "msg": "m", "input": "SEGREDO"}]
    )
    corpo: dict[str, Any] = json.loads(
        bytes(_validacao_da_requisicao(request, erro).body)
    )
    return corpo
