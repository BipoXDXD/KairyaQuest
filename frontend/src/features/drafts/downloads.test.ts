import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { requestResult } from '../../shared/storage/codecs'
import * as draftStorage from '../../shared/storage/draftRepository'
import { flushLocalWrites } from '../../shared/storage/localSessionBridge'
import { applySync, recordReview, saveDownload } from '../flashcards'
import { removeLocalDownloads } from './downloads'
const scope = { accountId: 'a', sessionId: 'sa', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' }
let db: LocalDatabase
beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openLocalDatabase()
  await db.activateSession(scope)
  await db.withOwnerTransaction(scope, ['downloaded_decks'], 'readwrite', async (tx) => {
    await requestResult(tx.objectStore('downloaded_decks').put({ data: 'a' }, ['a', 'deck']))
    await requestResult(tx.objectStore('downloaded_decks').put({ data: 'b' }, ['b', 'deck']))
  })
})
afterEach(() => {
  db.close()
  vi.unstubAllGlobals()
})
async function count(store: 'downloaded_decks' | 'review_events') {
  return db.withOwnerTransaction(scope, [store], 'readonly', async (tx) =>
    requestResult(tx.objectStore(store).count()),
  )
}
describe('remoção explícita de downloads', () => {
  it('remove só downloads do owner quando não há revisão, preservando outra conta', async () => {
    await removeLocalDownloads(scope, 1)
    const values = await db.withOwnerTransaction(
      scope,
      ['downloaded_decks'],
      'readonly',
      async (tx) => requestResult<unknown[]>(tx.objectStore('downloaded_decks').getAll()),
    )
    expect(values).toEqual([{ data: 'b' }])
  })
  it('evento inserido após resumo impede remoção e permanece intacto', async () => {
    await db.withOwnerTransaction(scope, ['review_events'], 'readwrite', async (tx) => {
      await requestResult(
        tx
          .objectStore('review_events')
          .put({ state: 'unrecognized', answer: 'keep' }, ['a', 'event']),
      )
    })
    await expect(removeLocalDownloads(scope, 1)).rejects.toMatchObject({ code: 'pending_reviews' })
    expect(await count('downloaded_decks')).toBe(2)
    expect(await count('review_events')).toBe(1)
  })
  it('download novo desde resumo provoca conflito sem remover nenhum', async () => {
    await db.withOwnerTransaction(scope, ['downloaded_decks'], 'readwrite', async (tx) => {
      await requestResult(tx.objectStore('downloaded_decks').put({}, ['a', 'new']))
    })
    await expect(removeLocalDownloads(scope, 1)).rejects.toMatchObject({
      code: 'revision_conflict',
    })
    expect(await count('downloaded_decks')).toBe(3)
  })
  it('abort depois de delete request faz rollback e propaga falha', async () => {
    const original = IDBObjectStore.prototype.delete
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (
      this: IDBObjectStore,
      key,
    ) {
      const result = original.call(this, key)
      if (this.name === 'downloaded_decks')
        result.addEventListener('success', () => this.transaction.abort())
      return result
    })
    await expect(removeLocalDownloads(scope, 1)).rejects.toMatchObject({
      code: 'transaction_aborted',
    })
    expect(await count('downloaded_decks')).toBe(2)
  })
  it('revisão de outra conta não bloqueia nem é removida com os downloads atuais', async () => {
    await db.withOwnerTransaction(scope, ['review_events'], 'readwrite', async (tx) => {
      await requestResult(tx.objectStore('review_events').put({ keep: true }, ['b', 'event']))
    })
    await removeLocalDownloads(scope, 1)
    expect(await count('downloaded_decks')).toBe(1)
    expect(await count('review_events')).toBe(1)
  })
  it('scope antigo não pode remover dados após outra sessão ser ativada', async () => {
    await db.activateSession({ ...scope, sessionId: 'new-session', epoch: 2 })
    await expect(removeLocalDownloads(scope, 1)).rejects.toMatchObject({ code: 'stale_session' })
    const current = { ...scope, sessionId: 'new-session', epoch: 2 }
    expect(
      await db.withOwnerTransaction(current, ['downloaded_decks'], 'readonly', async (tx) =>
        requestResult(tx.objectStore('downloaded_decks').count()),
      ),
    ).toBe(2)
  })
  it('flush aguarda a gravação registrada antes de abrir IDB e até o commit', async () => {
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const opening = new Promise<void>((resolve) => {
      entered = resolve
    })
    const original = draftStorage.withLocalDatabase
    vi.spyOn(draftStorage, 'withLocalDatabase').mockImplementation(async (run) => {
      entered()
      await gate
      return original(run)
    })
    const removal = removeLocalDownloads(scope, 1)
    await opening
    let flushed = false
    const flush = flushLocalWrites(scope, db).then(() => {
      flushed = true
    })
    await db.withOwnerTransaction(scope, [], 'readonly', async () => undefined)
    expect(flushed).toBe(false)
    release()
    await removal
    await flush
    expect(flushed).toBe(true)
    expect(await count('downloaded_decks')).toBe(1)
  })
  it('permite remover downloads com recibo confirmado preservando historico e bloqueia em pendencia ou conflito', async () => {
    await db.withOwnerTransaction(scope, ['downloaded_decks'], 'readwrite', async (tx) => {
      await requestResult(tx.objectStore('downloaded_decks').delete(['a', 'deck']))
    })
    await saveDownload(scope, {
      schema_version: 1,
      schedule_version: 1,
      account_id: 'a',
      generated_at: '2026-12-04T10:00:00Z',
      deck: {
        id: 7,
        title: 'Baralho 7',
        mission_id: null,
        content_version: 1,
        created_at: '2026-12-04T09:00:00Z',
        updated_at: '2026-12-04T09:00:00Z',
      },
      cards: [
        {
          id: 70,
          deck_id: 7,
          question: 'P',
          answer: 'R',
          subject: 'S',
          content_version: 1,
          review_version: 0,
          step: 0,
          due_at: '2026-12-04T10:00:00Z',
          created_at: '2026-12-04T09:00:00Z',
          last_reviewed_at: null,
        },
      ],
    })
    const ev = await recordReview(scope, 70, 'remembered', '2026-12-04T11:00:00Z')
    await expect(removeLocalDownloads(scope, 1)).rejects.toMatchObject({ code: 'pending_reviews' })

    await applySync(scope, {
      schema_version: 1,
      schedule_version: 1,
      generated_at: '2026-12-04T12:00:00Z',
      results: [
        {
          operation_id: ev.operation_id,
          card_id: 70,
          status: 'applied',
          reason: null,
          effective_at: '2026-12-04T11:00:00Z',
          received_at: '2026-12-04T12:00:00Z',
        },
      ],
      cards: [
        {
          id: 70,
          deck_id: 7,
          question: 'P',
          answer: 'R',
          subject: 'S',
          content_version: 1,
          review_version: 1,
          step: 1,
          due_at: '2026-12-05T11:00:00Z',
          created_at: '2026-12-04T09:00:00Z',
          last_reviewed_at: '2026-12-04T11:00:00Z',
        },
      ],
    })

    await removeLocalDownloads(scope, 1)
    expect(await count('downloaded_decks')).toBe(1)
    expect(await count('review_events')).toBe(1)
  })
  it('concorrencia entre recordReview e removeLocalDownloads preserva revisao sem apagar para liberar espaco', async () => {
    await db.withOwnerTransaction(scope, ['downloaded_decks'], 'readwrite', async (tx) => {
      await requestResult(tx.objectStore('downloaded_decks').delete(['a', 'deck']))
    })
    await saveDownload(scope, {
      schema_version: 1,
      schedule_version: 1,
      account_id: 'a',
      generated_at: '2026-12-04T10:00:00Z',
      deck: {
        id: 8,
        title: 'Baralho 8',
        mission_id: null,
        content_version: 1,
        created_at: '2026-12-04T09:00:00Z',
        updated_at: '2026-12-04T09:00:00Z',
      },
      cards: [
        {
          id: 80,
          deck_id: 8,
          question: 'P',
          answer: 'R',
          subject: 'S',
          content_version: 1,
          review_version: 0,
          step: 0,
          due_at: '2026-12-04T10:00:00Z',
          created_at: '2026-12-04T09:00:00Z',
          last_reviewed_at: null,
        },
      ],
    })

    const [reviewOutcome, removalOutcome] = await Promise.allSettled([
      recordReview(scope, 80, 'again', '2026-12-04T11:00:00Z'),
      removeLocalDownloads(scope, 1),
    ])

    if (reviewOutcome.status === 'fulfilled') {
      expect(removalOutcome.status).toBe('rejected')
      expect(await count('review_events')).toBe(1)
      expect(await count('downloaded_decks')).toBe(2)
    } else {
      expect(removalOutcome.status).toBe('fulfilled')
      expect(await count('review_events')).toBe(0)
      expect(await count('downloaded_decks')).toBe(1)
    }
  })
})
