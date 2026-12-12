"""Sinais de falha contados em memoria, gravados por hora e enviados em resumo.

O contador escuta o log. So o sinal e a hora saem do registro: nem mensagem, nem
rota, nem conta.
"""

import logging
import threading
from collections import Counter
from collections.abc import Callable, Mapping
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.core.config import ConfiguracaoDeOperacao
from kairyaquest.modules.operations.domain import NotificationKind, Signal
from kairyaquest.modules.operations.messages import SAO_PAULO
from kairyaquest.modules.operations.models import AlertCounter as CounterRow
from kairyaquest.modules.operations.models import NotificationEmail
from kairyaquest.modules.operations.notifications import enqueue
from kairyaquest.modules.users.auth_domain import EmailIntentionState

type Counts = dict[tuple[Signal, datetime], int]

DIGEST_INTERVAL = timedelta(hours=1)
MAX_DIGESTS_PER_DAY = 6
NOTICE_RETENTION = timedelta(days=90)

# As falhas do proprio alerta ficam de fora, de proposito: `alert_digest_failed`,
# `alert_round_failed` e `notification_dispatch_failed` gerariam outro resumo.
_SIGNALS = {
    "ai_service_exhausted": Signal.AI_EXHAUSTED,
    "email_dispatch_failed": Signal.EMAIL_FAILED,
    "privacy_cleanup_failed": Signal.WORKER_FAILED,
    "reminder_failed": Signal.WORKER_FAILED,
    "retention_failed": Signal.WORKER_FAILED,
    "untrusted_proxy": Signal.UNTRUSTED_PROXY,
}
_IN_FLIGHT = (EmailIntentionState.PENDING, EmailIntentionState.SENDING)


def signal_of(record: logging.LogRecord) -> Signal | None:
    """O sinal de um registro de log, se ele for uma falha que vira alerta."""
    fields = record.__dict__
    event = fields.get("event")
    if not isinstance(event, str):
        return None
    if event == "http_request_completed":
        status = fields.get("status")
        return Signal.HTTP_5XX if isinstance(status, int) and status >= 500 else None
    if event == "ai_limit_exceeded":
        # O limite por minuto passa sozinho; o do dia para a IA ate amanha.
        exhausted = str(fields.get("limit")).startswith("global_daily_")
        return Signal.AI_EXHAUSTED if exhausted else None
    if event == "email_budget_exhausted":
        # Aviso ou opiniao que espera o dia seguinte nao para cadastro nem senha.
        waits = str(fields.get("limit")).startswith(("notices_", "feedback_"))
        return None if waits else Signal.EMAIL_BUDGET
    return _SIGNALS.get(event)


class AlertCounter(logging.Handler):
    """Soma em memoria. Roda dentro de qualquer log: nao toca no banco nem lanca."""

    def __init__(self) -> None:
        super().__init__()
        self._counts: Counter[tuple[Signal, datetime]] = Counter()

    def emit(self, record: logging.LogRecord) -> None:
        # `handle` ja segura a trava do handler.
        try:
            signal = signal_of(record)
            if signal is not None:
                self._counts[signal, _hour_of(record)] += 1
        except Exception:
            # Registrar a falha chamaria este mesmo metodo.
            return

    def drain(self) -> Counts:
        """Entrega e zera as contagens."""
        with self._locked():
            counts = dict(self._counts)
            self._counts.clear()
        return counts

    def restore(self, counts: Mapping[tuple[Signal, datetime], int]) -> None:
        """Devolve o que nao foi gravado, somado ao que chegou no meio."""
        with self._locked():
            self._counts.update(counts)

    def _locked(self) -> threading.RLock:
        assert self.lock is not None
        return self.lock


def _hour_of(record: logging.LogRecord) -> datetime:
    instant = datetime.fromtimestamp(record.created, UTC)
    return instant.replace(minute=0, second=0, microsecond=0)


def attach_alert_counter() -> Callable[[], None]:
    """Liga o contador ao log, se os alertas estiverem ligados, e devolve a funcao
    que o desliga."""
    if not ConfiguracaoDeOperacao().alerts_enabled:
        return lambda: None
    root = logging.getLogger()
    counter = AlertCounter()
    root.addHandler(counter)
    return lambda: root.removeHandler(counter)


