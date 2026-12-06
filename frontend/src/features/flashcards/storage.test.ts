import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestResult } from '../../shared/storage/codecs'
import * as draftStorage from '../../shared/storage/draftRepository'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { flushLocalWrites } from '../../shared/storage/localSessionBridge'
import type { SessionScope } from '../../shared/types/account'
import { listConflicts, listOutbox, listReviewReceipts } from './outbox'
import {
  applySync,
  listDownloadedDecks,
  readDownloadedDeck,
  recordReview,
  removeDeckDownload,
  saveDownload,
} from './storage'
import type { CardRead, DeckSnapshot, SyncRead } from './types'

const scopeA: SessionScope = {
  accountId: 'user-a',
  sessionId: '11111111-1111-4111-8111-111111111111',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const scopeB: SessionScope = {
  accountId: 'user-b',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 2,
  offlineUntil: '2035-01-01T00:00:00Z',
}

function makeCard(overrides: Partial<CardRead> = {}): CardRead {
  return {
    id: 10,
    deck_id: 1,
    question: 'Qual a complexidade de busca binaria?',
    answer: 'O(log n)',
    subject: 'Algoritmos',
    content_version: 1,
    review_version: 10,
    step: 0,
    due_at: '2026-12-04T10:00:00Z',
    created_at: '2026-12-04T09:00:00Z',
    last_reviewed_at: null,
    ...overrides,
  }
}

function makeSnapshot(overrides: Partial<DeckSnapshot> = {}): DeckSnapshot {
  return {
    schema_version: 1,
    schedule_version: 1,
    account_id: 'user-a',
    generated_at: '2026-12-04T10:00:00Z',
    deck: {
      id: 1,
      title: 'Algoritmos',
      mission_id: null,
      content_version: 1,
      created_at: '2026-12-04T09:00:00Z',
      updated_at: '2026-12-04T09:00:00Z',
    },
    cards: [makeCard()],
    ...overrides,
  }
}

let db: LocalDatabase

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openLocalDatabase()
  await db.activateSession(scopeA)
})

