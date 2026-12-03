"""Ferramentas de proposta compartilhadas pelos adaptadores, sem SDK."""

from typing import Any

from kairyaquest.modules.missions.cycle_schemas import PlanCreate
from kairyaquest.modules.missions.schemas import MissionCreate
from kairyaquest.modules.tutoring.schemas import RescheduleProposal

DESCRICAO_DA_FERRAMENTA = (
    "Propõe uma missão de estudo. NÃO cria nada: a pessoa vê a proposta num "
    "cartão e decide se confirma ou recusa. Use no máximo uma vez por "
    "resposta. O prazo (deadline) é um instante ISO 8601 com fuso horário, "
    "no futuro."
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
    "itens preservados permanecem intactos."
)


def esquema_da_proposta() -> dict[str, Any]:
    """O `input_schema` da ferramenta, gerado do MESMO `MissionCreate` do
    `POST /api/missions`, para os dois contratos nao divergirem.

    O `description` do topo e a docstring de manutencao do schema:
    fala de 422 e de defeitos medidos, e nao serve ao modelo. A descricao
    para o modelo e `DESCRICAO_DA_FERRAMENTA`.
    """
    esquema = MissionCreate.model_json_schema()
    esquema.pop("description", None)
    esquema.pop("title", None)
    return esquema


def esquema_do_reagendamento() -> dict[str, Any]:
    """O `input_schema` de `reschedule_mission`, gerado do `RescheduleProposal`
    (a tecnica de `esquema_da_proposta`)."""
    esquema = RescheduleProposal.model_json_schema()
    esquema.pop("description", None)
    esquema.pop("title", None)
    # A docstring do enum tambem vai para o `$defs`; e de manutencao.
    for definicao in esquema.get("$defs", {}).values():
        definicao.pop("description", None)
    return esquema


def esquema_do_plano() -> dict[str, Any]:
    """O `input_schema` de `propose_plan`, gerado do `PlanCreate` do POST /api/plans."""
    esquema = PlanCreate.model_json_schema()
    esquema.pop("description", None)
    esquema.pop("title", None)
    for definicao in esquema.get("$defs", {}).values():
        definicao.pop("description", None)
        definicao.pop("title", None)
    return esquema
