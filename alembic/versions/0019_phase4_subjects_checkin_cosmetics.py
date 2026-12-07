"""Materias (DAG), dispensa de check-in e cosmeticos do dojo.

Revision ID: 0019
Revises: 0018

DDL congelado; modelos da aplicacao nao sao importados por migracoes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0019"
down_revision: str | None = "0018"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

_ESTADOS_MATERIA = ("not_started", "studying", "mastered")
_CODIGOS_TITULO = (
    "title_initiate",
    "title_keeper",
    "title_week_guard",
    "title_veteran",
    "title_partner",
    "title_scholar",
)
_CODIGOS_EMBLEMA = (
    "emblem_lantern_seed",
    "emblem_first_flame",
    "emblem_seven_moons",
    "emblem_steel_quill",
    "emblem_kairya_crest",
    "emblem_star_seal",
)


def _lista(valores: Sequence[str]) -> str:
    return ", ".join(f"'{v}'" for v in valores)


def upgrade() -> None:
    op.create_table(
        "subjects",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "user_id",
            sa.Integer,
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("title", sa.Text, nullable=False),
        sa.Column("description", sa.Text, server_default="", nullable=False),
        sa.Column(
            "mastery_state",
            sa.Text,
            server_default="not_started",
            nullable=False,
        ),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.UniqueConstraint("user_id", "id", name="uq_subjects_user_id_id"),
        sa.CheckConstraint(
            "char_length(title) BETWEEN 1 AND 120",
            name="ck_subjects_title",
        ),
        sa.CheckConstraint(
            "char_length(description) <= 500",
            name="ck_subjects_description",
        ),
        sa.CheckConstraint(
            f"mastery_state IN ({_lista(_ESTADOS_MATERIA)})",
            name="ck_subjects_mastery_state",
        ),
    )
    op.create_index(
        "ix_subjects_user_active",
        "subjects",
        ["user_id", "id"],
        postgresql_where=sa.text("archived_at IS NULL"),
    )

    op.create_table(
        "subject_prerequisites",
        sa.Column("user_id", sa.Integer, nullable=False),
        sa.Column("subject_id", sa.Integer, nullable=False),
        sa.Column("prerequisite_id", sa.Integer, nullable=False),
        sa.PrimaryKeyConstraint(
            "subject_id", "prerequisite_id", name="pk_subject_prerequisites"
        ),
        sa.ForeignKeyConstraint(
            ["user_id", "subject_id"],
            ["subjects.user_id", "subjects.id"],
            name="fk_subject_prerequisites_subject_owner",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id", "prerequisite_id"],
            ["subjects.user_id", "subjects.id"],
            name="fk_subject_prerequisites_prereq_owner",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "subject_id <> prerequisite_id",
            name="ck_subject_prerequisites_no_self",
        ),
    )
    op.create_index(
        "ix_subject_prerequisites_user_prereq",
        "subject_prerequisites",
        ["user_id", "prerequisite_id"],
    )

    op.create_table(
        "subject_links",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Integer, nullable=False),
        sa.Column("subject_id", sa.Integer, nullable=False),
        sa.Column("mission_id", sa.Integer, nullable=True),
        sa.Column("deck_id", sa.Integer, nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["user_id", "subject_id"],
            ["subjects.user_id", "subjects.id"],
            name="fk_subject_links_subject_owner",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id", "mission_id"],
            ["missions.user_id", "missions.id"],
            name="fk_subject_links_mission_owner",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id", "deck_id"],
            ["flashcard_decks.user_id", "flashcard_decks.id"],
            name="fk_subject_links_deck_owner",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "(mission_id IS NULL) <> (deck_id IS NULL)",
            name="ck_subject_links_exactly_one_target",
        ),
    )
    op.create_index(
        "uq_subject_links_subject_mission",
        "subject_links",
        ["subject_id", "mission_id"],
        unique=True,
        postgresql_where=sa.text("mission_id IS NOT NULL"),
    )
    op.create_index(
        "uq_subject_links_subject_deck",
        "subject_links",
        ["subject_id", "deck_id"],
        unique=True,
        postgresql_where=sa.text("deck_id IS NOT NULL"),
    )
    op.create_index(
        "ix_subject_links_user_subject",
        "subject_links",
        ["user_id", "subject_id"],
    )

    op.create_table(
        "user_checkin_dismissals",
        sa.Column(
            "user_id",
            sa.Integer,
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("civil_date", sa.Date, nullable=False),
        sa.Column("dismissed_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint(
            "user_id", "civil_date", name="pk_user_checkin_dismissals"
        ),
    )

    op.create_table(
        "user_cosmetic_loadouts",
        sa.Column(
            "user_id",
            sa.Integer,
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
        sa.Column("equipped_title_code", sa.Text, nullable=True),
        sa.Column("equipped_emblem_code", sa.Text, nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "equipped_title_code IS NULL OR "
            f"equipped_title_code IN ({_lista(_CODIGOS_TITULO)})",
            name="ck_user_cosmetic_loadouts_title_code",
        ),
        sa.CheckConstraint(
            "equipped_emblem_code IS NULL OR "
            f"equipped_emblem_code IN ({_lista(_CODIGOS_EMBLEMA)})",
            name="ck_user_cosmetic_loadouts_emblem_code",
        ),
    )


def downgrade() -> None:
    op.drop_table("user_cosmetic_loadouts")
    op.drop_table("user_checkin_dismissals")
    op.drop_index("ix_subject_links_user_subject", table_name="subject_links")
    op.drop_index("uq_subject_links_subject_deck", table_name="subject_links")
    op.drop_index("uq_subject_links_subject_mission", table_name="subject_links")
    op.drop_table("subject_links")
    op.drop_index(
        "ix_subject_prerequisites_user_prereq", table_name="subject_prerequisites"
    )
    op.drop_table("subject_prerequisites")
    op.drop_index("ix_subjects_user_active", table_name="subjects")
    op.drop_table("subjects")
