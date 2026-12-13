"""Contratos do simulado. Um formato por fase: o gabarito so existe depois dela."""

from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from kairyaquest.core.validation import TextoPersistivel
from kairyaquest.modules.flashcards.schemas import CardRead, InstantUTC, ResourceId
from kairyaquest.modules.quizzes.domain import (
    MAX_QUESTIONS,
    MIN_CARDS,
    RESPONSE_MAX,
    QuizMark,
    QuizState,
)

Position = Annotated[int, Field(strict=True, ge=1, le=MAX_QUESTIONS)]
QuestionCount = Annotated[int, Field(strict=True, ge=MIN_CARDS, le=MAX_QUESTIONS)]
Count = Annotated[int, Field(strict=True, ge=0)]


def _blank_to_none(text: str) -> str | None:
    return text if text.strip() else None


class QuizSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")


class QuizCreate(QuizSchema):
    operation_id: UUID
    subject_id: ResourceId
    question_count: Literal[10, 20, 30]
    timed: Annotated[bool, Field(strict=True)]


class QuizResponseWrite(QuizSchema):
    """Resposta vazia ou so com espacos vale como nao respondida."""

    response: (
        Annotated[
            TextoPersistivel,
            Field(max_length=RESPONSE_MAX),
            AfterValidator(_blank_to_none),
        ]
        | None
    )


class QuizMarkWrite(QuizSchema):
    position: Position
    mark: QuizMark


class QuizMarksWrite(QuizSchema):
    marks: list[QuizMarkWrite] = Field(min_length=1, max_length=MAX_QUESTIONS)

    @model_validator(mode="after")
    def _unique_positions(self) -> Self:
        if len({item.position for item in self.marks}) != len(self.marks):
            raise ValueError("posicao repetida na lista")
        return self


class EmptyQuizRequest(QuizSchema):
    """Entregar, concluir, trazer e descartar: objeto JSON sem campos."""


class QuizCountsRead(QuizSchema):
    correct: Count
    partial: Count
    wrong: Count


class QuizAnsweringItemRead(QuizSchema):
    """Sem gabarito e sem cartao: quem responde ainda nao pode ve-los."""

    position: Position
    question: str
    response: str | None


class QuizGradedItemRead(QuizSchema):
    position: Position
    question: str
    response: str | None
    answer: str
    mark: QuizMark | None


class _QuizBase(QuizSchema):
    id: ResourceId
    subject_id: ResourceId
    subject_title: str
    question_count: QuestionCount
    started_at: InstantUTC
    deadline_at: InstantUTC | None
    server_now: InstantUTC


class QuizAnsweringRead(_QuizBase):
    state: Literal[QuizState.ANSWERING] = QuizState.ANSWERING
    items: list[QuizAnsweringItemRead]


class QuizGradingRead(_QuizBase):
    state: Literal[QuizState.GRADING] = QuizState.GRADING
    items: list[QuizGradedItemRead]


class QuizCompletedRead(_QuizBase):
    """`items` fica vazio quando os textos passam do prazo; as contagens ficam."""

    state: Literal[QuizState.COMPLETED] = QuizState.COMPLETED
    items: list[QuizGradedItemRead]
    completed_at: InstantUTC
    requeued_at: InstantUTC | None
    counts: QuizCountsRead


QuizRead = Annotated[
    QuizAnsweringRead | QuizGradingRead | QuizCompletedRead,
    Field(discriminator="state"),
]


class QuizResponseSaved(QuizSchema):
    position: Position
    saved_at: InstantUTC


class QuizRequeueRead(QuizSchema):
    requeued: Count
    skipped: Count
    generated_at: InstantUTC
    cards: list[CardRead]


class QuizDiscardRead(QuizSchema):
    id: ResourceId
    state: Literal[QuizState.ABANDONED] = QuizState.ABANDONED


class QuizSubjectOption(QuizSchema):
    id: ResourceId
    title: str
    available_cards: Count
    has_deck: bool


class OpenQuizRead(QuizSchema):
    id: ResourceId
    subject_title: str
    state: Literal[QuizState.ANSWERING, QuizState.GRADING]
    question_count: QuestionCount
    deadline_at: InstantUTC | None


class LatestQuizRead(QuizSchema):
    """O ultimo concluido que ainda tem textos para mostrar."""

    id: ResourceId
    subject_title: str
    completed_at: InstantUTC
    counts: QuizCountsRead


class QuizOptionsRead(QuizSchema):
    subjects: list[QuizSubjectOption]
    open: OpenQuizRead | None
    latest: LatestQuizRead | None
