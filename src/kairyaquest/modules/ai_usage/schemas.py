"""Contratos HTTP da cota e da fila de IA."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict


class QuotaRead(BaseModel):
    """Os pedidos do aluno hoje, e se ainda ha orcamento para todos."""

    limit: int
    used: int
    remaining: int
    resets_at: datetime
    service_exhausted: bool


class QueueCreate(BaseModel):
    """O corpo de entrada na fila: so `{}`."""

    model_config = ConfigDict(extra="forbid")