afterEach(() => {
  db.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('flashcards/storage e reconciliacao transacional', () => {
  it('base 10 + A e B pendentes + ack A(11) conserva base 11, B pendente e projecao 12', async () => {
    await saveDownload(scopeA, makeSnapshot())

    const eventA = await recordReview(scopeA, 10, 'remembered', '2026-12-04T11:00:00Z')
    const eventB = await recordReview(scopeA, 10, 'remembered', '2026-12-04T12:00:00Z')

    expect(eventA.expected_review_version).toBe(10)
    expect(eventB.expected_review_version).toBe(11)

    const beforeSync = await readDownloadedDeck(scopeA, 1)
    expect(beforeSync?.authoritative.cards[0]?.review_version).toBe(10)
    expect(beforeSync?.projected.cards[0]?.review_version).toBe(12)
    expect(beforeSync?.projected.cards[0]?.step).toBe(2)

    const ackA: SyncRead = {
      schema_version: 1,
      schedule_version: 1,
      generated_at: '2026-12-04T12:05:00Z',
      results: [
        {
          operation_id: eventA.operation_id,
          card_id: 10,
          status: 'applied',
          reason: null,
          effective_at: '2026-12-04T11:00:00Z',
          received_at: '2026-12-04T12:05:00Z',
        },
      ],
      cards: [
        makeCard({
          review_version: 11,
          step: 1,
          last_reviewed_at: '2026-12-04T11:00:00Z',
          due_at: '2026-12-05T11:00:00Z',
        }),
      ],
    }

    const summary = await applySync(scopeA, ackA)
    expect(summary).toEqual({ confirmed: 1, conflicts: 0, pending: 1 })

    const afterSync = await readDownloadedDeck(scopeA, 1)
    expect(afterSync?.authoritative.cards[0]?.review_version).toBe(11)
    expect(afterSync?.authoritative.cards[0]?.step).toBe(1)
    expect(afterSync?.projected.cards[0]?.review_version).toBe(12)
    expect(afterSync?.projected.cards[0]?.step).toBe(2)

    const outbox = await listOutbox(scopeA)
    expect(outbox).toEqual([eventB])

    const receipts = await listReviewReceipts(scopeA)
    expect(receipts.map((entry) => entry.receipt.operation_id)).toEqual([eventA.operation_id])
  })

  it('replay antigo apos base 12 nunca retrocede versao autoritativa nem perde recibo ou pendentes posteriores', async () => {
    await saveDownload(scopeA, makeSnapshot())
    const eventA = await recordReview(scopeA, 10, 'remembered', '2026-12-04T11:00:00Z')
    const eventB = await recordReview(scopeA, 10, 'remembered', '2026-12-04T12:00:00Z')

    await applySync(scopeA, {
      schema_version: 1,
      schedule_version: 1,
      generated_at: '2026-12-04T12:10:00Z',
      results: [
        {
          operation_id: eventA.operation_id,
          card_id: 10,
          status: 'applied',
          reason: null,
          effective_at: '2026-12-04T11:00:00Z',
          received_at: '2026-12-04T12:10:00Z',
        },
        {
          operation_id: eventB.operation_id,
          card_id: 10,
          status: 'applied',
          reason: null,
          effective_at: '2026-12-04T12:00:00Z',
          received_at: '2026-12-04T12:10:00Z',
        },
      ],
      cards: [
        makeCard({
          review_version: 12,
          step: 2,
          last_reviewed_at: '2026-12-04T12:00:00Z',
          due_at: '2026-12-07T12:00:00Z',
        }),
      ],
    })

    const eventC = await recordReview(scopeA, 10, 'remembered', '2026-12-04T13:00:00Z')
    expect(eventC.expected_review_version).toBe(12)

    const replayOld = await applySync(scopeA, {
      schema_version: 1,
      schedule_version: 1,
      generated_at: '2026-12-04T13:05:00Z',
      results: [
        {
          operation_id: eventA.operation_id,
          card_id: 10,
          status: 'applied',
          reason: null,
          effective_at: '2026-12-04T11:00:00Z',
          received_at: '2026-12-04T12:05:00Z',
        },
      ],
      cards: [
        makeCard({
          review_version: 11,
          step: 1,
          last_reviewed_at: '2026-12-04T11:00:00Z',
          due_at: '2026-12-05T11:00:00Z',
        }),
      ],
    })

    expect(replayOld).toEqual({ confirmed: 1, conflicts: 0, pending: 1 })
    const deck = await readDownloadedDeck(scopeA, 1)
    expect(deck?.authoritative.cards[0]?.review_version).toBe(12)
    expect(deck?.projected.cards[0]?.review_version).toBe(13)
    expect((await listOutbox(scopeA)).map((e) => e.operation_id)).toEqual([eventC.operation_id])
    expect(await listReviewReceipts(scopeA)).toHaveLength(2)
  })

  it('resposta parcial confirma apenas operacoes nomeadas e conserva eventos restantes', async () => {
    await saveDownload(scopeA, makeSnapshot())
    const eventA = await recordReview(scopeA, 10, 'remembered', '2026-12-04T11:00:00Z')
    const eventB = await recordReview(scopeA, 10, 'remembered', '2026-12-04T12:00:00Z')
    const eventC = await recordReview(scopeA, 10, 'again', '2026-12-04T13:00:00Z')

    const summary = await applySync(scopeA, {
      schema_version: 1,
      schedule_version: 1,
      generated_at: '2026-12-04T13:05:00Z',
      results: [
        {
          operation_id: eventA.operation_id,
          card_id: 10,
          status: 'applied',
          reason: null,
          effective_at: '2026-12-04T11:00:00Z',
          received_at: '2026-12-04T13:05:00Z',
        },
      ],
      cards: [makeCard({ review_version: 11, step: 1, last_reviewed_at: '2026-12-04T11:00:00Z' })],
    })

    expect(summary).toEqual({ confirmed: 1, conflicts: 0, pending: 2 })
    expect(await listOutbox(scopeA)).toEqual([eventB, eventC])
    expect((await readDownloadedDeck(scopeA, 1))?.projected.cards[0]?.review_version).toBe(13)
  })

  it('conteudo novo no download ou sync mantem corpo B em conflito local explicito sem apagar nem reescrever ID', async () => {
    await saveDownload(scopeA, makeSnapshot())
    const eventB = await recordReview(scopeA, 10, 'remembered', '2026-12-04T11:00:00Z')

    await saveDownload(
      scopeA,
      makeSnapshot({
        deck: {
          ...makeSnapshot().deck,
          content_version: 2,
          updated_at: '2026-12-04T11:30:00Z',
        },
        cards: [
          makeCard({
            question: 'Nova pergunta revisada',
            content_version: 2,
            review_version: 11,
            step: 0,
            due_at: '2026-12-04T11:30:00Z',
          }),
        ],
      }),
    )

    expect(await listOutbox(scopeA)).toEqual([])
    const conflicts = await listConflicts(scopeA)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]?.conflict_reason).toBe('content_changed')
    expect(conflicts[0]?.event).toEqual(eventB)

    const deck = await readDownloadedDeck(scopeA, 1)
    expect(deck?.authoritative.cards[0]?.content_version).toBe(2)
    expect(deck?.projected.cards[0]?.question).toBe('Nova pergunta revisada')
    expect(deck?.projected.cards[0]?.review_version).toBe(11)
  })

  it('recibo de conflito vindo do servidor sai da outbox mas permanece no historico local', async () => {
    await saveDownload(scopeA, makeSnapshot())
    const eventB = await recordReview(scopeA, 10, 'remembered', '2026-12-04T11:00:00Z')

    const summary = await applySync(scopeA, {
      schema_version: 1,
      schedule_version: 1,
      generated_at: '2026-12-04T12:00:00Z',
      results: [
        {
          operation_id: eventB.operation_id,
          card_id: 10,
          status: 'conflict',
          reason: 'content_changed',
          effective_at: null,
          received_at: '2026-12-04T12:00:00Z',
        },
      ],
      cards: [makeCard({ content_version: 2, review_version: 11, question: 'Editado' })],
    })

    expect(summary).toEqual({ confirmed: 0, conflicts: 1, pending: 0 })
    expect(await listOutbox(scopeA)).toEqual([])
    expect(await listConflicts(scopeA)).toEqual([])
    const receipts = await listReviewReceipts(scopeA)
    expect(receipts).toHaveLength(1)
    expect(receipts[0]?.receipt.status).toBe('conflict')
    expect(receipts[0]?.event).toEqual(eventB)
  })

  it('erro durante gravacao em review_events aborta evento e projecao atomicamente', async () => {
    await saveDownload(scopeA, makeSnapshot())

    const originalPut = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value,
      key,
    ) {
      const req = originalPut.call(this, value, key)
      if (this.name === 'review_events') {
        req.addEventListener('success', () => this.transaction.abort())
      }
      return req
    })

    await expect(
      recordReview(scopeA, 10, 'remembered', '2026-12-04T11:00:00Z'),
    ).rejects.toMatchObject({
      code: 'transaction_aborted',
    })

    const deck = await readDownloadedDeck(scopeA, 1)
    expect(deck?.projected.cards[0]?.review_version).toBe(10)
    expect(deck?.authoritative.cards[0]?.review_version).toBe(10)
    expect(await listOutbox(scopeA)).toEqual([])
  })

  it('epoca antiga nao grava nada e contas permanecem isoladas', async () => {
    await saveDownload(scopeA, makeSnapshot())
    await db.activateSession(scopeB)

    expect(await listDownloadedDecks(scopeB)).toEqual([])
    await expect(
      recordReview(scopeA, 10, 'remembered', '2026-12-04T11:00:00Z'),
    ).rejects.toMatchObject({
      code: 'stale_session',
    })
    await expect(saveDownload(scopeA, makeSnapshot())).rejects.toMatchObject({
      code: 'stale_session',
    })
    await expect(
      applySync(scopeA, {
        schema_version: 1,
        schedule_version: 1,
        generated_at: '2026-12-04T12:00:00Z',
        results: [],
        cards: [],
      }),
    ).rejects.toMatchObject({ code: 'stale_session' })

    await db.activateSession({ ...scopeA, epoch: 3 })
    expect(await listOutbox({ ...scopeA, epoch: 3 })).toEqual([])
  })

  it('flush aguarda abertura atrasada de IDB, propaga falha por recurso e nao esconde falha por sucesso alheio', async () => {
    const flushScope: SessionScope = {
      accountId: 'user-flush',
      sessionId: '33333333-3333-4333-8333-333333333333',
      epoch: 10,
      offlineUntil: '2035-01-01T00:00:00Z',
    }
    await db.activateSession(flushScope)
    await saveDownload(
      flushScope,
      makeSnapshot({
        account_id: 'user-flush',
        cards: [makeCard({ id: 10 }), makeCard({ id: 11 })],
      }),
    )

    let entered!: () => void
    let release!: () => void
    const opening = new Promise<void>((resolve) => {
      entered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    const originalWithDb = draftStorage.withLocalDatabase
    let delayNext = true
    vi.spyOn(draftStorage, 'withLocalDatabase').mockImplementation(async (run) => {
      if (delayNext) {
        delayNext = false
        entered()
        await gate
      }
      return originalWithDb(run)
    })

    const op = recordReview(flushScope, 10, 'remembered', '2026-12-04T11:00:00Z')
    await opening
    let flushed = false
    const flushPromise = flushLocalWrites(flushScope, db).then(() => {
      flushed = true
    })
    await db.withOwnerTransaction(flushScope, [], 'readonly', async () => undefined)
    expect(flushed).toBe(false)
    release()
    await op
    await flushPromise
    expect(flushed).toBe(true)

    const originalPut = IDBObjectStore.prototype.put
    let abortNextReviewPut = true
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value,
      key,
    ) {
      const req = originalPut.call(this, value, key)
      if (abortNextReviewPut && this.name === 'review_events') {
        abortNextReviewPut = false
        req.addEventListener('success', () => this.transaction.abort())
      }
      return req
    })
    await expect(
      recordReview(flushScope, 10, 'again', '2026-12-04T11:05:00Z'),
    ).rejects.toMatchObject({
      code: 'transaction_aborted',
    })

    // Sucesso em outro cartao (chave distinta) NAO limpa a falha de card:10 no flush!
    await recordReview(flushScope, 11, 'remembered', '2026-12-04T11:06:00Z')
    await expect(flushLocalWrites(flushScope, db)).rejects.toMatchObject({
      code: 'transaction_aborted',
    })

    // Novo sucesso no mesmo cartao 10 resolve a lane dele.
    await recordReview(flushScope, 10, 'again', '2026-12-04T11:07:00Z')
    await expect(flushLocalWrites(flushScope, db)).resolves.toBeUndefined()
  })

  it('removeDeckDownload remove cache do baralho apos sync sem apagar recibos e bloqueia se houver pendencia', async () => {
    await saveDownload(scopeA, makeSnapshot())
    const ev = await recordReview(scopeA, 10, 'remembered', '2026-12-04T11:00:00Z')

    await expect(removeDeckDownload(scopeA, 1)).rejects.toMatchObject({ code: 'pending_reviews' })

    await applySync(scopeA, {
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
      cards: [makeCard({ review_version: 11, step: 1 })],
    })

    await removeDeckDownload(scopeA, 1)
    expect(await readDownloadedDeck(scopeA, 1)).toBeNull()
    expect(await listReviewReceipts(scopeA)).toHaveLength(1)

    const rawReviewCount = await db.withOwnerTransaction(
      scopeA,
      ['review_events'],
      'readonly',
      async (tx) => requestResult(tx.objectStore('review_events').count()),
    )
    expect(rawReviewCount).toBe(1)
  })

  it('cobre merge de snapshot antigo sem regressao, cartao novo em sync, deck paralelo intocado e erro em cartao ausente', async () => {
    const deck1V2 = makeSnapshot({
      deck: { ...makeSnapshot().deck, content_version: 2 },
      cards: [
        makeCard({ id: 10, content_version: 2, review_version: 5 }),
        makeCard({ id: 11, content_version: 1, review_version: 3 }),
      ],
    })
    const deck2 = makeSnapshot({
      deck: { ...makeSnapshot().deck, id: 2, title: 'Segundo baralho', content_version: 1 },
      cards: [makeCard({ id: 20, deck_id: 2, content_version: 1, review_version: 1 })],
    })
    const deck3 = makeSnapshot({
      deck: { ...makeSnapshot().deck, id: 3, title: 'Terceiro baralho', content_version: 1 },
      cards: [makeCard({ id: 30, deck_id: 3, content_version: 1, review_version: 1 })],
    })
    await saveDownload(scopeA, deck1V2)
    await saveDownload(scopeA, deck2)
    await saveDownload(scopeA, deck3)

    expect(await listDownloadedDecks(scopeA)).toHaveLength(3)
    expect(await readDownloadedDeck(scopeA, 999)).toBeNull()
    await expect(recordReview(scopeA, 9999, 'again', '2026-12-04T11:00:00Z')).rejects.toMatchObject(
      {
        code: 'invalid_schema',
      },
    )

    // Re-download com content_version menor do deck e sem card 11 nao retrocede nem perde card 11.
    await saveDownload(
      scopeA,
      makeSnapshot({
        deck: { ...makeSnapshot().deck, content_version: 1 },
        cards: [makeCard({ id: 10, content_version: 1, review_version: 1 })],
      }),
    )
    const afterStaleSnap = await readDownloadedDeck(scopeA, 1)
    expect(afterStaleSnap?.authoritative.deck.content_version).toBe(2)
    expect(afterStaleSnap?.authoritative.cards.map((c) => c.id)).toEqual([10, 11])

    // Sync adicionando novo cartao 12 no deck 1 e preservando pendencia existente no deck 2 (fora do lote).
    await recordReview(scopeA, 10, 'again', '2026-12-04T11:00:00Z')
    const deck2Pending = await recordReview(scopeA, 20, 'remembered', '2026-12-04T11:05:00Z')
    const syncSummary = await applySync(scopeA, {
      schema_version: 1,
      schedule_version: 1,
      generated_at: '2026-12-04T12:00:00Z',
      results: [],
      cards: [
        makeCard({ id: 10, deck_id: 1, content_version: 3, review_version: 6, question: 'Mudou' }),
        makeCard({ id: 12, deck_id: 1, content_version: 1, review_version: 0 }),
      ],
    })
    expect(syncSummary).toEqual({ confirmed: 0, conflicts: 1, pending: 1 })
    expect(await listOutbox(scopeA)).toEqual([deck2Pending])
    const afterSync = await readDownloadedDeck(scopeA, 1)
    expect(afterSync?.authoritative.cards.map((c) => c.id)).toEqual([10, 11, 12])
  })
})
