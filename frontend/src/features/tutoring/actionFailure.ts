import { queueFailureText } from '../../shared/ai'
import { ApiError } from '../../shared/api/client'
import { type FailureLead, leadFor } from '../../shared/api/transportFailure'
import type { MessageKey } from '../../shared/i18n/catalog'
import { aiLimitText, type FailureText, serverBusyText } from '../../shared/i18n/failureText'
import { limitReachedKey } from '../../shared/i18n/limitText'
import {
  MAX_DEADLINE_DAYS,
  MAX_ESTIMATE_MINUTES,
  MIN_ESTIMATE_MINUTES,
} from '../../shared/types/mission'
import type { ActionErrorCode, ActionRead } from './types'

/**
 * O que o cartao oferece depois de uma decisao que falhou.
 *
 * - `retry`: repetir com o MESMO `operation_id` (confirmar) ou de novo
 *   (recusar, idempotente). Rede, 5xx, erro sem `code`.
 * - `retry-with-new-operation`: repetir com um `operation_id` NOVO. So o
 *   `operacao_reutilizada`, como no Concluir do Incremento A.
 * - `refresh`: a proposta ja foi decidida ou nao existe mais; recarregar a
 *   conversa mostra o estado de verdade.
 * - `expired`: o prazo passou, o backend GRAVOU a acao como `falhou` antes do
 *   422, e o cartao passa a esse estado.
 * - `invalidated`: a proposta nao vale mais. Ou a missao mudou desde a
 *   proposta de reagendamento (sumiu, foi concluida, o prazo ja e o proposto;
 *   `reagendamento_invalido`, 409, F17), ou a entrada gravada nao passa mais
 *   no esquema atual (`proposta_invalida`, 422, pendencia 47). O backend
 *   GRAVOU a acao como `falhou` antes de responder, e o cartao passa a esse
 *   estado, como no `expired`.
 * - `out-of-bounds`: a proposta saiu dos limites da avulsa (estimativa fora de
 *   `MIN_ESTIMATE_MINUTES` a `MAX_ESTIMATE_MINUTES`, prazo alem de `MAX_DEADLINE_DAYS`;
 *   pendencia 26); o backend GRAVOU a acao como `falhou` com esse code antes do 422,
 *   como no `expired`.
 */
export type DecisionAction =
  'retry' | 'retry-with-new-operation' | 'refresh' | 'expired' | 'invalidated' | 'out-of-bounds'

/** O texto (chaves do catalogo) e a acao que decide o cartao. */
export type ActionFailure = FailureText & {
  action: DecisionAction
  /** A pessoa saiu da fila por escolha: não é erro. */
  left?: true
}

/** O limite de uso fica fora do mapa: o texto depende do `Retry-After` (`aiLimitText`). */
type MappedActionErrorCode = Exclude<ActionErrorCode, 'ai_limit_exceeded'>

