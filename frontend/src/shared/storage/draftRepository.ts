import type { SessionScope } from '../types/account'
import { openLocalDatabase, type LocalDatabase } from './localDatabase'
import { trackLocalWrite } from './localWrites'
import {
  snapshotJson,
  snapshotScope,
  ownerEntries,
  decodePayload,
  draftKind,
  DRAFT_TTL_MS,
  invalidLocalData,
  nonempty,
  PersistenceConflictError,
  record,
  requestResult,
  revision,
  timestamp,
  type DraftCodec,
  type DraftKind,
} from './codecs'
export type { DraftCodec, DraftKind } from './codecs'
export type DraftInput<T> = {
  kind: DraftKind
  resourceKey: string
  payload: T
  updatedAt: string
  expiresAt: string
}
export type DraftEnvelope<T> = DraftInput<T> & {
  ownerId: string
  schemaVersion: 1
  revision: number
}
export type DraftSummary = Omit<DraftEnvelope<unknown>, 'payload'>
const listeners = new Set<(change: DraftChange) => void>()
export type DraftChange = { key: string; revision: number; epoch: number }

function envelope(value: unknown, scope: SessionScope, key: string): DraftEnvelope<unknown> {
  const data = record(value)
  const ownerId = nonempty(data.ownerId)
  const resourceKey = nonempty(data.resourceKey)
  const updatedAt = timestamp(data.updatedAt)
  const expiresAt = timestamp(data.expiresAt)
  if (
    ownerId !== scope.accountId ||
    resourceKey !== key ||
    data.schemaVersion !== 1 ||
    Date.parse(expiresAt) - Date.parse(updatedAt) !== DRAFT_TTL_MS
  )
    return invalidLocalData()
  return {
    ownerId,
    resourceKey,
    kind: draftKind(data.kind),
    schemaVersion: 1,
    revision: revision(data.revision),
    updatedAt,
    expiresAt,
    payload: data.payload,
  }
}
function notify(change: DraftChange): void {
  for (const listener of listeners) {
    try {
      listener(change)
    } catch {
      /* Uma assinatura não desfaz o commit. */
    }
  }
  if (typeof BroadcastChannel === 'undefined') return
  try {
    const channel = new BroadcastChannel('kairyaquest-drafts')
    channel.postMessage(change)
    channel.close()
  } catch {
    /* Falha de notificação não desfaz um commit concluído. */
  }
}
export function subscribeDraftChanges(listener: (change: DraftChange) => void): () => void {
  listeners.add(listener)
  let channel: BroadcastChannel | null = null
  try {
    channel =
      typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('kairyaquest-drafts')
  } catch {
    /* A assinatura local permanece disponível. */
  }
  if (channel !== null)
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const value = event.data
      if (
        typeof value === 'object' &&
        value !== null &&
        'key' in value &&
        typeof value.key === 'string' &&
        'revision' in value &&
        typeof value.revision === 'number' &&
        Number.isSafeInteger(value.revision) &&
        value.revision >= 0 &&
        'epoch' in value &&
        typeof value.epoch === 'number' &&
        Number.isSafeInteger(value.epoch) &&
        value.epoch >= 0 &&
        Object.keys(value).length === 3
      )
        listener({ key: value.key, revision: value.revision, epoch: value.epoch })
    }
  return () => {
    listeners.delete(listener)
    channel?.close()
  }
}
function captureDraft<T>(
  scope: SessionScope,
  input: DraftInput<T>,
  codec: DraftCodec<T>,
): DraftEnvelope<unknown> {
  const encoded = snapshotJson(codec.encode(decodePayload(codec, input.payload)))
  const draft = envelope(
    { ...input, payload: encoded, ownerId: scope.accountId, schemaVersion: 1, revision: 1 },
    scope,
    input.resourceKey,
  )
  return draft
}
/** Piso privado do namespace: ausência por cursor, nunca por valor undefined. */
async function revisionFloor(
  store: IDBObjectStore,
  key: IDBValidKey,
  currentRevision: number,
): Promise<number> {
  const cursor = await requestResult(store.openCursor(key))
  return Math.max(currentRevision, cursor === null ? 0 : revision(cursor.value))
}
async function saveCapturedDraft<T>(
  database: LocalDatabase,
  scope: SessionScope,
  draft: DraftEnvelope<unknown>,
  expectedRevision: number | null,
  codec: DraftCodec<T>,
): Promise<DraftEnvelope<T>> {
  const saved = await database.withOwnerTransaction(scope, ['drafts'], 'readwrite', async (tx) => {
    const store = tx.objectStore('drafts')
    const cursor = await requestResult(store.openCursor([scope.accountId, draft.resourceKey]))
    const current = cursor === null ? null : envelope(cursor.value, scope, draft.resourceKey)
    const replaceExpired =
      expectedRevision === null && current !== null && Date.parse(current.expiresAt) <= Date.now()
    if (!replaceExpired && (current?.revision ?? null) !== expectedRevision)
      throw new PersistenceConflictError('revision_conflict')
    // withOwnerTransaction já inclui local_session: piso e draft compartilham o commit.
    const local = tx.objectStore('local_session')
    const counterKey = [scope.accountId, 'draft_revision', draft.resourceKey]
    const floor = await revisionFloor(local, counterKey, current?.revision ?? 0)
    const next = revision(floor + 1)
    const value = { ...draft, revision: next }
    await requestResult(local.put(next, counterKey))
    await requestResult(store.put(value, [scope.accountId, draft.resourceKey]))
    return { ...value, payload: decodePayload(codec, draft.payload) }
  })
  notify({ key: draft.resourceKey, revision: saved.revision, epoch: scope.epoch })
  return saved
}

