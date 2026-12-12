"""Contratos de entrada e saida da tutoria. Chaves em ingles: sao contrato."""

from datetime import datetime
from typing import Annotated, Any

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictInt,
    StringConstraints,
)

from kairyaquest.core.validation import TextoPersistivel, rejeitar_nul
from kairyaquest.modules.missions.cycle_schemas import PlanRead
from kairyaquest.modules.missions.domain import MotivoDoReagendamento
from kairyaquest.modules.missions.schemas import (
    DIFICULDADE_MAXIMA,
    DIFICULDADE_MINIMA,
    MAIOR_INTEIRO_DA_COLUNA,
    MINUTOS_MINIMOS,
    TAMANHO_MAXIMO_DO_IDENTIFICADOR,
    TAMANHO_MAXIMO_DO_TEXTO_DA_MISSAO,
    EvaluationSummaryRead,
    MissionRead,
    PrazoComFuso,
    TextoDaEvidencia,
)
from kairyaquest.modules.progression.schemas import RewardRead
from kairyaquest.modules.tutoring.domain import (
    EstadoDaAcao,
    Papel,
    StatusDaMensagem,
    TipoDeAcao,
)

# Teto de custo: cada caractere vai ao modelo, e volta nos turnos seguintes
# como historico. O numero foi decidido pelo dono (pendencia 41); o frontend o
# espelha em `MAX_QUESTION_LENGTH`, e tests/unit/test_limite_da_pergunta.py
# reprova se os dois divergirem.
TAMANHO_MAXIMO_DA_PERGUNTA = 4000

# Os campos do retrato de um reagendamento (F16): quem os escreve e o backend,
# a partir da missao, nunca o modelo.
CAMPOS_DO_RETRATO = ("instructions", "previous_deadline")

# Os campos do retrato de uma proposta de plano semanal: gravados pelo backend
# no `payload` de `propose_plan` para o cartao distinguir criacao x replanejamento
# e mostrar quais dias/especial serao preservados.
CAMPOS_DO_RETRATO_DO_PLANO = ("mode", "preserved_days", "special_preserved")

# O retrato de instrucoes da missao gravado pelo backend nas ferramentas da Fase 5.
CAMPOS_DO_RETRATO_DA_MISSAO = ("mission_instructions",)
CAMPOS_INTERNOS_DA_DIVISAO = ("mission_instructions", "created_mission_ids")

MINIMO_PARTES_DA_DIVISAO = 2
MAXIMO_PARTES_DA_DIVISAO = 5


def _prazo_em_texto(valor: object) -> object:
    """Aceita so texto ISO 8601 (ou o `datetime` que o proprio backend monta).

    No modo lax o Pydantic le como tempo Unix tanto o NUMERO `1790000000`
    quanto o TEXTO `"1790000000"` ou `"20261005"`: um instante UTC que o
    modelo nao quis dizer. Por isso o texto e convertido AQUI, por
    `datetime.fromisoformat`, e o Pydantic recebe um `datetime` pronto -- a
    leitura lax de texto nunca roda. Sem fuso, quem recusa depois e o
    `AwareDatetime`."""
    if isinstance(valor, datetime):
        return valor
    if not isinstance(valor, str):
        raise ValueError("o prazo precisa ser um texto ISO 8601 com fuso")
    try:
        return datetime.fromisoformat(valor)
    except ValueError as exc:
        raise ValueError("o prazo precisa ser um texto ISO 8601 com fuso") from exc


class RescheduleProposal(BaseModel):
    """A entrada de `reschedule_mission`, como o modelo a manda.

    O retrato (`CAMPOS_DO_RETRATO`) e escrito pelo backend, nunca pelo modelo
    (F16) -- por isso `extra='forbid'`: um campo a mais e proposta invalida.

    Sem coercao: `mission_id: true` viraria a missao #1
    e `"12"` ou `12.0` viraria 12 -- o cartao mostraria uma missao que o
    modelo nao escolheu. `StrictInt` recusa os tres; o prazo so em texto.
    """

    model_config = ConfigDict(extra="forbid")

    mission_id: StrictInt = Field(ge=1, le=MAIOR_INTEIRO_DA_COLUNA)
    new_deadline: Annotated[PrazoComFuso, BeforeValidator(_prazo_em_texto)]
    reason: MotivoDoReagendamento


