import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SessionChangedError,
  setSessionContext,
  subscribeSessionInvalidation,
} from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import { requestsTo, routeFetch } from '../../test/fetchRoutes'
import {
  archiveCard,
  archiveDeck,
  createCards,
  createDeck,
  createSuggestions,
  downloadDeckSnapshot,
  exportDeck,
  importDeck,
  listDecks,
  renameDeck,
  syncReviewsApi,
  updateCard,
} from './api'

const scopeA: SessionScope = {
  accountId: 'account-a',
  sessionId: '11111111-1111-4111-8111-111111111111',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const scopeB: SessionScope = {
  accountId: 'account-b',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 2,
  offlineUntil: '2035-01-01T00:00:00Z',
}

afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('flashcards/api', () => {
  it('chama todas as rotas de flashcards com scope explicito e sem chamadas de missoes/XP', async () => {
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
    const fetchMock = routeFetch({
      'GET /api/flashcards/decks?limit=10&cursor=abc': () =>
        Response.json({
          items: [
            {
              id: 1,
              title: 'Python basico',
              mission_id: null,
              content_version: 1,
              created_at: '2026-12-04T09:00:00Z',
              updated_at: '2026-12-04T09:00:00Z',
              card_count: 1,
              due_count: 1,
            },
          ],
          next_cursor: 'cursor-1',
          total_decks: 2,
        }),
      'POST /api/flashcards/decks': () =>
        Response.json(
          {
            id: 2,
            title: 'Estruturas',
            mission_id: null,
            content_version: 1,
            created_at: '2026-12-04T10:00:00Z',
            updated_at: '2026-12-04T10:00:00Z',
          },
          { status: 201 },
        ),
      'POST /api/flashcards/decks/2/cards': () =>
        Response.json(
          {
            operation_id: '33333333-3333-4333-8333-333333333333',
            deck_id: 2,
            card_ids: [10],
          },
          { status: 201 },
        ),
      'PATCH /api/flashcards/cards/10': () =>
        Response.json({
          id: 10,
          deck_id: 2,
          question: 'Atualizada',
          answer: 'Resp',
          subject: 'Dados',
          content_version: 2,
          review_version: 0,
          step: 0,
          due_at: '2026-12-04T10:00:00Z',
          created_at: '2026-12-04T10:00:00Z',
          last_reviewed_at: null,
        }),
      'GET /api/flashcards/decks/2/download': () =>
        Response.json({
          schema_version: 1,
          schedule_version: 1,
          account_id: scopeA.accountId,
          generated_at: '2026-12-04T10:05:00Z',
          deck: {
            id: 2,
            title: 'Estruturas',
            mission_id: null,
            content_version: 1,
            created_at: '2026-12-04T10:00:00Z',
            updated_at: '2026-12-04T10:00:00Z',
          },
          cards: [],
        }),
      'POST /api/flashcards/reviews/sync': () =>
        Response.json({
          schema_version: 1,
          schedule_version: 1,
          generated_at: '2026-12-04T11:00:00Z',
          results: [],
          cards: [],
        }),
      'POST /api/flashcards/suggestions': () =>
        Response.json({
          operation_id: '44444444-4444-4444-8444-444444444444',
          status: 'ready',
          candidates: [{ question: 'P1', answer: 'R1', subject: 'S1' }],
        }),
    })

    const list = await listDecks(scopeA, { limit: 10, cursor: 'abc' })
    expect(list.total_decks).toBe(2)

    const deck = await createDeck(scopeA, {
      operation_id: '55555555-5555-4555-8555-555555555555',
      title: 'Estruturas',
      mission_id: null,
    })
    expect(deck.id).toBe(2)

    const created = await createCards(scopeA, 2, {
      operation_id: '33333333-3333-4333-8333-333333333333',
      cards: [{ question: 'O que e fila?', answer: 'FIFO', subject: 'Dados' }],
    })
    expect(created.card_ids).toEqual([10])

    const patched = await updateCard(scopeA, 10, {
      question: 'Atualizada',
      answer: 'Resp',
      subject: 'Dados',
      expected_content_version: 1,
    })
    expect(patched.content_version).toBe(2)

    const snap = await downloadDeckSnapshot(scopeA, 2)
    expect(snap.deck.id).toBe(2)

    const synced = await syncReviewsApi(scopeA, { events: [] })
    expect(synced.schema_version).toBe(1)

    const suggested = await createSuggestions(scopeA, {
      operation_id: '44444444-4444-4444-8444-444444444444',
      subject: 'Dados',
      source_text: 'Filas seguem FIFO.',
      count: 1,
    })
    expect(suggested.candidates).toHaveLength(1)

    expect(requestsTo(fetchMock, 'GET /api/flashcards/decks?limit=10&cursor=abc')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'POST /api/flashcards/decks')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'POST /api/flashcards/decks/2/cards')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'PATCH /api/flashcards/cards/10')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'GET /api/flashcards/decks/2/download')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'POST /api/flashcards/reviews/sync')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'POST /api/flashcards/suggestions')).toHaveLength(1)
    expect(fetchMock.mock.calls.some(([url]) => /missions|progress|cycle/.test(String(url)))).toBe(
      false,
    )
  })

  it('captura scope antes de await e recusa resposta quando a sessao muda', async () => {
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
    let release!: (res: Response) => void
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve
          }),
      ),
    )

    const pending = listDecks(scopeA)
    setSessionContext({ scope: scopeB, csrfToken: 'csrf-b' })
    release(Response.json({ items: [], next_cursor: null, total_decks: 0 }))

    await expect(pending).rejects.toBeInstanceOf(SessionChangedError)
  })

  it('recusa IDs invalidos antes de chamar rede', async () => {
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
    const fetchMock = routeFetch({})

    await expect(
      createCards(scopeA, 0, {
        operation_id: '33333333-3333-4333-8333-333333333333',
        cards: [],
      }),
    ).rejects.toMatchObject({ code: 'invalid_schema' })
    await expect(
      updateCard(scopeA, -1, {
        question: 'P',
        answer: 'R',
        subject: 'S',
        expected_content_version: 1,
      }),
    ).rejects.toMatchObject({ code: 'invalid_schema' })
    await expect(downloadDeckSnapshot(scopeA, 1.5)).rejects.toMatchObject({
      code: 'invalid_schema',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('usa path base em listDecks quando limit e cursor nao sao enviados', async () => {
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
    const fetchMock = routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
    })

    await listDecks(scopeA)
    expect(requestsTo(fetchMock, 'GET /api/flashcards/decks')).toHaveLength(1)
  })

  it('cobre renameDeck, archiveDeck, archiveCard, exportDeck e importDeck', async () => {
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
    const fetchMock = routeFetch({
      'PATCH /api/flashcards/decks/2': () =>
        Response.json({
          id: 2,
          title: 'Renomeado',
          mission_id: null,
          content_version: 2,
          created_at: '2026-12-04T10:00:00Z',
          updated_at: '2026-12-04T12:00:00Z',
        }),
      'DELETE /api/flashcards/decks/2': () =>
        Response.json({ id: 2, archived_at: '2026-12-04T12:05:00Z' }),
      'DELETE /api/flashcards/cards/10': () =>
        Response.json({ id: 10, deck_id: 2, archived_at: '2026-12-04T12:06:00Z' }),
      'GET /api/flashcards/decks/2/export?format=csv': () =>
        new Response('question,answer,subject\nP1,R1,S1\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="deck-2.csv"',
          },
        }),
      'GET /api/flashcards/decks/2/export?format=tsv': () =>
        new Response('question\tanswer\tsubject\nP1\tR1\tS1\n', {
          status: 200,
          headers: {
            'Content-Disposition': 'attachment',
          },
        }),
      'POST /api/flashcards/decks/import': () =>
        Response.json(
          {
            operation_id: '66666666-6666-4666-8666-666666666666',
            deck: {
              id: 3,
              title: 'Importado',
              mission_id: null,
              content_version: 1,
              created_at: '2026-12-04T12:10:00Z',
              updated_at: '2026-12-04T12:10:00Z',
            },
            imported_count: 1,
            card_ids: [20],
          },
          { status: 201 },
        ),
    })

    const renamed = await renameDeck(scopeA, 2, {
      title: 'Renomeado',
      expected_content_version: 1,
    })
    expect(renamed.title).toBe('Renomeado')

    const archivedDeck = await archiveDeck(scopeA, 2)
    expect(archivedDeck.id).toBe(2)

    const archivedCard = await archiveCard(scopeA, 10)
    expect(archivedCard.id).toBe(10)

    const csvExport = await exportDeck(scopeA, 2, 'csv')
    expect(csvExport).toEqual({
      content: 'question,answer,subject\nP1,R1,S1\n',
      mediaType: 'text/csv; charset=utf-8',
      filename: 'deck-2.csv',
    })

    const tsvExport = await exportDeck(scopeA, 2, 'tsv')
    expect(tsvExport.filename).toBe('deck-2.tsv')
    expect(tsvExport.mediaType).toContain('text/plain')

    const imported = await importDeck(scopeA, {
      operation_id: '66666666-6666-4666-8666-666666666666',
      format: 'tsv',
      title: 'Importado',
      default_subject: null,
      payload: 'P1\tR1\tS1',
    })
    expect(imported.imported_count).toBe(1)
    expect(requestsTo(fetchMock, 'PATCH /api/flashcards/decks/2')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'DELETE /api/flashcards/decks/2')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'DELETE /api/flashcards/cards/10')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'POST /api/flashcards/decks/import')).toHaveLength(1)
  })

  it('exportDeck trata erros de rede, HTTP (401/403/session_changed/404), formato invalido e fallback de Content-Type', async () => {
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
    const reasons: string[] = []
    subscribeSessionInvalidation((ev) => {
      reasons.push(ev.reason)
    })

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValueOnce(new TypeError('offline'))
        .mockResolvedValueOnce(Response.json({ code: 'session_changed' }, { status: 409 }))
        .mockResolvedValueOnce(new Response('unauth', { status: 401 }))
        .mockResolvedValueOnce(Response.json({ code: 123 }, { status: 403 }))
        .mockResolvedValueOnce(Response.json({ code: 'flashcard_nao_encontrado' }, { status: 404 }))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => '{"cards":[]}',
        } as unknown as Response),
    )

    await expect(exportDeck(scopeA, 2, 'json')).rejects.toMatchObject({ kind: 'network' })
    await expect(exportDeck(scopeA, 2, 'json')).rejects.toMatchObject({
      kind: 'http',
      status: 409,
      code: 'session_changed',
    })
    await expect(exportDeck(scopeA, 2, 'json')).rejects.toMatchObject({
      kind: 'http',
      status: 401,
      code: null,
    })
    await expect(exportDeck(scopeA, 2, 'json')).rejects.toMatchObject({
      kind: 'http',
      status: 403,
      code: null,
    })
    await expect(exportDeck(scopeA, 2, 'json')).rejects.toMatchObject({
      kind: 'http',
      status: 404,
      code: 'flashcard_nao_encontrado',
    })
    const fallbackRes = await exportDeck(scopeA, 2, 'json')
    expect(fallbackRes).toEqual({
      content: '{"cards":[]}',
      mediaType: 'application/json; charset=utf-8',
      filename: 'deck-2.json',
    })
    expect(reasons).toEqual(['session_changed', 'unauthorized', 'forbidden'])

    await expect(exportDeck(scopeA, 2, 'xml' as unknown as 'json')).rejects.toMatchObject({
      code: 'invalid_schema',
    })

    // Interrupcao no stream de texto vira ApiError interrupted
    const brokenResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => {
        throw new TypeError('stream dropped')
      },
    } as unknown as Response
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(brokenResponse))
    await expect(exportDeck(scopeA, 2, 'csv')).rejects.toMatchObject({
      kind: 'interrupted',
      status: 200,
    })
  })
})

