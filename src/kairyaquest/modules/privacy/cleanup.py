"""Limpeza diaria: o que tem prazo de validade e ninguem mais apaga.

A politica de privacidade promete que o registro de uma exclusao dura 8 meses. A
exclusao de outra conta tambem o expurga, mas pode demorar a acontecer.

Cada limpeza apaga em lotes, uma transacao curta por lote: um acumulo grande em um
so comando passaria do `statement_timeout` e nunca terminaria.
"""

from collections.abc import Callable

from sqlalchemy import ColumnElement, delete, select, tuple_
from sqlalchemy.orm import Session

from kairyaquest.core.base import Base
from kairyaquest.core.clock import Clock
from kairyaquest.modules.privacy.deletion_service import DELETION_RECORD_RETENTION
from kairyaquest.modules.privacy.models import AccountDeletion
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
