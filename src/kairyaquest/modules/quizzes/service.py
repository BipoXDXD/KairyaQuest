"""Casos de uso do simulado, sem HTTP. Nenhum commita: isso cabe ao router.

Ordem das travas, a mesma da exclusao de conta: o simulado, a materia, os cartoes
por `id` e por fim `users`.
"""

from collections.abc import Sequence
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import Select, delete, exists, func, insert, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.flashcards.models import Flashcard, FlashcardDeck
from kairyaquest.modules.flashcards.operations import operation_fingerprint
from kairyaquest.modules.quizzes.domain import (
    MIN_CARDS,
    SECONDS_PER_QUESTION,
    QuizState,
    effective_state,
)
from kairyaquest.modules.quizzes.errors import (
    QuizAlreadyCompletedError,
    QuizAlreadyOpenError,
    QuizNotAnsweringError,
    QuizNotEnoughCardsError,
    QuizNotFoundError,
    QuizNotGradingError,
    QuizOperationReusedError,
    QuizPositionNotFoundError,
)
from kairyaquest.modules.quizzes.models import QuizAttempt, QuizItem
from kairyaquest.modules.quizzes.schemas import (
    LatestQuizRead,
    OpenQuizRead,
    QuizAnsweringItemRead,
    QuizAnsweringRead,
    QuizCompletedRead,
    QuizCountsRead,
    QuizCreate,
    QuizDiscardRead,
    QuizGradedItemRead,
    QuizGradingRead,
    QuizMarksWrite,
    QuizOptionsRead,
    QuizRead,
    QuizResponseSaved,
    QuizResponseWrite,
    QuizSubjectOption,
)
from kairyaquest.modules.quizzes.state import lock_attempt
from kairyaquest.modules.subjects.models import Subject, SubjectLink

# --- Opcoes ------------------------------------------------------------------


def read_options(session: Session, *, user_id: int, clock: Clock) -> QuizOptionsRead:
    """O que da para comecar agora, o simulado aberto e o ultimo com textos."""
    return QuizOptionsRead(
        subjects=_subject_options(session, user_id),
        open=_open_quiz(session, user_id, clock),
        latest=_latest_quiz(session, user_id),
    )


def _subject_options(session: Session, user_id: int) -> list[QuizSubjectOption]:
    # O banco garante um vinculo por materia e baralho: nenhum cartao conta duas vezes.
    rows = session.execute(
        select(
            Subject.id,
            Subject.title,
            func.count(Flashcard.id),
            func.count(FlashcardDeck.id) > 0,
        )
        .outerjoin(
            SubjectLink,
            (SubjectLink.user_id == Subject.user_id)
            & (SubjectLink.subject_id == Subject.id),
        )
        .outerjoin(
            FlashcardDeck,
            (FlashcardDeck.user_id == SubjectLink.user_id)
            & (FlashcardDeck.id == SubjectLink.deck_id)
            & FlashcardDeck.archived_at.is_(None),
        )
        .outerjoin(
            Flashcard,
            (Flashcard.user_id == FlashcardDeck.user_id)
            & (Flashcard.deck_id == FlashcardDeck.id)
            & Flashcard.archived_at.is_(None),
        )
        .where(Subject.user_id == user_id, Subject.archived_at.is_(None))
        .group_by(Subject.id)
        .order_by(Subject.title, Subject.id)
    )
    return [
        QuizSubjectOption(id=id_, title=title, available_cards=cards, has_deck=has_deck)
        for id_, title, cards, has_deck in rows
    ]


def _open_quiz(session: Session, user_id: int, clock: Clock) -> OpenQuizRead | None:
    attempt = session.scalars(
        select(QuizAttempt).where(
            QuizAttempt.user_id == user_id,
            QuizAttempt.state.in_((QuizState.ANSWERING, QuizState.GRADING)),
        )
    ).one_or_none()
    if attempt is None:
        return None
    grading = (
        effective_state(attempt.state, attempt.deadline_at, clock())
        is QuizState.GRADING
    )
    return OpenQuizRead(
        id=attempt.id,
        subject_title=attempt.subject_title,
        state=QuizState.GRADING if grading else QuizState.ANSWERING,
        question_count=attempt.question_count,
        deadline_at=attempt.deadline_at,
    )


