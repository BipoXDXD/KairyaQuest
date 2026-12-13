"""Recusas do simulado. O `code` e contrato; o status HTTP pertence ao main.py."""

from collections.abc import Mapping, Sequence
from typing import ClassVar

from kairyaquest.core.errors import DomainError


class QuizError(DomainError):
    """Base das recusas: `extra` sao os campos que acompanham o `code`."""

    code: ClassVar[str]
    detail: ClassVar[str]

    def __init__(self, **extra: object) -> None:
        super().__init__(self.detail)
        self.extra: Mapping[str, object] = extra


class QuizNotFoundError(QuizError):
    """Inexistente, de outro aluno ou abandonado: a resposta e a mesma."""

    code = "quiz_not_found"
    detail = "simulado nao encontrado"


class QuizAlreadyOpenError(QuizError):
    code = "quiz_already_open"
    detail = "ja existe um simulado aberto"


class QuizOperationReusedError(QuizError):
    code = "quiz_operation_reused"
    detail = "esta operacao ja criou outro simulado"


class QuizNotAnsweringError(QuizError):
    code = "quiz_not_answering"
    detail = "o simulado nao aceita mais respostas"


class QuizNotGradingError(QuizError):
    code = "quiz_not_grading"
    detail = "o simulado nao esta em correcao"


class QuizMarksIncompleteError(QuizError):
    code = "quiz_marks_incomplete"
    detail = "faltam respostas para marcar"

    def __init__(self, *, missing: Sequence[int]) -> None:
        super().__init__(missing=list(missing))


class QuizNotCompletedError(QuizError):
    code = "quiz_not_completed"
    detail = "o simulado ainda nao foi concluido"


class QuizAlreadyCompletedError(QuizError):
    code = "quiz_already_completed"
    detail = "o simulado ja foi concluido"


class QuizTextsExpiredError(QuizError):
    code = "quiz_texts_expired"
    detail = "os textos deste simulado ja foram apagados"


class QuizNotEnoughCardsError(QuizError):
    code = "quiz_not_enough_cards"
    detail = "a materia nao tem cartoes suficientes"

    def __init__(self, *, available: int) -> None:
        super().__init__(available=available)


class QuizPositionNotFoundError(QuizError):
    code = "quiz_position_not_found"
    detail = "o simulado nao tem esta posicao"
