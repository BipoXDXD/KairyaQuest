import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openLocalDatabase, type LocalDatabase } from './localDatabase'
import {
  DraftRepository,
  readDraft,
  saveDraft,
  discardDraft,
  subscribeDraftChanges,
} from './draftRepository'
import type { DraftCodec } from './codecs'

const scope = { accountId: 'a', sessionId: 's', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' }
const codec: DraftCodec<{ text: string }> = {
  decode(value) {
    if (
      typeof value !== 'object' ||
      value === null ||
      !('text' in value) ||
      typeof value.text !== 'string'
    )
      throw new Error('texto inválido')
    return { text: value.text }
  },
  encode(value) {
    return { text: value.text }
  },
}
const input = {
  kind: 'tutor-message' as const,
  resourceKey: 'chat:1',
  payload: { text: 'primeiro' },
  updatedAt: '2026-12-04T12:00:00.000Z',
  expiresAt: '2027-01-03T12:00:00.000Z',
}
let factory: IDBFactory
let db: LocalDatabase
let repo: DraftRepository
beforeEach(async () => {
  factory = new IDBFactory()
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  vi.stubGlobal('indexedDB', factory)
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(input.updatedAt))
  db = await openLocalDatabase(factory)
  await db.activateSession(scope)
  repo = new DraftRepository(db)
})
afterEach(() => {
  db.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('rascunhos com revisão otimista', () => {
  it('two_tabs_cannot_silently_overwrite', async () => {
    const otherDb = await openLocalDatabase(factory)
    const other = new DraftRepository(otherDb)
    expect(await repo.readDraft(scope, input.resourceKey, codec)).toBeNull()
    const first = await repo.saveDraft(scope, input, null, codec)
    expect(first).toEqual({ ...input, ownerId: 'a', schemaVersion: 1, revision: 1 })
    await expect(
      other.saveDraft(scope, { ...input, payload: { text: 'perdido' } }, null, codec),
    ).rejects.toMatchObject({ code: 'revision_conflict' })
    const second = await other.saveDraft(scope, { ...input, payload: { text: 'novo' } }, 1, codec)
    expect(second.revision).toBe(2)
    await expect(repo.discardDraft(scope, input.resourceKey, 1)).rejects.toMatchObject({
      code: 'revision_conflict',
    })
    expect((await repo.readDraft(scope, input.resourceKey, codec))?.payload).toEqual({
      text: 'novo',
    })
    await repo.discardDraft(scope, input.resourceKey, 2)
    await expect(repo.discardDraft(scope, input.resourceKey, 2)).rejects.toMatchObject({
      code: 'revision_conflict',
    })
    expect(await repo.readDraft(scope, input.resourceKey, codec)).toBeNull()
    otherDb.close()
  })
  it('stale_epoch_does_not_write', async () => {
    await repo.saveDraft(scope, input, null, codec)
    await db.activateSession({ ...scope, accountId: 'b', sessionId: 'b', epoch: 2 })
    await expect(repo.saveDraft(scope, input, 1, codec)).rejects.toMatchObject({
      code: 'stale_session',
    })
    await expect(repo.readDraft(scope, input.resourceKey, codec)).rejects.toMatchObject({
      code: 'stale_session',
    })
    expect(
      await repo.readDraft(
        { ...scope, accountId: 'b', sessionId: 'b', epoch: 2 },
        input.resourceKey,
        codec,
      ),
    ).toBeNull()
  })
  it('invalid_payload_does_not_hydrate', async () => {
    await db.withOwnerTransaction(scope, ['drafts'], 'readwrite', async (tx) => {
      tx.objectStore('drafts').put(
        { ...input, ownerId: 'a', revision: 1, schemaVersion: 1, payload: { text: 7 } },
        ['a', input.resourceKey],
      )
    })
    await expect(repo.readDraft(scope, input.resourceKey, codec)).rejects.toMatchObject({
      code: 'invalid_schema',
    })
  })
  it('expira sem excluir na leitura e permite novo texto explícito na mesma chave', async () => {
    await repo.saveDraft(scope, input, null, codec)
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(input.expiresAt))
    expect(await repo.readDraft(scope, input.resourceKey, codec)).toBeNull()
    const physical = await db.withOwnerTransaction(
      scope,
      ['drafts'],
      'readonly',
      async (tx) =>
        new Promise<unknown>((resolve) => {
          const request = tx.objectStore('drafts').get(['a', input.resourceKey])
          request.onsuccess = () => resolve(request.result)
        }),
    )
    expect(physical).toEqual({ ...input, ownerId: 'a', schemaVersion: 1, revision: 1 })
    const fresh = {
      ...input,
      payload: { text: 'novo' },
      updatedAt: input.expiresAt,
      expiresAt: '2027-02-02T12:00:00.000Z',
    }
    expect((await repo.saveDraft(scope, fresh, null, codec)).revision).toBe(2)
    expect((await repo.readDraft(scope, input.resourceKey, codec))?.payload).toEqual({
      text: 'novo',
    })
    await expect(repo.saveDraft(scope, fresh, null, codec)).rejects.toMatchObject({
      code: 'revision_conflict',
    })
  })
  it('recusa schema e dono divergentes e payload inválido sem sobrescrever', async () => {
    await expect(
      repo.saveDraft(scope, { ...input, expiresAt: input.updatedAt }, null, codec),
    ).rejects.toMatchObject({ code: 'invalid_schema' })
    await expect(
      repo.saveDraft(scope, { ...input, payload: { text: 7 } as never }, null, codec),
    ).rejects.toMatchObject({ code: 'invalid_schema' })
    await db.withOwnerTransaction(scope, ['drafts'], 'readwrite', async (tx) => {
      tx.objectStore('drafts').put({ ...input, ownerId: 'b', schemaVersion: 1, revision: 1 }, [
        'a',
        input.resourceKey,
      ])
    })
    await expect(repo.readDraft(scope, input.resourceKey, codec)).rejects.toMatchObject({
      code: 'invalid_schema',
    })
  })
  it('wrappers persistem e descartam no mesmo banco', async () => {
    await saveDraft(scope, input, null, codec)
    expect((await readDraft(scope, input.resourceKey, codec))?.payload.text).toBe('primeiro')
    await discardDraft(scope, input.resourceKey, 1)
    expect(await readDraft(scope, input.resourceKey, codec)).toBeNull()
  })
  it('BroadcastChannel só comunica chave, revisão e época depois do commit', async () => {
    const messages: unknown[] = []
    let receiver: ((event: MessageEvent) => void) | undefined
    const close = vi.fn()
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        onmessage: ((event: MessageEvent) => void) | null = null
        constructor() {
          receiver = (event) => this.onmessage?.(event)
        }
        postMessage(value: unknown) {
          messages.push(value)
        }
        close = close
      },
    )
    const saved = await repo.saveDraft(scope, input, null, codec)
    expect(messages).toEqual([{ key: 'chat:1', revision: 1, epoch: 1 }])
    const seen: unknown[] = []
    const stop = subscribeDraftChanges((value) => seen.push(value))
    receiver!(new MessageEvent('message', { data: messages[0] }))
    receiver!(new MessageEvent('message', { data: { payload: 'segredo' } }))
    expect(seen).toEqual([{ key: 'chat:1', revision: 1, epoch: 1 }])
    stop()
    await repo.discardDraft(scope, input.resourceKey, saved.revision)
    expect(messages[1]).toEqual({ key: 'chat:1', revision: 0, epoch: 1 })
  })
  it('indisponibilidade de notificações não desfaz commit e oferece unsubscribe seguro', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    subscribeDraftChanges(() => {})()
    await repo.saveDraft(scope, input, null, codec)
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          throw new Error('bloqueado')
        }
      },
    )
    await repo.saveDraft(scope, input, 1, codec)
    expect((await repo.readDraft(scope, input.resourceKey, codec))?.revision).toBe(2)
  })
})

