"""O contrato da semana no Diario: a fixture e a resposta, sem sobra nem falta.

A tela le a mesma fixture, entao uma mudanca so deste lado quebra aqui.
"""

import json
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from kairyaquest.modules.progression.schemas import WeeklyProgressRead
from kairyaquest.modules.progression.weekly import (
    Atencao,
    NumerosDaSemana,
    Periodo,
    ResultadoDosSimulados,
    Semana,
    SemanaLida,
)

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures/weekly_progress.json"
OBJETOS = (
    (),
    ("period",),
    ("comparison_period",),
    ("totals",),
    ("comparison",),
    ("daily_focus", 0),
    ("attention", 0),
    ("attention", 1),
    ("attention", 2),
    ("quiz_results",),
)


def _dados() -> dict[str, Any]:
    dados: dict[str, Any] = json.loads(FIXTURE.read_text(encoding="utf-8"))
    return dados


def _com(caminho: tuple[str | int, ...], valor: object) -> dict[str, Any]:
    """A fixture com `valor` em `caminho`."""
    dados = _dados()
    alvo: Any = dados
    for passo in caminho[:-1]:
        alvo = alvo[passo]
    alvo[caminho[-1]] = valor
    return dados


def test_a_fixture_e_o_contrato_da_rota() -> None:
    dados = _dados()
    lido = WeeklyProgressRead.model_validate(dados)
    assert lido.model_dump(mode="json") == dados


@pytest.mark.parametrize(
    ("caminho", "valor"),
    [
        (("comparison", "retention_percent"), None),
        (("totals", "retention_percent"), 0),
        (("totals", "retention_percent"), 100),
        (("attention", 2, "verdict"), "nao_atende"),
        (("attention", 2, "title"), "x" * 80),
        (("attention",), []),
        (("week",), "previous"),
        (("totals", "quizzes_completed"), 0),
        (("quiz_results",), None),
    ],
)
def test_valores_da_borda_sao_aceitos(
    caminho: tuple[str | int, ...], valor: object
) -> None:
    dados = _com(caminho, valor)
    assert WeeklyProgressRead.model_validate(dados).model_dump(mode="json") == dados


@pytest.mark.parametrize(
    ("caminho", "valor"),
    [
        pytest.param(("attention", 0, "count"), 0, id="missoes-zero"),
        pytest.param(("attention", 1, "count"), 0, id="cartoes-zero"),
        pytest.param(("attention", 0, "code"), "outro", id="codigo-desconhecido"),
        pytest.param(("attention", 2, "verdict"), "atende", id="veredito-atende"),
        pytest.param(("attention", 2, "title"), "x" * 81, id="titulo-longo"),
        pytest.param(("totals", "retention_percent"), 101, id="retencao-acima"),
        pytest.param(("totals", "retention_percent"), -1, id="retencao-negativa"),
        pytest.param(("totals", "focus_minutes"), -1, id="foco-negativo"),
        pytest.param(("totals", "quizzes_completed"), -1, id="simulados-negativos"),
        pytest.param(("quiz_results", "wrong"), -1, id="erradas-negativas"),
        pytest.param(("daily_focus",), [], id="sem-os-sete-dias"),
        pytest.param(("daily_focus",), _dados()["daily_focus"] * 2, id="dias-demais"),
        pytest.param(("attention",), _dados()["attention"] * 2, id="atencao-demais"),
        pytest.param(("week",), "next", id="semana-desconhecida"),
    ],
)
def test_valor_fora_do_contrato_e_recusado(
    caminho: tuple[str | int, ...], valor: object
) -> None:
    with pytest.raises(ValidationError):
        WeeklyProgressRead.model_validate(_com(caminho, valor))


@pytest.mark.parametrize("objeto", OBJETOS, ids=str)
def test_campo_a_mais_e_recusado(objeto: tuple[str | int, ...]) -> None:
    with pytest.raises(ValidationError, match="extra_forbidden"):
        WeeklyProgressRead.model_validate(_com((*objeto, "extra"), 1))


def test_as_marcas_da_semana_chegam_a_resposta() -> None:
    zerados = NumerosDaSemana(0, 0, 0, None)
    dias = [date(2026, 12, 7) + timedelta(days=n) for n in range(7)]
    periodo = Periodo(dias[0], dias[-1])
    lida = SemanaLida(
        semana=Semana.CURRENT,
        periodo=periodo,
        periodo_comparado=periodo,
        totais=zerados,
        comparacao=zerados,
        foco_por_dia=tuple((dia, 0) for dia in dias),
        atencao=Atencao(0, 0, None),
        quiz_results=ResultadoDosSimulados(correct=14, partial=4, wrong=2),
    )
    resposta = WeeklyProgressRead.da_semana(lida).model_dump(mode="json")
    assert resposta["quiz_results"] == {"correct": 14, "partial": 4, "wrong": 2}
