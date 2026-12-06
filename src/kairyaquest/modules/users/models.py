"""Mapeamento SQLAlchemy do usuario."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Integer,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from kairyaquest.core.base import Base
from kairyaquest.core.idioma import Idioma
from kairyaquest.core.texto_de_enum import TextoDeEnum
from kairyaquest.modules.users.auth_domain import AccountState

# O modelo DESCREVE a tabela de hoje, e por isso deriva do enum; o CHECK
# `ck_users_locale` que vive no banco so muda por migracao escrita a mao
# (migracao 0009).
_IDIOMAS_SQL = ", ".join(f"'{idioma.value}'" for idioma in Idioma)


class User(Base):
    """Usuario dono das missoes.

    O legado permanece sem credencial publica. As tabelas apontam para `users.id`, e
    quem as mapeia importa este modulo para que o alvo da chave estrangeira
    esteja registrado em `Base.metadata`.

    `locale` e `NULL` enquanto o usuario nunca escolheu (migracao 0009). O
    fallback para `pt-BR` mora em `users.service.ler_idioma`, e so la.
    """

    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[UUID] = mapped_column(
        Uuid, server_default=text("gen_random_uuid()")
    )
    state: Mapped[AccountState] = mapped_column(
        TextoDeEnum(AccountState),
        default=AccountState.PENDING_VERIFICATION,
        server_default=AccountState.PENDING_VERIFICATION.value,
    )
    display_name: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    locale: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint("account_id", name="uq_users_account_id"),
        CheckConstraint(
            "state IN (" + ", ".join(f"'{s.value}'" for s in AccountState) + ")",
            name="ck_users_state",
        ),
        CheckConstraint(f"locale IN ({_IDIOMAS_SQL})", name="ck_users_locale"),
    )
