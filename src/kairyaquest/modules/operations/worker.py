"""Alertas e retencao em segundo plano, uma thread por processo.

Nao ha coordenacao entre processos: as chaves unicas dos avisos e as travas de cada
etapa impedem repeticao.
"""

import logging
import time
from collections.abc import Callable
from datetime import timedelta
from functools import partial
from threading import Event, Thread

from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock, system_now
from kairyaquest.core.config import ConfiguracaoDeOperacao
from kairyaquest.core.database import get_engine, sqlstate_de
from kairyaquest.core.request_context import bind_request_context, sanitize_request_id
from kairyaquest.modules.operations.alerts import (
    AlertCounter,
    attached_counter,
    enqueue_digest,
    purge_notices,
    store_counts,
)
from kairyaquest.modules.operations.retention import run_retention_round
from kairyaquest.modules.users.email_delivery import email_is_configured

_log = logging.getLogger(__name__)

ALERT_INTERVAL = timedelta(seconds=60)
DAILY_INTERVAL = timedelta(hours=24)
# So apaga contas depois de um dia no ar: da tempo de o aluno entrar quando o
# servidor volta de uma queda ou de um backup, e de acertarem um relogio errado.
ERASE_AFTER_UPTIME = timedelta(hours=24)


class OperationsWorker:
    """Alertas a cada minuto; retencao e limpeza ao subir e a cada 24 horas."""

    def __init__(
        self,
        factory: Callable[[], Session],
        *,
        config: ConfiguracaoDeOperacao,
        clock: Clock = system_now,
        monotonic: Callable[[], float] = time.monotonic,
        wait: Callable[[float], bool] | None = None,
        counter: AlertCounter | None = None,
    ) -> None:
        self._factory = factory
        self._config = config
        self._clock = clock
        self._monotonic = monotonic
        self._counter = counter if counter is not None else AlertCounter()
        self._stop = Event()
        # Devolve `True` quando a parada foi pedida.
        self._wait = wait if wait is not None else self._stop.wait
        self._thread = Thread(target=self._run, name="operations", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def join(self, seconds: float) -> None:
        self._thread.join(timeout=seconds)

    def stop(self, *, join_seconds: float = 1) -> bool:
        """Pede a parada e aguarda no maximo o prazo. `False` se algo ainda roda:
        se o processo acabar no meio, o banco reverte so a conta atual."""
        self._stop.set()
        if self._thread.ident is not None:
            self.join(join_seconds)
        return not self._thread.is_alive()

    def _run(self) -> None:
        # Pelo relogio monotonico: acertar a hora do servidor nao muda o ritmo.
        started = next_daily = self._monotonic()
        stopped = self._stop.is_set()
        while not stopped:
            with bind_request_context(
                request_id=sanitize_request_id(None), entry_point="operations"
            ):
                if self._config.alerts_enabled:
                    self._attempt("alert_round_failed", self._store_alerts)
                    self._attempt("alert_round_failed", self._enqueue_digest)
                now = self._monotonic()
                if now >= next_daily:
                    next_daily = now + DAILY_INTERVAL.total_seconds()
                    can_erase = now >= started + ERASE_AFTER_UPTIME.total_seconds()
                    self._attempt("retention_failed", self._purge)
                    self._attempt(
                        "retention_failed", partial(self._retain, can_erase=can_erase)
                    )
            stopped = self._wait(ALERT_INTERVAL.total_seconds())
        # O que foi contado desde a ultima rodada se perderia com o processo.
        self._attempt("alert_round_failed", self._store_alerts)

    def _attempt(self, failure_event: str, part: Callable[[], None]) -> None:
        """Cada parte isolada: a falha de uma nao impede as outras."""
        try:
            part()
        except Exception as exc:
            # So o tipo e o SQLSTATE: a mensagem pode trazer a URL do banco.
            _log.warning(
                "falha na rodada de operacao; nova tentativa na proxima",
                extra={
                    "event": failure_event,
                    "outcome": "error",
                    "error_type": type(exc).__name__,
                    "sqlstate": sqlstate_de(exc),
                },
            )

    def _store_alerts(self) -> None:
        counts = self._counter.drain()
        if not counts:
            return
        try:
            with self._factory() as session, session.begin():
                store_counts(session, counts)
        except Exception:
            self._counter.restore(counts)
            raise

    def _enqueue_digest(self) -> None:
        with self._factory() as session, session.begin():
            enqueue_digest(session, clock=self._clock)

    def _purge(self) -> None:
        purge_notices(self._factory, clock=self._clock)

    def _retain(self, *, can_erase: bool) -> None:
        run_retention_round(
            self._factory,
            config=self._config,
            can_email=email_is_configured(self._config),
            can_erase=can_erase,
            clock=self._clock,
        )


def start_operations_worker() -> OperationsWorker | None:
    """Inicia a thread sem tocar no banco. `None` com tudo desligado."""
    config = ConfiguracaoDeOperacao()
    # So com o contato ja ha avisos de opiniao, e a limpeza deles e daqui.
    if not (config.alerts_enabled or config.retention_enabled or config.contact_email):
        return None

    def factory() -> Session:
        return Session(bind=get_engine(), expire_on_commit=False)

    worker = OperationsWorker(factory, config=config, counter=attached_counter())
    worker.start()
    return worker
