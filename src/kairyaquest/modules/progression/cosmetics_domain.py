"""Regras puras dos cosmeticos do dojo: catalogo de titulos e emblemas.

Nenhuma funcao daqui toca o banco nem le o relogio. Os desbloqueios derivam
de forma deterministica do nivel e das conquistas ja lidas no `Progresso`.
"""

from collections.abc import Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Protocol

from kairyaquest.modules.progression.domain import Codigo


class CosmeticKind(StrEnum):
    """Categoria do item cosmetico no catalogo do dojo."""

    TITLE = "title"
    EMBLEM = "emblem"


class TitleCode(StrEnum):
    """Os seis titulos desbloqueaveis do dojo."""

    TITLE_INITIATE = "title_initiate"
    TITLE_KEEPER = "title_keeper"
    TITLE_WEEK_GUARD = "title_week_guard"
    TITLE_VETERAN = "title_veteran"
    TITLE_PARTNER = "title_partner"
    TITLE_SCHOLAR = "title_scholar"


class EmblemCode(StrEnum):
    """Os seis emblemas SVG originais do dojo."""

    EMBLEM_LANTERN_SEED = "emblem_lantern_seed"
    EMBLEM_FIRST_FLAME = "emblem_first_flame"
    EMBLEM_SEVEN_MOONS = "emblem_seven_moons"
    EMBLEM_STEEL_QUILL = "emblem_steel_quill"
    EMBLEM_KAIRYA_CREST = "emblem_kairya_crest"
    EMBLEM_STAR_SEAL = "emblem_star_seal"


@dataclass(frozen=True)
class CosmeticSpec:
    """Definicao deterministica de um item do catalogo de cosmeticos."""

    code: TitleCode | EmblemCode
    kind: CosmeticKind
    requirement_key: str
    min_level: int | None = None
    required_achievement: Codigo | None = None


CATALOGO_TITULOS: tuple[CosmeticSpec, ...] = (
    CosmeticSpec(
        TitleCode.TITLE_INITIATE,
        CosmeticKind.TITLE,
        "level_1",
        min_level=1,
    ),
    CosmeticSpec(
        TitleCode.TITLE_KEEPER,
        CosmeticKind.TITLE,
        "achievement_first_steps",
        required_achievement=Codigo.FIRST_STEPS,
    ),
    CosmeticSpec(
        TitleCode.TITLE_WEEK_GUARD,
        CosmeticKind.TITLE,
        "achievement_streak_7",
        required_achievement=Codigo.STREAK_7,
    ),
    CosmeticSpec(
        TitleCode.TITLE_VETERAN,
        CosmeticKind.TITLE,
        "achievement_veteran_10",
        required_achievement=Codigo.VETERAN_10,
    ),
    CosmeticSpec(
        TitleCode.TITLE_PARTNER,
        CosmeticKind.TITLE,
        "achievement_kairya_partnership",
        required_achievement=Codigo.KAIRYA_PARTNERSHIP,
    ),
    CosmeticSpec(
        TitleCode.TITLE_SCHOLAR,
        CosmeticKind.TITLE,
        "level_10",
        min_level=10,
    ),
)

CATALOGO_EMBLEMAS: tuple[CosmeticSpec, ...] = (
    CosmeticSpec(
        EmblemCode.EMBLEM_LANTERN_SEED,
        CosmeticKind.EMBLEM,
        "level_1",
        min_level=1,
    ),
    CosmeticSpec(
        EmblemCode.EMBLEM_FIRST_FLAME,
        CosmeticKind.EMBLEM,
        "achievement_first_steps",
        required_achievement=Codigo.FIRST_STEPS,
    ),
    CosmeticSpec(
        EmblemCode.EMBLEM_SEVEN_MOONS,
        CosmeticKind.EMBLEM,
        "achievement_streak_7",
        required_achievement=Codigo.STREAK_7,
    ),
    CosmeticSpec(
        EmblemCode.EMBLEM_STEEL_QUILL,
        CosmeticKind.EMBLEM,
        "achievement_veteran_10",
        required_achievement=Codigo.VETERAN_10,
    ),
    CosmeticSpec(
        EmblemCode.EMBLEM_KAIRYA_CREST,
        CosmeticKind.EMBLEM,
        "achievement_kairya_partnership",
        required_achievement=Codigo.KAIRYA_PARTNERSHIP,
    ),
    CosmeticSpec(
        EmblemCode.EMBLEM_STAR_SEAL,
        CosmeticKind.EMBLEM,
        "level_20",
        min_level=20,
    ),
)


