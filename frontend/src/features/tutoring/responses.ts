import {
  decodeResponse,
  flag,
  instant,
  integer,
  listOf,
  nullable,
  object,
  oneOf,
  text,
  type Decoder,
} from '../../shared/api/decode'
import { evaluationSummary, optional, reward } from '../../shared/ai/evaluation'
import type { CheckInRead } from './checkInApi'
import type {
  ActionKind,
  ActionRead,
  ConfirmRead,
  MessageRead,
  MissionProposal,
  PlanProposalPayload,
  RejectRead,
  RequestEvaluationProposal,
  RescheduleProposal,
  SplitMissionProposal,
  StatusRead,
  SubmitActivityProposal,
} from './types'

/**
 * A conferência das respostas da tutoria. O que reprova vira `ApiError` de
 * formato: na conversa, "resultado desconhecido", em que reenviar é seguro.
 */

const raw: Decoder<unknown> = (value) => value

const missionProposal = object<MissionProposal>({
  instructions: text,
  completion_criterion: text,
  difficulty: integer,
  estimated_minutes: integer,
  deadline: instant,
})

const PAYLOADS: Record<ActionKind, Decoder<unknown>> = {
  create_mission: missionProposal,
  reschedule_mission: object<RescheduleProposal>({
    mission_id: integer,
    new_deadline: instant,
    reason: oneOf('dificuldade', 'falta_de_tempo', 'mudanca_de_prioridade'),
    instructions: text,
    previous_deadline: instant,
  }),
  propose_plan: object<PlanProposalPayload>({
    week_start: text,
    days: listOf(
      object({
        instructions: text,
        completion_criterion: text,
        difficulty: integer,
        estimated_minutes: integer,
      }),
    ),
    bonus: object({ instructions: text, completion_criterion: text, estimated_minutes: integer }),
    mode: oneOf('create', 'replan'),
    preserved_days: listOf(text),
    special_preserved: flag,
  }),
  split_mission: object<SplitMissionProposal>({
    mission_id: integer,
    mission_instructions: optional(text),
    parts: listOf(
      object({
        instructions: text,
        completion_criterion: optional(text),
        estimated_minutes: integer,
        difficulty: integer,
        deadline: instant,
      }),
    ),
  }),
  submit_activity: object<SubmitActivityProposal>({
    mission_id: integer,
    mission_instructions: optional(text),
    evidence_text: text,
  }),
  request_reward_evaluation: object<RequestEvaluationProposal>({
    mission_id: integer,
    mission_instructions: optional(text),
  }),
}

const actionShell = object({
  id: integer,
  kind: text,
  state: oneOf('proposta', 'executada', 'recusada', 'falhou'),
  payload: raw,
  mission_id: nullable(integer),
  plan_id: optional(nullable(integer)),
  error_code: nullable(text),
})

/** Um `kind` que esta versão não conhece passa: o cartão dele diz isso. */
const action: Decoder<ActionRead> = (value) => {
  const shell = actionShell(value)
  const { kind } = shell
  return (Object.hasOwn(PAYLOADS, kind)
    ? { ...shell, payload: PAYLOADS[kind as ActionKind](shell.payload) }
    : shell) as unknown as ActionRead
}

/**
 * A ação lida do histórico. Uma proposta gravada com defeito vira o cartão
 * "não dá para mostrar": reprovar trancaria a conversa inteira por causa dela.
 */
const storedAction: Decoder<ActionRead> = (value) => {
  const shell = actionShell(value)
  try {
    return action(value)
  } catch {
    return { ...shell, kind: 'unreadable' } as unknown as ActionRead
  }
}

const message = (readAction: Decoder<ActionRead>): Decoder<MessageRead> =>
  object<MessageRead>({
    id: integer,
    role: oneOf('user', 'tutor'),
    content: text,
    status: oneOf('gerando', 'completa', 'interrompida', 'falhou'),
    client_message_id: nullable(text),
    reply_to_id: nullable(integer),
    error_code: nullable(text),
    fallback_model: nullable(text),
    created_at: instant,
    actions: listOf(readAction),
  })

const streamMessage = message(action)
const history = listOf(message(storedAction))
const delta = object<{ text: string }>({ text })

export const readStreamMessage = (value: unknown): MessageRead =>
  decodeResponse(streamMessage, value)
export const readHistory = (value: unknown): MessageRead[] => decodeResponse(history, value)
export const readDelta = (value: unknown): string => decodeResponse(delta, value).text

/**
 * Só o que a tela usa da confirmação. As missões e o plano criados ela busca
 * de novo no quadro.
 */
const confirmation = object<Pick<ConfirmRead, 'action' | 'evaluation' | 'reward'>>({
  action: storedAction,
  evaluation: optional(nullable(evaluationSummary)),
  reward: optional(nullable(reward)),
})
const rejection = object<RejectRead>({ action: storedAction })
const status = object<StatusRead>({ available: flag })

export const readConfirm = (value: unknown): ConfirmRead => decodeResponse(confirmation, value)
export const readReject = (value: unknown): RejectRead => decodeResponse(rejection, value)
export const readStatus = (value: unknown): StatusRead => decodeResponse(status, value)

const checkIn = object<CheckInRead>({
  status: oneOf(
    'active',
    'clear',
    'dismissed_today',
    'suppressed_paused',
    'suppressed_quiet_hours',
  ),
  intensity: oneOf('gentle', 'balanced', 'firm'),
  civil_date: text,
  reason_codes: listOf(
    oneOf('overdue_missions', 'pending_daily', 'upcoming_missions', 'due_flashcards'),
  ),
  pending_daily: flag,
  overdue_missions_count: integer,
  upcoming_missions_count: integer,
  due_flashcards_count: integer,
  next_mission_id: nullable(integer),
  suggested_action: nullable(
    oneOf('resume_mission', 'start_daily', 'review_flashcards', 'talk_to_kairya'),
  ),
})

export const readCheckIn = (value: unknown): CheckInRead => decodeResponse(checkIn, value)