def _latest_quiz(session: Session, user_id: int) -> LatestQuizRead | None:
    attempt = session.scalars(
        select(QuizAttempt)
        .where(
            QuizAttempt.user_id == user_id,
            QuizAttempt.state == QuizState.COMPLETED,
            exists().where(
                QuizItem.user_id == QuizAttempt.user_id,
                QuizItem.attempt_id == QuizAttempt.id,
            ),
        )
        .order_by(QuizAttempt.completed_at.desc(), QuizAttempt.id.desc())
        .limit(1)
    ).one_or_none()
    if attempt is None:
        return None
    return LatestQuizRead.model_validate(
        {
            "id": attempt.id,
            "subject_title": attempt.subject_title,
            "completed_at": attempt.completed_at,
            "counts": _counts(attempt),
        }
    )


# --- Criar -------------------------------------------------------------------


def create_quiz(
    session: Session, *, user_id: int, data: QuizCreate, clock: Clock
) -> QuizAttempt:
    """Sorteia e grava o simulado. Repetir a operacao devolve o mesmo.

    Trava a materia e os cartoes antes do `INSERT`: as FKs dele pediriam `users`
    primeiro, e a exclusao de conta faz o caminho inverso.
    """
    fingerprint = operation_fingerprint(
        "create_quiz",
        {
            "subject_id": data.subject_id,
            "question_count": data.question_count,
            "timed": data.timed,
        },
    )
    # Antes do sorteio: o reenvio vale mesmo que a materia tenha mudado.
    replayed = _find_operation(session, user_id, data.operation_id, fingerprint)
    if replayed is not None:
        return replayed
    title = session.scalar(
        select(Subject.title)
        .where(
            Subject.id == data.subject_id,
            Subject.user_id == user_id,
            Subject.archived_at.is_(None),
        )
        .with_for_update(read=True, key_share=True)
    )
    if title is None:
        raise QuizNotFoundError
    cards = _draw_cards(session, user_id, data.subject_id, data.question_count)
    if len(cards) < MIN_CARDS:
        raise QuizNotEnoughCardsError(available=len(cards))

    now = clock()
    attempt_id = session.scalar(
        pg_insert(QuizAttempt)
        .values(
            user_id=user_id,
            subject_id=data.subject_id,
            subject_title=title,
            operation_id=data.operation_id,
            fingerprint=fingerprint,
            requested_count=data.question_count,
            question_count=len(cards),
            state=QuizState.ANSWERING,
            started_at=now,
            deadline_at=now + timedelta(seconds=SECONDS_PER_QUESTION * len(cards))
            if data.timed
            else None,
        )
        # Sem alvo: vale para a operacao repetida e para o segundo simulado aberto.
        .on_conflict_do_nothing()
        .returning(QuizAttempt.id)
    )
    if attempt_id is None:
        # Outra aba gravou primeiro; o INSERT esperou ela commitar.
        replayed = _find_operation(session, user_id, data.operation_id, fingerprint)
        if replayed is None:
            raise QuizAlreadyOpenError
        return replayed
    session.execute(
        insert(QuizItem),
        [
            {
                "user_id": user_id,
                "attempt_id": attempt_id,
                "position": position,
                "card_id": card.id,
                "question": card.question,
                "answer": card.answer,
            }
            for position, card in enumerate(cards, start=1)
        ],
    )
    return session.get_one(QuizAttempt, attempt_id)


def _find_operation(
    session: Session, user_id: int, operation_id: UUID, fingerprint: str
) -> QuizAttempt | None:
    attempt = session.scalars(
        select(QuizAttempt).where(
            QuizAttempt.user_id == user_id, QuizAttempt.operation_id == operation_id
        )
    ).one_or_none()
    if attempt is not None and attempt.fingerprint != fingerprint:
        raise QuizOperationReusedError
    return attempt


