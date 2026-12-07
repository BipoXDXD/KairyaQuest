"""Consumidor leve por processo; PostgreSQL coordena leases e orçamento."""

import logging
from threading import Event, Thread

from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock, system_now
from kairyaquest.core.config import ConfiguracaoDeEmail
from kairyaquest.core.database import get_engine
from kairyaquest.core.request_context import bind_request_context, sanitize_request_id
from kairyaquest.modules.users.email_delivery import (
    DispatchResult,
    EmailSender,
    SessionFactory,
    create_email_sender,
    dispatch_email_intention,
    email_is_configured,
)

_log = logging.getLogger(__name__)


class EmailWorker:
    def __init__(
        self,
        factory: SessionFactory,
        sender: EmailSender,
        *,
        config: ConfiguracaoDeEmail,
        clock: Clock = system_now,
        poll_seconds: float = 5,
    ) -> None:
        if poll_seconds <= 0:
            raise ValueError("intervalo do consumidor deve ser positivo")
        self._factory = factory
        self._sender = sender
        self._config = config
        self._clock = clock
        self._poll_seconds = poll_seconds
        self._stop = Event()
        self._thread = Thread(target=self._consume, name="email-delivery", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self, *, join_seconds: float = 1) -> bool:
        """Espera no máximo o prazo; despacho em voo conserva lease/custo."""
        if join_seconds < 0:
            raise ValueError("prazo de parada não pode ser negativo")
        self._stop.set()
        if self._thread.ident is not None:
            self._thread.join(timeout=join_seconds)
        return not self._thread.is_alive()

    def _consume(self) -> None:
        while not self._stop.is_set():
            with bind_request_context(
                request_id=sanitize_request_id(None), entry_point="email_worker"
            ):
                try:
                    result = dispatch_email_intention(
                        self._factory,
                        self._sender,
                        config=self._config,
                        clock=self._clock,
                    )
                except Exception as exc:
                    # Exceções de banco/transporte podem carregar segredos: não
                    # registrar repr/traceback. A lease durável permite retomada.
                    _log.warning(
                        "falha no consumidor de e-mail; lease preservada",
                        extra={
                            "event": "email_dispatch_failed",
                            "outcome": "error",
                            "error_type": type(exc).__name__,
                        },
                    )
                else:
                    if result in (
                        DispatchResult.IDLE,
                        DispatchResult.UNCONFIGURED,
                    ):
                        _log.debug(
                            "email_worker_poll",
                            extra={
                                "event": "email_worker_poll",
                                "outcome": result.value,
                            },
                        )
                    else:
                        _log.info(
                            "email_dispatch_completed",
                            extra={
                                "event": "email_dispatch_completed",
                                "outcome": result.value,
                            },
                        )
            self._stop.wait(self._poll_seconds)


def start_email_worker(
    config: ConfiguracaoDeEmail | None = None,
) -> EmailWorker | None:
    policy = config if config is not None else ConfiguracaoDeEmail()
    if not email_is_configured(policy):
        return None

    def factory() -> Session:
        return Session(bind=get_engine(), expire_on_commit=False)

    worker = EmailWorker(factory, create_email_sender(policy), config=policy)
    worker.start()
    return worker
