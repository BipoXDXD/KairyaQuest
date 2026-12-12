"""Teto de 500 caracteres nos textos da missao e o estado `expired` da reserva.

Revision ID: 0024
Revises: 0023

DDL congelado; modelos da aplicacao nao sao importados por migracoes.
"""

from collections.abc import Sequence

from alembic import context, op
from sqlalchemy import text

revision: str = "0024"
down_revision: str | None = "0023"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def _recusar_texto_grande() -> None:
    """Antes de qualquer DDL: um texto maior so seria recusado no VALIDATE, com os
    CHECKs ja gravados e aquela missao sem poder ser alterada."""
    grandes = op.get_bind().scalar(
        text(
            "SELECT count(*) FROM missions WHERE char_length(instructions) > 500 "
            "OR char_length(completion_criterion) > 500"
        )
    )
    if grandes:
        raise RuntimeError(
            f"{grandes} missao(oes) com texto acima de 500 caracteres: "
            "encurte os textos e repita o comando. Nada foi alterado."
        )


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    if not context.is_offline_mode():
        _recusar_texto_grande()
    # IF EXISTS: se a migracao parar depois do DDL, os CHECKs ja ficaram gravados e
    # a revisao continua na 0023; o mesmo comando precisa poder rodar de novo.
    op.execute(
        "ALTER TABLE missions "
        "DROP CONSTRAINT IF EXISTS ck_missions_instructions, "
        "DROP CONSTRAINT IF EXISTS ck_missions_completion_criterion, "
        "ADD CONSTRAINT ck_missions_instructions "
        "CHECK (char_length(instructions) <= 500) NOT VALID, "
        "ADD CONSTRAINT ck_missions_completion_criterion "
        "CHECK (char_length(completion_criterion) <= 500) NOT VALID"
    )
    op.execute(
        "ALTER TABLE ai_reservations "
        "DROP CONSTRAINT IF EXISTS ck_ai_reservations_state, "
        "ADD CONSTRAINT ck_ai_reservations_state "
        "CHECK (state IN ('reserved', 'dispatching', 'succeeded', 'failed', "
        "'unknown', 'released', 'expired')) NOT VALID"
    )
    # O bloco confirma o DDL acima e solta a trava exclusiva: o VALIDATE varre a
    # tabela sem bloquear leitura nem escrita.
    with op.get_context().autocommit_block():
        op.execute("ALTER TABLE missions VALIDATE CONSTRAINT ck_missions_instructions")
        op.execute(
            "ALTER TABLE missions VALIDATE CONSTRAINT ck_missions_completion_criterion"
        )
        op.execute(
            "ALTER TABLE ai_reservations VALIDATE CONSTRAINT ck_ai_reservations_state"
        )


def downgrade() -> None:
    # Sem autocommit_block: uma descida por varias revisoes e tudo ou nada.
    op.execute("SET LOCAL lock_timeout = '5s'")
    # `missions` primeiro: e a ordem da exclusao de conta, que trava as missoes no
    # comeco e so le as reservas no fim. Ao contrario, as duas se travariam.
    op.execute("LOCK TABLE missions, ai_reservations IN ACCESS EXCLUSIVE MODE")
    # `failed`, e nao `unknown`: o codigo da 0023 devolveria de novo a vaga de
    # uma reserva `unknown`. Os tokens contados ficam.
    op.execute("UPDATE ai_reservations SET state = 'failed' WHERE state = 'expired'")
    op.execute(
        "ALTER TABLE ai_reservations "
        "DROP CONSTRAINT ck_ai_reservations_state, "
        "ADD CONSTRAINT ck_ai_reservations_state "
        "CHECK (state IN ('reserved', 'dispatching', 'succeeded', 'failed', "
        "'unknown', 'released'))"
    )
    op.execute(
        "ALTER TABLE missions "
        "DROP CONSTRAINT ck_missions_completion_criterion, "
        "DROP CONSTRAINT ck_missions_instructions"
    )
