"""Mapeamento SQLAlchemy de materias, pre-requisitos (DAG) e vinculos."""

from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    PrimaryKeyConstraint,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

# Os alvos das FKs precisam estar registrados em `Base.metadata` mesmo quando
# `subjects.models` e importado isoladamente.
import kairyaquest.modules.flashcards.models  # noqa: F401
import kairyaquest.modules.missions.models  # noqa: F401
import kairyaquest.modules.users.models  # noqa: F401
from kairyaquest.core.base import Base

_ESTADOS_MATERIA_SQL = "'not_started', 'studying', 'mastered'"


class Subject(Base):
    """Materia ou habilidade do estudante com estado de dominio e soft-archive."""

    __tablename__ = "subjects"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE")
    )
    title: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text, server_default="")
    mastery_state: Mapped[str] = mapped_column(Text, server_default="not_started")
    archived_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    __table_args__ = (
        UniqueConstraint("user_id", "id", name="uq_subjects_user_id_id"),
        CheckConstraint(
            "char_length(title) BETWEEN 1 AND 120",
            name="ck_subjects_title",
        ),
        CheckConstraint(
            "char_length(description) <= 500",
            name="ck_subjects_description",
        ),
        CheckConstraint(
            f"mastery_state IN ({_ESTADOS_MATERIA_SQL})",
            name="ck_subjects_mastery_state",
        ),
        Index(
            "ix_subjects_user_active",
            "user_id",
            "id",
            postgresql_where=text("archived_at IS NULL"),
        ),
    )


class SubjectPrerequisite(Base):
    """Aresta direcionada do DAG: `subject_id` depende de `prerequisite_id`."""

    __tablename__ = "subject_prerequisites"

    user_id: Mapped[int] = mapped_column(Integer)
    subject_id: Mapped[int] = mapped_column(Integer)
    prerequisite_id: Mapped[int] = mapped_column(Integer)

    __table_args__ = (
        PrimaryKeyConstraint(
            "subject_id", "prerequisite_id", name="pk_subject_prerequisites"
        ),
        ForeignKeyConstraint(
            ["user_id", "subject_id"],
            ["subjects.user_id", "subjects.id"],
            name="fk_subject_prerequisites_subject_owner",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["user_id", "prerequisite_id"],
            ["subjects.user_id", "subjects.id"],
            name="fk_subject_prerequisites_prereq_owner",
            ondelete="CASCADE",
        ),
        CheckConstraint(
            "subject_id <> prerequisite_id",
            name="ck_subject_prerequisites_no_self",
        ),
        Index("ix_subject_prerequisites_user_prereq", "user_id", "prerequisite_id"),
    )


class SubjectLink(Base):
    """Vinculo opcional de uma materia a uma missao ou a um baralho do dono."""

    __tablename__ = "subject_links"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer)
    subject_id: Mapped[int] = mapped_column(Integer)
    mission_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    deck_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["user_id", "subject_id"],
            ["subjects.user_id", "subjects.id"],
            name="fk_subject_links_subject_owner",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["user_id", "mission_id"],
            ["missions.user_id", "missions.id"],
            name="fk_subject_links_mission_owner",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["user_id", "deck_id"],
            ["flashcard_decks.user_id", "flashcard_decks.id"],
            name="fk_subject_links_deck_owner",
            ondelete="CASCADE",
        ),
        CheckConstraint(
            "(mission_id IS NULL) <> (deck_id IS NULL)",
            name="ck_subject_links_exactly_one_target",
        ),
        Index(
            "uq_subject_links_subject_mission",
            "subject_id",
            "mission_id",
            unique=True,
            postgresql_where=text("mission_id IS NOT NULL"),
        ),
        Index(
            "uq_subject_links_subject_deck",
            "subject_id",
            "deck_id",
            unique=True,
            postgresql_where=text("deck_id IS NOT NULL"),
        ),
        Index("ix_subject_links_user_subject", "user_id", "subject_id"),
    )
