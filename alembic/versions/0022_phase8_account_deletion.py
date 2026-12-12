"""Proposito `account_deletion` nos tokens e intencoes, e registro das exclusoes.

Revision ID: 0022
Revises: 0021

DDL congelado; modelos da aplicacao nao sao importados por migracoes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0022"
down_revision: str | None = "0021"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

# A ordem em que o worker de e-mail usa as duas: a intencao, depois o token. Na
# ordem inversa, a migracao e um envio em andamento poderiam se travar.
_TABELAS_COM_PROPOSITO = ("email_intentions", "auth_tokens")


def _trocar_check_de_proposito(condicao: str) -> None:
    for tabela in _TABELAS_COM_PROPOSITO:
        nome = f"ck_{tabela}_purpose"
        op.drop_constraint(nome, tabela, type_="check")
        op.create_check_constraint(nome, tabela, condicao)


def upgrade() -> None:
    _trocar_check_de_proposito(
        "purpose IN ('email_verification', 'password_reset', 'account_deletion')"
    )
    op.create_table(
        "account_deletions",
        sa.Column("account_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.Text(), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("account_id"),
        sa.UniqueConstraint("token_hash", name="uq_account_deletions_token_hash"),
    )


def downgrade() -> None:
    conexao = op.get_bind()
    # Antes das contagens: sem isto, uma linha gravada entre a contagem e o DDL
    # passaria pela guarda. `account_deletions` e a primeira tabela que a exclusao
    # de conta le: na frente das outras, a espera por uma exclusao em andamento
    # nao segura nada de que ela precise.
    op.execute(
        "LOCK TABLE account_deletions, email_intentions, auth_tokens "
        "IN ACCESS EXCLUSIVE MODE"
    )
    for tabela in _TABELAS_COM_PROPOSITO:
        linhas = conexao.execute(
            sa.text(f"SELECT count(*) FROM {tabela} WHERE purpose = 'account_deletion'")
        ).scalar_one()
        if linhas:
            raise RuntimeError(
                f"{linhas} linha(s) com proposito account_deletion em {tabela}: "
                "voltar para 0021 violaria o CHECK; remova-as de proposito antes"
            )
    exclusoes = conexao.execute(
        sa.text("SELECT count(*) FROM account_deletions")
    ).scalar_one()
    if exclusoes:
        raise RuntimeError(
            f"{exclusoes} registro(s) em account_deletions: voltar para 0021 "
            "perderia as exclusoes a reaplicar apos restaurar um backup; "
            "remova-os de proposito antes"
        )
    op.drop_table("account_deletions")
    _trocar_check_de_proposito("purpose IN ('email_verification', 'password_reset')")
