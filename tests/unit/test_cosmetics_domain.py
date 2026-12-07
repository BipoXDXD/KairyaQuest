"""Regras puras do catalogo de cosmeticos do dojo e contratos HTTP."""

from dataclasses import dataclass
from datetime import UTC, datetime

import pytest
from pydantic import ValidationError

from kairyaquest.modules.progression.cosmetics_domain import (
    CATALOGO_EMBLEMAS,
    CATALOGO_TITULOS,
    CosmeticKind,
    CosmeticsCatalog,
    EmblemCode,
    TitleCode,
    avaliar_catalogo_cosmeticos,
)
from kairyaquest.modules.progression.cosmetics_schemas import (
    CosmeticsRead,
    CosmeticsUpdate,
)
from kairyaquest.modules.progression.domain import Codigo, CodigoDerivado, FaixaDoNivel

AGORA = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)


@dataclass(frozen=True)
class _ConquistaStub:
    codigo: Codigo | CodigoDerivado


@dataclass(frozen=True)
class _ConquistaNoPainelStub:
    conquista: _ConquistaStub
    unlocked_at: datetime | None


@dataclass(frozen=True)
class _ProgressoStub:
    faixa: FaixaDoNivel
    conquistas: tuple[_ConquistaNoPainelStub, ...]


@dataclass(frozen=True)
class _LoadoutStub:
    equipped_title_code: str | None
    equipped_emblem_code: str | None
    updated_at: datetime | None


def _progresso(
    nivel: int = 1,
    *,
    desbloqueadas: set[Codigo | CodigoDerivado] | None = None,
) -> _ProgressoStub:
    desbloqueadas = desbloqueadas or set()
    conquistas = tuple(
        _ConquistaNoPainelStub(
            conquista=_ConquistaStub(codigo=codigo),
            unlocked_at=AGORA if codigo in desbloqueadas else None,
        )
        for codigo in (*Codigo, *CodigoDerivado)
    )
    return _ProgressoStub(
        faixa=FaixaDoNivel(nivel=nivel, piso=0, proximo=100),
        conquistas=conquistas,
    )


def test_catalogo_possui_seis_titulos_e_seis_emblemas_deterministico() -> None:
    assert len(CATALOGO_TITULOS) == 6
    assert len(CATALOGO_EMBLEMAS) == 6
    assert [spec.code for spec in CATALOGO_TITULOS] == list(TitleCode)
    assert [spec.code for spec in CATALOGO_EMBLEMAS] == list(EmblemCode)
    assert [spec.requirement_key for spec in CATALOGO_TITULOS] == [
        "level_1",
        "achievement_first_steps",
        "achievement_streak_7",
        "achievement_veteran_10",
        "achievement_kairya_partnership",
        "level_10",
    ]
    assert [spec.requirement_key for spec in CATALOGO_EMBLEMAS] == [
        "level_1",
        "achievement_first_steps",
        "achievement_streak_7",
        "achievement_veteran_10",
        "achievement_kairya_partnership",
        "level_20",
    ]


def test_nivel_inicial_desbloqueia_apenas_itens_de_nivel_1() -> None:
    catalogo = avaliar_catalogo_cosmeticos(_progresso(nivel=1), None)

    assert catalogo.equipped_title_code is None
    assert catalogo.equipped_emblem_code is None
    assert catalogo.updated_at is None
    assert [t.code for t in catalogo.titles if t.unlocked] == [
        TitleCode.TITLE_INITIATE.value
    ]
    assert [e.code for e in catalogo.emblems if e.unlocked] == [
        EmblemCode.EMBLEM_LANTERN_SEED.value
    ]
    assert all(not item.equipped for item in (*catalogo.titles, *catalogo.emblems))
    assert all(t.kind is CosmeticKind.TITLE for t in catalogo.titles)
    assert all(e.kind is CosmeticKind.EMBLEM for e in catalogo.emblems)


@pytest.mark.parametrize(
    ("conquista", "titulo_esperado", "emblema_esperado"),
    [
        (
            Codigo.FIRST_STEPS,
            TitleCode.TITLE_KEEPER,
            EmblemCode.EMBLEM_FIRST_FLAME,
        ),
        (
            Codigo.STREAK_7,
            TitleCode.TITLE_WEEK_GUARD,
            EmblemCode.EMBLEM_SEVEN_MOONS,
        ),
        (
            Codigo.VETERAN_10,
            TitleCode.TITLE_VETERAN,
            EmblemCode.EMBLEM_STEEL_QUILL,
        ),
        (
            Codigo.KAIRYA_PARTNERSHIP,
            TitleCode.TITLE_PARTNER,
            EmblemCode.EMBLEM_KAIRYA_CREST,
        ),
    ],
)
def test_conquista_desbloqueia_par_titulo_e_emblema_correspondente(
    conquista: Codigo,
    titulo_esperado: TitleCode,
    emblema_esperado: EmblemCode,
) -> None:
    catalogo = avaliar_catalogo_cosmeticos(
        _progresso(nivel=1, desbloqueadas={conquista, CodigoDerivado.FIRST_PASS}),
        None,
    )
    titulos_desbloqueados = {t.code for t in catalogo.titles if t.unlocked}
    emblemas_desbloqueados = {e.code for e in catalogo.emblems if e.unlocked}

    assert titulos_desbloqueados == {
        TitleCode.TITLE_INITIATE.value,
        titulo_esperado.value,
    }
    assert emblemas_desbloqueados == {
        EmblemCode.EMBLEM_LANTERN_SEED.value,
        emblema_esperado.value,
    }


