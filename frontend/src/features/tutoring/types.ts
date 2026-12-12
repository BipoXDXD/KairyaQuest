/**
 * O contrato da tutoria como a API o publica (`tutoring/schemas.py`).
 *
 * Chaves em `snake_case` e em ingles porque sao payload -- contrato que
 * atravessa a rede --, como em `features/missions/types.ts`. Os VALORES de
 * `status` e `state` estao em portugues porque o backend os grava assim; sao
 * dado, e nunca vao crus para a tela.
 *
 * Esta feature nao importa nada de `features/missions/` (`docs/ARCHITECTURE.md`
 * §5, regra 1): a missao criada (ou reagendada) pela confirmacao e descrita
 * aqui so pelo que o cartao mostra.
 */

import type { EvaluationSummary, Mission, RescheduleReason } from '../../shared/types/mission'
import type { Reward } from '../../shared/types/reward'
import type { ActionKeys } from './useActionKeys'

export type MessageRole = 'user' | 'tutor'

export type MessageStatus = 'gerando' | 'completa' | 'interrompida' | 'falhou'

export type ActionState = 'proposta' | 'executada' | 'recusada' | 'falhou'

/**
 * A entrada da ferramenta `create_mission`, JA validada pelo `MissionCreate`
 * antes de virar linha (spec do 1b, `tutor_actions.payload`). O `deadline` e
 * ISO 8601 com fuso.
 */
export interface MissionProposal {
  instructions: string
  completion_criterion: string
  difficulty: number
  estimated_minutes: number
  deadline: string
}

/**
 * A proposta de `reschedule_mission` (spec do F, "A ferramenta
 * `reschedule_mission` e a acao"). `mission_id`, `new_deadline` e `reason` sao
 * a entrada do modelo; `instructions` e `previous_deadline` sao o RETRATO que o
 * backend escreveu ao gravar a proposta (F16) -- o que a pessoa viu quando
 * decidiu. O cartao nao busca a missao: isso seria importar `missions`.
 */
export interface RescheduleProposal {
  mission_id: number
  new_deadline: string
  reason: RescheduleReason
  instructions: string
  previous_deadline: string
}

export interface PlanProposalDay {
  instructions: string
  completion_criterion: string
  difficulty: number
  estimated_minutes: number
}

export interface PlanProposalBonus {
  instructions: string
  completion_criterion: string
  estimated_minutes: number
}

/**
 * A proposta de `propose_plan`: contrato unico de `PlanCreate` acrescido do
 * retrato gravado pelo backend em `TutorAction.payload`.
 */
export interface PlanProposalPayload {
  week_start: string
  days: PlanProposalDay[]
  bonus: PlanProposalBonus
  mode: 'create' | 'replan'
  preserved_days: string[]
  special_preserved: boolean
}

export interface SplitMissionPartProposal {
  instructions: string
  completion_criterion?: string
  estimated_minutes: number
  difficulty: number
  deadline: string
}

/**
 * A proposta de `split_mission`: divide uma missao avulsa em 2 a 5 partes.
 * `mission_instructions` e o retrato opcional gravado pelo backend.
 */
export interface SplitMissionProposal {
  mission_id: number
  mission_instructions?: string
  parts: SplitMissionPartProposal[]
}

/**
 * A proposta de `submit_activity`: registra a evidencia sugerida na missao alvo.
 */
export interface SubmitActivityProposal {
  mission_id: number
  mission_instructions?: string
  evidence_text: string
}

/**
 * A proposta de `request_reward_evaluation`: solicita avaliacao da Kairya sobre
 * a evidencia ja registrada na missao alvo.
 */
export interface RequestEvaluationProposal {
  mission_id: number
  mission_instructions?: string
}

/** O que toda acao tem, qualquer que seja o `kind`. */
interface ActionBase {
  id: number
  state: ActionState
  /** A missao afetada, so depois de `executada`. */
  mission_id: number | null
  /** O plano afetado (`propose_plan`), so depois de `executada`. */
  plan_id?: number | null
  error_code: string | null
}

export interface CreateMissionAction extends ActionBase {
  kind: 'create_mission'
  payload: MissionProposal
}

export interface RescheduleMissionAction extends ActionBase {
  kind: 'reschedule_mission'
  payload: RescheduleProposal
}

export interface ProposePlanAction extends ActionBase {
  kind: 'propose_plan'
  payload: PlanProposalPayload
}

export interface SplitMissionAction extends ActionBase {
  kind: 'split_mission'
  payload: SplitMissionProposal
}

export interface SubmitActivityAction extends ActionBase {
  kind: 'submit_activity'
  payload: SubmitActivityProposal
}

