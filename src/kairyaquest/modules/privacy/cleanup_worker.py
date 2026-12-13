"""Limpeza diaria em segundo plano, uma thread por processo.

Nao ha coordenacao entre processos: a limpeza e idempotente e pula a linha que
outro ja esteja apagando (`cleanup.py`).
"""

import logging
from collections.abc import Callable
from datetime import timedelta
from threading import Event, Thread

from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock, system_now
from kairyaquest.core.database import get_engine, sqlstate_de
from kairyaquest.core.request_context import bind_request_context, sanitize_request_id
from kairyaquest.modules.privacy.cleanup import (
    abandon_stale_quizzes,
    purge_abandoned_quizzes,
    purge_deletion_records,
    purge_quiz_texts,
    purge_rate_buckets,
    purge_stale_subscriptions,
)

_log = logging.getLogger(__name__)

CLEANUP_INTERVAL = timedelta(hours=24)


class CleanupWorker:
    """Limpa ao iniciar e depois a cada intervalo, ate `stop`."""

    def __init__(
        self,
        factory: Callable[[], Session],
        *,
        clock: Clock = system_now,
        interval_seconds: float = CLEANUP_INTERVAL.total_seconds(),
    ) -> None:
        if interval_seconds <= 0:
            raise ValueError("intervalo da limpeza deve ser positivo")
        self._factory = factory
        self._clock = clock
        self._interval_seconds = interval_seconds
        self._stop = Event()
        self._thread = Thread(target=self._run, name="privacy-cleanup", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self, *, join_seconds: float = 1) -> bool:
        """Interrompe a espera e aguarda no maximo o prazo.

        `False` quando uma limpeza ainda esta em andamento. Se o processo acabar no
        meio, o banco reverte so o lote atual.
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
                request_id=sanitize_request_id(None), entry_point="privacy_cleanup"
            ):
                # Separadas: a falha de uma nao impede as outras.
                self._clean("deletion_records", purge_deletion_records)
                self._clean("rate_buckets", purge_rate_buckets)
                self._clean("push_subscriptions", purge_stale_subscriptions)
                self._clean("stale_quizzes", abandon_stale_quizzes)
                self._clean("quiz_texts", purge_quiz_texts)
                self._clean("abandoned_quizzes", purge_abandoned_quizzes)
            self._stop.wait(self._interval_seconds)

    def _clean(self, kind: str, purge: Callable[..., int]) -> None:
        try:
            deleted = purge(self._factory, clock=self._clock)
        except Exception as exc:
            # So o tipo e o SQLSTATE: a mensagem pode trazer a URL do banco.
            _log.warning(
                "falha na limpeza diaria; nova tentativa na proxima rodada",
                extra={
                    "event": "privacy_cleanup_failed",
                    "kind": kind,
                    "outcome": "error",
                    "error_type": type(exc).__name__,
                    "sqlstate": sqlstate_de(exc),
                },
            )
        else:
            _log.info(
                "limpeza diaria: %d linha(s) vencida(s) apagada(s)",
                deleted,
                extra={
                    "event": "privacy_cleanup_completed",
                    "kind": kind,
                    "outcome": "ok",
                },
            )


def start_cleanup_worker() -> CleanupWorker:
    """Inicia a limpeza sem tocar no banco: a engine so e resolvida na thread."""

    def factory() -> Session:
        return Session(bind=get_engine(), expire_on_commit=False)

    worker = CleanupWorker(factory)
    worker.start()
    return worker
