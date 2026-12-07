import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionScope } from '../types/account'
import { openLocalDatabase } from './localDatabase'
import { loadSnapshot, saveSnapshot } from './snapshotCache'

vi.stubGlobal('IDBKeyRange', IDBKeyRange)

const scopeA: SessionScope = {
  accountId: 'account-a',
  sessionId: 'session-a',
  epoch: 1,
  offlineUntil: '2035-12-05T00:00:00.000Z',
}

const scopeB: SessionScope = {
  accountId: 'account-b',
  sessionId: 'session-b',
  epoch: 2,
  offlineUntil: '2035-12-06T00:00:00.000Z',
}

function isStringPayload(value: unknown): { title: string } | null {
  if (
    typeof value === 'object' &&
    value !== null &&
    'title' in value &&
    typeof value.title === 'string'
  ) {
    return { title: value.title }
  }
  return null
}

describe('snapshotCache (IndexedDB v2 privado)', () => {
  let factory: IDBFactory

  beforeEach(() => {
    factory = new IDBFactory()
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-07T12:00:00.000Z'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('salva e carrega snapshot tipado escopado por conta e usa default syncedAt', async () => {
    const db = await openLocalDatabase(factory)
    await db.activateSession(scopeA)

    const saved = await saveSnapshot(scopeA, 'subjects', { title: 'Álgebra' }, undefined, db)
    expect(saved).toBe(true)

    const loaded = await loadSnapshot(scopeA, 'subjects', isStringPayload, db)
    expect(loaded?.payload).toEqual({ title: 'Álgebra' })
    expect(loaded?.syncedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    db.close()
  })

  it('isola snapshots entre contas e limpa no logout (clearOwnerAndQueueRevocation)', async () => {
    const db = await openLocalDatabase(factory)
    await db.activateSession(scopeA)
    await saveSnapshot(scopeA, 'headquarters', { title: 'QG A' }, '2026-12-07T11:00:00.000Z', db)

    await db.activateSession(scopeB)
    await expect(loadSnapshot(scopeB, 'headquarters', isStringPayload, db)).resolves.toBeNull()
    await saveSnapshot(scopeB, 'headquarters', { title: 'QG B' }, '2026-12-07T11:05:00.000Z', db)

    await db.clearOwnerAndQueueRevocation(scopeB, null)
    const scopeB2: SessionScope = { ...scopeB, epoch: 4 }
    await db.activateSession(scopeB2)
    await expect(loadSnapshot(scopeB2, 'headquarters', isStringPayload, db)).resolves.toBeNull()
    db.close()
  })

  it('rejeita silenciosamente payload acima do teto de bytes ou timestamp inválido', async () => {
    const db = await openLocalDatabase(factory)
    await db.activateSession(scopeA)

    const huge = { title: 'x'.repeat(600 * 1024) }
    await expect(saveSnapshot(scopeA, 'journal', huge, undefined, db)).resolves.toBe(false)
    await expect(
      saveSnapshot(scopeA, 'journal', { title: 'ok' }, 'data-invalida', db),
    ).resolves.toBe(false)
    await expect(loadSnapshot(scopeA, 'journal', isStringPayload, db)).resolves.toBeNull()
    db.close()
  })

  it('retorna null quando snapshot tem metadados inválidos, dono diferente ou falha no validador', async () => {
    const db = await openLocalDatabase(factory)
    await db.activateSession(scopeA)

    await db.withOwnerTransaction(scopeA, ['cached_snapshots'], 'readwrite', async (tx) => {
      tx.objectStore('cached_snapshots').put(
        {
          schema_version: 2,
          owner_id: scopeA.accountId,
          key: 'campaigns',
          synced_at: '2026-12-07T11:00:00.000Z',
          payload: { title: 'v2' },
        },
        [scopeA.accountId, 'campaigns'],
      )
    })
    await expect(loadSnapshot(scopeA, 'campaigns', isStringPayload, db)).resolves.toBeNull()

    await db.withOwnerTransaction(scopeA, ['cached_snapshots'], 'readwrite', async (tx) => {
      tx.objectStore('cached_snapshots').put(
        {
          schema_version: 1,
          owner_id: scopeB.accountId,
          key: 'campaigns',
          synced_at: '2026-12-07T11:00:00.000Z',
          payload: { title: 'outro-dono' },
        },
        [scopeA.accountId, 'campaigns'],
      )
    })
    await expect(loadSnapshot(scopeA, 'campaigns', isStringPayload, db)).resolves.toBeNull()

    await db.withOwnerTransaction(scopeA, ['cached_snapshots'], 'readwrite', async (tx) => {
      tx.objectStore('cached_snapshots').put(
        {
          schema_version: 1,
          owner_id: scopeA.accountId,
          key: 'subjects',
          synced_at: '2026-12-07T11:00:00.000Z',
          payload: { title: 'chave-errada' },
        },
        [scopeA.accountId, 'campaigns'],
      )
    })
    await expect(loadSnapshot(scopeA, 'campaigns', isStringPayload, db)).resolves.toBeNull()

    await saveSnapshot(scopeA, 'campaigns', { title: 123 }, '2026-12-07T11:00:00.000Z', db)
    await expect(loadSnapshot(scopeA, 'campaigns', isStringPayload, db)).resolves.toBeNull()
    db.close()
  })

  it('retorna false/null sem lançar quando usa IndexedDB padrão indisponível ou fechado', async () => {
    const originalIdb = globalThis.indexedDB
    vi.stubGlobal('indexedDB', undefined)
    try {
      await expect(saveSnapshot(scopeA, 'headquarters', { title: 'sem idb' })).resolves.toBe(false)
      await expect(loadSnapshot(scopeA, 'headquarters', isStringPayload)).resolves.toBeNull()
    } finally {
      vi.stubGlobal('indexedDB', originalIdb)
    }

    vi.stubGlobal('indexedDB', factory)
    try {
      const db = await openLocalDatabase(factory)
      await db.activateSession(scopeA)
      db.close()
      await expect(
        saveSnapshot(scopeA, 'headquarters', { title: 'global' }, '2026-12-07T11:10:00.000Z'),
      ).resolves.toBe(true)
      const loaded = await loadSnapshot(scopeA, 'headquarters', isStringPayload)
      expect(loaded).toEqual({
        payload: { title: 'global' },
        syncedAt: '2026-12-07T11:10:00.000Z',
      })
    } finally {
      vi.stubGlobal('indexedDB', originalIdb)
    }
  })
})
