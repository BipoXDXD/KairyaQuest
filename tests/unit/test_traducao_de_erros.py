"""A traducao das excecoes do transporte e do payload, sem banco e sem servidor.

Importa o nome privado `_traduzir_erros` de proposito: e o unico ponto da
traducao, e os testes do chat so o exercitam por um caminho (o do servidor
falso), deixando metade de cada `except` sem prova propria.
"""

import httpx2
import pytest
from pydantic import BaseModel, ValidationError

from kairyaquest.modules.tutoring.groq_provider import _traduzir_erros
from kairyaquest.modules.tutoring.provider import (
    ProvedorIndisponivelError,
    TempoEsgotadoError,
)

_PEDIDO = httpx2.Request("POST", "https://provedor.invalido/openai/v1/chat/completions")


def _resposta(status: int) -> httpx2.Response:
    return httpx2.Response(status, request=_PEDIDO)


def _erro_validacao() -> ValidationError:
    class _Modelo(BaseModel):
        campo: int

    try:
        _Modelo.model_validate({"campo": "nao-inteiro"})
    except ValidationError as erro:
        return erro
    raise AssertionError("ValidationError esperado")  # pragma: no cover


CASOS = [
    pytest.param(
        httpx2.ReadTimeout("x"),
        TempoEsgotadoError,
        id="httpx2-read-timeout",
    ),
    pytest.param(
        httpx2.ConnectTimeout("x"),
        TempoEsgotadoError,
        id="httpx2-connect-timeout",
    ),
    pytest.param(
        httpx2.HTTPStatusError("falhou", request=_PEDIDO, response=_resposta(500)),
        ProvedorIndisponivelError,
        id="httpx2-status-500",
    ),
    pytest.param(
        httpx2.ConnectError("x"),
        ProvedorIndisponivelError,
        id="httpx2-transporte-cru",
    ),
    pytest.param(
        _erro_validacao(),
        ProvedorIndisponivelError,
        id="pydantic-validation-error",
    ),
    pytest.param(
        ValueError("payload invalido"),
        ProvedorIndisponivelError,
        id="value-error-payload",
    ),
]


@pytest.mark.parametrize(("original", "traduzida"), CASOS)
def test_a_excecao_sai_traduzida_com_a_original_como_causa(
    original: Exception, traduzida: type[Exception]
) -> None:
    with pytest.raises(traduzida) as saiu, _traduzir_erros():
        raise original

    # `type is`, e nao `isinstance`: uma classe nao pode passar pela outra.
    assert type(saiu.value) is traduzida
    assert saiu.value.__cause__ is original


@pytest.mark.parametrize(
    "original",
    [
        pytest.param(RuntimeError("erro inesperado"), id="runtime-error"),
        pytest.param(KeyError("chave"), id="key-error"),
    ],
)
def test_excecao_nao_relacionada_atravessa_sem_traducao(original: Exception) -> None:
    with pytest.raises(type(original)) as saiu, _traduzir_erros():
        raise original

    assert saiu.value is original
    assert saiu.value.__cause__ is None


def test_generator_exit_atravessa_sem_traducao() -> None:
    original = GeneratorExit("consumidor interrompeu o stream")

    with pytest.raises(GeneratorExit) as saiu, _traduzir_erros():
        raise original

    assert saiu.value is original
    assert saiu.value.__cause__ is None
