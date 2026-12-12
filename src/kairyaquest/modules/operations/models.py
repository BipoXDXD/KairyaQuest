"""Opinioes dos alunos, fila de avisos por e-mail e contagem de alertas."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    SmallInteger,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

# Registra `users`, alvo das chaves estrangeiras.
import kairyaquest.modules.users.models  # noqa: F401
from kairyaquest.core.base import Base
from kairyaquest.core.texto_de_enum import TextoDeEnum
from kairyaquest.modules.operations.domain import (
    MAX_FEEDBACK_LENGTH,
    NotificationKind,
    Screen,
    Signal,
)
from kairyaquest.modules.users.auth_domain import EmailIntentionState

_SCREENS = ", ".join(f"'{s.value}'" for s in Screen)
_KINDS = ", ".join(f"'{k.value}'" for k in NotificationKind)
_STATES = ", ".join(f"'{s.value}'" for s in EmailIntentionState)
_SIGNALS = ", ".join(f"'{s.value}'" for s in Signal)


class UserFeedback(Base):
    """O que um aluno escreveu para o responsavel."""

    __tablename__ = "user_feedback"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    operation_id: Mapped[UUID] = mapped_column(Uuid)
    body: Mapped[str] = mapped_column(Text)
    screen: Mapped[Screen] = mapped_column(TextoDeEnum(Screen))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint(
            "user_id", "operation_id", name="uq_user_feedback_user_id_operation_id"
        ),
        CheckConstraint(
            f"char_length(body) BETWEEN 1 AND {MAX_FEEDBACK_LENGTH}",
            name="ck_user_feedback_body",
        ),
        CheckConstraint(f"screen IN ({_SCREENS})", name="ck_user_feedback_screen"),
    )


class NotificationEmail(Base):
    """Um aviso por e-mail, enviado so com a fila dos e-mails de conta vazia.

    Quem trava uma destas linhas nao pode, com ela presa, esperar `users` nem a
    credencial: a exclusao de conta segura as duas antes de apagar os avisos.
    """

    __tablename__ = "notification_emails"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    kind: Mapped[NotificationKind] = mapped_column(TextoDeEnum(NotificationKind))
    dedupe_key: Mapped[str] = mapped_column(Text)
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), default=None
    )
    feedback_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("user_feedback.id", ondelete="CASCADE"), default=None
    )
    state: Mapped[EmailIntentionState] = mapped_column(TextoDeEnum(EmailIntentionState))
    attempts: Mapped[int] = mapped_column(SmallInteger)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    available_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    lease_id: Mapped[UUID | None] = mapped_column(Uuid, default=None)
    lease_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    sent_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    last_error_code: Mapped[str | None] = mapped_column(Text, default=None)

    __table_args__ = (
        UniqueConstraint("dedupe_key", name="uq_notification_emails_dedupe_key"),
        CheckConstraint(f"kind IN ({_KINDS})", name="ck_notification_emails_kind"),
        CheckConstraint(f"state IN ({_STATES})", name="ck_notification_emails_state"),
        CheckConstraint(
            "(kind = 'alert_digest') = (user_id IS NULL)",
            name="ck_notification_emails_owner",
        ),
        CheckConstraint(
            "(kind = 'feedback') = (feedback_id IS NOT NULL)",
            name="ck_notification_emails_feedback",
        ),
        CheckConstraint(
            "attempts BETWEEN 0 AND 3", name="ck_notification_emails_attempts"
        ),
        CheckConstraint(
            "available_at >= created_at", name="ck_notification_emails_timestamps"
        ),
        CheckConstraint(
            "(state = 'sending' AND lease_id IS NOT NULL "
            "AND lease_expires_at IS NOT NULL) OR (state <> 'sending' "
            "AND lease_id IS NULL AND lease_expires_at IS NULL)",
            name="ck_notification_emails_lease",
        ),
        CheckConstraint(
            "(state = 'sent') = (sent_at IS NOT NULL)",
            name="ck_notification_emails_sent_at",
        ),
        Index("ix_notification_emails_user_id", "user_id"),
        Index("ix_notification_emails_feedback_id", "feedback_id"),
        Index(
            "ix_notification_emails_dispatch",
            "available_at",
            postgresql_where=text("state IN ('pending', 'sending')"),
        ),
    )


class AlertCounter(Base):
    """Quantas vezes um sinal ocorreu em uma hora, sem rota, conta nem texto.

    `reported_in` aponta o resumo que levou a contagem. Enquanto nulo, ha no maximo
    uma linha por sinal e hora; depois, um erro novo na mesma hora abre outra.
    """

    __tablename__ = "alert_counters"

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    signal: Mapped[Signal] = mapped_column(TextoDeEnum(Signal))
    hour_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    count: Mapped[int] = mapped_column(Integer)
    reported_in: Mapped[UUID | None] = mapped_column(
        ForeignKey("notification_emails.id", ondelete="SET NULL"), default=None
    )

    __table_args__ = (
        CheckConstraint(f"signal IN ({_SIGNALS})", name="ck_alert_counters_signal"),
        CheckConstraint("count > 0", name="ck_alert_counters_count"),
        Index("ix_alert_counters_reported_in", "reported_in"),
        Index(
            "uq_alert_counters_open",
            "signal",
            "hour_start",
            unique=True,
            postgresql_where=text("reported_in IS NULL"),
        ),
    )
