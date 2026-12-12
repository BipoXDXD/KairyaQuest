"""Horario do lembrete e aparelhos inscritos."""

from datetime import date, datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    LargeBinary,
    SmallInteger,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

# Registra `auth_sessions` e `users`, alvos das chaves estrangeiras.
import kairyaquest.modules.users.auth_models  # noqa: F401
from kairyaquest.core.base import Base
from kairyaquest.core.texto_de_enum import TextoDeEnum
from kairyaquest.modules.reminders.domain import (
    AUTH_SECRET_BYTES,
    DEFAULT_HOUR,
    FIRST_HOUR,
    LAST_HOUR,
    MAX_ENDPOINT_BYTES,
    P256DH_BYTES,
    Platform,
)

_PLATFORMS = ", ".join(f"'{p.value}'" for p in Platform)


class ReminderSettings(Base):
    """Uma linha por aluno, criada no primeiro uso.

    Serve tambem de trava do aluno: toda gravacao em `push_subscriptions` trava
    esta linha antes (ver `_lock_account` em `privacy/deletion_service.py`).
    """

    __tablename__ = "reminder_settings"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    reminder_hour: Mapped[int] = mapped_column(
        SmallInteger, server_default=text(str(DEFAULT_HOUR))
    )
    # Dia civil ja encerrado, com ou sem envio.
    last_run_on: Mapped[date | None] = mapped_column(Date, default=None)
    offer_dismissed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        CheckConstraint(
            f"reminder_hour BETWEEN {FIRST_HOUR} AND {LAST_HOUR}",
            name="ck_reminder_settings_hour",
        ),
    )


class PushSubscription(Base):
    """Um aparelho que recebe o aviso.

    `endpoint`, `p256dh` e `auth_secret` permitem enviar avisos: ficam fora de
    log, de resposta e da exportacao.
    """

    __tablename__ = "push_subscriptions"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    session_id: Mapped[UUID] = mapped_column(
        ForeignKey("auth_sessions.id", ondelete="CASCADE")
    )
    endpoint: Mapped[str] = mapped_column(Text)
    p256dh: Mapped[bytes] = mapped_column(LargeBinary)
    auth_secret: Mapped[bytes] = mapped_column(LargeBinary)
    platform: Mapped[Platform] = mapped_column(TextoDeEnum(Platform))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_opened_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint("endpoint", name="uq_push_subscriptions_endpoint"),
        CheckConstraint(
            f"octet_length(endpoint) BETWEEN 1 AND {MAX_ENDPOINT_BYTES}",
            name="ck_push_subscriptions_endpoint",
        ),
        CheckConstraint(
            f"octet_length(p256dh) = {P256DH_BYTES}",
            name="ck_push_subscriptions_p256dh",
        ),
        CheckConstraint(
            f"octet_length(auth_secret) = {AUTH_SECRET_BYTES}",
            name="ck_push_subscriptions_auth_secret",
        ),
        CheckConstraint(
            f"platform IN ({_PLATFORMS})", name="ck_push_subscriptions_platform"
        ),
        Index("ix_push_subscriptions_user_id", "user_id"),
        Index("ix_push_subscriptions_session_id", "session_id"),
    )