def draw_statement(user_id: int, subject_id: int, limit: int) -> Select[int]:
    """Cartoes ativos dos baralhos ativos da materia, ao acaso, sem repetir."""
    return (
        select(Flashcard.id)
        .join(
            FlashcardDeck,
            (FlashcardDeck.user_id == Flashcard.user_id)
            & (FlashcardDeck.id == Flashcard.deck_id),
        )
        .join(
            SubjectLink,
            (SubjectLink.user_id == FlashcardDeck.user_id)
            & (SubjectLink.deck_id == FlashcardDeck.id),
        )
        .where(
            SubjectLink.user_id == user_id,
            SubjectLink.subject_id == subject_id,
            FlashcardDeck.archived_at.is_(None),
            Flashcard.archived_at.is_(None),
        )
        .order_by(func.random())
        .limit(limit)
    )


def _draw_cards(
    session: Session, user_id: int, subject_id: int, limit: int
) -> list[Flashcard]:
    """Na ordem do sorteio, mas travados por `id`, como em `flashcards/sync.py`."""
    drawn = session.scalars(draw_statement(user_id, subject_id, limit)).all()
    locked = {
        card.id: card
        for card in session.scalars(
            select(Flashcard)
            .where(Flashcard.user_id == user_id, Flashcard.id.in_(drawn))
            .order_by(Flashcard.id)
            .with_for_update(read=True, key_share=True)
            .execution_options(populate_existing=True)
        )
    }
    return [locked[card_id] for card_id in drawn]


# --- Ler ---------------------------------------------------------------------


def read_quiz(
    session: Session, *, user_id: int, quiz_id: int, clock: Clock
) -> QuizRead:
    """O simulado na fase de agora. Nao grava nada, nem o fim do tempo."""
    attempt = session.scalars(
        select(QuizAttempt)
        .where(
            QuizAttempt.user_id == user_id,
            QuizAttempt.id == quiz_id,
            QuizAttempt.state != QuizState.ABANDONED,
        )
        .execution_options(populate_existing=True)
    ).one_or_none()
    if attempt is None:
        raise QuizNotFoundError
    items = _items(session, attempt)
    now = clock()
    state = effective_state(attempt.state, attempt.deadline_at, now)
    if state is QuizState.ANSWERING:
        return QuizAnsweringRead.model_validate(
            {
                **_common(attempt, now),
                "items": [_answering_item(item) for item in items],
            }
        )
    if state is QuizState.GRADING:
        return _grading_read(attempt, items, now)
    return QuizCompletedRead.model_validate(
        {
            **_common(attempt, now),
            "items": [_graded_item(item) for item in items],
            "completed_at": attempt.completed_at,
            "requeued_at": attempt.requeued_at,
            "counts": _counts(attempt),
        }
    )


def _items(session: Session, attempt: QuizAttempt) -> Sequence[QuizItem]:
    return session.scalars(
        select(QuizItem)
        .where(QuizItem.user_id == attempt.user_id, QuizItem.attempt_id == attempt.id)
        .order_by(QuizItem.position)
        .execution_options(populate_existing=True)
    ).all()


def _common(attempt: QuizAttempt, now: datetime) -> dict[str, object]:
    return {
        "id": attempt.id,
        "subject_id": attempt.subject_id,
        "subject_title": attempt.subject_title,
        "question_count": attempt.question_count,
        "started_at": attempt.started_at,
        "deadline_at": attempt.deadline_at,
        "server_now": now,
    }


def _grading_read(
    attempt: QuizAttempt, items: Sequence[QuizItem], now: datetime
) -> QuizGradingRead:
    return QuizGradingRead.model_validate(
        {**_common(attempt, now), "items": [_graded_item(item) for item in items]}
    )


def _answering_item(item: QuizItem) -> QuizAnsweringItemRead:
    return QuizAnsweringItemRead(
        position=item.position, question=item.question, response=item.response
    )


def _graded_item(item: QuizItem) -> QuizGradedItemRead:
    return QuizGradedItemRead(
        position=item.position,
        question=item.question,
        response=item.response,
        answer=item.answer,
        mark=item.mark,
    )


