"""A opiniao do aluno e o aviso dela. Nao commita: quem commita e a rota."""

from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.operations.domain import NotificationKind
from kairyaquest.modules.operations.errors import FeedbackOperationReusedError
from kairyaquest.modules.operations.models import UserFeedback
from kairyaquest.modules.operations.notifications import enqueue
from kairyaquest.modules.operations.schemas import FeedbackCreate, FeedbackRead


def find_feedback(
    session: Session, *, user_id: int, data: FeedbackCreate
) -> FeedbackRead | None:
    """A opiniao que esta operacao ja gravou; recusa se o conteudo mudou."""
    saved = session.scalar(
        select(UserFeedback).where(
            UserFeedback.user_id == user_id,
            UserFeedback.operation_id == data.operation_id,
        )
    )
    if saved is None:
        return None
    if (saved.body, saved.screen) != (data.body, data.screen):
        raise FeedbackOperationReusedError
    return FeedbackRead(id=saved.id, created_at=saved.created_at)


def save_feedback(
    session: Session, *, user_id: int, data: FeedbackCreate, notify: bool, clock: Clock
) -> FeedbackRead:
    """Grava a opiniao e, com contato configurado (`notify`), o aviso."""
    feedback_id = uuid4()
    now = clock()
    inserted = session.scalar(
        insert(UserFeedback)
        .values(
            id=feedback_id,
            user_id=user_id,
            operation_id=data.operation_id,
            body=data.body,
            screen=data.screen,
            created_at=now,
        )
        .on_conflict_do_nothing(
            index_elements=[UserFeedback.user_id, UserFeedback.operation_id]
        )
        .returning(UserFeedback.id)
    )
    if inserted is None:
        # Outro envio da mesma operacao commitou durante a espera.
        saved = find_feedback(session, user_id=user_id, data=data)
        assert saved is not None
        return saved
    if notify:
        enqueue(
            session,
            kind=NotificationKind.FEEDBACK,
            dedupe_key=f"feedback:{feedback_id}",
            user_id=user_id,
            feedback_id=feedback_id,
            clock=clock,
        )
    return FeedbackRead(id=feedback_id, created_at=now)