class _FaixaLike(Protocol):
    @property
    def nivel(self) -> int: ...


class _ConquistaCodeLike(Protocol):
    @property
    def codigo(self) -> StrEnum: ...


class _ConquistaNoPainelLike(Protocol):
    @property
    def conquista(self) -> _ConquistaCodeLike: ...

    @property
    def unlocked_at(self) -> datetime | None: ...


class ProgressoParaCosmeticos(Protocol):
    """Visao minima do progresso usada para avaliar desbloqueios."""

    @property
    def faixa(self) -> _FaixaLike: ...

    @property
    def conquistas(self) -> Sequence[_ConquistaNoPainelLike]: ...


class LoadoutParaCosmeticos(Protocol):
    """Visao minima do loadout persistido para combinar com o catalogo."""

    @property
    def equipped_title_code(self) -> str | None: ...

    @property
    def equipped_emblem_code(self) -> str | None: ...

    @property
    def updated_at(self) -> datetime | None: ...


@dataclass(frozen=True)
class CosmeticItem:
    """Estado de um cosmetico para o estudante."""

    code: str
    kind: CosmeticKind
    requirement_key: str
    unlocked: bool
    equipped: bool


@dataclass(frozen=True)
class CosmeticsCatalog:
    """Catalogo completo avaliado e loadout efetivamente equipado."""

    equipped_title_code: TitleCode | None
    equipped_emblem_code: EmblemCode | None
    titles: tuple[CosmeticItem, ...]
    emblems: tuple[CosmeticItem, ...]
    updated_at: datetime | None


def _esta_desbloqueado(
    spec: CosmeticSpec,
    nivel: int,
    conquistas_desbloqueadas: AbstractSet[str],
) -> bool:
    if spec.min_level is not None:
        return nivel >= spec.min_level
    return (
        spec.required_achievement is not None
        and spec.required_achievement.value in conquistas_desbloqueadas
    )


def _avaliar_grupo(
    specs: Sequence[CosmeticSpec],
    nivel: int,
    conquistas_desbloqueadas: AbstractSet[str],
    equipped_code: TitleCode | EmblemCode | None,
) -> tuple[CosmeticItem, ...]:
    itens: list[CosmeticItem] = []
    for spec in specs:
        unlocked = _esta_desbloqueado(spec, nivel, conquistas_desbloqueadas)
        itens.append(
            CosmeticItem(
                code=spec.code.value,
                kind=spec.kind,
                requirement_key=spec.requirement_key,
                unlocked=unlocked,
                equipped=unlocked and spec.code == equipped_code,
            )
        )
    return tuple(itens)


def avaliar_catalogo_cosmeticos(
    progresso: ProgressoParaCosmeticos,
    loadout: LoadoutParaCosmeticos | None,
) -> CosmeticsCatalog:
    """Avalia o catalogo deterministico contra o progresso e o loadout atual."""
    nivel = progresso.faixa.nivel
    conquistas_desbloqueadas = {
        item.conquista.codigo.value
        for item in progresso.conquistas
        if item.unlocked_at is not None
    }
    raw_title = (
        TitleCode(loadout.equipped_title_code)
        if loadout is not None and loadout.equipped_title_code is not None
        else None
    )
    raw_emblem = (
        EmblemCode(loadout.equipped_emblem_code)
        if loadout is not None and loadout.equipped_emblem_code is not None
        else None
    )
    titles = _avaliar_grupo(
        CATALOGO_TITULOS, nivel, conquistas_desbloqueadas, raw_title
    )
    emblems = _avaliar_grupo(
        CATALOGO_EMBLEMAS, nivel, conquistas_desbloqueadas, raw_emblem
    )
    equipped_title = next(
        (TitleCode(item.code) for item in titles if item.equipped), None
    )
    equipped_emblem = next(
        (EmblemCode(item.code) for item in emblems if item.equipped), None
    )
    return CosmeticsCatalog(
        equipped_title_code=equipped_title,
        equipped_emblem_code=equipped_emblem,
        titles=titles,
        emblems=emblems,
        updated_at=loadout.updated_at if loadout is not None else None,
    )
