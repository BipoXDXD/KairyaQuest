"""Tipos e validação independente de transporte da guarda de IA."""

from dataclasses import dataclass, fields
from enum import StrEnum
from uuid import UUID

# O que uma pergunta tipica reserva: ~4.100 de entrada e 2.048 de resposta.
TYPICAL_REQUEST_TOKENS = 6_150
# O que a Groq Free da por minuto: com ele livre, qualquer pedido nosso cabe.
FULL_MINUTE_TOKENS = 8_000
# Quantos pedidos por dia voltam a cada conta quando o provedor falha. O total
# global nao volta: sem teto, uma conta so o gastaria repetindo falhas.
MAX_DAILY_REFUNDS = 3


class AIRequestKind(StrEnum):
    CHAT = "chat"
    EVALUATION = "evaluation"
    CARD_GENERATION = "card_generation"


class AIOutcome(StrEnum):
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    UNKNOWN = "unknown"
    NOT_DISPATCHED = "not_dispatched"


class AIReservationState(StrEnum):
    RESERVED = "reserved"
    DISPATCHING = "dispatching"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    UNKNOWN = "unknown"
    RELEASED = "released"
    EXPIRED = "expired"


@dataclass(frozen=True)
class AIObservedUsage:
    input_tokens: int
    output_tokens: int

    def __post_init__(self) -> None:
        for field in fields(self):
            nonnegative_integer(getattr(self, field.name))


@dataclass(frozen=True)
class AIPolicy:
    user_daily_requests: int
    global_daily_requests: int
    user_daily_tokens: int
    global_daily_tokens: int
    global_requests_per_minute: int
    global_tokens_per_minute: int
    user_concurrency: int
    global_concurrency: int
    reserved_ttl_seconds: int

    def __post_init__(self) -> None:
        for field in fields(self):
            nonnegative_integer(getattr(self, field.name))


@dataclass(frozen=True)
class AIReservation:
    id: UUID
    state: AIReservationState
    replay: bool
    estimated_tokens: int


def nonnegative_integer(value: int) -> None:
    """Booleano não representa quantidade, mesmo sendo subtipo de int."""
    if type(value) is not int or value < 0:
        raise ValueError("quantidade deve ser inteiro nao negativo")
