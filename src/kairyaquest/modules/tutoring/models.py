"""Mapeamento SQLAlchemy da conversa e das acoes propostas."""

from datetime import date, datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    PrimaryKeyConstraint,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from kairyaquest.core.base import Base
from kairyaquest.core.texto_de_enum import TextoDeEnum
from kairyaquest.modules.tutoring.domain import (
    EstadoDaAcao,
    Papel,
    StatusDaMensagem,
    TipoDeAcao,
)


def _lista_sql(enum: type[StrEnum]) -> str:
    """O modelo DESCREVE a tabela de hoje e por isso deriva dos enums; a
    migracao congela os valores (ver `0002_tutoria.py`)."""
    return ", ".join(f"'{membro.value}'" for membro in enum)


class TutorMessage(Base):
    __tablename__ = "tutor_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE")
    )
    role: Mapped[Papel] = mapped_column(TextoDeEnum(Papel))
    content: Mapped[str] = mapped_column(Text)
    status: Mapped[StatusDaMensagem] = mapped_column(TextoDeEnum(StatusDaMensagem))
    client_message_id: Mapped[str | None] = mapped_column(Text, default=None)
    reply_to_id: Mapped[int | None] = mapped_column(Integer, default=None)
    error_code: Mapped[str | None] = mapped_column(Text, default=None)
    # O modelo substituto que serviu a resposta depois de uma recusa (fallback
    # do servidor, pendencia 174); nulo quando foi o modelo pedido.
    fallback_model: Mapped[str | None] = mapped_column(Text, default=None)
    # Sem `server_default`: aqui o instante e ENTRADA da regra do orfao, e vem
    # do relogio injetavel, como toda hora que decide alguma coisa.
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    actions: Mapped[list[TutorAction]] = relationship(
        order_by="TutorAction.id", lazy="selectin"
    )

    __table_args__ = (
        UniqueConstraint("user_id", "id", name="uq_tutor_messages_user_id_id"),
        ForeignKeyConstraint(
            ["user_id", "reply_to_id"],
            ["tutor_messages.user_id", "tutor_messages.id"],
            name="fk_tutor_messages_reply_owner",
            ondelete="CASCADE",
        ),
        CheckConstraint(
            f"role IN ({_lista_sql(Papel)})", name="ck_tutor_messages_role"
        ),
        CheckConstraint(
            f"status IN ({_lista_sql(StatusDaMensagem)})",
            name="ck_tutor_messages_status",
        ),
        # A legalidade do valor de `role` e responsabilidade exclusiva de
        # `ck_tutor_messages_role`; esta restricao so descreve a FORMA dada
        # um papel valido, por isso o ELSE TRUE. Uma versao que repetisse
        # "role = 'user' OR role = 'tutor'" aqui tornaria um `role` invalido
        # uma violacao DUPLA -- e o PostgreSQL relata so uma (por nome de
        # restricao, em ordem alfabetica: 'forma' vem antes de 'role'), entao
        # um INSERT com `role` invalido seria recusado com o motivo errado.
        CheckConstraint(
            "CASE role "
            "WHEN 'user' THEN client_message_id IS NOT NULL "
            "AND reply_to_id IS NULL AND status = 'completa' "
            "WHEN 'tutor' THEN client_message_id IS NULL "
            "AND reply_to_id IS NOT NULL "
            "ELSE true END",
            name="ck_tutor_messages_forma",
        ),
        CheckConstraint(
            "fallback_model IS NULL OR role = 'tutor'",
            name="ck_tutor_messages_fallback_so_da_tutora",
        ),
        UniqueConstraint(
            "user_id", "client_message_id", name="uq_tutor_messages_client_message_id"
        ),
        Index(
            "uq_tutor_messages_uma_completa_por_pergunta",
            "reply_to_id",
            unique=True,
            postgresql_where=text("status = 'completa'"),
        ),
        Index(
            "uq_tutor_messages_uma_gerando_por_usuario",
            "user_id",
            unique=True,
            postgresql_where=text("status = 'gerando'"),
        ),
        Index("ix_tutor_messages_user_id_id", "user_id", "id"),
    )


class TutorAction(Base):
    __tablename__ = "tutor_actions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer)
    message_id: Mapped[int] = mapped_column(Integer)
    kind: Mapped[TipoDeAcao] = mapped_column(TextoDeEnum(TipoDeAcao))
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    state: Mapped[EstadoDaAcao] = mapped_column(TextoDeEnum(EstadoDaAcao))
    # Sem `ondelete`: ver `test_missao_criada_por_acao_nao_pode_ser_apagada_por_baixo`.
    mission_id: Mapped[int | None] = mapped_column(Integer, default=None)
    # Sem `ondelete`: o plano criado por uma acao executada nao pode sumir por baixo.
    plan_id: Mapped[int | None] = mapped_column(Integer, default=None)
    operation_id: Mapped[str | None] = mapped_column(Text, default=None)
    error_code: Mapped[str | None] = mapped_column(Text, default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    decided_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["user_id", "message_id"],
            ["tutor_messages.user_id", "tutor_messages.id"],
            name="fk_tutor_actions_message_owner",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["user_id", "mission_id"],
            ["missions.user_id", "missions.id"],
            name="fk_tutor_actions_mission_owner",
        ),
        ForeignKeyConstraint(
            ["user_id", "plan_id"],
            ["weekly_plans.user_id", "weekly_plans.id"],
            name="fk_tutor_actions_plan_owner",
        ),
        CheckConstraint(
            f"kind IN ({_lista_sql(TipoDeAcao)})", name="ck_tutor_actions_kind"
        ),
        CheckConstraint(
            f"state IN ({_lista_sql(EstadoDaAcao)})", name="ck_tutor_actions_state"
        ),
        CheckConstraint(
            "CASE state "
            "WHEN 'executada' THEN "
            "CASE kind "
            "WHEN 'propose_plan' THEN plan_id IS NOT NULL AND mission_id IS NULL "
            "ELSE mission_id IS NOT NULL AND plan_id IS NULL "
            "END "
            "ELSE mission_id IS NULL AND plan_id IS NULL "
            "END",
            name="ck_tutor_actions_alvo_quando_executada",
        ),
        CheckConstraint(
            "(state = 'proposta') = (decided_at IS NULL)",
            name="ck_tutor_actions_decisao_datada",
        ),
        UniqueConstraint(
            "user_id", "operation_id", name="uq_tutor_actions_operation_id"
        ),
        Index("ix_tutor_actions_message_id", "message_id"),
        Index("ix_tutor_actions_plan_id", "plan_id"),
    )


class UserCheckinDismissal(Base):
    """Dispensa diaria do check-in proativo da Kairya em `America/Sao_Paulo`."""

    __tablename__ = "user_checkin_dismissals"

    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE")
    )
    civil_date: Mapped[date] = mapped_column(Date)
    dismissed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        PrimaryKeyConstraint(
            "user_id", "civil_date", name="pk_user_checkin_dismissals"
        ),
    )
