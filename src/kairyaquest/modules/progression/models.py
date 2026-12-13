"""Mapeamento SQLAlchemy da progressao: o livro-razao e as conquistas (D2, D5)."""

from datetime import date, datetime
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
    TypeDecorator,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.engine import Dialect
from sqlalchemy.orm import Mapped, mapped_column

# Registra o alvo da chave estrangeira do XP de simulado.
import kairyaquest.modules.quizzes.models  # noqa: F401
from kairyaquest.core.base import Base
from kairyaquest.modules.progression.domain import FONTE_SIMULADO, Codigo

# A fonte de XP do D. O E trouxe a segunda (o bonus da avaliacao), e a
# unicidade passou a ser (mission_id, source) -- spec, "Modelo de dados".
FONTE_CONCLUSAO = "mission_completed"
FONTE_BONUS = "evaluation_bonus"

# Tolerant reader da 0008 (expand): o codigo antigo ainda cabe no CHECK e,
# lido, vira o membro novo. Sai na Tarefa 2.2, junto com o valor antigo do
# CHECK. O dominio nunca escreve o codigo antigo.
_CODIGOS_ANTIGOS: dict[str, Codigo] = {"tifa_partnership": Codigo.KAIRYA_PARTNERSHIP}
_CODIGOS_SQL = ", ".join(f"'{codigo}'" for codigo in (*Codigo, *_CODIGOS_ANTIGOS))


class CodigoText(TypeDecorator[Codigo]):
    """TEXT no banco, Codigo no Python, com o codigo antigo ja normalizado.

    Restricao ate a Tarefa 2.2: `code` e coluna da PK, e uma linha antiga
    carregada como entidade ganha a identidade do codigo NOVO. Um UPDATE ou
    DELETE dela pelo ORM filtraria pelo codigo novo, afetaria 0 linhas e daria
    `StaleDataError`. Nao altere nem remova `UserAchievement` pelo ORM: hoje o
    servico so seleciona colunas, e a remocao vem por cascata no banco.
    """

    impl = Text
    cache_ok = True

    def process_result_value(self, value: Any, dialect: Dialect) -> Codigo | None:
        # A PK nunca e NULL, mas o LEFT JOIN de `ler_progresso` traz NULL
        # na linha de quem ainda nao tem conquista.
        if value is None:
            return None
        return _CODIGOS_ANTIGOS.get(value) or Codigo(value)


class XpEntry(Base):
    """Um lancamento de XP: o valor CONGELADO no instante do credito.

    Vem de uma missao ou de um simulado. `credited_on` e o dia de Brasilia em que o
    simulado valeu XP, e o banco aceita um por dia.
    """

    __tablename__ = "xp_entries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    mission_id: Mapped[int | None] = mapped_column(
        ForeignKey("missions.id", ondelete="CASCADE"), default=None
    )
    quiz_attempt_id: Mapped[int | None] = mapped_column(Integer, default=None)
    credited_on: Mapped[date | None] = mapped_column(Date, default=None)
    amount: Mapped[int] = mapped_column(Integer)
    source: Mapped[str] = mapped_column(Text)
    credited_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint(
            "mission_id", "source", name="uq_xp_entries_mission_id_source"
        ),
        CheckConstraint("amount > 0", name="ck_xp_entries_amount"),
        CheckConstraint(
            f"source IN ('{FONTE_CONCLUSAO}', '{FONTE_BONUS}', '{FONTE_SIMULADO}')",
            name="ck_xp_entries_source",
        ),
        ForeignKeyConstraint(
            ["user_id", "quiz_attempt_id"],
            ["quiz_attempts.user_id", "quiz_attempts.id"],
            name="fk_xp_entries_quiz_attempt_owner",
            ondelete="CASCADE",
        ),
        CheckConstraint(
            f"CASE WHEN source = '{FONTE_SIMULADO}' "
            "THEN quiz_attempt_id IS NOT NULL AND credited_on IS NOT NULL "
            "AND mission_id IS NULL "
            "ELSE mission_id IS NOT NULL AND quiz_attempt_id IS NULL "
            "AND credited_on IS NULL END",
            name="ck_xp_entries_origin",
        ),
        Index(
            "uq_xp_entries_quiz_day",
            "user_id",
            "credited_on",
            unique=True,
            postgresql_where=text(f"source = '{FONTE_SIMULADO}'"),
        ),
        Index(
            "uq_xp_entries_quiz_attempt",
            "user_id",
            "quiz_attempt_id",
            unique=True,
            postgresql_where=text("quiz_attempt_id IS NOT NULL"),
        ),
        Index("ix_xp_entries_user_id_id", "user_id", "id"),
    )


class UserAchievement(Base):
    """Uma conquista destravada, com o lancamento que a destravou (D6)."""

    __tablename__ = "user_achievements"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    code: Mapped[Codigo] = mapped_column(CodigoText)
    unlocked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    xp_entry_id: Mapped[int] = mapped_column(
        ForeignKey("xp_entries.id", ondelete="CASCADE")
    )

    __table_args__ = (
        PrimaryKeyConstraint("user_id", "code", name="pk_user_achievements"),
        CheckConstraint(f"code IN ({_CODIGOS_SQL})", name="ck_user_achievements_code"),
        Index("ix_user_achievements_xp_entry_id", "xp_entry_id"),
    )


_COSMETIC_TITLE_CODES = (
    "title_initiate",
    "title_keeper",
    "title_week_guard",
    "title_veteran",
    "title_partner",
    "title_scholar",
)
_COSMETIC_EMBLEM_CODES = (
    "emblem_lantern_seed",
    "emblem_first_flame",
    "emblem_seven_moons",
    "emblem_steel_quill",
    "emblem_kairya_crest",
    "emblem_star_seal",
)
_TITLES_SQL = ", ".join(f"'{code}'" for code in _COSMETIC_TITLE_CODES)
_EMBLEMS_SQL = ", ".join(f"'{code}'" for code in _COSMETIC_EMBLEM_CODES)


class UserCosmeticLoadout(Base):
    """Cosmeticos equipados pelo estudante no dojo (0019)."""

    __tablename__ = "user_cosmetic_loadouts"

    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    equipped_title_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    equipped_emblem_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    __table_args__ = (
        CheckConstraint(
            f"equipped_title_code IS NULL OR equipped_title_code IN ({_TITLES_SQL})",
            name="ck_user_cosmetic_loadouts_title_code",
        ),
        CheckConstraint(
            f"equipped_emblem_code IS NULL OR equipped_emblem_code IN ({_EMBLEMS_SQL})",
            name="ck_user_cosmetic_loadouts_emblem_code",
        ),
    )
