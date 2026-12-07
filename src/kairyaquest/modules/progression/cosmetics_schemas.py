"""Contratos HTTP dos cosmeticos do dojo (`/api/progress/cosmetics`)."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, model_validator

from kairyaquest.modules.progression.cosmetics_domain import (
    CosmeticItem,
    CosmeticKind,
    CosmeticsCatalog,
    EmblemCode,
    TitleCode,
)


class CosmeticItemRead(BaseModel):
    """Item do catalogo de cosmeticos com estado de desbloqueio e uso."""

    code: str
    kind: CosmeticKind
    requirement_key: str
    unlocked: bool
    equipped: bool

    @classmethod
    def do_item(cls, item: CosmeticItem) -> CosmeticItemRead:
        return cls(
            code=item.code,
            kind=item.kind,
            requirement_key=item.requirement_key,
            unlocked=item.unlocked,
            equipped=item.equipped,
        )


class CosmeticsRead(BaseModel):
    """Snapshot completo do loadout equipado e do catalogo do estudante."""

    equipped_title_code: str | None
    equipped_emblem_code: str | None
    titles: list[CosmeticItemRead]
    emblems: list[CosmeticItemRead]
    updated_at: datetime | None

    @classmethod
    def do_catalogo(cls, catalogo: CosmeticsCatalog) -> CosmeticsRead:
        return cls(
            equipped_title_code=(
                catalogo.equipped_title_code.value
                if catalogo.equipped_title_code is not None
                else None
            ),
            equipped_emblem_code=(
                catalogo.equipped_emblem_code.value
                if catalogo.equipped_emblem_code is not None
                else None
            ),
            titles=[CosmeticItemRead.do_item(item) for item in catalogo.titles],
            emblems=[CosmeticItemRead.do_item(item) for item in catalogo.emblems],
            updated_at=catalogo.updated_at,
        )


class CosmeticsUpdate(BaseModel):
    """Corpo do `PATCH /api/progress/cosmetics`. Aceita atualizacao parcial."""

    model_config = ConfigDict(extra="forbid")

    equipped_title_code: TitleCode | None = None
    equipped_emblem_code: EmblemCode | None = None

    @model_validator(mode="after")
    def _ao_menos_um_campo(self) -> CosmeticsUpdate:
        if not self.model_fields_set:
            raise ValueError("ao menos um campo deve ser informado")
        return self
