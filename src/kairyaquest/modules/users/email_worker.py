"""Consumidor leve por processo; PostgreSQL coordena leases e orçamento."""

import logging
from collections.abc import Callable
from threading import Event, Thread

from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock, system_now
from kairyaquest.core.config import ConfiguracaoDeEmail, ConfiguracaoDeOperacao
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
        when_idle: Callable[..., DispatchResult] | None = None,
    ) -> None:
        if poll_seconds <= 0:
            raise ValueError("intervalo do consumidor deve ser positivo")
        self._factory = factory
        self._sender = sender
        self._config = config
        self._clock = clock
        self._poll_seconds = poll_seconds
        self._when_idle = when_idle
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
                result = self._attempt(
                    dispatch_email_intention, failure_event="email_dispatch_failed"
                )
                # Cadastro e senha primeiro: o aviso so sai com a fila vazia. Com a
                # parada pedida ele nem comeca: a engine ja pode ter sido descartada.
                if (
                    result is DispatchResult.IDLE
                    and self._when_idle is not None
                    and not self._stop.is_set()
                ):
                    self._attempt(
                        self._when_idle, failure_event="notification_dispatch_failed"
                    )
            self._stop.wait(self._poll_seconds)

    def _attempt(
        self, dispatch: Callable[..., DispatchResult], *, failure_event: str
    ) -> DispatchResult | None:
        """Um despacho; `None` quando ele falhou. Os eventos sao separados porque
        so a falha dos e-mails de conta conta para o resumo de alertas, que sai por
        `when_idle`: um resumo que falhasse geraria outro."""
        try:
            result = dispatch(
                self._factory, self._sender, config=self._config, clock=self._clock
            )
        except Exception as exc:
            # Exceções de banco/transporte podem carregar segredos: não
            # registrar repr/traceback. A lease durável permite retomada.
            _log.warning(
                "falha no consumidor de e-mail; lease preservada",
                extra={
                    "event": failure_event,
                    "outcome": "error",
                    "error_type": type(exc).__name__,
                },
            )
            return None
        if result is DispatchResult.FAILED:
            # A recusa do servidor nao e excecao: com a senha SMTP errada, nenhum
            # cadastro receberia o link, e so este registro avisa.
            _log.warning(
                "entrega de e-mail falhou de vez",
                extra={"event": failure_event, "outcome": result.value},
            )
        elif result in (DispatchResult.IDLE, DispatchResult.UNCONFIGURED):
            _log.debug(
                "email_worker_poll",
                extra={"event": "email_worker_poll", "outcome": result.value},
            )
        else:
            _log.info(
                "email_dispatch_completed",
                extra={"event": "email_dispatch_completed", "outcome": result.value},
            )
        return result


def start_email_worker(
    config: ConfiguracaoDeEmail | None = None,
    *,
    when_idle: Callable[..., DispatchResult] | None = None,
) -> EmailWorker | None:
    # A de operacao e a de e-mail mais o contato, de que os avisos precisam.
    policy = config if config is not None else ConfiguracaoDeOperacao()
    if not email_is_configured(policy):
        return None

    def factory() -> Session:
        return Session(bind=get_engine(), expire_on_commit=False)

    worker = EmailWorker(
        factory, create_email_sender(policy), config=policy, when_idle=when_idle
    )
    worker.start()
    return worker
