"""Ferramentas de proposta compartilhadas pelos adaptadores, sem SDK."""

from typing import Any

from pydantic import BaseModel

from kairyaquest.modules.missions.cycle_schemas import PlanCreate
from kairyaquest.modules.missions.schemas import (
    TAMANHO_MAXIMO_DO_TEXTO_DA_MISSAO,
    MissionCreate,
)
from kairyaquest.modules.tutoring.schemas import (
    RequestEvaluationProposal,
    RescheduleProposal,
    SplitMissionProposal,
    SubmitActivityProposal,
)

# O `maxLength` do esquema nao obriga o modelo, e um texto maior perde a proposta.
LIMITE_DOS_TEXTOS = (
    "Cada instructions e cada completion_criterion tem no máximo "
    f"{TAMANHO_MAXIMO_DO_TEXTO_DA_MISSAO} caracteres."
)

DESCRICAO_DA_FERRAMENTA = (
    "Propõe uma missão de estudo. NÃO cria nada: a pessoa vê a proposta num "
    "cartão e decide se confirma ou recusa. Use no máximo uma vez por "
    "resposta. O prazo (deadline) é um instante ISO 8601 com fuso horário, "
    f"no futuro. {LIMITE_DOS_TEXTOS}"
)

DESCRICAO_DO_REAGENDAMENTO = (
    "Propõe mudar o prazo de UMA missão avulsa ainda não concluída da lista do "
    "contexto (pelo número #id dela). NÃO muda "
    "nada: a pessoa vê a proposta num cartão e decide se confirma ou recusa. "
    "Use só depois de conversar o motivo, e no máximo uma proposta por resposta. "
    "O novo prazo (new_deadline) é um instante ISO 8601 com fuso horário, no futuro."
)

DESCRICAO_DO_PLANO = (
    "Propõe criar o plano semanal (week_start na segunda-feira, 7 diárias em days "
    "e 1 prova em bonus) ou replanejar parcialmente o plano existente da semana "
    "atual ou da próxima. NÃO cria nem altera nada: a pessoa vê o cartão "
    "consolidado e decide confirmar ou recusar. Em semana existente, apenas dias "
    "futuros ainda pendentes (editable: true) e bônus pendente são atualizados; "
    f"itens preservados permanecem intactos. {LIMITE_DOS_TEXTOS}"
)

DESCRICAO_DA_DIVISAO = (
    "Propõe dividir UMA missão avulsa ainda não concluída de pending_missions "
    "(pelo id dela) em 2 a 5 partes menores (parts). NÃO altera nada: a pessoa vê "
    "o cartão e decide confirmar ou recusar. A Parte 1 atualiza a missão original "
    f"e as Partes 2..N viram novas missões avulsas. {LIMITE_DOS_TEXTOS}"
)

DESCRICAO_DO_ENVIO = (
    "Propõe registrar uma evidência de atividade (evidence_text) para UMA missão "
    "pelo id dela. NÃO envia nada: a pessoa vê o cartão e decide confirmar ou "
    "recusar. Se a missão estiver aberta, conclui com a evidência."
)

DESCRICAO_DA_AVALIACAO = (
    "Propõe solicitar a avaliação da Kairya e eventual bônus de XP para UMA missão "
    "(pelo id dela) que já possua evidência registrada. NÃO avalia nada: a pessoa "
    "vê o cartão e decide confirmar ou recusar."
)


def _limpar_esquema(modelo: type[BaseModel]) -> dict[str, Any]:
    """Remove `description` e `title` gerados de docstrings de manutencao."""
    esquema = modelo.model_json_schema()
    esquema.pop("description", None)
    esquema.pop("title", None)
    for definicao in esquema.get("$defs", {}).values():
        definicao.pop("description", None)
        definicao.pop("title", None)
    return esquema


def esquema_da_proposta() -> dict[str, Any]:
    """O `input_schema` da ferramenta, gerado do MESMO `MissionCreate` do
    `POST /api/missions`, para os dois contratos nao divergirem."""
    return _limpar_esquema(MissionCreate)


def esquema_do_reagendamento() -> dict[str, Any]:
    """O `input_schema` de `reschedule_mission`, gerado do `RescheduleProposal`."""
    return _limpar_esquema(RescheduleProposal)


def esquema_do_plano() -> dict[str, Any]:
    """O `input_schema` de `propose_plan`, gerado do `PlanCreate` do POST /api/plans."""
    return _limpar_esquema(PlanCreate)


def esquema_da_divisao() -> dict[str, Any]:
    """O `input_schema` de `split_mission`, gerado do `SplitMissionProposal`."""
    return _limpar_esquema(SplitMissionProposal)


def esquema_do_envio() -> dict[str, Any]:
    """O `input_schema` de `submit_activity`, gerado do `SubmitActivityProposal`."""
    return _limpar_esquema(SubmitActivityProposal)


def esquema_da_avaliacao() -> dict[str, Any]:
    """O `input_schema` de `request_reward_evaluation`."""
    return _limpar_esquema(RequestEvaluationProposal)
