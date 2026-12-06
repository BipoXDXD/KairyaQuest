"""Sessoes de foco por missao e operacoes de pausa/retomada.

Revision ID: 0017
Revises: 0016

DDL congelado; modelos da aplicacao nao sao importados por migracoes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0017"
down_revision: str | None = "0016"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

_TIPOS_0016 = ("complete", "start", "reschedule")
_TIPOS_0017 = ("complete", "start", "reschedule", "focus_pause", "focus_resume")


def _lista(valores: Sequence[str]) -> str:
    return ", ".join(f"'{v}'" for v in valores)


def upgrade() -> None:
    op.create_table(
        "mission_focus_sessions",
        sa.Column("id", sa.Integer, primary_key=True, nullable=False),
        sa.Column(
            "mission_id",
            sa.Integer,
            sa.ForeignKey("missions.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            sa.Integer,
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "ended_at IS NULL OR ended_at >= started_at",
            name="ck_mission_focus_sessions_interval",
        ),
    )
    op.create_index(
        "uq_mission_focus_sessions_one_open",
        "mission_focus_sessions",
        ["mission_id"],
        unique=True,
        postgresql_where=sa.text("ended_at IS NULL"),
    )
    op.create_index(
        "ix_mission_focus_sessions_user_started_at",
        "mission_focus_sessions",
        ["user_id", "started_at"],
    )
    op.drop_constraint(
        "ck_mission_operations_kind", "mission_operations", type_="check"
    )
    op.create_check_constraint(
        "ck_mission_operations_kind",
        "mission_operations",
        f"kind IN ({_lista(_TIPOS_0017)})",
    )


def downgrade() -> None:
    conexao = op.get_bind()
    if conexao.execute(
        sa.text("SELECT EXISTS (SELECT 1 FROM mission_focus_sessions)")
    ).scalar_one():
        raise RuntimeError(
            "voltar para 0016 perderia dados de mission_focus_sessions; "
            "remova-os explicitamente antes"
        )
    if conexao.execute(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM mission_operations "
            "WHERE kind IN ('focus_pause', 'focus_resume'))"
        )
    ).scalar_one():
        raise RuntimeError(
            "voltar para 0016 violaria ck_mission_operations_kind com "
            "operacoes de foco existentes; remova-as antes"
        )
    op.drop_constraint(
        "ck_mission_operations_kind", "mission_operations", type_="check"
    )
    op.create_check_constraint(
        "ck_mission_operations_kind",
        "mission_operations",
        f"kind IN ({_lista(_TIPOS_0016)})",
    )
    op.drop_index(
        "ix_mission_focus_sessions_user_started_at",
        table_name="mission_focus_sessions",
    )
    op.drop_index(
        "uq_mission_focus_sessions_one_open",
        table_name="mission_focus_sessions",
    )
    op.drop_table("mission_focus_sessions")
