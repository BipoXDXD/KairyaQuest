"""Contratos HTTP de materias, pre-requisitos e vinculos."""

from typing import Annotated, Literal, Self

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    model_validator,
)

from kairyaquest.core.validation import TextoPersistivel
from kairyaquest.modules.subjects.domain import MasteryState, instante_em_utc

TAMANHO_MAXIMO_TITULO = 120
TAMANHO_MAXIMO_DESCRICAO = 500
MAX_PREREQUISITES_PER_SUBJECT = 100
MAIOR_INTEIRO_DA_COLUNA = 2**31 - 1


def _limpar_titulo(texto: str) -> str:
    limpo = texto.strip()
    if not limpo:
        raise ValueError("titulo da materia nao pode ser vazio")
    if len(limpo) > TAMANHO_MAXIMO_TITULO:
        raise ValueError("titulo da materia excede o limite de 120 caracteres")
    return limpo


def _limpar_descricao(texto: str) -> str:
    limpo = texto.strip()
    if len(limpo) > TAMANHO_MAXIMO_DESCRICAO:
        raise ValueError("descricao da materia excede o limite de 500 caracteres")
    return limpo


ResourceId = Annotated[int, Field(strict=True, ge=1, le=MAIOR_INTEIRO_DA_COLUNA)]
InstantUTC = Annotated[AwareDatetime, AfterValidator(instante_em_utc)]
SubjectTitle = Annotated[TextoPersistivel, AfterValidator(_limpar_titulo)]
SubjectDescription = Annotated[TextoPersistivel, AfterValidator(_limpar_descricao)]


class SubjectSchema(BaseModel):
    """Base estrita para contratos de entrada e saida de materias."""

    model_config = ConfigDict(extra="forbid", from_attributes=True)


class SubjectCreate(SubjectSchema):
    """Corpo do `POST /api/subjects`."""

    title: SubjectTitle
    description: SubjectDescription = ""
    mastery_state: MasteryState = MasteryState.NOT_STARTED


class SubjectPatch(SubjectSchema):
    """Corpo do `PATCH /api/subjects/{subject_id}`."""

    title: SubjectTitle | None = None
    description: SubjectDescription | None = None
    mastery_state: MasteryState | None = None

    @model_validator(mode="after")
    def _validar_campos(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("ao menos um campo deve ser informado")
        if "title" in self.model_fields_set and self.title is None:
            raise ValueError("title nao pode ser nulo")
        if "description" in self.model_fields_set and self.description is None:
            raise ValueError("description nao pode ser nulo")
        if "mastery_state" in self.model_fields_set and self.mastery_state is None:
            raise ValueError("mastery_state nao pode ser nulo")
        return self


class PrerequisitesUpdate(SubjectSchema):
    """Corpo do `PUT /api/subjects/{subject_id}/prerequisites`."""

    prerequisite_ids: list[ResourceId] = Field(max_length=MAX_PREREQUISITES_PER_SUBJECT)


class SubjectLinkCreate(SubjectSchema):
    """Corpo do `POST /api/subjects/{subject_id}/links`."""

    mission_id: ResourceId | None = None
    deck_id: ResourceId | None = None

    @model_validator(mode="after")
    def _exatamente_um_alvo(self) -> Self:
        if (self.mission_id is None) == (self.deck_id is None):
            raise ValueError("informe exatamente mission_id ou deck_id")
        return self


class BlockedByRead(SubjectSchema):
    """Pre-requisito ativo pendente que bloqueia o dominio da materia."""

    id: ResourceId
    title: str


class SubjectLinkRead(SubjectSchema):
    """Vinculo ativo de uma materia com missao ou baralho."""

    id: ResourceId
    mission_id: ResourceId | None
    deck_id: ResourceId | None
    title: str


class SubjectRead(SubjectSchema):
    """Leitura completa de uma materia no DAG com bloqueios, nivel e vinculos."""

    id: ResourceId
    title: str
    description: str
    mastery_state: MasteryState
    prerequisites: list[ResourceId]
    blocked_by: list[BlockedByRead]
    is_unlocked: bool
    depth: int
    linked_missions_count: int
    linked_decks_count: int
    links: list[SubjectLinkRead]
    created_at: InstantUTC
    updated_at: InstantUTC


class SubjectArchiveRead(SubjectSchema):
    """Confirmacao de arquivamento logico de materia."""

    id: ResourceId
    archived_at: InstantUTC


class SubjectLinkDeleteRead(SubjectSchema):
    """Confirmacao de remocao de vinculo."""

    id: ResourceId
    subject_id: ResourceId
    deleted: Literal[True] = True
