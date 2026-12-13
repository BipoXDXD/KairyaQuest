"""Limpeza diaria: o que tem prazo de validade e ninguem mais apaga.

A politica de privacidade promete que o registro de uma exclusao dura 8 meses. A
exclusao de outra conta tambem o expurga, mas pode demorar a acontecer.

Cada limpeza apaga em lotes, uma transacao curta por lote: um acumulo grande em um
so comando passaria do `statement_timeout` e nunca terminaria.
"""

from collections.abc import Callable

from sqlalchemy import ColumnElement, delete, select, tuple_, update
from sqlalchemy.orm import Session

from kairyaquest.core.base import Base
from kairyaquest.core.clock import Clock
from kairyaquest.modules.privacy.deletion_service import DELETION_RECORD_RETENTION
from kairyaquest.modules.privacy.models import AccountDeletion
from kairyaquest.modules.quizzes.domain import (
    STALE_AFTER,
    TEXT_RETENTION,
    QuizState,
)
from kairyaquest.modules.quizzes.models import QuizAttempt, QuizItem
from kairyaquest.modules.reminders.domain import DEVICE_LIFETIME
from kairyaquest.modules.reminders.models import PushSubscription
from kairyaquest.modules.users.auth_models import AuthRateBucket

BATCH_SIZE = 1000


def purge_deletion_records(
    factory: Callable[[], Session], *, clock: Clock, batch_size: int = BATCH_SIZE
) -> int:
    """Apaga os registros de exclusao vencidos e devolve quantos.

    O prazo e o mesmo que `confirm_account_deletion` aplica a cada exclusao.
    """
    expired = AccountDeletion.deleted_at < clock() - DELETION_RECORD_RETENTION
    return _purge(factory, AccountDeletion.__tablename__, expired, batch_size)


def purge_rate_buckets(
    factory: Callable[[], Session], *, clock: Clock, batch_size: int = BATCH_SIZE
) -> int:
    """Apaga os limites de tentativas vencidos e devolve quantos."""
    # A janela vai ate `expires_at`, exclusive: nesse instante ja vale outra.
    expired = AuthRateBucket.expires_at <= clock()
    return _purge(factory, AuthRateBucket.__tablename__, expired, batch_size)


def purge_stale_subscriptions(
    factory: Callable[[], Session], *, clock: Clock, batch_size: int = BATCH_SIZE
) -> int:
    """Apaga os aparelhos que nao abrem o app ha 30 dias e devolve quantos.

    O de sessao revogada fica: volta a receber se o aluno entrar de novo nele.
    """
    expired = PushSubscription.last_opened_at <= clock() - DEVICE_LIFETIME
    return _purge(factory, PushSubscription.__tablename__, expired, batch_size)


def purge_quiz_texts(
    factory: Callable[[], Session], *, clock: Clock, batch_size: int = BATCH_SIZE
) -> int:
    """Apaga os textos dos simulados concluidos ha mais de 30 dias.

    O simulado e as contagens ficam: a semana continua a soma-los.
    """
    expired = QuizItem.attempt_id.in_(
        select(QuizAttempt.id).where(
            QuizAttempt.state == QuizState.COMPLETED,
            QuizAttempt.completed_at < clock() - TEXT_RETENTION,
        )
    )
    return _purge(factory, QuizItem.__tablename__, expired, batch_size)


def abandon_stale_quizzes(
    factory: Callable[[], Session], *, clock: Clock, batch_size: int = BATCH_SIZE
) -> int:
    """Descarta os simulados abertos ha mais de 7 dias e devolve quantos.

    Os textos somem na mesma transacao, como quando o aluno descarta.
    """
    now = clock()
    batch = (
        select(QuizAttempt.id)
        .where(
            QuizAttempt.state.in_((QuizState.ANSWERING, QuizState.GRADING)),
            QuizAttempt.started_at < now - STALE_AFTER,
        )
        .limit(batch_size)
        .with_for_update(skip_locked=True)
        .cte("batch")
    )
    abandon = (
        update(QuizAttempt)
        .where(QuizAttempt.id.in_(select(batch.c.id)))
        .values(state=QuizState.ABANDONED, abandoned_at=now)
        .returning(QuizAttempt.id)
        .execution_options(synchronize_session=False)
    )
    total = 0
    while True:
        with factory() as session:
            abandoned = session.scalars(abandon).all()
            session.execute(delete(QuizItem).where(QuizItem.attempt_id.in_(abandoned)))
            session.commit()
        total += len(abandoned)
        if len(abandoned) < batch_size:
            return total


def purge_abandoned_quizzes(
    factory: Callable[[], Session], *, clock: Clock, batch_size: int = BATCH_SIZE
) -> int:
    """Apaga os simulados descartados ha mais de 30 dias e devolve quantos."""
    expired = QuizAttempt.abandoned_at < clock() - TEXT_RETENTION
    return _purge(factory, QuizAttempt.__tablename__, expired, batch_size)


def _purge(
    factory: Callable[[], Session],
    name: str,
    expired: ColumnElement[bool],
    batch_size: int,
) -> int:
    """Apaga as linhas vencidas que ninguem mais esta usando, lote a lote.

    `SKIP LOCKED`: uma linha presa pertence a outra limpeza ou a uma exclusao de
    conta, que tambem a apaga. Esperar por ela poderia travar as duas.
    """
    table = Base.metadata.tables[name]
    key = table.primary_key.columns
    # CTE, e nao subconsulta: o PostgreSQL a executa uma vez so. Uma subconsulta
    # com LIMIT poderia ser repetida pelo plano e passar do tamanho do lote.
    batch = (
        select(*key)
        .where(expired)
        .limit(batch_size)
        .with_for_update(skip_locked=True)
        .cte("batch")
    )
    statement = delete(table).where(tuple_(*key).in_(select(*batch.c)))
    total = 0
    while True:
        with factory() as session:
            deleted = session.connection().execute(statement).rowcount
            session.commit()
        total += deleted
        if deleted < batch_size:
            return total