/** Exportado so para o teste conferir as chaves no catalogo. */
export const ACTION_FAILURE_BY_CODE: Readonly<Record<MappedActionErrorCode, ActionFailure>> = {
  operacao_reutilizada: {
    message: 'tutoring.actionFailure.reusedOperation.message',
    recovery: 'tutoring.actionFailure.reusedOperation.recovery',
    action: 'retry-with-new-operation',
  },
  transicao_ilegal: {
    message: 'tutoring.actionFailure.alreadyDecided.message',
    recovery: 'tutoring.actionFailure.refreshConversation',
    action: 'refresh',
  },
  acao_nao_encontrada: {
    message: 'tutoring.actionFailure.notFound.message',
    recovery: 'tutoring.actionFailure.refreshConversation',
    action: 'refresh',
  },
  prazo_expirado: {
    message: 'tutoring.actionFailure.expired.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    action: 'expired',
  },
  reagendamento_invalido: {
    message: 'tutoring.actionFailure.rescheduleInvalid.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    action: 'invalidated',
  },
  estimativa_fora_do_limite: {
    message: 'tutoring.actionFailure.estimateOutOfBounds.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    vars: { min: MIN_ESTIMATE_MINUTES, max: MAX_ESTIMATE_MINUTES },
    action: 'out-of-bounds',
  },
  prazo_fora_do_limite: {
    message: 'tutoring.actionFailure.deadlineOutOfBounds.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    vars: { days: MAX_DEADLINE_DAYS },
    action: 'out-of-bounds',
  },
  // Sem texto proprio: a causa (um esquema que endureceu depois da proposta)
  // nao e acionavel para a pessoa; o generico diz o que importa.
  proposta_invalida: {
    message: 'tutoring.actionFailure.failed.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    action: 'invalidated',
  },
  semana_encerrada: {
    message: 'tutoring.actionFailure.weekEnded.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    action: 'invalidated',
  },
  semana_distante: {
    message: 'tutoring.actionFailure.weekTooFar.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    action: 'invalidated',
  },
  plano_nao_replanejavel: {
    message: 'tutoring.actionFailure.planNotReplannable.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    action: 'invalidated',
  },
  missao_nao_encontrada: {
    message: 'tutoring.actionFailure.targetMissionMissing.message',
    recovery: 'tutoring.actionFailure.refreshConversation',
    action: 'refresh',
  },
  missao_expirada: {
    message: 'tutoring.actionFailure.targetMissionExpired.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    action: 'invalidated',
  },
  divisao_invalida: {
    message: 'tutoring.actionFailure.splitInvalid.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    action: 'invalidated',
  },
  envio_invalido: {
    message: 'tutoring.actionFailure.submitInvalid.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    action: 'invalidated',
  },
  avaliacao_ja_concluida: {
    message: 'tutoring.actionFailure.evaluationAlreadyCompleted.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    action: 'invalidated',
  },
  sem_evidencia: {
    message: 'tutoring.actionFailure.noEvidence.message',
    recovery: 'tutoring.actionFailure.submitEvidenceFirst',
    action: 'invalidated',
  },
  avaliacao_em_andamento: {
    message: 'tutoring.actionFailure.evaluationInProgress.message',
    recovery: 'tutoring.actionFailure.tryAgainMoment',
    action: 'retry',
  },
  provedor_nao_configurado: {
    message: 'tutoring.actionFailure.providerNotConfigured.message',
    recovery: 'tutoring.actionFailure.configureProvider',
    action: 'retry',
  },
  provedor_indisponivel: {
    message: 'tutoring.actionFailure.providerUnavailable.message',
    recovery: 'tutoring.actionFailure.tryAgainMoment',
    action: 'invalidated',
  },
  tempo_esgotado: {
    message: 'tutoring.actionFailure.evaluationTimeout.message',
    recovery: 'tutoring.actionFailure.tryAgainMoment',
    action: 'invalidated',
  },
  avaliacao_invalida: {
    message: 'tutoring.actionFailure.invalidEvaluation.message',
    recovery: 'tutoring.actionFailure.askNewProposal',
    action: 'invalidated',
  },
  // Nada foi gravado na proposta, e a entrega ja feita nao muda de tamanho.
  ai_request_too_large: {
    message: 'ai.tooLarge.evidence.message',
    recovery: 'ai.tooLarge.evidence.recovery',
    action: 'retry',
  },
  ai_unavailable: {
    message: 'tutoring.actionFailure.aiUnavailable.message',
    recovery: 'tutoring.actionFailure.tryAgainMoment',
    action: 'retry',
  },
}

/**
 * Se o backend GRAVOU a acao como `falhou` antes de responder, por saida.
 * Exaustivo: uma saida nova reprova o `tsc` ate dizer se grava.
 */
const RECORDS: Record<DecisionAction, boolean> = {
  retry: false,
  'retry-with-new-operation': false,
  refresh: false,
  expired: true,
  invalidated: true,
  'out-of-bounds': true,
}

/**
 * O texto de uma decisao sem resposta, em duas partes: a abertura (`lead`), que
 * nomeia a acao e a causa quando ela e de transporte (`leadFor`), e o `recovery`
 * que diz que repetir e seguro.
 */
interface UnconfirmedText {
  lead: FailureLead
  recovery: MessageKey
}

/**
 * O aviso de confirmar sem resposta, por `kind`: o que "nao acontece duas
 * vezes" depende do que a proposta faz. Exaustivo: um `kind` novo reprova o
 * `tsc` ate ganhar texto.
 */
const UNCONFIRMED_CONFIRM: Record<ActionRead['kind'], UnconfirmedText> = {
  create_mission: {
    lead: {
      fallback: 'tutoring.actionFailure.unconfirmedCreate.message',
      timeout: 'tutoring.actionFailure.unconfirmedCreate.timeout',
      network: 'tutoring.actionFailure.unconfirmedCreate.network',
    },
    recovery: 'tutoring.actionFailure.unconfirmedCreate.recovery',
  },
  reschedule_mission: {
    lead: {
      fallback: 'tutoring.actionFailure.unconfirmedReschedule.message',
      timeout: 'tutoring.actionFailure.unconfirmedReschedule.timeout',
      network: 'tutoring.actionFailure.unconfirmedReschedule.network',
    },
    recovery: 'tutoring.actionFailure.unconfirmedReschedule.recovery',
  },
  propose_plan: {
    lead: {
      fallback: 'tutoring.actionFailure.unconfirmedPlan.message',
      timeout: 'tutoring.actionFailure.unconfirmedPlan.timeout',
      network: 'tutoring.actionFailure.unconfirmedPlan.network',
    },
    recovery: 'tutoring.actionFailure.unconfirmedPlan.recovery',
  },
  split_mission: {
    lead: {
      fallback: 'tutoring.actionFailure.unconfirmedSplit.message',
      timeout: 'tutoring.actionFailure.unconfirmedSplit.timeout',
      network: 'tutoring.actionFailure.unconfirmedSplit.network',
    },
    recovery: 'tutoring.actionFailure.unconfirmedSplit.recovery',
  },
  submit_activity: {
    lead: {
      fallback: 'tutoring.actionFailure.unconfirmedSubmit.message',
      timeout: 'tutoring.actionFailure.unconfirmedSubmit.timeout',
      network: 'tutoring.actionFailure.unconfirmedSubmit.network',
    },
    recovery: 'tutoring.actionFailure.unconfirmedSubmit.recovery',
  },
  request_reward_evaluation: {
    lead: {
      fallback: 'tutoring.actionFailure.unconfirmedEvaluation.message',
      timeout: 'tutoring.actionFailure.unconfirmedEvaluation.timeout',
      network: 'tutoring.actionFailure.unconfirmedEvaluation.network',
    },
    recovery: 'tutoring.actionFailure.unconfirmedEvaluation.recovery',
  },
}

