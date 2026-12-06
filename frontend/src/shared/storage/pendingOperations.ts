import type { SessionScope } from '../types/account'
import type { LocalDatabase } from './localDatabase'
import { withLocalDatabase } from './draftRepository'
import { trackLocalWrite } from './localWrites'
import {
  canonicalJson,
  snapshotJson,
  snapshotScope,
  ownerEntries,
  draftKind,
  invalidLocalData,
  nonempty,
  PersistenceConflictError,
  record,
  requestResult,
  timestamp,
  type DraftKind,
} from './codecs'
export type PendingOperation = {
  ownerId: string
  kind: DraftKind
  resourceKey: string
  operationId: string
  requestBody: unknown
  fingerprint: string
  state: 'prepared' | 'unknown'
  createdAt: string
}
function decode(value: unknown, scope: SessionScope): PendingOperation {
  const data = record(value)
  if (data.ownerId !== scope.accountId || (data.state !== 'prepared' && data.state !== 'unknown'))
    return invalidLocalData()
  const requestBody = snapshotJson(data.requestBody)
  return {
    ownerId: scope.accountId,
    kind: draftKind(data.kind),
    resourceKey: nonempty(data.resourceKey),
    operationId: nonempty(data.operationId),
    requestBody,
    fingerprint: nonempty(data.fingerprint),
    state: data.state,
    createdAt: timestamp(data.createdAt),
  }
}
export class PendingOperations {
  private readonly database: LocalDatabase
  constructor(database: LocalDatabase) {
    this.database = database
  }
  async prepareOperation(
    scope: SessionScope,
    operation: PendingOperation,
    fence?: string,
  ): Promise<void> {
    const value = decode(operation, scope)
    const validFence = fence === undefined ? undefined : nonempty(fence)
    await trackLocalWrite(scope, 'operation:' + value.operationId, () =>
      this.database.withOwnerTransaction(scope, ['pending_operations'], 'readwrite', async (tx) => {
        const store = tx.objectStore('pending_operations')
        const cursor = await requestResult(store.openCursor([scope.accountId, value.operationId]))
        let nextState = value.state
        if (cursor !== null) {
          const existing = decode(cursor.value, scope)
          if (
            canonicalJson({ ...existing, state: 'prepared' }) !==
            canonicalJson({ ...value, state: 'prepared' })
          )
            throw new PersistenceConflictError('operation_conflict')
          if (existing.state === 'unknown') nextState = 'unknown'
          if (
            validFence === undefined &&
            (existing.state === 'unknown' || value.state === 'prepared')
          )
            return
        }
        const stored =
          validFence === undefined
            ? { ...value, state: nextState }
            : { ...value, state: nextState, fence: validFence }
        await requestResult(store.put(stored, [scope.accountId, value.operationId]))
      }),
    )
  }
  async readOperation(scope: SessionScope, key: string): Promise<PendingOperation | null> {
    return this.database.withOwnerTransaction(
      scope,
      ['pending_operations'],
      'readonly',
      async (tx) => {
        const cursor = await requestResult(
          tx.objectStore('pending_operations').openCursor([scope.accountId, key]),
        )
        if (cursor === null) return null
        const value = decode(cursor.value, scope)
        if (value.operationId !== key) return invalidLocalData()
        return value
      },
    )
  }
  async listOperations(scope: SessionScope): Promise<PendingOperation[]> {
    return this.database.withOwnerTransaction(
      scope,
      ['pending_operations'],
      'readonly',
      async (tx) => {
        const entries = await ownerEntries(tx.objectStore('pending_operations'), scope.accountId)
        return entries.map(({ key, value }) => {
          const operation = decode(value, scope)
          if (operation.operationId !== key) return invalidLocalData()
          return operation
        })
      },
    )
  }
  async settleOperation(scope: SessionScope, key: string, fence?: string): Promise<void> {
    const validFence = fence === undefined ? undefined : nonempty(fence)
    await trackLocalWrite(scope, 'operation:' + key, () =>
      this.database.withOwnerTransaction(scope, ['pending_operations'], 'readwrite', async (tx) => {
        const store = tx.objectStore('pending_operations')
        if (validFence !== undefined) {
          const cursor = await requestResult(store.openCursor([scope.accountId, key]))
          if (cursor === null || record(cursor.value).fence !== validFence) return
        }
        await requestResult(store.delete([scope.accountId, key]))
      }),
    )
  }
}
export async function prepareOperation(
  scope: SessionScope,
  operation: PendingOperation,
  fence?: string,
): Promise<void> {
  const capturedScope = snapshotScope(scope)
  const capturedOperation = decode(operation, capturedScope)
  return trackLocalWrite(capturedScope, 'operation:' + capturedOperation.operationId, () =>
    withLocalDatabase((db) =>
      new PendingOperations(db).prepareOperation(capturedScope, capturedOperation, fence),
    ),
  )
}
export function settleOperation(scope: SessionScope, key: string, fence?: string): Promise<void> {
  const capturedScope = snapshotScope(scope)
  return trackLocalWrite(capturedScope, 'operation:' + key, () =>
    withLocalDatabase((db) => new PendingOperations(db).settleOperation(capturedScope, key, fence)),
  )
}
export function readOperation(scope: SessionScope, key: string): Promise<PendingOperation | null> {
  const capturedScope = snapshotScope(scope)
  return withLocalDatabase((db) => new PendingOperations(db).readOperation(capturedScope, key))
}
export function listOperations(scope: SessionScope): Promise<PendingOperation[]> {
  const capturedScope = snapshotScope(scope)
  return withLocalDatabase((db) => new PendingOperations(db).listOperations(capturedScope))
}