def attached_counter() -> AlertCounter | None:
    """O contador ligado, para quem grava as contagens."""
    for handler in logging.getLogger().handlers:
        if isinstance(handler, AlertCounter):
            return handler
    return None


def store_counts(
    session: Session, counts: Mapping[tuple[Signal, datetime], int]
) -> None:
    """Soma as contagens as linhas abertas de cada hora. Nao commita."""
    # Uma linha por vez e sempre na mesma ordem: dois processos na mesma hora
    # esperam um pelo outro, sem deadlock.
    for (signal, hour), count in sorted(counts.items()):
        statement = insert(CounterRow).values(
            signal=signal, hour_start=hour, count=count
        )
        session.execute(
            statement.on_conflict_do_update(
                index_elements=[CounterRow.signal, CounterRow.hour_start],
                index_where=CounterRow.reported_in.is_(None),
                set_={"count": CounterRow.count + statement.excluded.count},
            )
        )


def enqueue_digest(session: Session, *, clock: Clock) -> UUID | None:
    """Poe na fila um resumo do que ainda nao foi avisado. Nao commita.

    `None` quando nao ha nada, quando outro resumo ainda esta na fila ou quando o
    limite de um por hora e seis por dia foi atingido: as contagens ficam para o
    proximo. Um resumo que falhou conta no limite e devolve as contagens dele.
    """
    failed = select(NotificationEmail.id).where(
        NotificationEmail.kind == NotificationKind.ALERT_DIGEST,
        NotificationEmail.state == EmailIntentionState.FAILED,
    )
    pending = session.scalars(
        select(CounterRow.id)
        .where(
            or_(CounterRow.reported_in.is_(None), CounterRow.reported_in.in_(failed))
        )
        .order_by(CounterRow.id)
        .with_for_update()
    ).all()
    # So depois das travas: outro processo pode ter acabado de criar o resumo.
    if not pending or not _may_enqueue(session, clock()):
        return None
    notice_id = enqueue(
        session,
        kind=NotificationKind.ALERT_DIGEST,
        dedupe_key=f"alerts:{clock().astimezone(UTC):%Y-%m-%dT%H}",
        clock=clock,
    )
    if notice_id is not None:
        session.execute(
            update(CounterRow)
            .where(CounterRow.id.in_(pending))
            .values(reported_in=notice_id)
        )
    return notice_id


def _may_enqueue(session: Session, now: datetime) -> bool:
    today = now.astimezone(SAO_PAULO).replace(hour=0, minute=0, second=0, microsecond=0)
    digest = NotificationEmail.kind == NotificationKind.ALERT_DIGEST
    in_flight, last, sent_today = session.execute(
        select(
            func.count().filter(NotificationEmail.state.in_(_IN_FLIGHT)),
            func.max(NotificationEmail.created_at),
            func.count().filter(NotificationEmail.created_at >= today),
        ).where(digest)
    ).one()
    return (
        in_flight == 0
        and (last is None or last + DIGEST_INTERVAL <= now)
        and sent_today < MAX_DIGESTS_PER_DAY
    )


def purge_notices(factory: Callable[[], Session], *, clock: Clock) -> None:
    """Apaga contagens e avisos de alerta ou opiniao encerrados ha 90 dias.

    Os de inatividade ficam com a conta: sao a prova de que ela foi avisada.
    """
    cutoff = clock() - NOTICE_RETENTION
    closed = select(NotificationEmail.id).where(
        NotificationEmail.kind.in_(
            (NotificationKind.ALERT_DIGEST, NotificationKind.FEEDBACK)
        ),
        NotificationEmail.state.not_in(_IN_FLIGHT),
        NotificationEmail.created_at < cutoff,
    )
    with factory() as session, session.begin():
        # As contagens antes dos avisos: a FK as soltaria, e iriam a outro resumo.
        session.execute(
            delete(CounterRow).where(
                or_(
                    CounterRow.reported_in.in_(closed),
                    CounterRow.reported_in.is_(None) & (CounterRow.hour_start < cutoff),
                )
            )
        )
        session.execute(
            delete(NotificationEmail).where(NotificationEmail.id.in_(closed))
        )
