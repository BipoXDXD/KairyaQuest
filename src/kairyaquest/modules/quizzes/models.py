"""Simulados e itens. Os textos sao copias: editar o cartao nao muda a prova."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Identity,
    Index,
    Integer,
    SmallInteger,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

# Registram os alvos das chaves estrangeiras.
import kairyaquest.modules.flashcards.models
import kairyaquest.modules.subjects.models
import kairyaquest.modules.users.models  # noqa: F401
from kairyaquest.core.base import Base
from kairyaquest.core.texto_de_enum import TextoDeEnum
from kairyaquest.modules.quizzes.domain import (
    MAX_QUESTIONS,
    MIN_CARDS,
    RESPONSE_MAX,
    QuizMark,
    QuizState,
)

_STATES = ", ".join(f"'{s.value}'" for s in QuizState)
_MARKS = ", ".join(f"'{m.value}'" for m in QuizMark)


class QuizAttempt(Base):
    """Um simulado. Quem altera chama antes `state.lock_attempt`."""

    __tablename__ = "quiz_attempts"

    id: Mapped[int] = mapped_column(Integer, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    subject_id: Mapped[int] = mapped_column(Integer)
    subject_title: Mapped[str] = mapped_column(Text)
    operation_id: Mapped[UUID] = mapped_column(Uuid)
    fingerprint: Mapped[str] = mapped_column(Text)
    requested_count: Mapped[int] = mapped_column(SmallInteger)
    question_count: Mapped[int] = mapped_column(SmallInteger)
    state: Mapped[QuizState] = mapped_column(TextoDeEnum(QuizState))
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    deadline_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    answers_closed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    abandoned_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    requeued_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    correct_count: Mapped[int | None] = mapped_column(SmallInteger, default=None)
    partial_count: Mapped[int | None] = mapped_column(SmallInteger, default=None)
    wrong_count: Mapped[int | None] = mapped_column(SmallInteger, default=None)

    __table_args__ = (
        UniqueConstraint("user_id", "id", name="uq_quiz_attempts_user_id_id"),
        UniqueConstraint(
            "user_id", "operation_id", name="uq_quiz_attempts_user_id_operation_id"
        ),
        ForeignKeyConstraint(
            ["user_id", "subject_id"],
            ["subjects.user_id", "subjects.id"],
            name="fk_quiz_attempts_subject_owner",
            ondelete="CASCADE",
        ),
        CheckConstraint(
            "char_length(subject_title) BETWEEN 1 AND 120",
            name="ck_quiz_attempts_subject_title",
        ),
        CheckConstraint(
            "fingerprint ~ '^[0-9a-f]{64}$'", name="ck_quiz_attempts_fingerprint"
        ),
        CheckConstraint(
            "requested_count IN (10, 20, 30)", name="ck_quiz_attempts_requested_count"
        ),
        CheckConstraint(
            f"question_count BETWEEN {MIN_CARDS} AND {MAX_QUESTIONS} "
            "AND question_count <= requested_count",
            name="ck_quiz_attempts_question_count",
        ),
        CheckConstraint(f"state IN ({_STATES})", name="ck_quiz_attempts_state"),
        CheckConstraint(
            "deadline_at > started_at", name="ck_quiz_attempts_deadline_at"
        ),
        CheckConstraint(
            "requeued_at IS NULL OR state = 'completed'",
            name="ck_quiz_attempts_requeued_at",
        ),
        # Um estado desconhecido e recusado so por `ck_quiz_attempts_state`.
        CheckConstraint(
            "CASE state "
            "WHEN 'answering' THEN answers_closed_at IS NULL "
            "AND completed_at IS NULL AND abandoned_at IS NULL "
            "WHEN 'grading' THEN answers_closed_at IS NOT NULL "
            "AND completed_at IS NULL AND abandoned_at IS NULL "
            "WHEN 'completed' THEN answers_closed_at IS NOT NULL "
            "AND completed_at IS NOT NULL AND abandoned_at IS NULL "
            "WHEN 'abandoned' THEN abandoned_at IS NOT NULL "
            "AND completed_at IS NULL END",
            name="ck_quiz_attempts_state_data",
        ),
        # `num_nulls` antes da soma: com uma contagem nula a soma seria nula, e o
        # CHECK aceita nulo.
        CheckConstraint(
            "CASE WHEN state = 'completed' "
            "THEN num_nulls(correct_count, partial_count, wrong_count) = 0 "
            "AND least(correct_count, partial_count, wrong_count) >= 0 "
            "AND correct_count + partial_count + wrong_count = question_count "
            "ELSE num_nulls(correct_count, partial_count, wrong_count) = 3 END",
            name="ck_quiz_attempts_counts",
        ),
        Index(
            "uq_quiz_attempts_open",
            "user_id",
            unique=True,
            postgresql_where=text("state IN ('answering', 'grading')"),
        ),
        Index(
            "ix_quiz_attempts_user_completed",
            "user_id",
            "completed_at",
            postgresql_where=text("state = 'completed'"),
        ),
        Index("ix_quiz_attempts_user_subject", "user_id", "subject_id"),
    )


class QuizItem(Base):
    """Uma pergunta do simulado, com o gabarito do momento em que ele comecou."""

    __tablename__ = "quiz_items"

    id: Mapped[int] = mapped_column(Integer, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer)
    attempt_id: Mapped[int] = mapped_column(Integer)
    position: Mapped[int] = mapped_column(SmallInteger)
    card_id: Mapped[int] = mapped_column(Integer)
    question: Mapped[str] = mapped_column(Text)
    answer: Mapped[str] = mapped_column(Text)
    response: Mapped[str | None] = mapped_column(Text, default=None)
    mark: Mapped[QuizMark | None] = mapped_column(
        TextoDeEnum(QuizMark, anulavel=True), default=None
    )

    __table_args__ = (
        UniqueConstraint(
            "attempt_id", "position", name="uq_quiz_items_attempt_id_position"
        ),
        UniqueConstraint(
            "attempt_id", "card_id", name="uq_quiz_items_attempt_id_card_id"
        ),
        ForeignKeyConstraint(
            ["user_id", "attempt_id"],
            ["quiz_attempts.user_id", "quiz_attempts.id"],
            name="fk_quiz_items_attempt_owner",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["user_id", "card_id"],
            ["flashcards.user_id", "flashcards.id"],
            name="fk_quiz_items_card_owner",
            ondelete="CASCADE",
        ),
        CheckConstraint(
            f"position BETWEEN 1 AND {MAX_QUESTIONS}", name="ck_quiz_items_position"
        ),
        CheckConstraint(
            "char_length(question) BETWEEN 1 AND 500", name="ck_quiz_items_question"
        ),
        CheckConstraint(
            "char_length(answer) BETWEEN 1 AND 4000", name="ck_quiz_items_answer"
        ),
        CheckConstraint(
            f"char_length(response) BETWEEN 1 AND {RESPONSE_MAX}",
            name="ck_quiz_items_response",
        ),
        CheckConstraint(f"mark IN ({_MARKS})", name="ck_quiz_items_mark"),
        Index("ix_quiz_items_user_attempt", "user_id", "attempt_id"),
        Index("ix_quiz_items_user_card", "user_id", "card_id"),
    )
