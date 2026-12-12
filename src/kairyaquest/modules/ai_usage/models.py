"""Persistência do orçamento agregado; não armazena prompts ou respostas."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Text,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from kairyaquest.core.base import Base
from kairyaquest.core.texto_de_enum import TextoDeEnum
from kairyaquest.modules.ai_usage.domain import AIRequestKind, AIReservationState
from kairyaquest.modules.users.models import User  # noqa: F401


class AIUsageBucket(Base):
    __tablename__ = "ai_usage_buckets"

    key: Mapped[str] = mapped_column(Text, primary_key=True)
    requests: Mapped[int] = mapped_column(BigInteger)
    tokens: Mapped[int] = mapped_column(BigInteger)
    active: Mapped[int] = mapped_column(BigInteger)

    __table_args__ = (
        CheckConstraint(
            "requests >= 0 AND tokens >= 0 AND active >= 0",
            name="ck_ai_usage_buckets_nonnegative",
        ),
    )


class AIReservationRecord(Base):
    __tablename__ = "ai_reservations"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    kind: Mapped[AIRequestKind] = mapped_column(TextoDeEnum(AIRequestKind))
    operation_id: Mapped[str] = mapped_column(Text)
    fingerprint: Mapped[str] = mapped_column(Text)
    state: Mapped[AIReservationState] = mapped_column(TextoDeEnum(AIReservationState))
    estimated_input_tokens: Mapped[int] = mapped_column(BigInteger)
    max_output_tokens: Mapped[int] = mapped_column(BigInteger)
    accounted_tokens: Mapped[int] = mapped_column(BigInteger)
    observed_input_tokens: Mapped[int | None] = mapped_column(BigInteger)
    observed_output_tokens: Mapped[int | None] = mapped_column(BigInteger)
    day_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    minute_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    dispatched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint("user_id", "id", name="uq_ai_reservations_user_id_id"),
        UniqueConstraint(
            "user_id", "kind", "operation_id", name="uq_ai_reservations_operation"
        ),
        CheckConstraint(
            "kind IN ('chat', 'evaluation', 'card_generation')",
            name="ck_ai_reservations_kind",
        ),
        CheckConstraint(
            "state IN ('reserved', 'dispatching', 'succeeded', 'failed', "
            "'unknown', 'released', 'expired')",
            name="ck_ai_reservations_state",
        ),
        CheckConstraint(
            "estimated_input_tokens >= 0 AND max_output_tokens >= 0 "
            "AND accounted_tokens >= 0 AND observed_input_tokens >= 0 "
            "AND observed_output_tokens >= 0",
            name="ck_ai_reservations_nonnegative",
        ),
        CheckConstraint(
            "(observed_input_tokens IS NULL) = (observed_output_tokens IS NULL)",
            name="ck_ai_reservations_usage_pair",
        ),
        CheckConstraint(
            "expires_at > created_at",
            name="ck_ai_reservations_ttl",
        ),
        Index("ix_ai_reservations_state_expires_at", "state", "expires_at"),
    )
