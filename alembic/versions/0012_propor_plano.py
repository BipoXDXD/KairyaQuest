"""Acao `propose_plan` e coluna `plan_id` em `tutor_actions`.

Revision ID: 0012
Revises: 0011

Aditiva para `tutor_actions`: acrescenta `plan_id` anulavel referenciando
`weekly_plans.id` (sem `ondelete`: plano executado por acao nao pode ser apagado
por baixo) e amplia `ck_tutor_actions_kind` para aceitar `propose_plan`.

O CHECK de alvo exclusivo quando `executada` passa a exigir:
- `plan_id IS NOT NULL AND mission_id IS NULL` quando `kind = 'propose_plan'`
- `mission_id IS NOT NULL AND plan_id IS NULL` nos demais kinds executados
- ambos `NULL` quando `state <> 'executada'`
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

# Copias CONGELADAS, NAO import (D8): migracao e historico.
TIPOS_DE_ACAO = ("create_mission", "reschedule_mission", "propose_plan")
TIPOS_DE_ACAO_DA_0011 = ("create_mission", "reschedule_mission")
CHECK_ALVO_NOVO = (
    "CASE state "
    "WHEN 'executada' THEN "
    "CASE kind "
    "WHEN 'propose_plan' THEN plan_id IS NOT NULL AND mission_id IS NULL "
    "ELSE mission_id IS NOT NULL AND plan_id IS NULL "
    "END "
    "ELSE mission_id IS NULL AND plan_id IS NULL "
    "END"
)
CHECK_ALVO_ANTIGO = "(state = 'executada') = (mission_id IS NOT NULL)"


def _lista(valores: Sequence[str]) -> str:
    return ", ".join(f"'{v}'" for v in valores)


def upgrade() -> None:
    op.add_column(
        "tutor_actions",
        sa.Column(
            "plan_id", sa.Integer, sa.ForeignKey("weekly_plans.id"), nullable=True
        ),
    )
    op.create_index("ix_tutor_actions_plan_id", "tutor_actions", ["plan_id"])
    op.drop_constraint("ck_tutor_actions_kind", "tutor_actions", type_="check")
    op.create_check_constraint(
        "ck_tutor_actions_kind", "tutor_actions", f"kind IN ({_lista(TIPOS_DE_ACAO)})"
    )
    op.drop_constraint(
        "ck_tutor_actions_missao_so_quando_executada",
        "tutor_actions",
        type_="check",
    )
    op.create_check_constraint(
        "ck_tutor_actions_alvo_quando_executada",
        "tutor_actions",
        CHECK_ALVO_NOVO,
    )


def downgrade() -> None:
    conexao = op.get_bind()
    propostas = conexao.execute(
        sa.text(
            "SELECT count(*) FROM tutor_actions "
            "WHERE kind = 'propose_plan' OR plan_id IS NOT NULL"
        )
    ).scalar_one()
    if propostas:
        raise RuntimeError(
            f"{propostas} acao(oes) propose_plan ou com plan_id em tutor_actions: "
            "voltar para 0011 perderia os vinculos; apague-as de proposito antes"
        )
    op.drop_constraint(
        "ck_tutor_actions_alvo_quando_executada", "tutor_actions", type_="check"
    )
    op.create_check_constraint(
        "ck_tutor_actions_missao_so_quando_executada",
        "tutor_actions",
        CHECK_ALVO_ANTIGO,
    )
    op.drop_constraint("ck_tutor_actions_kind", "tutor_actions", type_="check")
    op.create_check_constraint(
        "ck_tutor_actions_kind",
        "tutor_actions",
        f"kind IN ({_lista(TIPOS_DE_ACAO_DA_0011)})",
    )
    op.drop_index("ix_tutor_actions_plan_id", table_name="tutor_actions")
    op.drop_column("tutor_actions", "plan_id")
