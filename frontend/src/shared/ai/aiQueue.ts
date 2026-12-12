import { ApiError, postStream } from '../api/client'
import { isDailyWait } from '../i18n/failureText'
import type { SessionScope } from '../types/account'

/**
 * - `timeout` e `full`: a Kairya está ocupada; a vez não veio, ou não há lugar.
 * - `refused`: o limite do dia acabou, da pessoa ou de todos.
 * - `lost`: a conexão com a fila caiu. Não diz nada sobre a Kairya.
 */
export type AiQueueFailure = 'timeout' | 'full' | 'refused' | 'lost'

/** A espera pela vez acabou sem vez. O pedido não chegou à Kairya. */
export class AiQueueError extends Error {
  readonly reason: AiQueueFailure
  constructor(reason: AiQueueFailure) {
    super('A espera pela vez terminou sem vez.')
    this.name = 'AiQueueError'
    this.reason = reason
  }
}

/** O servidor encerra a espera em 60 s; passado isto, a conexão morreu calada. */
const QUEUE_DEADLINE_MS = 75_000
/** Entradas na fila por pedido: a vez pode se perder entre o `ready` e a chamada. */
const MAX_QUEUE_ROUNDS = 2

export interface AiTurnOptions {
  scope: SessionScope | undefined
  signal: AbortSignal
  onWaiting: (ahead: number) => void
}

/** Só o limite curto (minuto ou simultaneidade) passa esperando a vez. */
function isShortLimit(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 429 &&
    error.code === 'ai_limit_exceeded' &&
    error.retryAfterSeconds !== null &&
    !isDailyWait(error.retryAfterSeconds)
  )
}

function readAhead(data: unknown): number {
  const ahead = (data as { ahead?: unknown } | null)?.ahead
  if (typeof ahead !== 'number' || !Number.isInteger(ahead) || ahead < 0) {
    throw new AiQueueError('timeout')
  }
  return ahead
}

/** Resolve no `ready`. Qualquer outro fim, inclusive o stream que cai, rejeita. */
async function readQueue(
  scope: SessionScope | undefined,
  signal: AbortSignal,
  onWaiting: (ahead: number) => void,
): Promise<void> {
  try {
    for await (const { event, data } of postStream('/ai/queue', {}, signal, { scope })) {
      if (signal.aborted) return
      if (event === 'ready') return
      if (event === 'full' || event === 'refused') throw new AiQueueError(event)
      if (event !== 'queued') throw new AiQueueError('timeout')
      onWaiting(readAhead(data))
    }
  } catch (error) {
    // A fila já decidiu, ou a sessão acabou: quem chamou trata como em toda rota.
    if (!(error instanceof ApiError) || error.status === 401) throw error
    const answered = error.kind === 'http' || error.kind === 'format'
    throw new AiQueueError(answered ? 'timeout' : 'lost')
  }
  // O servidor sempre encerra com um evento final: sem ele, a conexão caiu.
  throw new AiQueueError('lost')
}

async function waitForTurn({ scope, signal, onWaiting }: AiTurnOptions): Promise<void> {
  const stream = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const stopped = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new AiQueueError('lost')), QUEUE_DEADLINE_MS)
    // O `stream.abort()` do fim também tira este ouvinte.
    signal.addEventListener('abort', () => reject(signal.reason as Error), {
      signal: stream.signal,
    })
  })
  try {
    await Promise.race([readQueue(scope, stream.signal, onWaiting), stopped])
  } finally {
    clearTimeout(timer)
    // Fechar a conexão é o que libera o lugar para outra pessoa.
    stream.abort()
  }
}

/**
 * Faz uma chamada à Kairya e, se ela estiver ocupada agora, espera a vez e
 * repete. `call` precisa poder ser repetida: quem chama reusa o mesmo
 * `client_message_id` ou `operation_id`.
 *
 * O limite do dia, o limite da borda e qualquer outra falha passam direto, e
 * sem internet ninguém entra na fila. `signal` cobre a chamada e a espera:
 * abortar rejeita com o motivo do sinal e não repete nada.
 */
export async function withAiTurn<T>(call: () => Promise<T>, options: AiTurnOptions): Promise<T> {
  for (let round = 0; ; round += 1) {
    options.signal.throwIfAborted()
    try {
      return await call()
    } catch (error) {
      options.signal.throwIfAborted()
      if (!isShortLimit(error) || !navigator.onLine) throw error
    }
    if (round === MAX_QUEUE_ROUNDS) throw new AiQueueError('timeout')
    await waitForTurn(options)
  }
}
