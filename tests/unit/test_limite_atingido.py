"""O teto de itens abertos vira `422` com o `code` do contrato da Fase 11."""

import json

import pytest
from starlette.requests import Request

from kairyaquest import main
from kairyaquest.core.errors import CodigoDeLimite, LimiteAtingidoError
from kairyaquest.main import app


@pytest.mark.parametrize(
    ("codigo", "limite"),
    [
        ("limite_de_missoes", 50),
        ("limite_de_baralhos", 100),
        ("limite_de_cartoes", 5000),
    ],
)
def test_teto_atingido_vira_422_com_code(codigo: CodigoDeLimite, limite: int) -> None:
    erro = LimiteAtingidoError(codigo, limite)
    assert (erro.codigo, erro.limite) == (codigo, limite)
    assert app.exception_handlers[LimiteAtingidoError] is main._limite_atingido
    resposta = main._limite_atingido(Request({"type": "http"}), erro)
    assert resposta.status_code == 422
    assert json.loads(bytes(resposta.body)) == {
        "detail": f"limite de {limite} itens atingido",
        "code": codigo,
    }