export interface RequestEvaluationAction extends ActionBase {
  kind: 'request_reward_evaluation'
  payload: RequestEvaluationProposal
}

/**
 * Uma acao proposta pela Kairya, discriminada pelo `kind`: o `payload` so tem
 * tipo depois de se saber o `kind`. Um `kind` novo reprova o `tsc` em quem
 * escolhe o cartao (`ProposalCard`).
 */
export type ActionRead =
  | CreateMissionAction
  | RescheduleMissionAction
  | ProposePlanAction
  | SplitMissionAction
  | SubmitActivityAction
  | RequestEvaluationAction

export type ActionKind = ActionRead['kind']

/**
 * O que todo cartao de proposta recebe do painel, qualquer que seja o `kind`.
 * Mora aqui, e nao no `ProposalCard`, para o cartao de cada `kind` nao
 * importar de volta o arquivo que o escolhe.
 */
export interface ProposalCardProps<A extends ActionRead = ActionRead> {
  action: A
  keys: ActionKeys
  onChanged: (action: ActionRead) => void
  /** "O quadro mudou" (F22): chamado depois de toda confirmacao bem-sucedida. */
  onMissionCreated: () => void
  onRefresh: () => void
  boardHref?: string
  onGoToBoard?: () => void
  campaignsHref?: string
  onGoToCampaigns?: () => void
}

export interface MessageRead {
  id: number
  role: MessageRole
  content: string
  status: MessageStatus
  client_message_id: string | null
  reply_to_id: number | null
  error_code: string | null
  /**
   * O modelo substituto que serviu a resposta depois de uma recusa (fallback
   * do servidor, pendencia 174); `null` quando foi o modelo pedido.
   */
  fallback_model: string | null
  created_at: string
  actions: ActionRead[]
}

/** O recorte da missao criada que o cartao usa. */
export interface CreatedMission {
  id: number
  instructions: string
}

export interface ConfirmRead {
  action: ActionRead
  mission?: Mission | CreatedMission | null
  created_missions?: Mission[]
  plan?: { week_start: string } | null
  evaluation?: EvaluationSummary | null
  reward?: Reward | null
}

export interface RejectRead {
  action: ActionRead
}

export interface StatusRead {
  available: boolean
}

/**
 * Os `code` que o `POST /api/tutoring/messages` devolve ANTES do stream, em
 * JSON comum (spec, "Erros antes do stream"). Espelham membros do
 * `CodigoDeErro` de `src/kairyaquest/main.py`, a mao -- nada amarra os dois
 * (pendencia 32 do HANDOFF). O 422 do Pydantic nao tem `code`.
 */
export type PreStreamErrorCode =
  | 'provedor_nao_configurado'
  | 'mensagem_em_andamento'
  | 'operacao_reutilizada'
  | 'limite_diario_da_tutoria'
  | 'ai_limit_exceeded'
  | 'ai_request_too_large'
  | 'ai_unavailable'

/**
 * Os `code` do evento `error` DENTRO do stream. Espelham o `CodigoDoStream` de
 * `src/kairyaquest/modules/tutoring/domain.py`, a mao (pendencia 32). Nao estao
 * no `CodigoDeErro` porque nao passam por handler HTTP.
 */
export type StreamErrorCode =
  | 'provedor_indisponivel'
  | 'tempo_esgotado'
  | 'proposta_invalida'
  | 'resposta_recusada'
  | 'banco_ocupado'

/**
 * Os `code` de confirmar e recusar uma proposta (spec, "Confirmar e recusar").
 * Espelham o `CodigoDeErro`, a mao (pendencia 32).
 */
export type ActionErrorCode =
  | 'operacao_reutilizada'
  | 'transicao_ilegal'
  | 'prazo_expirado'
  | 'acao_nao_encontrada'
  | 'reagendamento_invalido'
  | 'estimativa_fora_do_limite'
  | 'prazo_fora_do_limite'
  | 'proposta_invalida'
  | 'semana_encerrada'
  | 'semana_distante'
  | 'plano_nao_replanejavel'
  | 'missao_nao_encontrada'
  | 'missao_expirada'
  | 'divisao_invalida'
  | 'envio_invalido'
  | 'avaliacao_ja_concluida'
  | 'sem_evidencia'
  | 'avaliacao_em_andamento'
  | 'provedor_nao_configurado'
  | 'provedor_indisponivel'
  | 'tempo_esgotado'
  | 'avaliacao_invalida'
  | 'ai_unavailable'
  | 'ai_limit_exceeded'
  | 'ai_request_too_large'