def _counts(attempt: QuizAttempt) -> QuizCountsRead:
    return QuizCountsRead.model_validate(
        {
            "correct": attempt.correct_count,
            "partial": attempt.partial_count,
            "wrong": attempt.wrong_count,
        }
    )


# --- Alterar -----------------------------------------------------------------


def save_response(
    session: Session,
    *,
    user_id: int,
    quiz_id: int,
    position: int,
    data: QuizResponseWrite,
    clock: Clock,
) -> QuizResponseSaved:
    """Guarda a resposta de uma pergunta; a ultima gravada vale."""
    attempt, now = lock_attempt(session, user_id=user_id, quiz_id=quiz_id, clock=clock)
    if attempt.state is not QuizState.ANSWERING:
        raise QuizNotAnsweringError
    saved = session.scalar(
        update(QuizItem)
        .where(
            QuizItem.user_id == user_id,
            QuizItem.attempt_id == quiz_id,
            QuizItem.position == position,
        )
        .values(response=data.response)
        .returning(QuizItem.position)
    )
    if saved is None:
        raise QuizPositionNotFoundError
    return QuizResponseSaved(position=saved, saved_at=now)


def close_quiz(
    session: Session, *, user_id: int, quiz_id: int, clock: Clock
) -> QuizGradingRead:
    """Entrega e mostra o gabarito. Entregar de novo devolve a mesma correcao."""
    attempt, now = lock_attempt(session, user_id=user_id, quiz_id=quiz_id, clock=clock)
    if attempt.state is QuizState.COMPLETED:
        raise QuizAlreadyCompletedError
    if attempt.state is QuizState.ANSWERING:
        attempt.state = QuizState.GRADING
        # Na tolerancia de rede a hora ja passou do prazo, e vale o prazo.
        attempt.answers_closed_at = min(now, attempt.deadline_at or now)
        session.flush()
    return _grading_read(attempt, _items(session, attempt), now)


def set_marks(
    session: Session,
    *,
    user_id: int,
    quiz_id: int,
    data: QuizMarksWrite,
    clock: Clock,
) -> QuizGradingRead:
    """Grava as marcas do aluno, todas ou nenhuma. Cada uma pode mudar depois."""
    attempt, now = lock_attempt(session, user_id=user_id, quiz_id=quiz_id, clock=clock)
    if attempt.state is not QuizState.GRADING:
        raise QuizNotGradingError
    items = _items(session, attempt)
    by_position = {item.position: item for item in items}
    if any(write.position not in by_position for write in data.marks):
        raise QuizPositionNotFoundError
    for write in data.marks:
        by_position[write.position].mark = write.mark
    session.flush()
    return _grading_read(attempt, items, now)


def discard_quiz(
    session: Session, *, user_id: int, quiz_id: int, clock: Clock
) -> QuizDiscardRead:
    """Apaga os textos e libera outro simulado. Descartar de novo nao faz nada."""
    try:
        attempt, now = lock_attempt(
            session, user_id=user_id, quiz_id=quiz_id, clock=clock
        )
    except QuizNotFoundError:
        # `lock_attempt` nao mostra o descartado, e aqui ele e a resposta certa.
        if not _is_abandoned(session, user_id, quiz_id):
            raise
        return QuizDiscardRead(id=quiz_id)
    if attempt.state is QuizState.COMPLETED:
        raise QuizAlreadyCompletedError
    attempt.state = QuizState.ABANDONED
    attempt.abandoned_at = now
    session.flush()
    session.execute(
        delete(QuizItem).where(
            QuizItem.user_id == user_id, QuizItem.attempt_id == quiz_id
        )
    )
    return QuizDiscardRead(id=quiz_id)


def _is_abandoned(session: Session, user_id: int, quiz_id: int) -> bool:
    return (
        session.scalar(
            select(QuizAttempt.id).where(
                QuizAttempt.user_id == user_id,
                QuizAttempt.id == quiz_id,
                QuizAttempt.state == QuizState.ABANDONED,
            )
        )
        is not None
    )
