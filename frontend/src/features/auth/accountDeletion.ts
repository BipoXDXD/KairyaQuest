import { ApiError } from '../../shared/api/client'
import type { MessageKey } from '../../shared/i18n/catalog'
import { requestAccountDeletion } from './privacyApi'
import { createSessionTask } from './sessionTask'

function deletionErrorKey(error: unknown): MessageKey {
  // Um `2xx` que não é JSON: o cliente deixa passar o erro do `JSON.parse`.
  if (error instanceof SyntaxError) return 'auth.data.deletion.error.unconfirmed'
  if (error instanceof ApiError) {
    if (error.code === 'email_unavailable') return 'auth.data.deletion.error.emailUnavailable'
    if (error.status === 429) return 'auth.data.deletion.error.rateLimited'
    if (error.kind === 'network') return 'auth.data.deletion.error.network'
    // Prazo, corpo cortado ou ilegível: o link pode ter saído, e pedir outro
    // às cegas gastaria uma das poucas tentativas por hora.
    if (error.kind !== 'http') return 'auth.data.deletion.error.unconfirmed'
  }
  return 'auth.data.deletion.error.generic'
}

/** O pedido do link de exclusão. Nada é apagado aqui. */
export const { start: startAccountDeletion, useTask: useAccountDeletion } = createSessionTask(
  requestAccountDeletion,
  deletionErrorKey,
)
