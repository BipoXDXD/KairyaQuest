import { settlesWithin } from '../../shared/lib/settlesWithin'

const LOCK_NAME = 'kairyaquest.reminderDevice'
/**
 * Teto de cada fase: a espera na fila e, do zero, a operação. Fica acima do prazo
 * da API, então só estoura quando é o navegador que não responde.
 */
export const OPERATION_LIMIT_MS = 30_000
/** Quanto uma leitura espera pelo navegador antes de mostrar o que já se sabe. */
export const SETTLE_LIMIT_MS = 5_000

/** O navegador não respondeu a tempo; a operação pode ainda terminar sozinha. */
export class DeviceTimeoutError extends Error {
  override name = 'DeviceTimeoutError'
}

/** A fila desta aba, para navegador sem `navigator.locks`. */
let localTail: Promise<unknown> = Promise.resolve()
/** Tudo o que esta aba já pediu, terminado ou não. */
let requested: Promise<unknown> = Promise.resolve()

/** `signal` só tira da fila quem ainda não começou. */
function waitTurn<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  const { locks } = navigator as { locks?: LockManager }
  if (locks !== undefined) return locks.request(LOCK_NAME, { signal }, operation)
  const result = localTail.then(() => {
    signal.throwIfAborted()
    return operation()
  })
  localTail = result.catch(() => undefined)
  return result
}

/**
 * Uma operação por vez sobre a inscrição deste navegador, em todas as abas. Sem
 * a fila, a sincronização da abertura poderia cancelar uma inscrição que o aluno
 * acabou de criar e que ainda espera a resposta da API.
 *
 * Passado o prazo, quem pediu recebe `DeviceTimeoutError`. A operação que já
 * começou mantém a vez até terminar, para a seguinte não rodar por cima; a que
 * ainda esperava sai da fila e não roda mais. O prazo da operação conta do início
 * dela: a demora de outra aba não vira "o navegador não respondeu" nesta.
 */
export async function queueDeviceOperation<T>(operation: () => Promise<T>): Promise<T> {
  const waiting = new AbortController()
  let begin!: () => void
  const begun = new Promise<void>((resolve) => (begin = resolve))
  const result = waitTurn(() => {
    begin()
    return operation()
  }, waiting.signal)
  requested = Promise.allSettled([requested, result])
  // `result` entra na corrida porque a trava pode ser recusada antes da vez.
  const leftQueue = await settlesWithin(Promise.race([begun, result]), OPERATION_LIMIT_MS)
  if (leftQueue && (await settlesWithin(result, OPERATION_LIMIT_MS))) return result
  waiting.abort()
  throw new DeviceTimeoutError()
}

/** Espera o que esta aba já pediu, até o teto. Nunca rejeita. */
export async function reminderSyncSettled(): Promise<void> {
  await settlesWithin(requested, SETTLE_LIMIT_MS)
}
