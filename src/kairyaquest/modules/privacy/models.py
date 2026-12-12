"""Registro das exclusoes: o que sobra depois que a conta some."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import DateTime, Text, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from kairyaquest.core.base import Base


class AccountDeletion(Base):
    """Uma conta excluida, sem nenhum dado pessoal.

    Responde a uma confirmacao repetida e permite reaplicar a exclusao depois de
    restaurar um backup. Nao tem FK para `users` de proposito: a linha existe
    justamente porque a conta deixou de existir.
    """

    __tablename__ = "account_deletions"

    account_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    token_hash: Mapped[str] = mapped_column(Text)
    deleted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint("token_hash", name="uq_account_deletions_token_hash"),
    )
