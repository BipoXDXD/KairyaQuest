"""O lembrete diario em segundo plano, uma thread por processo.

O dia de cada aluno e encerrado no banco antes do envio: dois processos nunca avisam
em dobro, e uma queda no meio custa so o aviso daquele dia. Cada leitura usa uma
transacao curta; nenhuma fica aberta durante a chamada de rede.
"""

import logging
import time
from collections.abc import Callable, Sequence
from datetime import date
from threading import Event, Thread

from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock, system_now
from kairyaquest.core.config import ConfiguracaoDePush
from kairyaquest.core.database import get_engine, sqlstate_de
from kairyaquest.core.request_context import bind_request_context, sanitize_request_id
from kairyaquest.modules.missions.cycle_domain import dia_de
from kairyaquest.modules.reminders.domain import message_for, seconds_to_live
from kairyaquest.modules.reminders.push_sender import (
    PushOutcome,
    PushSender,
    PushTarget,
    load_push_sender,
)
from kairyaquest.modules.reminders.service import (
    claim_next_student,
    drop_target,
    eligible_targets,
    is_still_eligible,
)
from kairyaquest.modules.tutoring.checkin_service import ler_checkin
from kairyaquest.modules.users.preferences_service import ler_preferencias
from kairyaquest.modules.users.service import ler_idioma

_log = logging.getLogger(__name__)

ROUND_INTERVAL_SECONDS = 60.0
# Quanto esperar antes de cada tentativa.
ATTEMPT_WAITS = (0.0, 2.0, 8.0)
# Passado isto, nenhuma tentativa comeca para o aluno: a rodada e em serie, e
# aparelhos que nunca respondem gastariam a janela dos outros. Cabem as duas
# esperas de cima e envios normais, de menos de um segundo.
STUDENT_BUDGET_SECONDS = 30.0
TOPIC = "kairya-reminder"

SessionFactory = Callable[[], Session]
# Espera os segundos pedidos; `True` quando e para parar.
Wait = Callable[[float], bool]
# Segundos de um relogio que nunca volta.
Monotonic = Callable[[], float]


def run_due_reminders(
    factory: SessionFactory,
    sender: PushSender,
    *,
    clock: Clock,
    wait: Wait,
    monotonic: Monotonic = time.monotonic,
) -> None:
    """Avisa todo aluno cuja hora chegou e que tem algo pendente."""
    # `wait(0)`: com a parada pedida, nao encerra o dia de mais ninguem.
    while not wait(0):
        today = dia_de(clock())
        with factory() as session:
            user_id = claim_next_student(session, clock=clock)
        if user_id is None:
            return
        try:
            with factory() as session:
                targets = eligible_targets(session, user_id, clock=clock)
        except Exception as exc:
            _log_failure("student", exc)
            continue
        _log.info(
            "lembrete: %d aparelho(s) podem receber",
            len(targets),
            extra={"event": "reminder_student", "outcome": "claimed"},
        )
        _notify(
            factory,
            sender,
            targets,
            user_id=user_id,
            today=today,
            clock=clock,
            wait=wait,
            monotonic=monotonic,
        )


def _notify(
    factory: SessionFactory,
    sender: PushSender,
    targets: Sequence[PushTarget],
    *,
    user_id: int,
    today: date,
    clock: Clock,
    wait: Wait,
    monotonic: Monotonic,
) -> None:
    """Uma tentativa em cada aparelho, e depois as novas, ate o teto do aluno."""
    deadline = monotonic() + STUDENT_BUDGET_SECONDS
    pending = targets
    abandoned = 0
    for delay, next_wait in zip(ATTEMPT_WAITS, (*ATTEMPT_WAITS[1:], 0.0), strict=True):
        if not pending:
            break
        if monotonic() + delay >= deadline:
            abandoned += len(pending)
            break
        if wait(delay):
            return
        to_retry: list[PushTarget] = []
        for target in pending:
            if wait(0):
                return
            if monotonic() >= deadline:
                abandoned += 1
                continue
            # O erro de um aparelho nao impede o outro, nem o aluno seguinte.
            try:
                if _attempt(
                    factory,
                    sender,
                    target,
                    user_id=user_id,
                    today=today,
                    clock=clock,
                    next_wait=next_wait,
                ):
                    to_retry.append(target)
            except Exception as exc:
                _log_failure("device", exc)
        pending = to_retry
    if abandoned:
        _log.warning(
            "lembrete: %d aparelho(s) abandonado(s) no teto de tempo do aluno",
            abandoned,
            extra={"event": "reminder_abandoned", "outcome": "timeout"},
        )


