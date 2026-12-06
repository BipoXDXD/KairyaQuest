import type { SessionScope } from '../types/account'
import { LocalStorageError } from './types'

export type DraftCodec<T> = { decode(value: unknown): T; encode(value: T): unknown }
export type DraftKind =
  | 'tutor-message'
  | 'evidence'
  | 'reschedule'
  | 'weekly-plan'
  | 'card-editor'
  | 'card-suggestion'
  | 'create-mission'
export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000
export function invalidLocalData(): never {
  throw new LocalStorageError(
    'invalid_schema',
    'O conteúdo local não é compatível. O texto em memória foi preservado.',
  )
}
export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalidLocalData()
  return value as Record<string, unknown>
}
export function nonempty(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return invalidLocalData()
  return value
}
export function timestamp(value: unknown): string {
  const text = nonempty(value)
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(text) ||
    !Number.isFinite(Date.parse(text))
  )
    return invalidLocalData()
  return text
}
export function draftKind(value: unknown): DraftKind {
  if (
    value !== 'tutor-message' &&
    value !== 'evidence' &&
    value !== 'reschedule' &&
    value !== 'weekly-plan' &&
    value !== 'card-editor' &&
    value !== 'card-suggestion' &&
    value !== 'create-mission'
  )
    return invalidLocalData()
  return value
}
export function revision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    return invalidLocalData()
  return value
}
/** Valida JSON sem perda de undefined, NaN ou objetos especiais. A comparação independe da ordem de chaves. */
export function canonicalJson(value: unknown): string {
  const ancestors = new Set<unknown>()
  const serialize = (item: unknown): string => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean')
      return JSON.stringify(item)
    if (typeof item === 'number' && Number.isFinite(item)) return JSON.stringify(item)
    const array = Array.isArray(item)
    const object = array ? item : record(item)
    if (!array && Object.getPrototypeOf(object) !== Object.prototype) return invalidLocalData()
    if (ancestors.has(item)) return invalidLocalData()
    ancestors.add(item)
    const result = array
      ? '[' + Array.from(item, serialize).join(',') + ']'
      : '{' +
        Object.keys(object)
          .sort()
          .map(
            (key) =>
              JSON.stringify(key) + ':' + serialize((object as Record<string, unknown>)[key]),
          )
          .join(',') +
        '}'
    ancestors.delete(item)
    return result
  }
  return serialize(value)
}
/** A cópia síncrona antecede qualquer await e não retém objetos mutáveis da feature. */
export function snapshotJson(value: unknown): unknown {
  return JSON.parse(canonicalJson(value)) as unknown
}
export function decodePayload<T>(codec: DraftCodec<T>, value: unknown): T {
  try {
    return codec.decode(value)
  } catch {
    return invalidLocalData()
  }
}
export function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result), { once: true })
    request.addEventListener('error', () => reject(request.error), { once: true })
  })
}
export class PersistenceConflictError extends LocalStorageError {
  declare readonly code: 'revision_conflict' | 'operation_conflict'
  constructor(code: 'revision_conflict' | 'operation_conflict') {
    super(code, 'Outra aba ou operação alterou o conteúdo. Seu texto foi preservado.')
    this.name = 'PersistenceConflictError'
  }
}

export async function ownerEntries(
  store: IDBObjectStore,
  ownerId: string,
): Promise<{ key: string; value: unknown }[]> {
  const range = IDBKeyRange.bound([ownerId], [ownerId, []])
  const [keys, values] = await Promise.all([
    requestResult(store.getAllKeys(range)),
    requestResult<unknown[]>(store.getAll(range)),
  ])
  return keys.map((key, index) => {
    // A faixa de arrays do IndexedDB só pode produzir chaves que também são arrays.
    const parts = key as IDBValidKey[]
    if (parts.length !== 2) return invalidLocalData()
    return { key: nonempty(parts[1]), value: values[index] }
  })
}

export function snapshotScope(scope: SessionScope): SessionScope {
  return Object.freeze({ ...scope })
}
