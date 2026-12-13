import { ApiError } from '../../shared/api/client'

export type WriteStatus = 'idle' | 'saving' | 'saved' | 'retrying'

const RETRY_DELAYS_MS = [2000, 4000, 8000] as const
const TOO_MANY_REQUESTS = 429
const FIRST_SERVER_ERROR = 500

/** Repetir o mesmo pedido pode dar certo: sem rede, resposta cortada, 429 ou 5xx. */
export function isTransient(error: unknown): error is ApiError {
  if (!(error instanceof ApiError)) return false
  if (error.kind !== 'http') return error.kind !== 'format'
  return error.status === TOO_MANY_REQUESTS || Number(error.status) >= FIRST_SERVER_ERROR
}

/** Quanto esperar antes da tentativa seguinte; `attempt` começa em zero. */
export function retryDelayMs(error: ApiError, attempt: number): number {
  if (error.retryAfterSeconds !== null) return error.retryAfterSeconds * 1000
  return RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]
}

interface WriteQueueOptions<V> {
  /** Uma posição por pedido, ou todas juntas. */
  batch: 'one' | 'all'
  send: (entries: [number, V][]) => Promise<unknown>
  onStatus: (status: WriteStatus) => void
  /** Falha que não se resolve repetindo. O valor continua pendente até `clear`. */
  onRefused: (error: unknown) => void
}

export interface WriteQueue<V> {
  /** Guarda o valor da posição e o envia depois da espera; o último vence. */
  set: (position: number, value: V, delayMs: number) => void
  /** Envia tudo agora. Rejeita na primeira falha, sem perder o que faltou. */
  flush: () => Promise<void>
  /** Envia sem esperar a pausa; a espera depois de uma falha continua valendo. */
  hurry: () => void
  hasPending: () => boolean
  clear: () => void
  /** Uma última tentativa, e nenhuma nova até `resume`. */
  suspend: () => void
  resume: () => void
}

/** Fila de gravação com um pedido por vez. Vale para as respostas e para as marcas. */
export function createWriteQueue<V>({
  batch,
  send,
  onStatus,
  onRefused,
}: WriteQueueOptions<V>): WriteQueue<V> {
  const pending = new Map<number, V>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let waitingRetry = false
  let running: Promise<void> | null = null
  let draining = false
  let failures = 0
  let suspended = false
  let epoch = 0

  function cancelTimer(): void {
    if (timer !== null) clearTimeout(timer)
    timer = null
    waitingRetry = false
  }

  function schedule(delayMs: number): void {
    cancelTimer()
    timer = setTimeout(() => {
      cancelTimer()
      kick()
    }, delayMs)
  }

  function handleFailure(error: unknown): void {
    if (!isTransient(error)) {
      cancelTimer()
      onStatus('idle')
      onRefused(error)
      return
    }
    onStatus('retrying')
    if (suspended) return
    schedule(retryDelayMs(error, failures))
    waitingRetry = true
    failures += 1
  }

  async function drain(): Promise<void> {
    draining = true
    try {
      // Com timer marcado, o texto novo ainda espera a pausa de quem digita.
      while (pending.size > 0 && timer === null) await sendNext()
    } finally {
      // Aqui, e não num `finally` da promessa: um pedido logo em seguida abre outra rodada.
      draining = false
      running = null
    }
  }

  async function sendNext(): Promise<void> {
    const startedIn = epoch
    const entries = batch === 'all' ? [...pending] : [...pending].slice(0, 1)
    onStatus('saving')
    try {
      await send(entries)
    } catch (error) {
      if (startedIn !== epoch) return
      handleFailure(error)
      throw error
    }
    if (startedIn !== epoch) return
    failures = 0
    for (const [position, value] of entries) {
      if (pending.get(position) === value) pending.delete(position)
    }
    if (pending.size === 0) {
      cancelTimer()
      onStatus('saved')
    }
  }

  function run(): Promise<void> {
    if (running !== null) return running
    const round = drain()
    if (draining) running = round
    return round
  }

  /** Envio em segundo plano: `handleFailure` já tratou o que der errado. */
  function kick(): void {
    void run().catch(() => undefined)
  }

  function hurry(): void {
    if (waitingRetry) return
    cancelTimer()
    kick()
  }

  return {
    set(position, value, delayMs) {
      pending.set(position, value)
      if (waitingRetry) return
      onStatus('saving')
      if (delayMs > 0) schedule(delayMs)
      else hurry()
    },
    hurry,
    async flush() {
      while (pending.size > 0) {
        cancelTimer()
        await run()
      }
    },
    hasPending: () => pending.size > 0,
    clear() {
      epoch += 1
      failures = 0
      pending.clear()
      cancelTimer()
      onStatus('idle')
    },
    suspend() {
      suspended = true
      cancelTimer()
      kick()
    },
    resume() {
      suspended = false
      kick()
    },
  }
}