export class DraftRepository {
  private readonly database: LocalDatabase
  constructor(database: LocalDatabase) {
    this.database = database
  }
  async readDraft<T>(
    scope: SessionScope,
    key: string,
    codec: DraftCodec<T>,
  ): Promise<DraftEnvelope<T> | null> {
    return this.database.withOwnerTransaction(scope, ['drafts'], 'readonly', async (tx) => {
      const cursor = await requestResult(
        tx.objectStore('drafts').openCursor([scope.accountId, key]),
      )
      if (cursor === null) return null
      const draft = envelope(cursor.value, scope, key)
      const payload = decodePayload(codec, draft.payload)
      return Date.parse(draft.expiresAt) <= Date.now() ? null : { ...draft, payload }
    })
  }
  async saveDraft<T>(
    scope: SessionScope,
    input: DraftInput<T>,
    expectedRevision: number | null,
    codec: DraftCodec<T>,
  ): Promise<DraftEnvelope<T>> {
    const draft = captureDraft(scope, input, codec)
    return trackLocalWrite(scope, 'draft:' + draft.resourceKey, () =>
      saveCapturedDraft(this.database, scope, draft, expectedRevision, codec),
    )
  }
  async discardDraft(scope: SessionScope, key: string, expectedRevision: number): Promise<void> {
    await trackLocalWrite(scope, 'draft:' + key, () =>
      this.database.withOwnerTransaction(scope, ['drafts'], 'readwrite', async (tx) => {
        const store = tx.objectStore('drafts')
        const cursor = await requestResult(store.openCursor([scope.accountId, key]))
        if (cursor === null) throw new PersistenceConflictError('revision_conflict')
        const current = envelope(cursor.value, scope, key)
        if (current.revision !== expectedRevision)
          throw new PersistenceConflictError('revision_conflict')
        const local = tx.objectStore('local_session')
        const counterKey = [scope.accountId, 'draft_revision', key]
        const floor = await revisionFloor(local, counterKey, current.revision)
        await requestResult(local.put(floor, counterKey))
        await requestResult(store.delete([scope.accountId, key]))
      }),
    )
    notify({ key, revision: 0, epoch: scope.epoch })
  }
  async listDrafts(scope: SessionScope): Promise<DraftSummary[]> {
    return this.database.withOwnerTransaction(scope, ['drafts'], 'readonly', async (tx) => {
      const entries = await ownerEntries(tx.objectStore('drafts'), scope.accountId)
      return entries
        .map(({ key, value }) => envelope(value, scope, key))
        .filter((value) => Date.parse(value.expiresAt) > Date.now())
        .map(({ payload, ...summary }) => {
          void payload
          return summary
        })
    })
  }
}
export async function withLocalDatabase<T>(
  run: (database: LocalDatabase) => Promise<T>,
): Promise<T> {
  const database = await openLocalDatabase()
  try {
    return await run(database)
  } finally {
    database.close()
  }
}
export async function readDraft<T>(
  scope: SessionScope,
  key: string,
  codec: DraftCodec<T>,
): Promise<DraftEnvelope<T> | null> {
  const capturedScope = snapshotScope(scope)
  return withLocalDatabase((db) => new DraftRepository(db).readDraft(capturedScope, key, codec))
}
export async function saveDraft<T>(
  scope: SessionScope,
  draft: DraftInput<T>,
  expectedRevision: number | null,
  codec: DraftCodec<T>,
): Promise<DraftEnvelope<T>> {
  const capturedScope = snapshotScope(scope)
  const capturedDraft = captureDraft(capturedScope, draft, codec)
  return trackLocalWrite(capturedScope, 'draft:' + capturedDraft.resourceKey, () =>
    withLocalDatabase((db) =>
      saveCapturedDraft(db, capturedScope, capturedDraft, expectedRevision, codec),
    ),
  )
}
export function discardDraft(
  scope: SessionScope,
  key: string,
  expectedRevision: number,
): Promise<void> {
  const capturedScope = snapshotScope(scope)
  return trackLocalWrite(capturedScope, 'draft:' + key, () =>
    withLocalDatabase((db) =>
      new DraftRepository(db).discardDraft(capturedScope, key, expectedRevision),
    ),
  )
}
export function listDrafts(scope: SessionScope): Promise<DraftSummary[]> {
  const capturedScope = snapshotScope(scope)
  return withLocalDatabase((db) => new DraftRepository(db).listDrafts(capturedScope))
}
