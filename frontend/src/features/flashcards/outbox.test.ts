import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import type { SessionScope } from '../../shared/types/account'
import {
  MAX_SYNC_BATCH_SIZE,
  SyncBlockedByUpdateError,
  buildSyncBatches,
  discardLocalConflict,
  listConflicts,
  listOutbox,
  syncPendingReviews,
} from './outbox'
import { readDownloadedDeck, recordReview, removeDeckDownload, saveDownload } from './storage'
import type { CardRead, DeckSnapshot, ReviewEvent, SyncRead } from './types'

const scope: SessionScope = {
  accountId: 'user-1',
  sessionId: '11111111-1111-4111-8111-111111111111',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

function makeCard(overrides: Partial<CardRead> = {}): CardRead {
  return {
    id: 10,
    deck_id: 1,
    question: 'Pergunta',
    answer: 'Resposta',
    subject: 'Geral',
    content_version: 1,
    review_version: 0,
    step: 0,
    due_at: '2026-12-04T10:00:00Z',
    created_at: '2026-12-04T09:00:00Z',
    last_reviewed_at: null,
    ...overrides,
  }
}

function makeSnapshot(cards: CardRead[] = [makeCard()]): DeckSnapshot {
  return {
    schema_version: 1,
    schedule_version: 1,
    account_id: 'user-1',
    generated_at: '2026-12-04T10:00:00Z',
    deck: {
      id: 1,
      title: 'Baralho 1',
      mission_id: null,
      content_version: 1,
      created_at: '2026-12-04T09:00:00Z',
      updated_at: '2026-12-04T09:00:00Z',
    },
    cards,
  }
}

function makeActivity(initialFrozen = false): {
  port: ActivityPort
  starts: number
  releases: number
  setFrozen: (v: boolean) => void
} {
  let busy = false
  let frozen = initialFrozen
  let starts = 0
  let releases = 0
  return {
    get starts() {
      return starts
    },
    get releases() {
      return releases
    },
    setFrozen(v: boolean) {
      frozen = v
    },
    port: {
      getSnapshot(): ActivitySnapshot {
        return { revision: 1, busy, frozen }
      },
      subscribe() {
        return () => undefined
      },
      tryStart() {
        if (frozen || busy) return null
        starts++
        busy = true
        let released = false
        return () => {
          if (released) return
          released = true
          releases++
          busy = false
        }
      },
      tryFreeze() {
        return null
      },
    },
  }
}

let db: LocalDatabase

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openLocalDatabase()
  await db.activateSession(scope)
})

