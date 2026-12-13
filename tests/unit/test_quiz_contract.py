"""O contrato do simulado: as fixtures e os esquemas, sem sobra nem falta.

A tela le as mesmas fixtures, entao uma mudanca so deste lado quebra aqui.
"""

import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from pydantic import TypeAdapter, ValidationError

from kairyaquest.modules.progression.schemas import QuizCompletionRead
from kairyaquest.modules.quizzes.schemas import (
    EmptyQuizRequest,
    QuizAnsweringItemRead,
    QuizCreate,
    QuizMarksWrite,
    QuizOptionsRead,
    QuizRead,
    QuizRequeueRead,
    QuizResponseWrite,
)

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
QUIZ: TypeAdapter[Any] = TypeAdapter(QuizRead)
CONTRATOS: list[tuple[str, TypeAdapter[Any]]] = [
    ("quiz_options.json", TypeAdapter(QuizOptionsRead)),
    ("quiz_answering.json", QUIZ),
    ("quiz_grading.json", QUIZ),
    ("quiz_completed.json", QUIZ),
    ("quiz_completion.json", TypeAdapter(QuizCompletionRead)),
    ("quiz_requeue.json", TypeAdapter(QuizRequeueRead)),
]


def _fixture(arquivo: str) -> dict[str, Any]:
    dados: dict[str, Any] = json.loads((FIXTURES / arquivo).read_text(encoding="utf-8"))
    return dados


@pytest.mark.parametrize(("arquivo", "modelo"), CONTRATOS)
def test_esquema_le_e_devolve_a_fixture(arquivo: str, modelo: TypeAdapter[Any]) -> None:
    bruto = _fixture(arquivo)
    assert modelo.validate_python(bruto).model_dump(mode="json") == bruto


@pytest.mark.parametrize(("arquivo", "modelo"), CONTRATOS)
def test_campo_a_mais_na_resposta_e_recusado(
    arquivo: str, modelo: TypeAdapter[Any]
) -> None:
    with pytest.raises(ValidationError, match="extra_forbidden"):
        modelo.validate_python({**_fixture(arquivo), "extra": 1})


def test_item_em_resposta_nao_tem_gabarito_nem_cartao() -> None:
    assert set(QuizAnsweringItemRead.model_fields) == {
        "position",
        "question",
        "response",
    }


@pytest.mark.parametrize("campo", ["answer", "card_id", "mark"])
def test_gabarito_em_answering_e_recusado(campo: str) -> None:
    bruto = _fixture("quiz_answering.json")
    bruto["items"][0][campo] = 1
    with pytest.raises(ValidationError, match="extra_forbidden"):
        QUIZ.validate_python(bruto)


def test_concluido_sem_textos_e_opcoes_vazias_sao_validos() -> None:
    concluido = {**_fixture("quiz_completed.json"), "items": []}
    assert QUIZ.validate_python(concluido).model_dump(mode="json") == concluido
    vazias: dict[str, object] = {"subjects": [], "open": None, "latest": None}
    lidas = QuizOptionsRead.model_validate(vazias)
    assert lidas.model_dump(mode="json") == vazias


def test_abandonado_nao_e_uma_leitura() -> None:
    with pytest.raises(ValidationError, match="union_tag_invalid"):
        QUIZ.validate_python({**_fixture("quiz_answering.json"), "state": "abandoned"})


def _pedido(**troca: object) -> dict[str, object]:
    return {
        "operation_id": str(uuid4()),
        "subject_id": 3,
        "question_count": 10,
        "timed": True,
        **troca,
    }


@pytest.mark.parametrize("tamanho", [10, 20, 30])
def test_tamanhos_aceitos(tamanho: int) -> None:
    pedido = QuizCreate.model_validate(_pedido(question_count=tamanho))
    assert pedido.question_count == tamanho


@pytest.mark.parametrize(
    "troca",
    [
        {"question_count": 15},
        {"timed": "sim"},
        {"subject_id": 0},
        {"operation_id": "x"},
        {"extra": 1},
    ],
    ids=str,
)
def test_pedido_invalido_e_recusado(troca: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        QuizCreate.model_validate(_pedido(**troca))


@pytest.mark.parametrize(
    ("enviada", "gravada"),
    [
        ("Um texto", "Um texto"),
        ("😀" * 2000, "😀" * 2000),
        ("  recuo\n", "  recuo\n"),
        (None, None),
        ("", None),
        (" \n\t", None),
    ],
    ids=["texto", "no-limite", "espacos-ficam", "nula", "vazia", "so-espacos"],
)
def test_resposta_vazia_vira_nula(enviada: str | None, gravada: str | None) -> None:
    lida = QuizResponseWrite.model_validate({"response": enviada})
    assert lida.response == gravada


@pytest.mark.parametrize(
    "corpo",
    [{"response": "x" * 2001}, {"response": "a\x00b"}, {}, {"response": "a", "b": 1}],
    ids=["longa", "nul", "ausente", "campo-a-mais"],
)
def test_resposta_invalida_e_recusada(corpo: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        QuizResponseWrite.model_validate(corpo)


def _marcas(*pares: tuple[int, str]) -> dict[str, object]:
    return {"marks": [{"position": p, "mark": m} for p, m in pares]}


def test_trinta_marcas_sao_aceitas() -> None:
    lidas = QuizMarksWrite.model_validate(
        _marcas(*((p, "wrong") for p in range(1, 31)))
    )
    assert len(lidas.marks) == 30


@pytest.mark.parametrize(
    "corpo",
    [
        _marcas(),
        _marcas((1, "certo")),
        _marcas((1, "correct"), (1, "wrong")),
        _marcas((0, "correct")),
        _marcas((31, "correct")),
        {**_marcas((1, "correct")), "extra": 1},
        {"marks": [{"position": 1, "mark": "correct", "extra": 1}]},
    ],
    ids=["nenhuma", "marca", "repetida", "zero", "trinta-e-um", "extra", "extra-item"],
)
def test_marcas_invalidas_sao_recusadas(corpo: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        QuizMarksWrite.model_validate(corpo)


def test_acao_sem_parametros_recusa_campo() -> None:
    EmptyQuizRequest.model_validate({})
    with pytest.raises(ValidationError, match="extra_forbidden"):
        EmptyQuizRequest.model_validate({"state": "completed"})