it('lista só metadados do proprietário e notifica assinaturas locais sem payload', async () => {
  await db.withOwnerTransaction(scope, ['drafts'], 'readwrite', async (tx) => {
    tx.objectStore('drafts').put(undefined, ['b', 'invalid'])
  })
  const seen: unknown[] = []
  vi.stubGlobal('BroadcastChannel', undefined)
  const stop = subscribeDraftChanges((value) => seen.push(value))
  await repo.saveDraft(scope, input, null, codec)
  const summaries = await repo.listDrafts(scope)
  expect(summaries).toEqual([
    {
      ownerId: 'a',
      kind: 'tutor-message',
      resourceKey: 'chat:1',
      schemaVersion: 1,
      revision: 1,
      updatedAt: input.updatedAt,
      expiresAt: input.expiresAt,
    },
  ])
  expect(seen).toEqual([{ key: 'chat:1', revision: 1, epoch: 1 }])
  stop()
})

it('listDrafts público não apresenta expirados e mantém isolamento por conta', async () => {
  const { listDrafts } = await import('./draftRepository')
  await saveDraft(scope, input, null, codec)
  expect(await listDrafts(scope)).toHaveLength(1)
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(input.expiresAt))
  expect(await listDrafts(scope)).toEqual([])
})
it('falha de subscriber local não transforma commit confirmado em falha', async () => {
  const stop = subscribeDraftChanges(() => {
    throw new Error('UI indisponível')
  })
  await expect(repo.saveDraft(scope, input, null, codec)).resolves.toMatchObject({ revision: 1 })
  stop()
})