class RetratoDoReagendamento(BaseModel):
    """O retrato que o backend grava ao lado da entrada do modelo (F16): o que
    a missao era quando a Kairya propos. E o que o cartao mostra ("de ... para
    ..."), sem a feature `tutoring` do frontend importar `missions`. Os campos
    sao exatamente `CAMPOS_DO_RETRATO` (um teste confere)."""

    instructions: str
    previous_deadline: datetime


class SplitMissionPart(BaseModel):
    """Uma das partes propostas por `split_mission` (compativel com `MissionCreate`)."""

    model_config = ConfigDict(extra="forbid")

    instructions: TextoPersistivel = Field(
        min_length=1, max_length=TAMANHO_MAXIMO_DO_TEXTO_DA_MISSAO
    )
    completion_criterion: TextoPersistivel = Field(
        min_length=1, max_length=TAMANHO_MAXIMO_DO_TEXTO_DA_MISSAO
    )
    difficulty: StrictInt = Field(ge=DIFICULDADE_MINIMA, le=DIFICULDADE_MAXIMA)
    estimated_minutes: StrictInt = Field(ge=MINUTOS_MINIMOS, le=MAIOR_INTEIRO_DA_COLUNA)
    deadline: Annotated[PrazoComFuso, BeforeValidator(_prazo_em_texto)]


class SplitMissionProposal(BaseModel):
    """A entrada de `split_mission`: divide uma avulsa aberta em 2..5 partes."""

    model_config = ConfigDict(extra="forbid")

    mission_id: StrictInt = Field(ge=1, le=MAIOR_INTEIRO_DA_COLUNA)
    parts: list[SplitMissionPart] = Field(
        min_length=MINIMO_PARTES_DA_DIVISAO, max_length=MAXIMO_PARTES_DA_DIVISAO
    )


class SubmitActivityProposal(BaseModel):
    """A entrada de `submit_activity`: registra evidencia de conclusao."""

    model_config = ConfigDict(extra="forbid")

    mission_id: StrictInt = Field(ge=1, le=MAIOR_INTEIRO_DA_COLUNA)
    evidence_text: TextoDaEvidencia


class RequestEvaluationProposal(BaseModel):
    """A entrada de `request_reward_evaluation`: solicita avaliacao da Kairya."""

    model_config = ConfigDict(extra="forbid")

    mission_id: StrictInt = Field(ge=1, le=MAIOR_INTEIRO_DA_COLUNA)


class MessageCreate(BaseModel):
    # StringConstraints antes da guarda mantem os erros string_too_short/long.
    client_message_id: Annotated[
        str,
        StringConstraints(min_length=1, max_length=TAMANHO_MAXIMO_DO_IDENTIFICADOR),
        AfterValidator(rejeitar_nul),
    ]
    # `strip_whitespace`: uma pergunta so de espacos e uma pergunta vazia.
    # A guarda vem APOS StringConstraints para preservar trim antes dos
    # limites. Aninhar TextoPersistivel aqui muda essa ordem no Pydantic.
    content: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=TAMANHO_MAXIMO_DA_PERGUNTA
        ),
        AfterValidator(rejeitar_nul),
    ]


class ActionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    kind: TipoDeAcao
    state: EstadoDaAcao
    payload: dict[str, Any]
    mission_id: int | None
    plan_id: int | None
    error_code: str | None


class MessageRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    role: Papel
    content: str
    status: StatusDaMensagem
    client_message_id: str | None
    reply_to_id: int | None
    error_code: str | None
    # O modelo substituto que serviu a resposta depois de uma recusa (fallback
    # do servidor, pendencia 174); nulo quando foi o modelo pedido. Chave
    # aditiva: um cliente antigo a ignora.
    fallback_model: str | None
    created_at: datetime
    actions: list[ActionRead]


class ActionConfirm(BaseModel):
    operation_id: TextoPersistivel = Field(
        min_length=1, max_length=TAMANHO_MAXIMO_DO_IDENTIFICADOR
    )


class ConfirmRead(BaseModel):
    action: ActionRead
    mission: MissionRead | None = None
    created_missions: list[MissionRead] = Field(default_factory=list)
    plan: PlanRead | None = None
    evaluation: EvaluationSummaryRead | None = None
    reward: RewardRead | None = None


class RejectRead(BaseModel):
    action: ActionRead


class StatusRead(BaseModel):
    available: bool


class DeltaRead(BaseModel):
    text: str


class ErrorRead(BaseModel):
    code: str
