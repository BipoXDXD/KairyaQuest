import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openLocalDatabase, type LocalDatabase } from './localDatabase'
import { DraftRepository, saveDraft, discardDraft, readDraft } from './draftRepository'
import { requestResult } from './codecs'
import { clearOwnerAndQueueRevocation } from './localSessionBridge'

const scope = {
  accountId: 'revision-owner-a',
  sessionId: 'session-a',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const b = { ...scope, accountId: 'revision-owner-b', sessionId: 'session-b', epoch: 2 }
const key = 'opaque-resource'
const watermarkKey = [scope.accountId, 'draft_revision', key]
const codec = {
  decode(value: unknown) {
    if (
      typeof value !== 'object' ||
      value === null ||
      !('text' in value) ||
      typeof value.text !== 'string'
    )
      throw new Error('invalid text')
    return { text: value.text }
  },
  encode: (value: { text: string }) => value,
}
const input = {
  kind: 'tutor-message' as const,
  resourceKey: key,
  payload: { text: 'original' },
  updatedAt: '2026-12-05T12:00:00.000Z',
  expiresAt: '2027-01-04T12:00:00.000Z',
}
let db: LocalDatabase
let otherDb: LocalDatabase
let repo: DraftRepository
let other: DraftRepository
beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(input.updatedAt))
  db = await openLocalDatabase()
  await db.activateSession(scope)
  otherDb = await openLocalDatabase()
  repo = new DraftRepository(db)
  other = new DraftRepository(otherDb)
})
afterEach(() => {
  db.close()
  otherDb.close()
  vi.unstubAllGlobals()
})
async function watermark() {
  return db.withOwnerTransaction(scope, [], 'readonly', async (tx) => {
    const cursor = await requestResult(tx.objectStore('local_session').openCursor(watermarkKey))
    return cursor === null ? { exists: false } : { exists: true, value: cursor.value as unknown }
  })
}
async function seedLegacy(revision: number) {
  await db.withOwnerTransaction(scope, ['drafts'], 'readwrite', async (tx) => {
    await requestResult(
      tx
        .objectStore('drafts')
        .put({ ...input, ownerId: scope.accountId, schemaVersion: 1, revision }, [
          scope.accountId,
          key,
        ]),
    )
  })
}
async function seedWatermark(value: unknown) {
  await db.withOwnerTransaction(scope, [], 'readwrite', async (tx) => {
    await requestResult(tx.objectStore('local_session').put(value, watermarkKey))
  })
}

