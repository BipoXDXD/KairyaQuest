import { ApiError } from '../api/client'
import { AiQueueError } from './aiQueue'

const STILL_RUNNING = new Set(['avaliacao_em_andamento', 'mensagem_em_andamento'])

const REFUSED_AFTER_LOOKUP = new Set([
  'ai_limit_exceeded',
  'ai_request_too_large',
  'ai_operation_reused',
  'flashcard_operacao_reutilizada',
  'flashcard_sugestao_indisponivel',
  'operacao_reutilizada',
])

/**
 * Depois desta falha, o servidor ainda pode ter (ou vir a ter) o resultado da
 * operação? Então reenviar a MESMA operação pode só buscar o que já foi pago, e
 * a cota zerada não pode impedir. `before` é a resposta da tentativa anterior:
 * uma falha que não fala da operação (a borda, o banco ocupado) não a muda.
 */
export function resultMayExist(error: unknown, before: boolean): boolean {
  if (error instanceof AiQueueError) return false
  if (!(error instanceof ApiError)) return before
  // O servidor só recusa o pedido depois de procurar o resultado guardado.
  if (error.code !== null && REFUSED_AFTER_LOOKUP.has(error.code)) return false
  if (error.code !== null) return before || STILL_RUNNING.has(error.code)
  return before || error.kind !== 'http' || error.status === null || error.status >= 500
}
