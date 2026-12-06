import type { SessionScope } from '../types/account'

export type LocalWriteFlusher = Readonly<{
  flush: () => Promise<void>
  hasPendingWrites: () => boolean
}>
type Writes = {
  version: number
  pending: Set<Promise<unknown>>
  lanes: Map<string, object>
  failures: Map<string, unknown>
  flushers: Set<LocalWriteFlusher>
}
const owners = new Map<string, Writes>()
function writes(scope: SessionScope): Writes {
  const key = JSON.stringify([scope.accountId, scope.sessionId, scope.epoch, scope.offlineUntil])
  let value = owners.get(key)
  if (value === undefined) {
    value = {
      version: 0,
      pending: new Set(),
      lanes: new Map(),
      failures: new Map(),
      flushers: new Set(),
    }
    owners.set(key, value)
  }
  return value
}

/** Registra ANTES de abrir o banco. Uma nova gravação bem-sucedida na mesma chave resolve sua falha anterior. */
export function trackLocalWrite<T>(
  scope: SessionScope,
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  const owner = writes(scope)
  owner.version++
  const attempt = {}
  owner.lanes.set(key, attempt)
  let operation: Promise<T>
  try {
    operation = run()
  } catch (error) {
    operation = Promise.reject(error)
  }
  owner.pending.add(operation)
  void operation.then(
    () => {
      owner.pending.delete(operation)
      if (owner.lanes.get(key) === attempt) owner.failures.delete(key)
    },
    (error: unknown) => {
      owner.pending.delete(operation)
      if (owner.lanes.get(key) === attempt) owner.failures.set(key, error)
    },
  )
  return operation
}

/** Editores registram aqui timers/filas ainda não despachados e removem a assinatura ao desmontar. */
export function registerLocalWriteFlusher(
  scope: SessionScope,
  flusher: LocalWriteFlusher,
): () => void {
  const owner = writes(scope)
  owner.flushers.add(flusher)
  return () => {
    owner.flushers.delete(flusher)
  }
}
export function pendingLocalEditors(scope: SessionScope): number {
  return [...writes(scope).flushers].filter((flusher) => flusher.hasPendingWrites()).length
}
export function localWriteVersion(scope: SessionScope): number {
  return writes(scope).version
}
export async function drainLocalWrites(scope: SessionScope): Promise<number> {
  const owner = writes(scope)
  // Flushers may dispatch more writes. Wait for every commit, even if a peer fails.
  const flushed = await Promise.allSettled(
    [...owner.flushers].map(async (flusher) => flusher.flush()),
  )
  while (owner.pending.size > 0) await Promise.allSettled([...owner.pending])
  const failed = flushed.find((result) => result.status === 'rejected')
  if (failed?.status === 'rejected') throw failed.reason
  if (owner.failures.size > 0) throw owner.failures.values().next().value
  // This version is proved drained in the same synchronous turn as the checks.
  return owner.version
}