def _attempt(
    factory: SessionFactory,
    sender: PushSender,
    target: PushTarget,
    *,
    user_id: int,
    today: date,
    clock: Clock,
    next_wait: float,
) -> bool:
    """Envia uma vez; `True` se a falha e passageira e vale tentar de novo."""
    prepared = _prepare(factory, target, user_id=user_id, today=today, clock=clock)
    if prepared is None:
        return False
    payload, ttl = prepared
    result = sender.send(target, payload, ttl=ttl, topic=TOPIC)
    _log.info(
        "lembrete: envio concluido",
        extra={
            "event": "reminder_sent",
            "outcome": result.outcome.value,
            "status": result.status,
        },
    )
    if result.outcome is PushOutcome.GONE:
        with factory() as session:
            drop_target(session, target)
            session.commit()
    return result.outcome is PushOutcome.RETRY and (
        result.retry_after is None or result.retry_after <= next_wait
    )


def _prepare(
    factory: SessionFactory,
    target: PushTarget,
    *,
    user_id: int,
    today: date,
    clock: Clock,
) -> tuple[bytes, int] | None:
    """A mensagem e a validade dela, ou `None` se nao e mais para enviar.

    Relido antes de cada tentativa: nesse meio tempo o aluno pode ter saido da conta,
    pausado, entrado no horario silencioso ou terminado tudo, e o dia pode ter virado.
    """
    with factory() as session:
        if not is_still_eligible(session, target, clock=clock):
            return None
        message = message_for(
            ler_checkin(session, user_id, clock=clock), ler_idioma(session, user_id)
        )
        quiet_start_hour = ler_preferencias(session, user_id).quiet_start_hour
    now = clock()
    ttl = seconds_to_live(now, quiet_start_hour=quiet_start_hour)
    if message is None or ttl == 0 or dia_de(now) != today:
        return None
    return message.payload(), ttl


def _log_failure(kind: str, exc: Exception) -> None:
    """So o tipo e o SQLSTATE: a mensagem pode trazer o endereco do aparelho."""
    _log.warning(
        "falha no lembrete diario",
        extra={
            "event": "reminder_failed",
            "kind": kind,
            "outcome": "error",
            "error_type": type(exc).__name__,
            "sqlstate": sqlstate_de(exc),
        },
    )


class ReminderWorker:
    """Uma rodada ao iniciar e outra a cada minuto, ate `stop`."""

    def __init__(
        self,
        factory: SessionFactory,
        sender: PushSender,
        *,
        clock: Clock = system_now,
        interval_seconds: float = ROUND_INTERVAL_SECONDS,
    ) -> None:
        if interval_seconds <= 0:
            raise ValueError("intervalo dos lembretes deve ser positivo")
        self._factory = factory
        self._sender = sender
        self._clock = clock
        self._interval_seconds = interval_seconds
        self._stop = Event()
        self._thread = Thread(target=self._run, name="daily-reminders", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self, *, join_seconds: float = 1) -> bool:
        """Interrompe qualquer espera e aguarda no maximo o prazo.

        `False` quando um envio ainda esta em andamento; ele nao e repetido, porque o
        dia do aluno ja esta encerrado no banco.
        """
        if join_seconds < 0:
            raise ValueError("prazo de parada nao pode ser negativo")
        self._stop.set()
        if self._thread.ident is not None:
            self._thread.join(timeout=join_seconds)
        return not self._thread.is_alive()

    def _run(self) -> None:
        while not self._stop.is_set():
            with bind_request_context(
                request_id=sanitize_request_id(None), entry_point="reminder_worker"
            ):
                try:
                    run_due_reminders(
                        self._factory,
                        self._sender,
                        clock=self._clock,
                        wait=self._stop.wait,
                    )
                except Exception as exc:
                    _log_failure("round", exc)
            self._stop.wait(self._interval_seconds)


def start_reminder_worker(
    config: ConfiguracaoDePush | None = None,
) -> ReminderWorker | None:
    """Inicia os lembretes, ou `None` com o push desligado.

    Ligado sem chave ou contato validos, levanta `PushConfigurationError`, e a API
    nao sobe. A engine so e resolvida na thread: a partida nao espera o banco.
    """
    sender = load_push_sender(config if config is not None else ConfiguracaoDePush())
    if sender is None:
        return None

    def factory() -> Session:
        return Session(bind=get_engine(), expire_on_commit=False)

    worker = ReminderWorker(factory, sender)
    worker.start()
    return worker