afterEach(() => {
  db.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('flashcards/outbox e coordenacao de atividade P5', () => {
  it('buildSyncBatches divide em lotes de ate 100 eventos', () => {
    const events: ReviewEvent[] = Array.from({ length: 205 }, (_, i) => ({
      operation_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      card_id: i + 1,
      expected_content_version: 1,
      expected_review_version: 0,
      result: 'remembered',
      reviewed_at: '2026-12-04T11:00:00Z',
    }))
    const batches = buildSyncBatches(events)
    expect(MAX_SYNC_BATCH_SIZE).toBe(100)
    expect(batches.map((b) => b.length)).toEqual([100, 100, 5])
  })

  it('syncPendingReviews respeita ActivityPort frozen antes de qualquer efeito ou rede', async () => {
    await saveDownload(scope, makeSnapshot())
    await recordReview(scope, 10, 'remembered', '2026-12-04T11:00:00Z')

    const activity = makeActivity(true)
    const sendBatch = vi.fn<() => Promise<SyncRead>>()

    await expect(syncPendingReviews(scope, activity.port, sendBatch)).rejects.toBeInstanceOf(
      SyncBlockedByUpdateError,
    )
    expect(sendBatch).not.toHaveBeenCalled()
    expect(activity.starts).toBe(0)
    expect(activity.releases).toBe(0)
    expect(await listOutbox(scope)).toHaveLength(1)
  })

  it('syncPendingReviews mantem busy durante rede e reconciliacao e libera em finally mesmo em erro', async () => {
    await saveDownload(scope, makeSnapshot())
    const ev = await recordReview(scope, 10, 'remembered', '2026-12-04T11:00:00Z')

    const activity = makeActivity(false)
    let busyDuringNetwork = false
    const summary = await syncPendingReviews(
      scope,
      activity.port,
      async (events, capturedScope) => {
        busyDuringNetwork = activity.port.getSnapshot().busy
        expect(capturedScope).toEqual(scope)
        expect(events).toEqual([ev])
        return {
          schema_version: 1,
          schedule_version: 1,
          generated_at: '2026-12-04T12:00:00Z',
          results: [
            {
              operation_id: ev.operation_id,
              card_id: 10,
              status: 'applied',
              reason: null,
              effective_at: '2026-12-04T11:00:00Z',
              received_at: '2026-12-04T12:00:00Z',
            },
          ],
          cards: [
            makeCard({ review_version: 1, step: 1, last_reviewed_at: '2026-12-04T11:00:00Z' }),
          ],
        }
      },
    )

    expect(busyDuringNetwork).toBe(true)
    expect(summary).toEqual({ confirmed: 1, conflicts: 0, pending: 0 })
    expect(activity.starts).toBe(1)
    expect(activity.releases).toBe(1)
    expect(activity.port.getSnapshot().busy).toBe(false)

    // Com outbox vazia, nao chama rede e libera normalmente.
    const emptySend = vi.fn<() => Promise<SyncRead>>()
    const idleSummary = await syncPendingReviews(scope, activity.port, emptySend)
    expect(emptySend).not.toHaveBeenCalled()
    expect(idleSummary).toEqual({ confirmed: 0, conflicts: 0, pending: 0 })
    expect(activity.starts).toBe(2)
    expect(activity.releases).toBe(2)

    // Em falha de rede, preserva evento original e libera em finally.
    await recordReview(scope, 10, 'again', '2026-12-04T12:10:00Z')
    await expect(
      syncPendingReviews(scope, activity.port, async () => {
        throw new Error('offline')
      }),
    ).rejects.toThrow('offline')
    expect(activity.releases).toBe(3)
    expect(activity.port.getSnapshot().busy).toBe(false)
    expect(await listOutbox(scope)).toHaveLength(1)
  })

  it('discardLocalConflict remove apenas o conflito selecionado e recalcula projecao do baralho', async () => {
    await saveDownload(scope, makeSnapshot([makeCard({ id: 10 }), makeCard({ id: 11 })]))
    const evConflict = await recordReview(scope, 10, 'remembered', '2026-12-04T11:00:00Z')
    const evKeepPending = await recordReview(scope, 11, 'remembered', '2026-12-04T11:01:00Z')

    await saveDownload(
      scope,
      makeSnapshot([
        makeCard({ id: 10, content_version: 2, review_version: 1, question: 'Editada' }),
        makeCard({ id: 11 }),
      ]),
    )

    expect(await listConflicts(scope)).toHaveLength(1)
    // Ignora operacao inexistente e eventos pendentes ainda validos.
    await discardLocalConflict(scope, '99999999-9999-4999-8999-999999999999')
    await discardLocalConflict(scope, evKeepPending.operation_id)
    expect(await listOutbox(scope)).toEqual([evKeepPending])

    await discardLocalConflict(scope, evConflict.operation_id)
    expect(await listConflicts(scope)).toEqual([])
    expect((await readDownloadedDeck(scope, 1))?.projected.cards[0]?.content_version).toBe(2)
    expect(await listOutbox(scope)).toEqual([evKeepPending])

    // Se o baralho ja nao estiver em cache, descarte de conflito nao falha.
    await saveDownload(
      scope,
      makeSnapshot([
        makeCard({ id: 10, content_version: 3, review_version: 2, question: 'v3' }),
        makeCard({ id: 11 }),
      ]),
    )
    const evConflict2 = await recordReview(scope, 10, 'again', '2026-12-04T12:00:00Z')
    await saveDownload(
      scope,
      makeSnapshot([
        makeCard({ id: 10, content_version: 4, review_version: 3, question: 'v4' }),
        makeCard({ id: 11 }),
      ]),
    )
    // Remove o pendente de 11 para isolar apenas o conflito em review_events,
    // depois remove cache local simulando ausencia de deck no descarte.
    await db.withOwnerTransaction(scope, ['downloaded_decks'], 'readwrite', async (tx) => {
      tx.objectStore('downloaded_decks').delete([scope.accountId, 'deck:1'])
    })
    await discardLocalConflict(scope, evConflict2.operation_id)
    expect(await listConflicts(scope)).toEqual([])
    await expect(removeDeckDownload(scope, 1)).rejects.toMatchObject({ code: 'pending_reviews' })
  })
})