const UNCONFIRMED_REJECT: UnconfirmedText = {
  lead: {
    fallback: 'tutoring.actionFailure.unconfirmedReject.message',
    timeout: 'tutoring.actionFailure.unconfirmedReject.timeout',
    network: 'tutoring.actionFailure.unconfirmedReject.network',
  },
  recovery: 'tutoring.actionFailure.unconfirmedReject.recovery',
}

function isActionErrorCode(code: string): code is MappedActionErrorCode {
  return Object.hasOwn(ACTION_FAILURE_BY_CODE, code)
}

/**
 * O `error_code` que o backend GRAVOU na acao antes de responder com este
 * erro, ou `null` se a acao nao mudou. A tela espelha a acao gravada sem outra
 * ida a rede.
 */
export function recordedErrorCode(error: unknown): MappedActionErrorCode | null {
  if (error instanceof ApiError && error.code !== null && isActionErrorCode(error.code)) {
    return RECORDS[ACTION_FAILURE_BY_CODE[error.code].action] ? error.code : null
  }
  return null
}

/**
 * O texto e a acao do cartao, decididos pelo `code` e so por ele. O `kind`
 * so escolhe o texto do "confirmar sem resposta", e e OBRIGATORIO: um padrao
 * esconderia do `tsc` o chamador que esquecesse o `kind` de um reagendamento,
 * e ele diria "a missao nao sera criada duas vezes".
 */
export function describeActionFailure(
  error: unknown,
  attempted: 'confirm' | 'reject',
  kind: ActionRead['kind'],
): ActionFailure {
  const queue = queueFailureText(error, 'ai.queue.saved.evidence')
  if (queue !== null) {
    return { ...queue, action: 'retry' }
  }
  if (error instanceof ApiError && error.code === 'ai_limit_exceeded') {
    return { ...aiLimitText(error), action: 'retry' }
  }
  if (error instanceof ApiError && error.code !== null && isActionErrorCode(error.code)) {
    return ACTION_FAILURE_BY_CODE[error.code]
  }
  // A conta no teto: nada foi gravado, e a proposta vale quando houver espaco.
  const limit = limitReachedKey(error)
  if (limit !== null) {
    return { message: limit, recovery: 'limits.proposalKept', action: 'retry' }
  }
  // Banco ocupado: a decisao nao foi gravada, e repetir e seguro.
  const busy = serverBusyText(error)
  if (busy !== null) {
    return { ...busy, action: 'retry' }
  }
  // A abertura nomeia a acao e a causa quando ela e de transporte (`leadFor`); o
  // `recovery` segue dizendo que repetir e seguro.
  const text = attempted === 'confirm' ? UNCONFIRMED_CONFIRM[kind] : UNCONFIRMED_REJECT
  return { message: leadFor(error, text.lead), recovery: text.recovery, action: 'retry' }
}

const FAILED_TEXT: FailureText = {
  message: 'tutoring.actionFailure.failed.message',
  recovery: 'tutoring.actionFailure.askNewProposal',
}

/**
 * O texto de uma acao que o backend gravou como `falhou`, pelo `error_code`
 * gravado. So os codes cuja saida o backend GRAVA na acao (`RECORDS`: as saidas
 * `expired`, `invalidated` e `out-of-bounds`) tem texto proprio -- o mesmo do
 * aviso da confirmacao, para a tela dizer a mesma coisa antes e depois de uma
 * recarga. Qualquer outro cai no generico, e o code cru nunca vai para a tela.
 */
export function failedActionText(errorCode: string | null): FailureText {
  if (errorCode === null || !isActionErrorCode(errorCode)) {
    return FAILED_TEXT
  }
  const { action, ...text } = ACTION_FAILURE_BY_CODE[errorCode]
  return RECORDS[action] ? text : FAILED_TEXT
}