const AT = '2026-12-04T10:00:00Z'
const OP = '33333333-3333-4333-8333-333333333333'
const deckRead = {
  id: 2,
  title: 'Estruturas',
  mission_id: 5,
  content_version: 1,
  created_at: AT,
  updated_at: AT,
}
const input = { question: 'P', answer: 'R', subject: 'S' }
const cardRead = {
  ...input,
  id: 10,
  deck_id: 2,
  content_version: 1,
  review_version: 0,
  step: 5,
  due_at: AT,
  created_at: AT,
  last_reviewed_at: null,
}
const receipt = {
  operation_id: OP,
  card_id: 10,
  status: 'conflict',
  reason: 'review_changed',
  effective_at: null,
  received_at: AT,
}
const versions = { schema_version: 1, schedule_version: 1, generated_at: AT }

describe.each([
  [
    'listDecks',
    'GET /api/flashcards/decks',
    { items: [{ ...deckRead, card_count: 1, due_count: 0 }], next_cursor: null, total_decks: 1 },
    () => listDecks(scopeA),
  ],
  [
    'createDeck',
    'POST /api/flashcards/decks',
    deckRead,
    () => createDeck(scopeA, { operation_id: OP, title: 'E', mission_id: null }),
  ],
  [
    'createCards',
    'POST /api/flashcards/decks/2/cards',
    { operation_id: OP, deck_id: 2, card_ids: [10] },
    () => createCards(scopeA, 2, { operation_id: OP, cards: [input] }),
  ],
  [
    'updateCard',
    'PATCH /api/flashcards/cards/10',
    cardRead,
    () => updateCard(scopeA, 10, { ...input, expected_content_version: 1 }),
  ],
  [
    'downloadDeckSnapshot',
    'GET /api/flashcards/decks/2/download',
    { ...versions, account_id: 'account-a', deck: deckRead, cards: [cardRead] },
    () => downloadDeckSnapshot(scopeA, 2),
  ],
  [
    'syncReviewsApi',
    'POST /api/flashcards/reviews/sync',
    { ...versions, results: [receipt], cards: [cardRead] },
    () => syncReviewsApi(scopeA, { events: [] }),
  ],
  [
    'createSuggestions',
    'POST /api/flashcards/suggestions',
    { operation_id: OP, status: 'ready', candidates: [input] },
    () => createSuggestions(scopeA, { operation_id: OP, subject: 'S', source_text: 'T', count: 1 }),
  ],
  [
    'renameDeck',
    'PATCH /api/flashcards/decks/2',
    deckRead,
    () => renameDeck(scopeA, 2, { title: 'E', expected_content_version: 1 }),
  ],
  [
    'archiveDeck',
    'DELETE /api/flashcards/decks/2',
    { id: 2, archived_at: AT },
    () => archiveDeck(scopeA, 2),
  ],
  [
    'archiveCard',
    'DELETE /api/flashcards/cards/10',
    { id: 10, deck_id: 2, archived_at: AT },
    () => archiveCard(scopeA, 10),
  ],
  [
    'importDeck',
    'POST /api/flashcards/decks/import',
    { operation_id: OP, deck: deckRead, imported_count: 1, card_ids: [10] },
    () =>
      importDeck(scopeA, {
        operation_id: OP,
        format: 'tsv',
        title: null,
        default_subject: 'S',
        payload: 'P\tR',
      }),
  ],
] as [string, string, object, () => Promise<unknown>][])(
  '%s confere a resposta',
  (_name, route, response, call) => {
    it('a resposta de exemplo passa inteira', async () => {
      setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
      routeFetch({ [route]: () => Response.json(response) })
      expect(await call()).toEqual(response)
    })

    it('sem qualquer campo obrigatório, é erro de formato', async () => {
      setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
      for (const field of Object.keys(response)) {
        routeFetch({ [route]: () => Response.json({ ...response, [field]: undefined }) })
        await expect(call(), field).rejects.toMatchObject({ kind: 'format' })
      }
    })
  },
)

it.each([{ step: 6 }, { step: '1' }, { last_reviewed_at: undefined }])(
  'cartão com %j é erro de formato',
  async (broken) => {
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
    routeFetch({
      'PATCH /api/flashcards/cards/10': () => Response.json({ ...cardRead, ...broken }),
    })
    await expect(
      updateCard(scopeA, 10, { ...input, expected_content_version: 1 }),
    ).rejects.toMatchObject({ kind: 'format' })
  },
)
