"""Cada recusa do simulado sai com o status, o `code` e os campos do contrato."""

import json

import pytest
from starlette.requests import Request
from starlette.responses import Response

from kairyaquest.main import app
from kairyaquest.modules.quizzes import errors
from kairyaquest.modules.quizzes.errors import QuizError

CASOS: list[tuple[QuizError, int, dict[str, object]]] = [
    (errors.QuizNotFoundError(), 404, {"code": "quiz_not_found"}),
    (errors.QuizAlreadyOpenError(), 409, {"code": "quiz_already_open"}),
    (errors.QuizOperationReusedError(), 409, {"code": "quiz_operation_reused"}),
    (errors.QuizNotAnsweringError(), 409, {"code": "quiz_not_answering"}),
    (errors.QuizNotGradingError(), 409, {"code": "quiz_not_grading"}),
    (
        errors.QuizMarksIncompleteError(missing=(3, 7)),
        409,
        {"code": "quiz_marks_incomplete", "missing": [3, 7]},
    ),
    (errors.QuizNotCompletedError(), 409, {"code": "quiz_not_completed"}),
    (errors.QuizAlreadyCompletedError(), 409, {"code": "quiz_already_completed"}),
    (errors.QuizTextsExpiredError(), 409, {"code": "quiz_texts_expired"}),
    (
        errors.QuizNotEnoughCardsError(available=4),
        422,
        {"code": "quiz_not_enough_cards", "available": 4},
    ),
    (errors.QuizPositionNotFoundError(), 422, {"code": "quiz_position_not_found"}),
]


@pytest.mark.parametrize(
    ("erro", "status", "corpo"), CASOS, ids=[erro.code for erro, _, _ in CASOS]
)
def test_recusa_vira_resposta(
    erro: QuizError, status: int, corpo: dict[str, object]
) -> None:
    tratar = app.exception_handlers[QuizError]
    resposta = tratar(Request({"type": "http"}), erro)
    assert isinstance(resposta, Response)
    assert resposta.status_code == status
    assert json.loads(bytes(resposta.body)) == {"detail": str(erro), **corpo}


def test_toda_recusa_esta_nos_casos() -> None:
    assert {type(erro) for erro, _, _ in CASOS} == set(QuizError.__subclasses__())
