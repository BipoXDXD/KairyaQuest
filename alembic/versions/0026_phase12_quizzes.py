"""Simulados com os cartoes do aluno e XP sem missao.

Revision ID: 0026
Revises: 0025

DDL congelado; modelos da aplicacao nao sao importados por migracoes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0026"
down_revision: str | None = "0025"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    # As FKs travam `users`, `subjects` e `flashcards`: com um aluno no meio de uma
    # gravacao longa, desistir e melhor que segurar a fila atras desta migracao.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "quiz_attempts",
        sa.Column("id", sa.Integer(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("subject_id", sa.Integer(), nullable=False),
        sa.Column("subject_title", sa.Text(), nullable=False),
        sa.Column("operation_id", sa.Uuid(), nullable=False),
        sa.Column("fingerprint", sa.Text(), nullable=False),
        sa.Column("requested_count", sa.SmallInteger(), nullable=False),
        sa.Column("question_count", sa.SmallInteger(), nullable=False),
        sa.Column("state", sa.Text(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("deadline_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("answers_closed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("abandoned_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("requeued_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("correct_count", sa.SmallInteger(), nullable=True),
        sa.Column("partial_count", sa.SmallInteger(), nullable=True),
        sa.Column("wrong_count", sa.SmallInteger(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        # Cascata tambem na materia e no cartao: a exclusao de conta da imagem
        # anterior apaga os dois sem conhecer estas tabelas.
        sa.ForeignKeyConstraint(
            ["user_id", "subject_id"],
            ["subjects.user_id", "subjects.id"],
            name="fk_quiz_attempts_subject_owner",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("user_id", "id", name="uq_quiz_attempts_user_id_id"),
        sa.UniqueConstraint(
            "user_id", "operation_id", name="uq_quiz_attempts_user_id_operation_id"
        ),
        sa.CheckConstraint(
            "char_length(subject_title) BETWEEN 1 AND 120",
            name="ck_quiz_attempts_subject_title",
        ),
        sa.CheckConstraint(
            "fingerprint ~ '^[0-9a-f]{64}$'", name="ck_quiz_attempts_fingerprint"
        ),
        sa.CheckConstraint(
            "requested_count IN (10, 20, 30)", name="ck_quiz_attempts_requested_count"
        ),
        sa.CheckConstraint(
            "question_count BETWEEN 5 AND 30 AND question_count <= requested_count",
            name="ck_quiz_attempts_question_count",
        ),
        sa.CheckConstraint(
            "state IN ('answering', 'grading', 'completed', 'abandoned')",
            name="ck_quiz_attempts_state",
        ),
        sa.CheckConstraint(
            "deadline_at > started_at", name="ck_quiz_attempts_deadline_at"
        ),
        sa.CheckConstraint(
            "requeued_at IS NULL OR state = 'completed'",
            name="ck_quiz_attempts_requeued_at",
        ),
        sa.CheckConstraint(
            "CASE state "
            "WHEN 'answering' THEN answers_closed_at IS NULL "
            "AND completed_at IS NULL AND abandoned_at IS NULL "
            "WHEN 'grading' THEN answers_closed_at IS NOT NULL "
            "AND completed_at IS NULL AND abandoned_at IS NULL "
            "WHEN 'completed' THEN answers_closed_at IS NOT NULL "
            "AND completed_at IS NOT NULL AND abandoned_at IS NULL "
            "WHEN 'abandoned' THEN abandoned_at IS NOT NULL "
            "AND completed_at IS NULL END",
            name="ck_quiz_attempts_state_data",
        ),
        sa.CheckConstraint(
            "CASE WHEN state = 'completed' "
            "THEN num_nulls(correct_count, partial_count, wrong_count) = 0 "
            "AND least(correct_count, partial_count, wrong_count) >= 0 "
            "AND correct_count + partial_count + wrong_count = question_count "
            "ELSE num_nulls(correct_count, partial_count, wrong_count) = 3 END",
            name="ck_quiz_attempts_counts",
        ),
    )
    op.create_index(
        "uq_quiz_attempts_open",
        "quiz_attempts",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("state IN ('answering', 'grading')"),
    )
    op.create_index(
        "ix_quiz_attempts_user_completed",
        "quiz_attempts",
        ["user_id", "completed_at"],
        postgresql_where=sa.text("state = 'completed'"),
    )
    op.create_index(
        "ix_quiz_attempts_user_subject", "quiz_attempts", ["user_id", "subject_id"]
    )
    op.create_table(
        "quiz_items",
        sa.Column("id", sa.Integer(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("attempt_id", sa.Integer(), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.Column("card_id", sa.Integer(), nullable=False),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("answer", sa.Text(), nullable=False),
        sa.Column("response", sa.Text(), nullable=True),
        sa.Column("mark", sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(
            ["user_id", "attempt_id"],
            ["quiz_attempts.user_id", "quiz_attempts.id"],
            name="fk_quiz_items_attempt_owner",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id", "card_id"],
            ["flashcards.user_id", "flashcards.id"],
            name="fk_quiz_items_card_owner",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "attempt_id", "position", name="uq_quiz_items_attempt_id_position"
        ),
        sa.UniqueConstraint(
            "attempt_id", "card_id", name="uq_quiz_items_attempt_id_card_id"
        ),
        sa.CheckConstraint("position BETWEEN 1 AND 30", name="ck_quiz_items_position"),
        sa.CheckConstraint(
            "char_length(question) BETWEEN 1 AND 500", name="ck_quiz_items_question"
        ),
        sa.CheckConstraint(
            "char_length(answer) BETWEEN 1 AND 4000", name="ck_quiz_items_answer"
        ),
        sa.CheckConstraint(
            "char_length(response) BETWEEN 1 AND 2000", name="ck_quiz_items_response"
        ),
        sa.CheckConstraint(
            "mark IN ('correct', 'partial', 'wrong')", name="ck_quiz_items_mark"
        ),
    )
    op.create_index(
        "ix_quiz_items_user_attempt", "quiz_items", ["user_id", "attempt_id"]
    )
    op.create_index("ix_quiz_items_user_card", "quiz_items", ["user_id", "card_id"])
    # `xp_entries` por ultimo: daqui ate o commit ninguem ganha XP. Ela tem poucas
    # linhas, entao conferir os CHECKs e criar os indices nesta transacao e rapido,
    # e a migracao sobe inteira ou nao sobe.
    op.alter_column("xp_entries", "mission_id", nullable=True)
    op.add_column(
        "xp_entries", sa.Column("quiz_attempt_id", sa.Integer(), nullable=True)
    )
    op.add_column("xp_entries", sa.Column("credited_on", sa.Date(), nullable=True))
    op.create_foreign_key(
        "fk_xp_entries_quiz_attempt_owner",
        "xp_entries",
        "quiz_attempts",
        ["user_id", "quiz_attempt_id"],
        ["user_id", "id"],
        ondelete="CASCADE",
    )
    op.drop_constraint("ck_xp_entries_source", "xp_entries", type_="check")
    op.create_check_constraint(
        "ck_xp_entries_source",
        "xp_entries",
        "source IN ('mission_completed', 'evaluation_bonus', 'quiz_completed')",
    )
    op.create_check_constraint(
        "ck_xp_entries_origin",
        "xp_entries",
        "CASE WHEN source = 'quiz_completed' "
        "THEN quiz_attempt_id IS NOT NULL AND credited_on IS NOT NULL "
        "AND mission_id IS NULL "
        "ELSE mission_id IS NOT NULL AND quiz_attempt_id IS NULL "
        "AND credited_on IS NULL END",
    )
    op.create_index(
        "uq_xp_entries_quiz_day",
        "xp_entries",
        ["user_id", "credited_on"],
        unique=True,
        postgresql_where=sa.text("source = 'quiz_completed'"),
    )
    op.create_index(
        "uq_xp_entries_quiz_attempt",
        "xp_entries",
        ["user_id", "quiz_attempt_id"],
        unique=True,
        postgresql_where=sa.text("quiz_attempt_id IS NOT NULL"),
    )


def downgrade() -> None:
    conexao = op.get_bind()
    # Antes da contagem: um simulado gravado entre ela e o DDL passaria pela guarda.
    op.execute(
        "LOCK TABLE quiz_attempts, quiz_items, xp_entries IN ACCESS EXCLUSIVE MODE"
    )
    # Contar os simulados basta: item e XP de simulado nao existem sem o deles.
    simulados = conexao.execute(
        sa.text("SELECT count(*) FROM quiz_attempts")
    ).scalar_one()
    if simulados:
        raise RuntimeError(
            f"{simulados} linha(s) em quiz_attempts: voltar para 0025 perderia "
            "simulados dos alunos e o XP deles; remova-os de proposito antes"
        )
    op.drop_index("uq_xp_entries_quiz_attempt", table_name="xp_entries")
    op.drop_index("uq_xp_entries_quiz_day", table_name="xp_entries")
    op.drop_constraint("ck_xp_entries_origin", "xp_entries", type_="check")
    op.drop_constraint("ck_xp_entries_source", "xp_entries", type_="check")
    op.create_check_constraint(
        "ck_xp_entries_source",
        "xp_entries",
        "source IN ('mission_completed', 'evaluation_bonus')",
    )
    op.drop_constraint(
        "fk_xp_entries_quiz_attempt_owner", "xp_entries", type_="foreignkey"
    )
    op.drop_column("xp_entries", "credited_on")
    op.drop_column("xp_entries", "quiz_attempt_id")
    op.alter_column("xp_entries", "mission_id", nullable=False)
    op.drop_table("quiz_items")
    op.drop_table("quiz_attempts")