def test_limiares_de_nivel_10_e_20() -> None:
    nivel_9 = avaliar_catalogo_cosmeticos(_progresso(nivel=9), None)
    assert not any(
        t.code == TitleCode.TITLE_SCHOLAR.value and t.unlocked for t in nivel_9.titles
    )

    nivel_10 = avaliar_catalogo_cosmeticos(_progresso(nivel=10), None)
    assert any(
        t.code == TitleCode.TITLE_SCHOLAR.value and t.unlocked for t in nivel_10.titles
    )
    assert not any(
        e.code == EmblemCode.EMBLEM_STAR_SEAL.value and e.unlocked
        for e in nivel_10.emblems
    )

    nivel_19 = avaliar_catalogo_cosmeticos(_progresso(nivel=19), None)
    assert not any(
        e.code == EmblemCode.EMBLEM_STAR_SEAL.value and e.unlocked
        for e in nivel_19.emblems
    )

    nivel_20 = avaliar_catalogo_cosmeticos(_progresso(nivel=20), None)
    assert any(
        e.code == EmblemCode.EMBLEM_STAR_SEAL.value and e.unlocked
        for e in nivel_20.emblems
    )


def test_loadout_equipado_reflete_itens_desbloqueados_e_ignora_bloqueado() -> None:
    loadout_valido = _LoadoutStub(
        equipped_title_code=TitleCode.TITLE_SCHOLAR.value,
        equipped_emblem_code=EmblemCode.EMBLEM_LANTERN_SEED.value,
        updated_at=AGORA,
    )
    catalogo = avaliar_catalogo_cosmeticos(_progresso(nivel=10), loadout_valido)
    assert catalogo.equipped_title_code is TitleCode.TITLE_SCHOLAR
    assert catalogo.equipped_emblem_code is EmblemCode.EMBLEM_LANTERN_SEED
    assert catalogo.updated_at == AGORA
    assert [t.code for t in catalogo.titles if t.equipped] == [
        TitleCode.TITLE_SCHOLAR.value
    ]
    assert [e.code for e in catalogo.emblems if e.equipped] == [
        EmblemCode.EMBLEM_LANTERN_SEED.value
    ]

    # Se um loadout apontar para um item que nao esta desbloqueado, nao sai equipado.
    loadout_bloqueado = _LoadoutStub(
        equipped_title_code=TitleCode.TITLE_SCHOLAR.value,
        equipped_emblem_code=EmblemCode.EMBLEM_STAR_SEAL.value,
        updated_at=AGORA,
    )
    catalogo_travado = avaliar_catalogo_cosmeticos(
        _progresso(nivel=1), loadout_bloqueado
    )
    assert catalogo_travado.equipped_title_code is None
    assert catalogo_travado.equipped_emblem_code is None
    assert all(
        not item.equipped
        for item in (*catalogo_travado.titles, *catalogo_travado.emblems)
    )


def test_schemas_validacao_e_serializacao() -> None:
    with pytest.raises(ValidationError):
        CosmeticsUpdate.model_validate({})

    with pytest.raises(ValidationError):
        CosmeticsUpdate.model_validate({"extra": "nope"})

    with pytest.raises(ValidationError):
        CosmeticsUpdate.model_validate({"equipped_title_code": "inexistente"})

    desequipar = CosmeticsUpdate.model_validate({"equipped_title_code": None})
    assert desequipar.model_fields_set == {"equipped_title_code"}
    assert desequipar.equipped_title_code is None

    catalogo = CosmeticsCatalog(
        equipped_title_code=TitleCode.TITLE_INITIATE,
        equipped_emblem_code=None,
        titles=avaliar_catalogo_cosmeticos(_progresso(nivel=1), None).titles,
        emblems=avaliar_catalogo_cosmeticos(_progresso(nivel=1), None).emblems,
        updated_at=AGORA,
    )
    lido = CosmeticsRead.do_catalogo(catalogo)
    assert lido.equipped_title_code == "title_initiate"
    assert lido.equipped_emblem_code is None
    assert lido.updated_at == AGORA
    assert len(lido.titles) == 6
    assert len(lido.emblems) == 6
