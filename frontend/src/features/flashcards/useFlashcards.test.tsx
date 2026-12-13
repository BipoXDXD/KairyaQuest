import { act, renderHook, waitFor } from '@testing-library/react'
import { IDBDatabase, IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import * as draftStorage from '../../shared/storage/draftRepository'
import { readDraft, saveDraft } from '../../shared/storage/draftRepository'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { flushLocalWrites } from '../../shared/storage/localSessionBridge'
import { DRAFT_TTL_MS } from '../../shared/storage/codecs'
import { LocalStorageError } from '../../shared/storage/types'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import {
  CARD_EDITOR_DRAFT_KEY,
  SUGGESTION_DRAFT_KEY,
  cardEditorDraftCodec,
  emptyCardEditorDraft,
  emptySuggestionDraft,
  suggestionDraftCodec,
} from './drafts'
import * as outboxStorage from './outbox'
import { listOutbox } from './outbox'
import * as flashcardsStorage from './storage'
import { readDownloadedDeck, recordReview, saveDownload } from './storage'
import type { CardRead, DeckSnapshot } from './types'
import { useFlashcards } from './useFlashcards'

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
    question: 'Qual o custo da busca binaria?',
    answer: 'O(log n)',
    subject: 'Algoritmos',
    content_version: 1,
    review_version: 0,
    step: 0,
    due_at: '2026-12-04T09:00:00Z',
    created_at: '2026-12-04T08:00:00Z',
    last_reviewed_at: null,
    ...overrides,
  }
}

function makeSnapshot(
  accountId = scopeA.accountId,
  cards: CardRead[] = [makeCard()],
): DeckSnapshot {
  return {
    schema_version: 1,
    schedule_version: 1,
    account_id: accountId,
    generated_at: '2026-12-04T10:00:00Z',
    deck: {
      id: 1,
      title: 'Algoritmos',
      mission_id: null,
      content_version: 1,
      created_at: '2026-12-04T08:00:00Z',
      updated_at: '2026-12-04T08:00:00Z',
    },
    cards,
  }
}

function makeActivityPort(): {
  port: ActivityPort
  starts: number
  releases: number
  freeze: () => void
  unfreeze: () => void
} {
  let busy = 0
  let frozen = false
  let revision = 0
  let starts = 0
  let releases = 0
  const listeners = new Set<() => void>()
  let snapshot: ActivitySnapshot = { revision, busy: false, frozen }
  const notify = () => {
    revision++
    snapshot = Object.freeze({ revision, busy: busy > 0, frozen })
    for (const l of listeners) l()
  }
  return {
    get starts() {
      return starts
    },
    get releases() {
      return releases
    },
    freeze() {
      frozen = true
      notify()
    },
    unfreeze() {
      frozen = false
      notify()
    },
    port: {
      getSnapshot: () => snapshot,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      tryStart() {
        if (frozen) return null
        starts++
        busy++
        notify()
        let done = false
        return () => {
          if (done) return
          done = true
          releases++
          busy--
          notify()
        }
      },
      tryFreeze: () => null,
    },
  }
}

let db: LocalDatabase

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openLocalDatabase()
  await db.activateSession(scopeA)
  setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
})

