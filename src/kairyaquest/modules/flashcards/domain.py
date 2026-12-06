"""Agenda deterministica de flashcards, sem framework, persistencia ou XP."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from enum import StrEnum


class ReviewResult(StrEnum):
    AGAIN = "again"
    REMEMBERED = "remembered"


SCHEDULE_VERSION = 1
INTERVALS_DAYS = (1, 3, 7, 14, 30)


def instante_em_utc(instante: datetime) -> datetime:
    """Recusa instantes sem fuso ou impossiveis de ler em uma sessao UTC."""
    if instante.utcoffset() is None:
        raise ValueError("o instante precisa de fuso horario")
    try:
        return instante.astimezone(UTC)
    except OverflowError as erro:
        raise ValueError("o instante nao e representavel em UTC") from erro


@dataclass(frozen=True)
class ScheduledReview:
    step: int
    due_at: datetime
    effective_at: datetime


def schedule_review(
    *,
    step: int,
    lower_bound: datetime,
    result: ReviewResult,
    declared_at: datetime,
    received_at: datetime,
) -> ScheduledReview:
    """Limita a declaracao ao historico/recebimento e calcula a agenda v1.

    Se o relogio do servidor retrocedeu antes do historico, nao ha intervalo
    valido: recusar conserva o estado em vez de reescrever o passado.
    """
    if type(step) is not int or not 0 <= step <= len(INTERVALS_DAYS):
        raise ValueError("a etapa precisa ser um inteiro entre 0 e 5")
    lower_bound = instante_em_utc(lower_bound)
    declared_at = instante_em_utc(declared_at)
    received_at = instante_em_utc(received_at)
    if received_at < lower_bound:
        raise ValueError("o recebimento nao pode anteceder o historico")
    effective_at = max(lower_bound, min(declared_at, received_at))
    result = ReviewResult(result)
    if result is ReviewResult.AGAIN:
        next_step = 0
        interval = timedelta(minutes=10)
    else:
        next_step = min(step + 1, len(INTERVALS_DAYS))
        interval = timedelta(days=INTERVALS_DAYS[next_step - 1])
    try:
        due_at = effective_at + interval
    except OverflowError as erro:
        raise ValueError("o vencimento nao e representavel") from erro
    return ScheduledReview(step=next_step, due_at=due_at, effective_at=effective_at)