describe('revisão monotônica por namespace/chave', () => {
  it('duas conexões: confirmação antiga recusa ABA após descartar e recriar, preservando texto novo', async () => {
    const selected = await repo.saveDraft(scope, input, null, codec)
    await other.discardDraft(scope, key, selected.revision)
    const recreated = await other.saveDraft(
      scope,
      { ...input, payload: { text: 'NOVO' } },
      null,
      codec,
    )
    const staleDiscard = repo.discardDraft(scope, key, selected.revision)
    await expect(staleDiscard).rejects.toMatchObject({ code: 'revision_conflict' })
    expect(recreated.revision).toBe(2)
    expect((await repo.readDraft(scope, key, codec))?.payload).toEqual({ text: 'NOVO' })
    expect(await watermark()).toEqual({ exists: true, value: 2 })
  })
  it('wrappers continuam a sequência após duas recriações, sem reutilizar revisão antiga', async () => {
    const first = await saveDraft(scope, input, null, codec)
    await discardDraft(scope, key, first.revision)
    const second = await saveDraft(scope, { ...input, payload: { text: 'segundo' } }, null, codec)
    await discardDraft(scope, key, second.revision)
    const third = await saveDraft(scope, { ...input, payload: { text: 'terceiro' } }, null, codec)
    expect([first.revision, second.revision, third.revision]).toEqual([1, 2, 3])
    await expect(discardDraft(scope, key, second.revision)).rejects.toMatchObject({
      code: 'revision_conflict',
    })
    expect((await readDraft(scope, key, codec))?.payload.text).toBe('terceiro')
  })
  it('somente um descarte concorrente vence e recriação avança sobre o piso retido', async () => {
    await repo.saveDraft(scope, input, null, codec)
    const results = await Promise.allSettled([
      repo.discardDraft(scope, key, 1),
      other.discardDraft(scope, key, 1),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((r) => r.status === 'rejected')).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ code: 'revision_conflict' }) }),
    ])
    expect(await watermark()).toEqual({ exists: true, value: 1 })
    expect((await other.saveDraft(scope, input, null, codec)).revision).toBe(2)
  })
  it('expirar substitui sem excluir o watermark, inclusive depois de recriação anterior', async () => {
    await repo.saveDraft(scope, input, null, codec)
    await repo.discardDraft(scope, key, 1)
    await other.saveDraft(scope, input, null, codec)
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(input.expiresAt))
    expect(await repo.listDrafts(scope)).toEqual([])
    expect(await repo.readDraft(scope, key, codec)).toBeNull()
    expect(await watermark()).toEqual({ exists: true, value: 2 })
    const fresh = {
      ...input,
      updatedAt: input.expiresAt,
      expiresAt: '2027-02-03T12:00:00.000Z',
      payload: { text: 'após expirar' },
    }
    expect((await repo.saveDraft(scope, fresh, null, codec)).revision).toBe(3)
    await expect(other.discardDraft(scope, key, 2)).rejects.toMatchObject({
      code: 'revision_conflict',
    })
    expect((await repo.readDraft(scope, key, codec))?.payload.text).toBe('após expirar')
  })
  it.each(['save', 'discard'] as const)(
    'registro legado sem watermark adota revisão como piso no %s',
    async (action) => {
      await seedLegacy(7)
      expect(await watermark()).toEqual({ exists: false })
      if (action === 'save') {
        expect((await repo.saveDraft(scope, input, 7, codec)).revision).toBe(8)
      } else {
        await repo.discardDraft(scope, key, 7)
        expect(await watermark()).toEqual({ exists: true, value: 7 })
        expect((await other.saveDraft(scope, input, null, codec)).revision).toBe(8)
      }
      expect(await watermark()).toEqual({ exists: true, value: 8 })
    },
  )
  it.each([2, 9])(
    'piso válido %s nunca reduz a revisão já observada no registro legado',
    async (floor) => {
      await seedLegacy(7)
      await seedWatermark(floor)
      const saved = await repo.saveDraft(scope, input, 7, codec)
      expect(saved.revision).toBe(floor === 2 ? 8 : 10)
      expect(await watermark()).toEqual({ exists: true, value: floor === 2 ? 8 : 10 })
    },
  )
  it.each([undefined, null, 0, -1, 1.5, '7', {}, Number.MAX_SAFE_INTEGER + 1])(
    'metadata presente inválida %j não é tratada como ausência',
    async (value) => {
      await seedWatermark(value)
      await expect(repo.saveDraft(scope, input, null, codec)).rejects.toMatchObject({
        code: 'invalid_schema',
      })
      expect(await repo.readDraft(scope, key, codec)).toBeNull()
      await seedLegacy(7)
      await expect(other.discardDraft(scope, key, 7)).rejects.toMatchObject({
        code: 'invalid_schema',
      })
      expect((await repo.readDraft(scope, key, codec))?.revision).toBe(7)
      expect(await watermark()).toEqual({ exists: true, value })
    },
  )
  it('overflow recusa nova revisão sem alterar draft nem contador e preserva piso após descarte', async () => {
    await seedLegacy(Number.MAX_SAFE_INTEGER)
    await expect(
      repo.saveDraft(scope, input, Number.MAX_SAFE_INTEGER, codec),
    ).rejects.toMatchObject({ code: 'invalid_schema' })
    expect(await watermark()).toEqual({ exists: false })
    expect((await repo.readDraft(scope, key, codec))?.revision).toBe(Number.MAX_SAFE_INTEGER)
    await repo.discardDraft(scope, key, Number.MAX_SAFE_INTEGER)
    await expect(other.saveDraft(scope, input, null, codec)).rejects.toMatchObject({
      code: 'invalid_schema',
    })
    expect(await watermark()).toEqual({ exists: true, value: Number.MAX_SAFE_INTEGER })
    expect(await repo.readDraft(scope, key, codec)).toBeNull()
  })
  it('quota ao gravar draft desfaz também o watermark já escrito', async () => {
    await repo.saveDraft(scope, input, null, codec)
    const original = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      if (this.name === 'drafts') throw new DOMException('quota', 'QuotaExceededError')
      return original.apply(this, args)
    })
    await expect(
      other.saveDraft(scope, { ...input, payload: { text: 'não salvo' } }, 1, codec),
    ).rejects.toMatchObject({ code: 'quota_exceeded' })
    spy.mockRestore()
    expect(await watermark()).toEqual({ exists: true, value: 1 })
    expect((await repo.readDraft(scope, key, codec))?.payload.text).toBe('original')
    expect((await repo.saveDraft(scope, input, 1, codec)).revision).toBe(2)
  })
  it('quota ao gravar metadata não apaga rascunho legado no descarte', async () => {
    await seedLegacy(7)
    const original = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      if (
        this.name === 'local_session' &&
        Array.isArray(args[1]) &&
        args[1][1] === 'draft_revision'
      )
        throw new DOMException('quota', 'QuotaExceededError')
      return original.apply(this, args)
    })
    await expect(repo.discardDraft(scope, key, 7)).rejects.toMatchObject({ code: 'quota_exceeded' })
    expect(await watermark()).toEqual({ exists: false })
    expect((await other.readDraft(scope, key, codec))?.payload.text).toBe('original')
  })
  it('aborto após delete request reverte draft legado e criação do watermark', async () => {
    await seedLegacy(7)
    const original = IDBObjectStore.prototype.delete
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (
      this: IDBObjectStore,
      key,
    ) {
      const request = original.call(this, key)
      if (this.name === 'drafts')
        request.addEventListener('success', () => this.transaction.abort())
      return request
    })
    await expect(repo.discardDraft(scope, key, 7)).rejects.toMatchObject({
      code: 'transaction_aborted',
    })
    expect(await watermark()).toEqual({ exists: false })
    expect((await other.readDraft(scope, key, codec))?.revision).toBe(7)
  })
  it('aborto após put request não anuncia nem persiste revisão/metadados parciais', async () => {
    await seedLegacy(7)
    const original = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      const request = original.apply(this, args)
      if (this.name === 'drafts')
        request.addEventListener('success', () => this.transaction.abort())
      return request
    })
    await expect(
      repo.saveDraft(scope, { ...input, payload: { text: 'não confirmado' } }, 7, codec),
    ).rejects.toMatchObject({ code: 'transaction_aborted' })
    expect(await watermark()).toEqual({ exists: false })
    expect((await other.readDraft(scope, key, codec))?.payload.text).toBe('original')
  })
  it('logout limpa watermark e namespace A sem tocar B; época nova protege diálogo antigo', async () => {
    const selected = await repo.saveDraft(scope, input, null, codec)
    await repo.discardDraft(scope, key, selected.revision)
    await repo.saveDraft(scope, input, null, codec)
    await db.activateSession(b)
    await other.saveDraft(b, { ...input, payload: { text: 'B intacto' } }, null, codec)
    await clearOwnerAndQueueRevocation(scope, null, db)
    expect(await db.readActiveSession()).toEqual(b)
    const raw = await requestResult(indexedDB.open('kairyaquest-local'))
    try {
      const tx = raw.transaction(['local_session', 'drafts'])
      expect(
        await requestResult(
          tx
            .objectStore('local_session')
            .getAllKeys(IDBKeyRange.bound([scope.accountId], [scope.accountId, []])),
        ),
      ).toEqual([])
      expect(
        await requestResult(
          tx
            .objectStore('drafts')
            .getAllKeys(IDBKeyRange.bound([scope.accountId], [scope.accountId, []])),
        ),
      ).toEqual([])
      const bWatermark = await requestResult(
        raw
          .transaction('local_session')
          .objectStore('local_session')
          .get([b.accountId, 'draft_revision', key]),
      )
      expect(bWatermark).toBe(1)
    } finally {
      raw.close()
    }
    expect((await other.readDraft(b, key, codec))?.payload.text).toBe('B intacto')
    const freshScope = { ...scope, sessionId: 'session-new-a', epoch: 4 }
    await db.activateSession(freshScope)
    expect(
      (
        await repo.saveDraft(
          freshScope,
          { ...input, payload: { text: 'A novo namespace' } },
          null,
          codec,
        )
      ).revision,
    ).toBe(1)
    await expect(other.discardDraft(scope, key, selected.revision)).rejects.toMatchObject({
      code: 'stale_session',
    })
    expect((await repo.readDraft(freshScope, key, codec))?.payload.text).toBe('A novo namespace')
  })
})
