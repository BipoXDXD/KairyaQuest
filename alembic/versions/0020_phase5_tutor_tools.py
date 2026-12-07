"""Amplia `ck_tutor_actions_kind` para as tres novas acoes da Fase 5.

Revision ID: 0020
Revises: 0019

DDL congelado; modelos da aplicacao nao sao importados por migracoes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0020"
down_revision: str | None = "0019"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

TIPOS_DE_ACAO_DA_0019 = (
    "create_mission",
    "reschedule_mission",
    "propose_plan",
)
TIPOS_DE_ACAO_NOVOS = (
    "split_mission",
    "submit_activity",
    "request_reward_evaluation",
)
TIPOS_DE_ACAO = TIPOS_DE_ACAO_DA_0019 + TIPOS_DE_ACAO_NOVOS


def _lista(valores: Sequence[str]) -> str:
    return ", ".join(f"'{v}'" for v in valores)


def upgrade() -> None:
    op.drop_constraint("ck_tutor_actions_kind", "tutor_actions", type_="check")
    op.create_check_constraint(
        "ck_tutor_actions_kind",
        "tutor_actions",
        f"kind IN ({_lista(TIPOS_DE_ACAO)})",
    )


def downgrade() -> None:
    conexao = op.get_bind()
    propostas = conexao.execute(
        sa.text(
            "SELECT count(*) FROM tutor_actions "
            f"WHERE kind IN ({_lista(TIPOS_DE_ACAO_NOVOS)})"
        )
    ).scalar_one()
    if propostas:
        raise RuntimeError(
            f"{propostas} acao(oes) da Fase 5 em tutor_actions: "
            "voltar para 0019 perderia esses registros; remova-as de proposito antes"
        )
    op.drop_constraint("ck_tutor_actions_kind", "tutor_actions", type_="check")
    op.create_check_constraint(
        "ck_tutor_actions_kind",
        "tutor_actions",
        f"kind IN ({_lista(TIPOS_DE_ACAO_DA_0019)})",
    )