afterEach(() => {
  db.close()
  setSessionContext({ scope: null, csrfToken: null })
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('flashcards/useFlashcards', () => {
  it('anuncia baralho disponivel offline somente apos commit real do saveDownload em IDB', async () => {
    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({
          items: [{ ...makeSnapshot().deck, card_count: 1, due_count: 1 }],
          next_cursor: null,
          total_decks: 1,
        }),
      'GET /api/flashcards/decks/1/download': () => Response.json(makeSnapshot()),
    })

    const activity = makeActivityPort()
    const { result } = renderHook(() =>
      useFlashcards({ scope: scopeA, activity: activity.port, now: () => '2026-12-04T11:00:00Z' }),
    )
    await waitFor(() => expect(result.current.ready).toBe(true))

    let released = false
    let putEntered!: () => void
    const enteredPromise = new Promise<void>((resolve) => {
      putEntered = resolve
    })
    const originalTransaction = IDBDatabase.prototype.transaction
    const originalPut = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value,
      key,
    ) {
      const req = originalPut.call(this, value, key)
      if (this.name === 'downloaded_decks') {
        req.addEventListener('success', putEntered, { once: true })
      }
      return req
    })
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
      this: IDBDatabase,
      names,
      ...args
    ) {
      const tx = originalTransaction.call(this, names, ...args)
      if (args[0] === 'readwrite' && Array.from(tx.objectStoreNames).includes('downloaded_decks')) {
        const keepAlive = () => {
          const req = tx.objectStore('downloaded_decks').get(['user-a', 'deck:1'])
          req.addEventListener('success', () => {
            if (!released) keepAlive()
          })
        }
        keepAlive()
      }
      return tx
    })

    let downloadPromise!: Promise<boolean>
    try {
      act(() => {
        downloadPromise = result.current.downloadDeck(1)
      })
      await enteredPromise
      expect(result.current.downloadedDecks).toHaveLength(0)
      expect(result.current.lastDownloadedDeckId).toBeNull()
      expect(activity.port.getSnapshot().busy).toBe(true)
    } finally {
      released = true
    }

    await act(async () => {
      expect(await downloadPromise).toBe(true)
    })

    expect(result.current.downloadedDecks).toHaveLength(1)
    expect(result.current.lastDownloadedDeckId).toBe(1)
    expect(activity.port.getSnapshot().busy).toBe(false)
  })

  it('revisao grava localmente sem chamada remota e sincronizacao ocorre apenas por acao explicita', async () => {
    await saveDownload(
      scopeA,
      makeSnapshot(scopeA.accountId, [
        makeCard({ id: 10, due_at: '2026-12-04T09:00:00Z' }),
        makeCard({ id: 11, due_at: '2026-12-04T09:00:00Z' }),
        makeCard({ id: 12, due_at: '2026-12-04T08:00:00Z' }),
      ]),
    )
    const fetchMock = routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({
          items: [{ ...makeSnapshot().deck, card_count: 3, due_count: 3 }],
          next_cursor: null,
          total_decks: 1,
        }),
      'POST /api/flashcards/reviews/sync': (init) => {
        const body = jsonBody(init!) as { events: Array<{ operation_id: string }> }
        return Response.json({
          schema_version: 1,
          schedule_version: 1,
          generated_at: '2026-12-04T12:00:00Z',
          results: [
            {
              operation_id: body.events[0].operation_id,
              card_id: 12,
              status: 'applied',
              reason: null,
              effective_at: '2026-12-04T11:00:00Z',
              received_at: '2026-12-04T12:00:00Z',
            },
          ],
          cards: [
            makeCard({
              id: 12,
              review_version: 1,
              step: 1,
              last_reviewed_at: '2026-12-04T11:00:00Z',
              due_at: '2026-12-05T11:00:00Z',
            }),
          ],
        })
      },
    })

    const activity = makeActivityPort()
    const { result } = renderHook(() =>
      useFlashcards({
        scope: scopeA,
        activity: activity.port,
        initialDeckId: 1,
        now: () => '2026-12-04T11:00:00Z',
      }),
    )
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.dueCards.map((c) => c.id)).toEqual([12, 10, 11])
    expect(result.current.currentCard?.id).toBe(12)
    expect(result.current.revealed).toBe(false)

    // Sem revelar nao grava revisao
    await act(async () => {
      expect(await result.current.submitReview('remembered')).toBe(false)
    })

    act(() => {
      result.current.revealAnswer()
    })
    expect(result.current.revealed).toBe(true)

    await act(async () => {
      expect(await result.current.submitReview('remembered')).toBe(true)
    })

    expect(requestsTo(fetchMock, 'POST /api/flashcards/reviews/sync')).toHaveLength(0)
    expect(fetchMock.mock.calls.some(([url]) => /missions|progress|cycle/.test(String(url)))).toBe(
      false,
    )
    expect(result.current.outbox).toHaveLength(1)
    expect(await listOutbox(scopeA)).toHaveLength(1)
    expect(result.current.dueCards.map((c) => c.id)).toEqual([10, 11])

    await act(async () => {
      const summary = await result.current.syncNow()
      expect(summary).toEqual({ confirmed: 1, conflicts: 0, pending: 0 })
    })

    expect(requestsTo(fetchMock, 'POST /api/flashcards/reviews/sync')).toHaveLength(1)
    expect(result.current.outbox).toHaveLength(0)
    expect(result.current.receipts).toHaveLength(1)

    // selectDeck(null) limpa currentCard e revealAnswer vira no-op
    act(() => {
      result.current.selectDeck(null)
    })
    act(() => {
      result.current.revealAnswer()
    })
    expect(result.current.currentCard).toBeNull()
    expect(result.current.revealed).toBe(false)
  })

  it('bloqueia novos inicios quando ActivityPort esta frozen ou readOnly e drena debounce R7 no flush', async () => {
    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
    })

    const activity = makeActivityPort()
    const { result, rerender } = renderHook(
      ({ readOnly }: { readOnly?: boolean }) =>
        useFlashcards({ scope: scopeA, activity: activity.port, readOnly }),
      { initialProps: { readOnly: false } },
    )
    await waitFor(() => expect(result.current.ready).toBe(true))

    act(() => {
      expect(result.current.updateEditorDraft({ deckTitle: 'Baralho R7' })).toBe(true)
      expect(result.current.updateEditorDraft({ deckTitle: 'Baralho R7 v2' })).toBe(true)
    })
    expect(result.current.hasPendingWrites()).toBe(true)

    await act(async () => {
      await flushLocalWrites(scopeA, db)
    })
    expect(result.current.hasPendingWrites()).toBe(false)
    expect(result.current.editorWriteStatus).toBe('saved')
    const persisted = await readDraft(scopeA, CARD_EDITOR_DRAFT_KEY, cardEditorDraftCodec)
    expect(persisted?.payload.deckTitle).toBe('Baralho R7 v2')

    // Timer natural do debounce tambem persiste e erro de IDB propaga no flush
    act(() => {
      result.current.updateEditorDraft({ deckTitle: 'Baralho debounce' })
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260))
    })
    await waitFor(() => expect(result.current.editorWriteStatus).toBe('saved'))

    vi.spyOn(draftStorage, 'saveDraft').mockRejectedValueOnce(
      new LocalStorageError('quota_exceeded', 'cheio'),
    )
    act(() => {
      result.current.updateEditorDraft({ deckTitle: 'Baralho falha IDB' })
    })
    await act(async () => {
      await expect(result.current.flush()).rejects.toMatchObject({ code: 'quota_exceeded' })
    })
    await waitFor(() => expect(result.current.editorWriteStatus).toBe('error'))

    // Frozen via ActivityPort
    act(() => {
      activity.freeze()
    })
    expect(result.current.frozen).toBe(true)
    act(() => {
      expect(result.current.updateEditorDraft({ deckTitle: 'Alteracao bloqueada' })).toBe(false)
    })
    await act(async () => {
      expect(await result.current.downloadDeck(1)).toBe(false)
      expect(await result.current.syncNow()).toBeNull()
      expect(await result.current.generateSuggestions()).toBe(false)
    })
    expect(result.current.syncError).toBeTruthy()

    // ReadOnly prop tambem bloqueia mesmo com ActivityPort livre
    act(() => {
      activity.unfreeze()
    })
    rerender({ readOnly: true })
    act(() => {
      expect(result.current.startCreateDeck()).toBe(false)
    })
    await act(async () => {
      expect(await result.current.downloadDeck(1)).toBe(false)
      expect(await result.current.syncNow()).toBeNull()
    })
  })

  it('conserva texto novo digitado durante envio remoto e suporta criar baralho/cartao/editar e erros', async () => {
    let failNext = true
    let releaseCreate!: () => void
    let createEntered!: () => void
    const entered = new Promise<void>((resolve) => {
      createEntered = resolve
    })
    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({
          items: [{ ...makeSnapshot().deck, card_count: 1, due_count: 1 }],
          next_cursor: null,
          total_decks: 1,
        }),
      'POST /api/flashcards/decks': () =>
        Response.json(
          {
            id: 5,
            title: 'Novo Baralho',
            mission_id: null,
            content_version: 1,
            created_at: '2026-12-04T10:00:00Z',
            updated_at: '2026-12-04T10:00:00Z',
          },
          { status: 201 },
        ),
      'POST /api/flashcards/decks/5/cards': () =>
        Response.json(
          { operation_id: '33333333-3333-4333-8333-333333333333', deck_id: 5, card_ids: [50] },
          { status: 201 },
        ),
      'PATCH /api/flashcards/cards/10': async () => {
        createEntered()
        await new Promise<void>((resolve) => {
          releaseCreate = resolve
        })
        if (failNext) {
          return Response.json(
            { detail: 'conflito', code: 'flashcard_conteudo_alterado' },
            { status: 409 },
          )
        }
        return Response.json(makeCard({ question: 'Pergunta v2', content_version: 2 }))
      },
    })

    const { result } = renderHook(() => useFlashcards({ scope: scopeA }))
    await waitFor(() => expect(result.current.ready).toBe(true))

    // Validacoes do editor
    act(() => {
      result.current.startCreateDeck()
    })
    await act(async () => {
      expect(await result.current.submitEditor()).toBe(false)
    })
    expect(result.current.editorError).toMatchObject({ code: 'validation_error' })

    // Criar baralho com sucesso limpa campos e seleciona novo baralho
    act(() => {
      result.current.updateEditorDraft({ deckTitle: 'Novo Baralho' })
    })
    await act(async () => {
      expect(await result.current.submitEditor()).toBe(true)
    })
    expect(result.current.editorSuccessMessage).toBe('deck_created')
    expect(result.current.activeDeckId).toBe(5)
    expect(result.current.editorDraft.mode).toBe('create-card')
    expect(result.current.editorDraft.deckId).toBe(5)

    // Criar cartao validacao + sucesso
    await act(async () => {
      expect(await result.current.submitEditor()).toBe(false)
    })
    act(() => {
      result.current.startCreateCard(5)
      result.current.updateEditorDraft({
        question: 'P novo',
        answer: 'R novo',
        subject: 'S novo',
      })
    })
    await act(async () => {
      expect(await result.current.submitEditor()).toBe(true)
    })
    expect(result.current.editorSuccessMessage).toBe('card_created')
    expect(result.current.editorDraft.question).toBe('')

    // Editar cartao sem cardId/expectedContentVersion validado
    act(() => {
      result.current.updateEditorDraft({
        mode: 'edit-card',
        cardId: null,
        question: 'Q',
        answer: 'A',
        subject: 'S',
      })
    })
    await act(async () => {
      expect(await result.current.submitEditor()).toBe(false)
    })

    // Editar cartao falha -> conserva texto novo digitado em voo
    act(() => {
      result.current.startEditCard(makeCard())
      result.current.updateEditorDraft({ question: 'Pergunta editada' })
    })
    let submitPromise!: Promise<boolean>
    act(() => {
      submitPromise = result.current.submitEditor()
    })
    await entered
    act(() => {
      result.current.updateEditorDraft({ question: 'Texto novo em voo' })
    })
    await act(async () => {
      releaseCreate()
      expect(await submitPromise).toBe(false)
    })
    expect(result.current.editorError).toBeTruthy()
    expect(result.current.editorDraft.question).toBe('Texto novo em voo')

    // Sucesso preservando texto em voo
    failNext = false
    const entered2 = new Promise<void>((resolve) => {
      createEntered = resolve
    })
    act(() => {
      submitPromise = result.current.submitEditor()
    })
    await entered2
    act(() => {
      result.current.updateEditorDraft({ question: 'Preservado apos sucesso' })
    })
    await act(async () => {
      releaseCreate()
      expect(await submitPromise).toBe(true)
    })
    expect(result.current.editorDraft.question).toBe('Preservado apos sucesso')

    // Sucesso normal sem texto em voo atualiza expectedContentVersion
    const entered3 = new Promise<void>((resolve) => {
      createEntered = resolve
    })
    act(() => {
      submitPromise = result.current.submitEditor()
    })
    await entered3
    await act(async () => {
      releaseCreate()
      expect(await submitPromise).toBe(true)
    })
    expect(result.current.editorDraft.expectedContentVersion).toBe(2)
  })

  it('sugestoes conservam fonte na falha, nao viram cartao antes de salvar e tratam falhas ao salvar', async () => {
    let failSuggest = true
    let failSaveMode: 'none' | 'reused' = 'none'
    const fetchMock = routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({
          items: [{ ...makeSnapshot().deck, card_count: 1, due_count: 1 }],
          next_cursor: null,
          total_decks: 1,
        }),
      'POST /api/flashcards/suggestions': () => {
        if (failSuggest) {
          return Response.json({ detail: 'limite', code: 'limite_diario' }, { status: 429 })
        }
        return Response.json({
          operation_id: '11111111-1111-4111-8111-111111111111',
          status: 'ready',
          candidates: [
            { question: 'Candidato 1', answer: 'Resp 1', subject: 'Algoritmos' },
            { question: 'Candidato 2', answer: 'Resp 2', subject: 'Algoritmos' },
          ],
        })
      },
      'POST /api/flashcards/decks/1/cards': () => {
        if (failSaveMode === 'reused') {
          return Response.json(
            { detail: 'reused', code: 'flashcard_operacao_reutilizada' },
            { status: 409 },
          )
        }
        return Response.json(
          {
            operation_id: '22222222-2222-4222-8222-222222222222',
            deck_id: 1,
            card_ids: [99],
          },
          { status: 201 },
        )
      },
    })

    const { result } = renderHook(() =>
      useFlashcards({ scope: scopeA, initialDeckId: 1, now: () => '2026-12-05T12:00:00Z' }),
    )
    await waitFor(() => expect(result.current.ready).toBe(true))

    // Validacao antes de gerar
    await act(async () => {
      expect(await result.current.generateSuggestions()).toBe(false)
    })
    expect(result.current.suggestionError).toMatchObject({ code: 'validation_error' })

    act(() => {
      result.current.updateSuggestionDraft({
        deckId: 1,
        subject: 'Algoritmos',
        sourceText: 'Busca binaria reduz pela metade.',
        count: 2,
      })
    })

    await act(async () => {
      expect(await result.current.generateSuggestions()).toBe(false)
    })
    expect(result.current.suggestionError).toBeTruthy()
    expect(result.current.suggestionDraft.sourceText).toBe('Busca binaria reduz pela metade.')
    expect(result.current.suggestionDraft.candidates).toEqual([])

    failSuggest = false
    await act(async () => {
      expect(await result.current.generateSuggestions()).toBe(true)
    })
    expect(result.current.suggestionDraft.candidates).toHaveLength(2)
    expect(requestsTo(fetchMock, 'POST /api/flashcards/decks/1/cards')).toHaveLength(0)

    const [first, second] = result.current.suggestionDraft.candidates
    act(() => {
      result.current.updateCandidate(first.id, { question: 'Editada 1' })
      result.current.removeCandidate(second.id)
    })

    await act(async () => {
      await flushLocalWrites(scopeA, db)
    })
    const savedDraft = await readDraft(scopeA, SUGGESTION_DRAFT_KEY, suggestionDraftCodec)
    expect(savedDraft?.payload.candidates).toHaveLength(1)

    // Erro 409 reused limpa saveOperationId e preserva candidatos
    failSaveMode = 'reused'
    await act(async () => {
      expect(await result.current.saveSelectedSuggestions()).toBe(false)
    })
    expect(result.current.suggestionDraft.saveOperationId).toBeNull()
    expect(result.current.suggestionDraft.candidates).toHaveLength(1)

    // Erro de validacao se desmarcar todos
    act(() => {
      result.current.updateCandidate(first.id, { selected: false })
    })
    await act(async () => {
      expect(await result.current.saveSelectedSuggestions()).toBe(false)
    })

    act(() => {
      result.current.updateCandidate(first.id, { selected: true })
    })
    failSaveMode = 'none'
    await act(async () => {
      expect(await result.current.saveSelectedSuggestions()).toBe(true)
    })
    const postCalls = requestsTo(fetchMock, 'POST /api/flashcards/decks/1/cards')
    expect(postCalls).toHaveLength(2)
    const sent = jsonBody(postCalls[1]) as { cards: Array<{ question: string }> }
    expect(sent.cards).toEqual([{ question: 'Editada 1', answer: 'Resp 1', subject: 'Algoritmos' }])
  })

  it('P-fase11-4: falha definitiva ou saida da fila renova operation_id sem editar texto; timeout preserva ate confirmar falha', async () => {
    let suggestCalls = 0
    let mode: 'unavailable' | 'no-provider' | 'limit' | 'timeout' | 'ok' = 'unavailable'
    let pushQueue!: (frame: string) => void

    const fetchMock = routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({ items: [makeSnapshot().deck], next_cursor: null, total: 1 }),
      'GET /api/flashcards/decks/1': () => Response.json(makeSnapshot()),
      'GET /api/ai/quota': () =>
        Response.json({
          requests_used_today: 0,
          requests_daily_limit: 6,
          remaining_requests_today: 6,
        }),
      'POST /api/ai/queue': () => {
        const encoder = new TextEncoder()
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            pushQueue = (frame: string) => controller.enqueue(encoder.encode(frame))
          },
        })
        return new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        })
      },
      'POST /api/flashcards/suggestions': async (init) => {
        suggestCalls++
        const parsed = jsonBody(init!) as { operation_id: string }
        if (mode === 'unavailable') {
          return Response.json(
            { detail: 'use outro operation_id', code: 'flashcard_sugestao_indisponivel' },
            { status: 503 },
          )
        }
        if (mode === 'no-provider') {
          return Response.json(
            { detail: 'sem provedor', code: 'provedor_nao_configurado' },
            { status: 503 },
          )
        }
        if (mode === 'limit') {
          return Response.json(
            { detail: 'limite', code: 'ai_limit_exceeded' },
            { status: 429, headers: { 'Retry-After': '10' } },
          )
        }
        if (mode === 'timeout') {
          throw new DOMException('timeout', 'TimeoutError')
        }
        return Response.json({
          operation_id: parsed.operation_id,
          status: 'ready',
          candidates: [{ question: 'P1', answer: 'R1', subject: 'Algoritmos' }],
        })
      },
    })

    const { result } = renderHook(() =>
      useFlashcards({ scope: scopeA, initialDeckId: 1, now: () => '2026-12-05T12:00:00Z' }),
    )
    await waitFor(() => expect(result.current.ready).toBe(true))

    act(() => {
      result.current.updateSuggestionDraft({
        deckId: 1,
        subject: 'Algoritmos',
        sourceText: 'Mesmo texto sem editar.',
        count: 1,
      })
    })

    // 1. 503 flashcard_sugestao_indisponivel limpa generateOperationId; repetir gera novo id e passa
    await act(async () => {
      expect(await result.current.generateSuggestions()).toBe(false)
    })
    expect(result.current.suggestionDraft.generateOperationId).toBeNull()

    mode = 'no-provider'
    await act(async () => {
      expect(await result.current.generateSuggestions()).toBe(false)
    })
    expect(result.current.suggestionDraft.generateOperationId).toBeNull()

    mode = 'ok'
    await act(async () => {
      expect(await result.current.generateSuggestions()).toBe(true)
    })
    expect(result.current.suggestionDraft.candidates).toHaveLength(1)

    const suggestBodies = requestsTo(fetchMock, 'POST /api/flashcards/suggestions').map(
      (r) => (jsonBody(r) as { operation_id: string }).operation_id,
    )
    expect(suggestCalls).toBe(3)
    expect(new Set(suggestBodies).size).toBe(3)

    // 2. Timeout preserva operation_id (resultado pode existir); 503 definitivo depois limpa e renova
    mode = 'timeout'
    await act(async () => {
      expect(await result.current.generateSuggestions()).toBe(false)
    })
    const afterTimeoutOpId = result.current.suggestionDraft.generateOperationId
    expect(afterTimeoutOpId).toBeTruthy()
    expect(result.current.suggestionResultUnknown).toBe(true)

    mode = 'unavailable'
    await act(async () => {
      expect(await result.current.generateSuggestions()).toBe(false)
    })
    expect(result.current.suggestionDraft.generateOperationId).toBeNull()
    expect(result.current.suggestionResultUnknown).toBe(false)

    mode = 'ok'
    await act(async () => {
      expect(await result.current.generateSuggestions()).toBe(true)
    })
    const bodiesAfterTimeout = requestsTo(fetchMock, 'POST /api/flashcards/suggestions').map(
      (r) => (jsonBody(r) as { operation_id: string }).operation_id,
    )
    // Chamadas [3] (timeout) e [4] (503) usaram o mesmo operation_id; [5] (ok) usou um novo
    expect(bodiesAfterTimeout[3]).toBe(afterTimeoutOpId)
    expect(bodiesAfterTimeout[4]).toBe(afterTimeoutOpId)
    expect(bodiesAfterTimeout[5]).not.toBe(afterTimeoutOpId)

    // 3. Cancelar espera na fila (AiQueueLeftError) limpa operation_id
    mode = 'limit'
    let pendingQueue!: Promise<boolean>
    act(() => {
      pendingQueue = result.current.generateSuggestions()
    })
    await waitFor(() => expect(typeof pushQueue).toBe('function'))
    act(() => {
      pushQueue('event: queued\ndata: {"ahead":1}\n\n')
    })
    await waitFor(() => expect(result.current.suggestionWaiting).toBe(1))
    act(() => {
      result.current.cancelSuggestionWaiting()
    })
    await act(async () => {
      expect(await pendingQueue).toBe(false)
    })
    expect(result.current.suggestionDraft.generateOperationId).toBeNull()

    mode = 'ok'
    await act(async () => {
      expect(await result.current.generateSuggestions()).toBe(true)
    })
    const allOpIds = requestsTo(fetchMock, 'POST /api/flashcards/suggestions').map(
      (r) => (jsonBody(r) as { operation_id: string }).operation_id,
    )
    expect(allOpIds[7]).not.toBe(allOpIds[6])

    // 4. Editar fonte em voo enquanto falha definitiva chega nao regrava null nem falha
    let holdSuggest!: (res: Response) => void
    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({ items: [makeSnapshot().deck], next_cursor: null, total: 1 }),
      'GET /api/flashcards/decks/1': () => Response.json(makeSnapshot()),
      'GET /api/ai/quota': () =>
        Response.json({
          requests_used_today: 0,
          requests_daily_limit: 6,
          remaining_requests_today: 6,
        }),
      'POST /api/flashcards/suggestions': () =>
        new Promise<Response>((resolve) => {
          holdSuggest = resolve
        }),
    })
    let inFlightGen!: Promise<boolean>
    act(() => {
      inFlightGen = result.current.generateSuggestions()
    })
    await waitFor(() => expect(typeof holdSuggest).toBe('function'))
    act(() => {
      result.current.updateSuggestionDraft({ sourceText: 'Texto alterado em voo.' })
    })
    await act(async () => {
      holdSuggest(
        Response.json(
          { detail: 'indisponivel', code: 'flashcard_sugestao_indisponivel' },
          { status: 503 },
        ),
      )
      expect(await inFlightGen).toBe(false)
    })
    expect(result.current.suggestionDraft.generateOperationId).toBeNull()
    expect(result.current.suggestionDraft.sourceText).toBe('Texto alterado em voo.')
  })

  it('cobre paginacao, remocao offline, descarte de conflito, erros e eventos online/offline', async () => {
    await saveDownload(scopeA, makeSnapshot())
    const ev = await recordReview(scopeA, 10, 'remembered', '2026-12-04T11:00:00Z')
    await saveDownload(
      scopeA,
      makeSnapshot(scopeA.accountId, [makeCard({ content_version: 2, review_version: 1 })]),
    )
    expect(ev.card_id).toBe(10)

    const nowMs = Date.now()
    await saveDraft(
      scopeA,
      {
        kind: 'card-editor',
        resourceKey: CARD_EDITOR_DRAFT_KEY,
        payload: { ...emptyCardEditorDraft(1), question: 'Hidratada' },
        updatedAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + DRAFT_TTL_MS).toISOString(),
      },
      null,
      cardEditorDraftCodec,
    )
    await saveDraft(
      scopeA,
      {
        kind: 'card-suggestion',
        resourceKey: SUGGESTION_DRAFT_KEY,
        payload: { ...emptySuggestionDraft(1), subject: 'Hidratado' },
        updatedAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + DRAFT_TTL_MS).toISOString(),
      },
      null,
      suggestionDraftCodec,
    )

    let failList = false
    let failMore = false
    let failDownload = false
    routeFetch({
      'GET /api/flashcards/decks': () =>
        failList
          ? Response.json({ detail: 'err' }, { status: 500 })
          : Response.json({
              items: [{ ...makeSnapshot().deck, card_count: 1, due_count: 1 }],
              next_cursor: 'page-2',
              total_decks: 2,
            }),
      'GET /api/flashcards/decks?cursor=page-2': () =>
        failMore
          ? Response.json({ detail: 'err' }, { status: 500 })
          : Response.json({
              items: [
                { ...makeSnapshot().deck, id: 2, title: 'Baralho 2', card_count: 0, due_count: 0 },
              ],
              next_cursor: null,
              total_decks: 2,
            }),
      'GET /api/flashcards/decks/1/download': () =>
        failDownload
          ? Response.json({ detail: 'err' }, { status: 500 })
          : Response.json(makeSnapshot()),
    })

    const { result } = renderHook(() =>
      useFlashcards({ scope: scopeA, initialDeckId: 1, now: () => '2026-12-05T12:00:00Z' }),
    )
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.editorDraft.question).toBe('Hidratada')
    expect(result.current.suggestionDraft.subject).toBe('Hidratado')
    expect(result.current.conflicts).toHaveLength(1)

    // removeDownload bloqueado por conflito local
    await act(async () => {
      expect(await result.current.removeDownload(1)).toBe(false)
    })
    expect(result.current.downloadError).toMatchObject({ code: 'pending_reviews' })

    // discardConflict sucesso + erro
    const conflictOpId = result.current.conflicts[0].event.operation_id
    await act(async () => {
      expect(await result.current.discardConflict(conflictOpId)).toBe(true)
    })
    expect(result.current.conflicts).toHaveLength(0)

    await act(async () => {
      expect(await result.current.discardConflict('invalido')).toBe(false)
    })
    expect(result.current.syncError).toBeTruthy()

    // downloadDeck sucesso e depois removeDownload sucesso
    await act(async () => {
      expect(await result.current.downloadDeck(1)).toBe(true)
    })
    expect(result.current.lastDownloadedDeckId).toBe(1)
    await act(async () => {
      expect(await result.current.removeDownload(1)).toBe(true)
    })
    expect(result.current.lastDownloadedDeckId).toBeNull()

    // download falha
    failDownload = true
    await act(async () => {
      expect(await result.current.downloadDeck(1)).toBe(false)
    })
    expect(result.current.downloadError).toBeTruthy()

    // loadMoreDecks falha e depois sucesso
    failMore = true
    await act(async () => {
      await result.current.loadMoreDecks()
    })
    expect(result.current.decksError).toBeTruthy()
    failMore = false
    await act(async () => {
      await result.current.loadMoreDecks()
    })
    expect(result.current.decks).toHaveLength(2)
    // Sem cursor nao chama de novo
    await act(async () => {
      await result.current.loadMoreDecks()
    })

    // refreshDecks falha
    failList = true
    await act(async () => {
      await result.current.refreshDecks()
    })
    expect(result.current.decksError).toBeTruthy()

    // Eventos online/offline
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(result.current.isOffline).toBe(true)
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    expect(result.current.isOffline).toBe(false)

    // Erro em recordReview e erro em syncNow
    failDownload = false
    await act(async () => {
      expect(await result.current.downloadDeck(1)).toBe(true)
      result.current.selectDeck(1)
    })
    act(() => {
      result.current.revealAnswer()
    })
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
    await act(async () => {
      expect(await result.current.submitReview('again')).toBe(false)
    })
    expect(result.current.reviewError).toBeTruthy()
  })

  it('cobre falha de hidratacao, erros de rede e descartes apos unmount ou troca de scope', async () => {
    vi.spyOn(draftStorage, 'readDraft').mockRejectedValueOnce(
      new LocalStorageError('invalid_schema', 'corrompido'),
    )
    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({
          items: [{ ...makeSnapshot().deck, card_count: 1, due_count: 1 }],
          next_cursor: 'c2',
          total_decks: 2,
        }),
    })
    const { result: failMount } = renderHook(() => useFlashcards({ scope: scopeA }))
    await waitFor(() => expect(failMount.current.ready).toBe(true))
    expect(failMount.current.decksError).toMatchObject({ code: 'invalid_schema' })

    // Respostas tardias apos troca de scope e unmount
    let releaseA!: (res: Response) => void
    let releaseDownload!: (res: Response) => void
    let releaseMore!: (res: Response) => void
    let releaseSuggest!: (res: Response) => void
    let releaseSaveCards!: (res: Response) => void
    routeFetch({
      'GET /api/flashcards/decks': () =>
        new Promise<Response>((resolve) => {
          releaseA = resolve
        }),
      'GET /api/flashcards/decks?cursor=c2': () =>
        new Promise<Response>((resolve) => {
          releaseMore = resolve
        }),
      'GET /api/flashcards/decks/1/download': () =>
        new Promise<Response>((resolve) => {
          releaseDownload = resolve
        }),
      'POST /api/flashcards/suggestions': () =>
        new Promise<Response>((resolve) => {
          releaseSuggest = resolve
        }),
      'POST /api/flashcards/decks/1/cards': () =>
        new Promise<Response>((resolve) => {
          releaseSaveCards = resolve
        }),
    })

    await saveDownload(scopeA, makeSnapshot(scopeA.accountId))
    const { result, rerender, unmount } = renderHook(
      ({ scope }: { scope: SessionScope }) => useFlashcards({ scope }),
      { initialProps: { scope: scopeA } },
    )
    await waitFor(() => expect(result.current.downloadedDecks).toHaveLength(1))

    // Dispara acoes em A que serao resolvidas apos trocar para B
    act(() => {
      result.current.updateSuggestionDraft({
        deckId: 1,
        subject: 'Sub',
        sourceText: 'Fonte',
        count: 1,
      })
    })
    let dlPromise!: Promise<boolean>
    let sugPromise!: Promise<boolean>
    act(() => {
      dlPromise = result.current.downloadDeck(1)
      sugPromise = result.current.generateSuggestions()
    })

    await db.activateSession(scopeB)
    setSessionContext({ scope: scopeB, csrfToken: 'csrf-b' })
    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({
          items: [{ ...makeSnapshot().deck, id: 2, title: 'B2', card_count: 0, due_count: 0 }],
          next_cursor: 'c2',
          total_decks: 2,
        }),
      'GET /api/flashcards/decks?cursor=c2': () =>
        new Promise<Response>((resolve) => {
          releaseMore = resolve
        }),
      'POST /api/flashcards/decks/2/cards': () =>
        new Promise<Response>((resolve) => {
          releaseSaveCards = resolve
        }),
    })

    rerender({ scope: scopeB })
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.downloadedDecks).toEqual([])
    expect(await readDownloadedDeck(scopeB, 1)).toBeNull()

    await act(async () => {
      releaseA(
        Response.json({
          items: [{ ...makeSnapshot().deck, title: 'Vazamento A', card_count: 1, due_count: 1 }],
          next_cursor: null,
          total_decks: 1,
        }),
      )
      releaseDownload(Response.json(makeSnapshot(scopeA.accountId)))
      releaseSuggest(
        Response.json({
          operation_id: '11111111-1111-4111-8111-111111111111',
          status: 'ready',
          candidates: [{ question: 'P', answer: 'R', subject: 'S' }],
        }),
      )
      expect(await dlPromise).toBe(false)
      expect(await sugPromise).toBe(false)
    })
    expect(result.current.decks.some((d) => d.title === 'Vazamento A')).toBe(false)

    // Unmount durante loadMoreDecks e createCards
    act(() => {
      void result.current.loadMoreDecks()
      result.current.startCreateCard(2)
      result.current.updateEditorDraft({ question: 'Q', answer: 'A', subject: 'S' })
      void result.current.submitEditor()
    })
    unmount()
    await act(async () => {
      releaseMore(Response.json({ items: [], next_cursor: null, total_decks: 0 }))
      releaseSaveCards(
        Response.json(
          { operation_id: '33333333-3333-4333-8333-333333333333', deck_id: 2, card_ids: [1] },
          { status: 201 },
        ),
      )
    })
  })

  it('cobre debounce/erros de sugestoes, edicoes em voo e descartes por unmount sem troca de sessao', async () => {
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
    let releaseCreateDeck!: (res: Response) => void
    let releaseCreateCard!: (res: Response) => void
    let releaseSuggest!: (res: Response) => void
    let releaseSaveSug!: (res: Response) => void
    let failSaveSugWith500 = true

    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({
          items: [
            { ...makeSnapshot().deck, id: 1, title: 'D1', card_count: 1, due_count: 1 },
            { ...makeSnapshot().deck, id: 2, title: 'D2', card_count: 0, due_count: 0 },
          ],
          next_cursor: 'c2',
          total_decks: 2,
        }),
      'POST /api/flashcards/decks': () =>
        new Promise<Response>((resolve) => {
          releaseCreateDeck = resolve
        }),
      'POST /api/flashcards/decks/1/cards': () =>
        new Promise<Response>((resolve) => {
          releaseCreateCard = resolve
        }),
      'POST /api/flashcards/decks/2/cards': () =>
        new Promise<Response>((resolve) => {
          releaseSaveSug = resolve
        }),
      'POST /api/flashcards/suggestions': () =>
        new Promise<Response>((resolve) => {
          releaseSuggest = resolve
        }),
    })

    const { result } = renderHook(() => useFlashcards({ scope: scopeA }))
    await waitFor(() => expect(result.current.ready).toBe(true))
    // Sem deckId inicial, refreshDecks inicializa suggestionDraft.deckId para 1 e depois updateSuggestionDraft({ deckId }) mantem generateOperationId
    expect(result.current.suggestionDraft.deckId).toBe(1)

    // 1. Debounce de sugestao + updateCandidate em lista com 2 itens + updateSuggestionDraft com sourceChanged=false
    act(() => {
      result.current.updateSuggestionDraft({ subject: 'Sub', sourceText: 'Fonte', count: 2 })
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260))
    })
    await waitFor(() => expect(result.current.suggestionWriteStatus).toBe('saved'))

    // 2. Edicao em voo durante create-deck, create-card, generateSuggestions e saveSelectedSuggestions (com erro 500 + retry)
    act(() => {
      result.current.startCreateDeck()
      result.current.updateEditorDraft({ deckTitle: 'Deck Voo' })
    })
    let pDeck!: Promise<boolean>
    act(() => {
      pDeck = result.current.submitEditor()
    })
    act(() => {
      result.current.updateEditorDraft({ deckTitle: 'Deck Alterado em Voo' })
    })
    await act(async () => {
      releaseCreateDeck(
        Response.json(
          {
            id: 9,
            title: 'Deck Voo',
            mission_id: null,
            content_version: 1,
            created_at: '2026-12-04T10:00:00Z',
            updated_at: '2026-12-04T10:00:00Z',
          },
          { status: 201 },
        ),
      )
      expect(await pDeck).toBe(true)
    })
    expect(result.current.editorDraft.deckTitle).toBe('Deck Alterado em Voo')

    act(() => {
      result.current.startCreateCard(1)
      result.current.updateEditorDraft({ question: 'Q1', answer: 'A1', subject: 'S1' })
    })
    let pCard!: Promise<boolean>
    act(() => {
      pCard = result.current.submitEditor()
    })
    act(() => {
      result.current.updateEditorDraft({ question: 'Q2 em voo' })
    })
    await act(async () => {
      releaseCreateCard(
        Response.json(
          { operation_id: '11111111-1111-4111-8111-111111111111', deck_id: 1, card_ids: [77] },
          { status: 201 },
        ),
      )
      expect(await pCard).toBe(true)
    })
    expect(result.current.editorDraft.question).toBe('Q2 em voo')

    // generateSuggestions com edicao em voo -> preserva novo texto
    let pGen!: Promise<boolean>
    act(() => {
      pGen = result.current.generateSuggestions()
    })
    act(() => {
      result.current.updateSuggestionDraft({ sourceText: 'Fonte editada em voo' })
    })
    await act(async () => {
      releaseSuggest(
        Response.json({
          operation_id: '22222222-2222-4222-8222-222222222222',
          status: 'ready',
          candidates: [
            { question: 'C1', answer: 'R1', subject: 'Sub' },
            { question: 'C2', answer: 'R2', subject: 'Sub' },
          ],
        }),
      )
      expect(await pGen).toBe(true)
    })
    expect(result.current.suggestionDraft.sourceText).toBe('Fonte editada em voo')
    act(() => {
      result.current.updateSuggestionDraft({ deckId: 2 })
      result.current.updateCandidate('22222222-2222-4222-8222-222222222222:0', {
        question: 'C1 Editado',
      })
    })

    // saveSelectedSuggestions falha com 500 (nao reutilizada), mantem saveOperationId e retry reutiliza
    let pSave!: Promise<boolean>
    act(() => {
      pSave = result.current.saveSelectedSuggestions()
    })
    await act(async () => {
      releaseSaveSug(
        failSaveSugWith500
          ? Response.json({ detail: 'err', code: 'internal' }, { status: 500 })
          : Response.json({ operation_id: 'x', deck_id: 2, card_ids: [1, 2] }, { status: 201 }),
      )
      expect(await pSave).toBe(false)
    })
    expect(result.current.suggestionDraft.saveOperationId).toBeTruthy()
    failSaveSugWith500 = false

    let pSave2!: Promise<boolean>
    act(() => {
      pSave2 = result.current.saveSelectedSuggestions()
    })
    act(() => {
      result.current.updateSuggestionDraft({ sourceText: 'Editado durante save' })
    })
    await act(async () => {
      releaseSaveSug(
        Response.json({ operation_id: 'x', deck_id: 2, card_ids: [1, 2] }, { status: 201 }),
      )
      expect(await pSave2).toBe(true)
    })

    // 3. DraftLane: edicao durante saveDraft em voo + erro apos unmount + timer apos unmount
    let releaseSaveDraft!: () => void
    let markSaveEntered!: () => void
    const enteredSaveDraft = new Promise<void>((resolve) => {
      markSaveEntered = resolve
    })
    const realSaveDraft = draftStorage.saveDraft
    const saveDraftSpy = vi
      .spyOn(draftStorage, 'saveDraft')
      .mockImplementationOnce(async (...args) => {
        markSaveEntered()
        await new Promise<void>((resolve) => {
          releaseSaveDraft = resolve
        })
        return realSaveDraft(...args)
      })
    act(() => {
      result.current.updateEditorDraft({ deckTitle: 'Inflight 1' })
    })
    let flushPromise!: Promise<void>
    act(() => {
      flushPromise = result.current.flush()
    })
    await enteredSaveDraft
    act(() => {
      result.current.updateEditorDraft({ deckTitle: 'Inflight 2' })
    })
    await act(async () => {
      releaseSaveDraft()
      await flushPromise
    })
    saveDraftSpy.mockRestore()

    // Unmount com timer pendente de debounce -> callback ignora se !isCurrent
    const hookTimer = renderHook(() => useFlashcards({ scope: scopeA }))
    await waitFor(() => expect(hookTimer.result.current.ready).toBe(true))
    act(() => {
      hookTimer.result.current.updateEditorDraft({ deckTitle: 'Antes unmount' })
    })
    hookTimer.unmount()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260))
    })

    // Unmount durante saveDraft que rejeita
    vi.spyOn(draftStorage, 'saveDraft').mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      throw new LocalStorageError('quota_exceeded', 'cheio')
    })
    const hookFailDraft = renderHook(() => useFlashcards({ scope: scopeA }))
    await waitFor(() => expect(hookFailDraft.result.current.ready).toBe(true))
    act(() => {
      hookFailDraft.result.current.updateEditorDraft({ deckTitle: 'Falha apos unmount' })
    })
    const failFlush = hookFailDraft.result.current.flush()
    hookFailDraft.unmount()
    await expect(failFlush).rejects.toMatchObject({ code: 'quota_exceeded' })

    // 4. Unmount durante funcoes async (sucesso e erro) SEM trocar SessionContext -> aciona branches !isCurrent(gen)
    await saveDownload(scopeA, makeSnapshot())
    let relList!: (r: Response) => void
    let relDl!: (r: Response) => void
    let relDeck!: (r: Response) => void
    let relPatch!: (r: Response) => void
    let relSug!: (r: Response) => void
    let relSaveSug!: (r: Response) => void
    let relSync!: (r: Response) => void
    let relMoreErr!: (r: Response) => void
    let listFirst = true

    let markSyncEntered!: () => void
    const enteredSync = new Promise<void>((resolve) => {
      markSyncEntered = resolve
    })
    routeFetch({
      'GET /api/flashcards/decks': () => {
        if (listFirst) {
          listFirst = false
          return Response.json({
            items: [{ ...makeSnapshot().deck, id: 1, title: 'D1', card_count: 1, due_count: 1 }],
            next_cursor: 'c2',
            total_decks: 1,
          })
        }
        return new Promise<Response>((r) => {
          relList = r
        })
      },
      'GET /api/flashcards/decks?cursor=c2': () =>
        new Promise<Response>((r) => {
          relMoreErr = r
        }),
      'GET /api/flashcards/decks/1/download': () =>
        new Promise<Response>((r) => {
          relDl = r
        }),
      'POST /api/flashcards/decks': () =>
        new Promise<Response>((r) => {
          relDeck = r
        }),
      'PATCH /api/flashcards/cards/10': () =>
        new Promise<Response>((r) => {
          relPatch = r
        }),
      'POST /api/flashcards/suggestions': () =>
        new Promise<Response>((r) => {
          relSug = r
        }),
      'POST /api/flashcards/decks/1/cards': () =>
        new Promise<Response>((r) => {
          relSaveSug = r
        }),
      'POST /api/flashcards/reviews/sync': () => {
        markSyncEntered()
        return new Promise<Response>((r) => {
          relSync = r
        })
      },
    })

    // Monta hooks dedicados para unmount mid-flight (sucesso + erro)
    const runUnmount = async (
      trigger: (h: ReturnType<typeof useFlashcards>) => Promise<unknown>,
      finish: () => void,
      beforeUnmount?: () => Promise<void>,
    ) => {
      const h = renderHook(() =>
        useFlashcards({ scope: scopeA, initialDeckId: 1, now: () => '2026-12-04T11:00:00Z' }),
      )
      await waitFor(() => expect(h.result.current.ready).toBe(true))
      let p!: Promise<unknown>
      act(() => {
        p = trigger(h.result.current)
      })
      if (beforeUnmount) {
        await beforeUnmount()
      }
      h.unmount()
      await act(async () => {
        finish()
        await p.catch(() => undefined)
      })
    }

    await runUnmount(
      (c) => c.refreshDecks(),
      () => relList(Response.json({ items: [], next_cursor: null, total_decks: 0 })),
    )
    listFirst = true
    await runUnmount(
      (c) => c.downloadDeck(1),
      () => relDl(Response.json(makeSnapshot())),
    )
    listFirst = true
    await runUnmount(
      (c) => {
        c.startCreateDeck()
        c.updateEditorDraft({ deckTitle: 'U' })
        return c.submitEditor()
      },
      () =>
        relDeck(
          Response.json(
            {
              id: 8,
              title: 'U',
              mission_id: null,
              content_version: 1,
              created_at: '2026-12-04T10:00:00Z',
              updated_at: '2026-12-04T10:00:00Z',
            },
            { status: 201 },
          ),
        ),
    )
    listFirst = true
    await runUnmount(
      (c) => {
        c.startEditCard(makeCard())
        c.updateEditorDraft({ question: 'QU' })
        return c.submitEditor()
      },
      () => relPatch(Response.json(makeCard({ content_version: 2 }))),
    )
    listFirst = true
    await runUnmount(
      (c) => {
        c.startEditCard(makeCard())
        c.updateEditorDraft({ question: 'QU' })
        return c.submitEditor()
      },
      () => relPatch(Response.json({ detail: 'err' }, { status: 500 })),
    )
    listFirst = true
    await runUnmount(
      (c) => {
        c.updateSuggestionDraft({ subject: 'S', sourceText: 'F', count: 1 })
        return c.generateSuggestions()
      },
      () =>
        relSug(
          Response.json({
            operation_id: '44444444-4444-4444-8444-444444444444',
            status: 'ready',
            candidates: [{ question: 'P', answer: 'R', subject: 'S' }],
          }),
        ),
    )
    listFirst = true
    await runUnmount(
      (c) => {
        c.updateSuggestionDraft({ subject: 'S', sourceText: 'F', count: 1 })
        return c.generateSuggestions()
      },
      () => relSug(Response.json({ detail: 'err' }, { status: 500 })),
    )
    listFirst = true
    await runUnmount(
      (c) => {
        c.updateSuggestionDraft({
          deckId: 1,
          candidates: [{ id: 'x', selected: true, question: 'P', answer: 'R', subject: 'S' }],
        })
        return c.saveSelectedSuggestions()
      },
      () =>
        relSaveSug(
          Response.json({ operation_id: 'y', deck_id: 1, card_ids: [1] }, { status: 201 }),
        ),
    )
    listFirst = true
    await runUnmount(
      (c) => {
        c.updateSuggestionDraft({
          deckId: 1,
          candidates: [{ id: 'x', selected: true, question: 'P', answer: 'R', subject: 'S' }],
        })
        return c.saveSelectedSuggestions()
      },
      () => relSaveSug(Response.json({ detail: 'err' }, { status: 500 })),
    )

    // Unmount durante submitReview, syncNow, removeDownload, discardConflict e SessionChangedError em refreshDecks/loadMoreDecks
    listFirst = true
    const hookRevSuccess = renderHook(() =>
      useFlashcards({ scope: scopeA, initialDeckId: 1, now: () => '2026-12-04T11:00:00Z' }),
    )
    await waitFor(() => expect(hookRevSuccess.result.current.ready).toBe(true))
    act(() => {
      hookRevSuccess.result.current.revealAnswer()
    })
    let pRevOk!: Promise<boolean>
    act(() => {
      pRevOk = hookRevSuccess.result.current.submitReview('remembered')
    })
    hookRevSuccess.unmount()
    await act(async () => {
      await pRevOk
    })

    await recordReview(scopeA, 10, 'remembered', '2026-12-04T11:00:00Z')
    listFirst = true
    await runUnmount(
      (c) => c.syncNow(),
      () =>
        relSync(
          Response.json({
            schema_version: 1,
            schedule_version: 1,
            generated_at: '2026-12-04T12:00:00Z',
            results: [],
            cards: [],
          }),
        ),
      () => enteredSync,
    )
    await saveDownload(scopeA, {
      ...makeSnapshot(),
      deck: { ...makeSnapshot().deck, id: 2 },
      cards: [],
    })
    listFirst = true
    await runUnmount(
      (c) => c.removeDownload(2),
      () => undefined,
    )
    vi.spyOn(flashcardsStorage, 'removeDeckDownload').mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      throw new Error('rm_boom')
    })
    listFirst = true
    await runUnmount(
      (c) => c.removeDownload(2),
      () => undefined,
    )
    vi.spyOn(outboxStorage, 'discardLocalConflict').mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      throw new Error('disc_boom')
    })
    listFirst = true
    await runUnmount(
      (c) => c.discardConflict('11111111-1111-4111-8111-111111111111'),
      () => undefined,
    )

    // Unmount imediato antes do microtask inicial e durante hydration com readDraft bem-sucedido e com falha
    const instantUnmount = renderHook(() => useFlashcards({ scope: scopeA }))
    instantUnmount.unmount()
    await act(async () => {
      await Promise.resolve()
    })

    listFirst = true
    const okHydrate = renderHook(() => useFlashcards({ scope: scopeA }))
    await Promise.resolve()
    okHydrate.unmount()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    vi.spyOn(draftStorage, 'readDraft').mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      throw new LocalStorageError('invalid_schema', 'err')
    })
    listFirst = true
    const failHydrate = renderHook(() => useFlashcards({ scope: scopeA }))
    await Promise.resolve()
    failHydrate.unmount()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    // SessionChangedError em refreshDecks e loadMoreDecks + erro syncNow + erro submitReview apos unmount
    listFirst = true
    const hookSess = renderHook(() => useFlashcards({ scope: scopeA }))
    await waitFor(() => expect(hookSess.result.current.nextCursor).toBe('c2'))
    let pRefreshSess!: Promise<void>
    let pMoreSess!: Promise<void>
    act(() => {
      pRefreshSess = hookSess.result.current.refreshDecks()
      pMoreSess = hookSess.result.current.loadMoreDecks()
    })
    setSessionContext({ scope: scopeB, csrfToken: 'csrf-b' })
    await act(async () => {
      relList(Response.json({ items: [], next_cursor: null, total_decks: 0 }))
      relMoreErr(Response.json({ items: [], next_cursor: null, total_decks: 0 }))
      await Promise.all([pRefreshSess, pMoreSess])
    })
    expect(hookSess.result.current.decksError).toBeNull()
    hookSess.unmount()

    // Unmount durante syncNow que falha e during loadMoreDecks que falha
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
    listFirst = true
    const hookMoreErr = renderHook(() => useFlashcards({ scope: scopeA }))
    await waitFor(() => expect(hookMoreErr.result.current.nextCursor).toBe('c2'))
    let pMoreErr!: Promise<void>
    act(() => {
      pMoreErr = hookMoreErr.result.current.loadMoreDecks()
    })
    hookMoreErr.unmount()
    await act(async () => {
      relMoreErr(Response.json({ detail: 'err' }, { status: 500 }))
      await pMoreErr
    })
    listFirst = true
    vi.spyOn(outboxStorage, 'syncPendingReviews').mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      throw new Error('sync_boom')
    })
    await runUnmount(
      (c) => c.syncNow(),
      () => undefined,
    )

    // Unmount durante submitReview que falha
    vi.spyOn(flashcardsStorage, 'recordReview').mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      throw new Error('rev_boom')
    })
    listFirst = true
    await saveDownload(scopeA, makeSnapshot())
    const hookRevErr = renderHook(() =>
      useFlashcards({ scope: scopeA, initialDeckId: 1, now: () => '2030-01-01T00:00:00Z' }),
    )
    await waitFor(() => expect(hookRevErr.result.current.ready).toBe(true))
    act(() => {
      hookRevErr.result.current.revealAnswer()
    })
    let pRevErr!: Promise<boolean>
    act(() => {
      pRevErr = hookRevErr.result.current.submitReview('remembered')
    })
    hookRevErr.unmount()
    await act(async () => {
      await pRevErr
    })
  })

  it('cobre renameDeck, archiveDeck, archiveCard, exportDeck, importDeck e limpeza local em IDB', async () => {
    await saveDownload(
      scopeA,
      makeSnapshot(scopeA.accountId, [
        makeCard({ id: 10, deck_id: 1, due_at: '2026-12-04T09:00:00Z' }),
        makeCard({ id: 11, deck_id: 1, due_at: '2026-12-04T09:00:00Z' }),
      ]),
    )
    await saveDownload(scopeA, {
      ...makeSnapshot(scopeA.accountId, [
        makeCard({ id: 20, deck_id: 2, due_at: '2026-12-04T09:00:00Z' }),
        makeCard({ id: 21, deck_id: 2, due_at: '2099-01-01T00:00:00Z' }),
      ]),
      deck: { ...makeSnapshot().deck, id: 2, title: 'Segundo' },
    })

    // Registra revisoes pendentes no deck 1 (cards 10 e 11) e no deck 2 (card 20)
    await recordReview(scopeA, 10, 'remembered', '2026-12-04T10:30:00Z')
    await recordReview(scopeA, 11, 'remembered', '2026-12-04T10:32:00Z')
    await recordReview(scopeA, 20, 'again', '2026-12-04T10:35:00Z')

    let failRename = false
    let failArchiveDeck = false
    let failArchiveCard = false
    let failExport = false
    let failImport = false
    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({
          items: [
            { ...makeSnapshot().deck, id: 1, title: 'Algoritmos', card_count: 2, due_count: 2 },
            { ...makeSnapshot().deck, id: 2, title: 'Segundo', card_count: 2, due_count: 1 },
          ],
          next_cursor: null,
          total_decks: 2,
        }),
      'PATCH /api/flashcards/decks/1': () =>
        failRename
          ? Response.json({ code: 'flashcard_conteudo_alterado' }, { status: 409 })
          : Response.json({
              ...makeSnapshot().deck,
              id: 1,
              title: 'Algoritmos II',
              content_version: 2,
              updated_at: '2026-12-05T10:00:00Z',
            }),
      'PATCH /api/flashcards/decks/3': () =>
        Response.json({
          ...makeSnapshot().deck,
          id: 3,
          title: 'Importado Renomeado',
          content_version: 2,
          updated_at: '2026-12-05T10:00:00Z',
        }),
      'DELETE /api/flashcards/cards/10': () =>
        failArchiveCard
          ? Response.json({ detail: 'err' }, { status: 500 })
          : Response.json({ id: 10, deck_id: 1, archived_at: '2026-12-05T10:05:00Z' }),
      'DELETE /api/flashcards/cards/21': () =>
        Response.json({ id: 21, deck_id: 2, archived_at: '2026-12-05T10:06:00Z' }),
      'DELETE /api/flashcards/cards/99': () =>
        Response.json({ id: 99, deck_id: 3, archived_at: '2026-12-05T10:06:00Z' }),
      'DELETE /api/flashcards/decks/1': () =>
        failArchiveDeck
          ? Response.json({ detail: 'err' }, { status: 500 })
          : Response.json({ id: 1, archived_at: '2026-12-05T10:10:00Z' }),
      'GET /api/flashcards/decks/2/export?format=tsv': () =>
        failExport
          ? Response.json({ detail: 'err' }, { status: 500 })
          : new Response('question\tanswer\tsubject\nQ\tA\tS\n', {
              status: 200,
              headers: {
                'Content-Type': 'text/tab-separated-values; charset=utf-8',
                'Content-Disposition': 'attachment; filename="deck-2.tsv"',
              },
            }),
      'POST /api/flashcards/decks/import': () =>
        failImport
          ? Response.json({ detail: 'bad' }, { status: 422 })
          : Response.json(
              {
                operation_id: '77777777-7777-4777-8777-777777777777',
                deck: { ...makeSnapshot().deck, id: 3, title: 'Importado' },
                imported_count: 1,
                card_ids: [99],
              },
              { status: 201 },
            ),
    })

    const { result } = renderHook(() =>
      useFlashcards({ scope: scopeA, initialDeckId: 1, now: () => '2026-12-05T12:00:00Z' }),
    )
    await waitFor(() => expect(result.current.ready).toBe(true))
    await waitFor(() => expect(result.current.decks).toHaveLength(2))

    // Validacao local de titulo vazio em renameDeck
    await act(async () => {
      expect(await result.current.renameDeck(1, '   ', 1)).toBe(false)
    })
    expect(result.current.manageError).toBeTruthy()

    // Rename sucesso atualiza lista e copia offline em IDB
    await act(async () => {
      expect(await result.current.renameDeck(1, 'Algoritmos II', 1)).toBe(true)
    })
    expect(result.current.decks.find((d) => d.id === 1)?.title).toBe('Algoritmos II')
    expect((await readDownloadedDeck(scopeA, 1))?.authoritative.deck.title).toBe('Algoritmos II')

    // Rename erro 409
    failRename = true
    await act(async () => {
      expect(await result.current.renameDeck(1, 'Outro', 1)).toBe(false)
    })
    expect(result.current.manageError).toMatchObject({ code: 'flashcard_conteudo_alterado' })
    failRename = false

    // Import sucesso + replay/dedup + erro
    await act(async () => {
      const imp = await result.current.importDeck({
        operation_id: '77777777-7777-4777-8777-777777777777',
        format: 'tsv',
        title: 'Importado',
        default_subject: null,
        payload: 'P\tR\tS',
      })
      expect(imp?.deck.id).toBe(3)
    })
    expect(result.current.decks.find((d) => d.id === 3)?.title).toBe('Importado')
    expect(result.current.totalDecks).toBe(3)

    // Replay idempotente nao incrementa totalDecks novamente
    await act(async () => {
      const replay = await result.current.importDeck({
        operation_id: '77777777-7777-4777-8777-777777777777',
        format: 'tsv',
        title: 'Importado',
        default_subject: null,
        payload: 'P\tR\tS',
      })
      expect(replay?.deck.id).toBe(3)
    })
    expect(result.current.totalDecks).toBe(3)

    // Rename de deck nao baixado (raw === undefined em updateLocalDeckMetadata)
    await act(async () => {
      expect(await result.current.renameDeck(3, 'Importado Renomeado', 1)).toBe(true)
    })

    failImport = true
    await act(async () => {
      expect(
        await result.current.importDeck({
          operation_id: '88888888-8888-4888-8888-888888888888',
          format: 'tsv',
          title: 'Falha',
          default_subject: null,
          payload: 'P\tR\tS',
        }),
      ).toBeNull()
    })
    expect(result.current.importError).toBeTruthy()

    // Export sucesso e erro
    await act(async () => {
      const exp = await result.current.exportDeck(2, 'tsv')
      expect(exp?.filename).toBe('deck-2.tsv')
    })
    failExport = true
    await act(async () => {
      expect(await result.current.exportDeck(2, 'tsv')).toBeNull()
    })
    expect(result.current.exportError).toBeTruthy()

    // ArchiveCard enquanto edita o cartao 10 limpa editorDraft e purga cartao/outbox do IDB
    act(() => {
      result.current.startEditCard(makeCard({ id: 10, deck_id: 1 }))
    })
    await act(async () => {
      expect(await result.current.archiveCard(10, 1)).toBe(true)
    })
    expect(result.current.editorSuccessMessage).toBe('card_archived')
    expect(result.current.editorDraft.mode).toBe('create-card')
    const afterCardArchive = await readDownloadedDeck(scopeA, 1)
    expect(afterCardArchive?.projected.cards.map((c) => c.id)).toEqual([11])

    // ArchiveCard de cartao futuro nao decrementa due_count do deck 2
    await act(async () => {
      expect(await result.current.archiveCard(21, 2)).toBe(true)
    })
    expect(result.current.decks.find((d) => d.id === 2)).toMatchObject({
      card_count: 1,
      due_count: 1,
    })

    // ArchiveCard de deck nao baixado e falha
    await act(async () => {
      expect(await result.current.archiveCard(99, 3)).toBe(true)
    })
    failArchiveCard = true
    await act(async () => {
      expect(await result.current.archiveCard(10, 1)).toBe(false)
    })
    expect(result.current.editorError).toBeTruthy()

    // ArchiveDeck erro e sucesso (tambem purga IDB do deck 1 mantendo deck 2)
    failArchiveDeck = true
    await act(async () => {
      expect(await result.current.archiveDeck(1)).toBe(false)
    })
    expect(result.current.manageError).toBeTruthy()

    failArchiveDeck = false
    act(() => {
      result.current.selectDeck(1)
    })
    await act(async () => {
      expect(await result.current.archiveDeck(1)).toBe(true)
    })
    expect(await readDownloadedDeck(scopeA, 1)).toBeNull()
    expect(result.current.activeDeckId).toBeNull()
    expect(result.current.decks.some((d) => d.id === 1)).toBe(false)
    // Outbox do deck 2 permanece intacta
    expect(await listOutbox(scopeA)).toHaveLength(1)

    // ArchiveDeck quando activeDeckId nao e o deck arquivado + recibo preservado no IDB
    await db.withOwnerTransaction(scopeA, ['review_events'], 'readwrite', async (tx) => {
      await tx.objectStore('review_events').put(
        {
          schema_version: 1,
          state: 'receipt',
          deck_id: 1,
          sequence: 99,
          event: {
            operation_id: '99999999-9999-4999-8999-999999999999',
            card_id: 10,
            expected_content_version: 1,
            expected_review_version: 0,
            result: 'remembered',
            reviewed_at: '2026-12-04T09:00:00Z',
          },
          receipt: {
            operation_id: '99999999-9999-4999-8999-999999999999',
            card_id: 10,
            status: 'applied',
            reason: null,
            effective_at: '2026-12-04T09:00:00Z',
            received_at: '2026-12-04T09:01:00Z',
          },
        },
        [scopeA.accountId, 'event:99999999-9999-4999-8999-999999999999'],
      )
    })
    act(() => {
      result.current.selectDeck(2)
    })
    await act(async () => {
      expect(await result.current.archiveDeck(1)).toBe(true)
    })
    expect(result.current.activeDeckId).toBe(2)
  })

  it('cobre guards de unmount em renameDeck, archiveDeck, archiveCard, exportDeck e importDeck', async () => {
    let relRename!: (res: Response) => void
    let relArchDeck!: (res: Response) => void
    let relArchCard!: (res: Response) => void
    let relExport!: (res: Response) => void
    let relImport!: (res: Response) => void

    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
      'PATCH /api/flashcards/decks/1': () =>
        new Promise<Response>((r) => {
          relRename = r
        }),
      'DELETE /api/flashcards/decks/1': () =>
        new Promise<Response>((r) => {
          relArchDeck = r
        }),
      'DELETE /api/flashcards/cards/10': () =>
        new Promise<Response>((r) => {
          relArchCard = r
        }),
      'GET /api/flashcards/decks/1/export?format=json': () =>
        new Promise<Response>((r) => {
          relExport = r
        }),
      'POST /api/flashcards/decks/import': () =>
        new Promise<Response>((r) => {
          relImport = r
        }),
    })

    async function runWithUnmount(
      start: (c: ReturnType<typeof useFlashcards>) => Promise<unknown>,
      resolve: () => void,
    ) {
      const { result, unmount } = renderHook(() => useFlashcards({ scope: scopeA }))
      await waitFor(() => expect(result.current.ready).toBe(true))
      let p!: Promise<unknown>
      act(() => {
        p = start(result.current)
      })
      unmount()
      await act(async () => {
        resolve()
        await p
      })
    }

    await runWithUnmount(
      (c) => c.renameDeck(1, 'T', 1),
      () =>
        relRename(
          Response.json({
            ...makeSnapshot().deck,
            id: 1,
            title: 'T',
            content_version: 2,
          }),
        ),
    )
    await runWithUnmount(
      (c) => c.renameDeck(1, 'T', 1),
      () => relRename(Response.json({ detail: 'e' }, { status: 500 })),
    )
    await runWithUnmount(
      (c) => c.archiveDeck(1),
      () => relArchDeck(Response.json({ id: 1, archived_at: '2026-12-05T00:00:00Z' })),
    )
    await runWithUnmount(
      (c) => c.archiveDeck(1),
      () => relArchDeck(Response.json({ detail: 'e' }, { status: 500 })),
    )
    await runWithUnmount(
      (c) => c.archiveCard(10, 1),
      () => relArchCard(Response.json({ id: 10, deck_id: 1, archived_at: '2026-12-05T00:00:00Z' })),
    )
    await runWithUnmount(
      (c) => c.archiveCard(10, 1),
      () => relArchCard(Response.json({ detail: 'e' }, { status: 500 })),
    )
    await runWithUnmount(
      (c) => c.exportDeck(1, 'json'),
      () => relExport(Response.json({ detail: 'e' }, { status: 500 })),
    )
    await runWithUnmount(
      (c) =>
        c.importDeck({
          operation_id: '77777777-7777-4777-8777-777777777777',
          format: 'json',
          title: null,
          default_subject: null,
          payload: '{}',
        }),
      () =>
        relImport(
          Response.json(
            {
              operation_id: '77777777-7777-4777-8777-777777777777',
              deck: { ...makeSnapshot().deck, id: 1 },
              imported_count: 1,
              card_ids: [10],
            },
            { status: 201 },
          ),
        ),
    )
    await runWithUnmount(
      (c) =>
        c.importDeck({
          operation_id: '77777777-7777-4777-8777-777777777777',
          format: 'json',
          title: null,
          default_subject: null,
          payload: '{}',
        }),
      () => relImport(Response.json({ detail: 'e' }, { status: 500 })),
    )
  })

  describe('applyRequeuedCards', () => {
    const NOW = '2026-12-12T14:09:00Z'
    const later = '2026-12-30T09:00:00Z'

    function deckList(due: () => number) {
      return () =>
        Response.json({
          items: [{ ...makeSnapshot().deck, card_count: 1, due_count: due() }],
          next_cursor: null,
          total_decks: 1,
        })
    }

    async function mountHook(activity = makeActivityPort(), readOnly = false) {
      const view = renderHook(() =>
        useFlashcards({
          scope: scopeA,
          activity: activity.port,
          initialDeckId: 1,
          readOnly,
          now: () => NOW,
        }),
      )
      await waitFor(() => expect(view.result.current.ready).toBe(true))
      await waitFor(() => expect(view.result.current.loadingDecks).toBe(false))
      return view
    }

    it('traz o cartao para hoje no baralho baixado e rele a contagem do servidor', async () => {
      const card = makeCard({ review_version: 4, step: 3, due_at: later })
      await saveDownload(scopeA, makeSnapshot(scopeA.accountId, [card]))
      let due = 0
      routeFetch({ 'GET /api/flashcards/decks': deckList(() => due) })
      const activity = makeActivityPort()
      const { result } = await mountHook(activity)
      expect(result.current.dueCards).toEqual([])

      due = 1
      await act(() =>
        result.current.applyRequeuedCards({
          generated_at: NOW,
          cards: [{ ...card, due_at: NOW }],
        }),
      )

      expect(result.current.dueCards).toEqual([{ ...card, due_at: NOW }])
      expect((await readDownloadedDeck(scopeA, 1))?.authoritative.cards[0].due_at).toBe(NOW)
      expect(result.current.decks[0].due_count).toBe(1)
      expect(activity.port.getSnapshot().busy).toBe(false)
    })

    it('cartao com revisao local mais nova nao volta atras', async () => {
      const newer = makeCard({ review_version: 5, step: 4, due_at: later })
      await saveDownload(scopeA, makeSnapshot(scopeA.accountId, [newer]))
      routeFetch({ 'GET /api/flashcards/decks': deckList(() => 0) })
      const { result } = await mountHook()

      await act(() =>
        result.current.applyRequeuedCards({
          generated_at: NOW,
          cards: [{ ...newer, review_version: 4, step: 3, due_at: NOW }],
        }),
      )

      expect(result.current.dueCards).toEqual([])
      expect((await readDownloadedDeck(scopeA, 1))?.authoritative.cards).toEqual([newer])
    })

    it('revisao feita enquanto o pedido estava no ar continua na fila, sem conflito', async () => {
      const card = makeCard({ due_at: '2026-12-12T09:00:00Z' })
      await saveDownload(scopeA, makeSnapshot(scopeA.accountId, [card]))
      const event = await recordReview(scopeA, card.id, 'remembered', '2026-12-12T14:08:00Z')
      routeFetch({ 'GET /api/flashcards/decks': deckList(() => 1) })
      const { result } = await mountHook()

      await act(() =>
        result.current.applyRequeuedCards({ generated_at: NOW, cards: [{ ...card }] }),
      )

      expect(result.current.outbox).toEqual([event])
      expect(result.current.conflicts).toEqual([])
      expect(result.current.dueCards).toEqual([])
      expect((await readDownloadedDeck(scopeA, 1))?.projected.cards[0].review_version).toBe(1)
    })

    it('cartao de baralho nao baixado nao cria baralho e a contagem do servidor e relida', async () => {
      let due = 0
      routeFetch({ 'GET /api/flashcards/decks': deckList(() => due) })
      const { result } = await mountHook()

      due = 1
      await act(() =>
        result.current.applyRequeuedCards({
          generated_at: NOW,
          cards: [makeCard({ due_at: NOW })],
        }),
      )

      expect(result.current.downloadedDecks).toEqual([])
      expect(result.current.decks[0].due_count).toBe(1)
    })

    it('falha ao gravar no aparelho chega a quem chamou, e a contagem e relida assim mesmo', async () => {
      let due = 0
      routeFetch({ 'GET /api/flashcards/decks': deckList(() => due) })
      const activity = makeActivityPort()
      const { result } = await mountHook(activity)
      const failure = new LocalStorageError('transaction_aborted', 'disco cheio')
      vi.spyOn(flashcardsStorage, 'applySync').mockRejectedValueOnce(failure)

      due = 1
      await act(async () => {
        await expect(
          result.current.applyRequeuedCards({ generated_at: NOW, cards: [] }),
        ).rejects.toBe(failure)
      })

      expect(result.current.decks[0].due_count).toBe(1)
      expect(activity.port.getSnapshot().busy).toBe(false)
    })

    it.each([
      ['atualizacao em curso', true, false],
      ['somente leitura', false, true],
    ])('com %s nao grava nada e avisa quem chamou', async (_case, frozen, readOnly) => {
      const card = makeCard({ due_at: later })
      await saveDownload(scopeA, makeSnapshot(scopeA.accountId, [card]))
      routeFetch({ 'GET /api/flashcards/decks': deckList(() => 0) })
      const activity = makeActivityPort()
      const { result } = await mountHook(activity, readOnly)
      if (frozen) act(() => activity.freeze())

      await act(async () => {
        await expect(
          result.current.applyRequeuedCards({
            generated_at: NOW,
            cards: [{ ...card, due_at: NOW }],
          }),
        ).rejects.toBeInstanceOf(outboxStorage.SyncBlockedByUpdateError)
      })

      expect((await readDownloadedDeck(scopeA, 1))?.authoritative.cards[0].due_at).toBe(later)
    })
  })
})