it('captura payload antes dos awaits mesmo quando o codec retorna a mesma referência', async () => {
  const payload = { text: 'original' }
  const identity: DraftCodec<{ text: string }> = {
    decode: (value) => value as { text: string },
    encode: (value) => value,
  }
  const saving = repo.saveDraft(scope, { ...input, payload }, null, identity)
  payload.text = 'alterado'
  await saving
  expect((await repo.readDraft(scope, input.resourceKey, identity))?.payload).toEqual({
    text: 'original',
  })
})

it('captura também a chave e os tempos antes dos awaits', async () => {
  const mutable = { ...input, payload: { text: 'original' } }
  const saving = repo.saveDraft(scope, mutable, null, codec)
  mutable.resourceKey = 'outra-chave'
  mutable.expiresAt = '2035-01-01T00:00:00Z'
  await saving
  expect((await repo.readDraft(scope, input.resourceKey, codec))?.resourceKey).toBe(
    input.resourceKey,
  )
  expect(await repo.readDraft(scope, 'outra-chave', codec)).toBeNull()
})
it('a lista recusa dono ou chave incoerente em registro do próprio prefixo', async () => {
  await db.withOwnerTransaction(scope, ['drafts'], 'readwrite', async (tx) => {
    tx.objectStore('drafts').put({ ...input, ownerId: 'b', schemaVersion: 1, revision: 1 }, [
      'a',
      input.resourceKey,
    ])
  })
  await expect(repo.listDrafts(scope)).rejects.toMatchObject({ code: 'invalid_schema' })
})

