import type { MessageKey } from '../i18n/catalog'
import type { FailureText } from '../i18n/failureText'
import { AiQueueError, type AiQueueFailure } from './aiQueue'
import { AiQueueLeftError } from './useAiTurn'

/** Exaustivo: um motivo novo reprova o `tsc` até ganhar texto. */
const CAUSE: Record<AiQueueFailure, MessageKey> = {
  timeout: 'ai.queue.busy',
  full: 'ai.queue.busy',
  refused: 'ai.queue.refused',
  lost: 'ai.queue.lost',
}

/**
 * O texto de quem saiu da fila sem a vez: a causa, e o que ficou guardado
 * (`saved`). `null` quando a falha não veio da fila. `left` marca a saída por
 * escolha da pessoa, que não é erro.
 */
export function queueFailureText(
  error: unknown,
  saved: MessageKey,
): (FailureText & { left?: true }) | null {
  if (error instanceof AiQueueLeftError) {
    return { message: 'ai.queue.left', recovery: saved, left: true }
  }
  return error instanceof AiQueueError ? { message: CAUSE[error.reason], recovery: saved } : null
}