it('wrapper captura chave, tempos e payload antes da abertura deliberadamente atrasada', async () => {
  const module = await import('./localDatabase')
  const originalOpen = module.openLocalDatabase
  let release!: () => void
  const opening = new Promise<void>((resolve) => {
    release = resolve
  })
  vi.spyOn(module, 'openLocalDatabase').mockImplementationOnce(async () => {
    await opening
    return originalOpen()
  })
  const mutable = { ...input, payload: { text: 'original' } }
  const pending = saveDraft(scope, mutable, null, codec)
  mutable.resourceKey = 'changed-key'
  mutable.kind = 'evidence' as typeof mutable.kind
  mutable.payload.text = 'changed'
  mutable.updatedAt = '2026-12-05T12:00:00.000Z'
  mutable.expiresAt = '2027-01-04T12:00:00.000Z'
  expect(await repo.readDraft(scope, input.resourceKey, codec)).toBeNull()
  release()
  await pending
  expect(await repo.readDraft(scope, input.resourceKey, codec)).toEqual({
    ...input,
    payload: { text: 'original' },
    ownerId: 'a',
    schemaVersion: 1,
    revision: 1,
  })
  expect(await repo.readDraft(scope, 'changed-key', codec)).toBeNull()
})
it.each([
  'readDraft',
  'saveDraft',
  'discardDraft',
  'listDrafts',
  'readOperation',
  'prepareOperation',
  'settleOperation',
  'listOperations',
] as const)('wrapper %s captura scope antes da abertura atrasada', async (name) => {
  const module = await import('./localDatabase')
  const originalOpen = module.openLocalDatabase
  const drafts = await import('./draftRepository')
  const operations = await import('./pendingOperations')
  const op = {
    ownerId: 'a',
    kind: 'evidence' as const,
    resourceKey: 'mission:1:evidence',
    operationId: 'op-1',
    requestBody: { evidence: 'original' },
    fingerprint: 'body',
    state: 'unknown' as const,
    createdAt: '2026-12-04T12:00:00.000Z',
  }
  await repo.saveDraft(scope, input, null, codec)
  await new operations.PendingOperations(db).prepareOperation(scope, op)
  let release!: () => void
  const opening = new Promise<void>((resolve) => {
    release = resolve
  })
  vi.spyOn(module, 'openLocalDatabase').mockImplementationOnce(async () => {
    await opening
    return originalOpen()
  })
  const mutableScope = { ...scope }
  const actions = {
    readDraft: () => drafts.readDraft(mutableScope, input.resourceKey, codec),
    saveDraft: () =>
      drafts.saveDraft(mutableScope, { ...input, payload: { text: 'novo' } }, 1, codec),
    discardDraft: () => drafts.discardDraft(mutableScope, input.resourceKey, 1),
    listDrafts: () => drafts.listDrafts(mutableScope),
    readOperation: () => operations.readOperation(mutableScope, 'op-1'),
    prepareOperation: () => operations.prepareOperation(mutableScope, op),
    settleOperation: () => operations.settleOperation(mutableScope, 'op-1'),
    listOperations: () => operations.listOperations(mutableScope),
  }
  const pending = actions[name]()
  mutableScope.accountId = 'b'
  mutableScope.sessionId = 'b'
  mutableScope.epoch = 2
  mutableScope.offlineUntil = '2036-01-01T00:00:00Z'
  release()
  await pending
  expect(await db.readActiveSession()).toEqual(scope)
})

it('expirar→reabrir→duas abas: só uma criação explícita substitui e operação desconhecida permanece', async () => {
  const { PendingOperations } = await import('./pendingOperations')
  const operations = new PendingOperations(db)
  const operation = {
    ownerId: 'a',
    kind: 'evidence' as const,
    resourceKey: 'mission:1:evidence',
    operationId: 'keep-op',
    requestBody: { evidence: 'corpo exato' },
    fingerprint: 'same-body',
    state: 'unknown' as const,
    createdAt: '2020-01-01T00:00:00Z',
  }
  await operations.prepareOperation(scope, operation)
  await repo.saveDraft(scope, input, null, codec)
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(input.expiresAt))
  db.close()
  db = await openLocalDatabase(factory)
  repo = new DraftRepository(db)
  const otherDb = await openLocalDatabase(factory)
  const other = new DraftRepository(otherDb)
  expect(await repo.readDraft(scope, input.resourceKey, codec)).toBeNull()
  expect(await other.listDrafts(scope)).toEqual([])
  const fresh = { ...input, updatedAt: input.expiresAt, expiresAt: '2027-02-02T12:00:00.000Z' }
  const results = await Promise.allSettled([
    repo.saveDraft(scope, { ...fresh, payload: { text: 'aba A' } }, null, codec),
    other.saveDraft(scope, { ...fresh, payload: { text: 'aba B' } }, null, codec),
  ])
  expect(results[0]).toMatchObject({
    status: 'fulfilled',
    value: { revision: 2, payload: { text: 'aba A' } },
  })
  expect(results[1]).toMatchObject({ status: 'rejected', reason: { code: 'revision_conflict' } })
  expect((await repo.readDraft(scope, input.resourceKey, codec))?.payload).toEqual({
    text: 'aba A',
  })
  expect(await new PendingOperations(db).readOperation(scope, 'keep-op')).toEqual(operation)
  otherDb.close()
})
