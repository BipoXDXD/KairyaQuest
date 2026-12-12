import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AiQueueError, AiQueueLeftError } from '../../shared/ai'
import quotaFixture from '../../shared/ai/quota.fixture.json'
import { setSessionContext } from '../../shared/api/sessionContext'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import type { SessionScope } from '../../shared/types/account'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { controlledStream, sseFrame } from '../../test/sse'
import { emptySuggestionDraft } from './drafts'
import { SuggestionEditor, type SuggestionEditorProps } from './SuggestionEditor'
import { useFlashcards } from './useFlashcards'

const SUGGEST = 'POST /api/flashcards/suggestions'
const QUEUE = 'POST /api/ai/queue'
const scope: SessionScope = {
  accountId: 'a',
  sessionId: 's',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const SOURCE = 'Busca binária reduz pela metade.'

describe('a fila nas sugestões', () => {
  let database: LocalDatabase
  beforeEach(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    database = await openLocalDatabase()
    await database.activateSession(scope)
    setSessionContext({ scope, csrfToken: 'csrf' })
  })
  afterEach(() => {
    database.close()
    setSessionContext({ scope: null, csrfToken: null })
    vi.unstubAllGlobals()
  })

  async function generate() {
    const queue = controlledStream()
    const fetchMock = routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
      [SUGGEST]: (init, call) =>
        call === 1
          ? Response.json(
              { code: 'ai_limit_exceeded' },
              { status: 429, headers: { 'Retry-After': '20' } },
            )
          : Response.json({
              operation_id: (jsonBody(init!) as { operation_id: string }).operation_id,
              status: 'ready',
              candidates: [{ question: 'P', answer: 'R', subject: 'Algoritmos' }],
            }),
      [QUEUE]: () => queue.response,
    })
    const { result } = renderHook(() => useFlashcards({ scope }))
    await waitFor(() => expect(result.current.ready).toBe(true))
    act(() => {
      result.current.updateSuggestionDraft({ subject: 'Algoritmos', sourceText: SOURCE, count: 2 })
    })
    let done!: Promise<boolean>
    act(() => {
      done = result.current.generateSuggestions()
    })
    await waitFor(() => expect(requestsTo(fetchMock, QUEUE)).toHaveLength(1))
    act(() => queue.push(sseFrame('queued', { ahead: 1 })))
    await waitFor(() => expect(result.current.suggestionWaiting).toBe(1))
    return { queue, fetchMock, result, done }
  }

  it('espera a vez e gera com a mesma operação', async () => {
    const { queue, fetchMock, result, done } = await generate()
    act(() => queue.push(sseFrame('ready', {})))
    await act(async () => {
      expect(await done).toBe(true)
    })
    expect(result.current.suggestionDraft.candidates).toHaveLength(1)
    const [first, second] = requestsTo(fetchMock, SUGGEST).map(jsonBody)
    expect(second).toEqual(first)
  })

  it('texto longo demais: não entra na fila nem repete, e o texto fica', async () => {
    const fetchMock = routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
      [SUGGEST]: () => Response.json({ code: 'ai_request_too_large' }, { status: 422 }),
    })
    const { result } = renderHook(() => useFlashcards({ scope }))
    await waitFor(() => expect(result.current.ready).toBe(true))
    act(() => {
      result.current.updateSuggestionDraft({ subject: 'Algoritmos', sourceText: SOURCE, count: 2 })
    })
    await act(async () => {
      expect(await result.current.generateSuggestions()).toBe(false)
    })
    expect(requestsTo(fetchMock, SUGGEST)).toHaveLength(1)
    expect(requestsTo(fetchMock, QUEUE)).toHaveLength(0)
    expect(result.current.suggestionError).toMatchObject({ code: 'ai_request_too_large' })
    expect(result.current.suggestionDraft.sourceText).toBe(SOURCE)
  })

  it('cancelar guarda o texto de origem', async () => {
    const { fetchMock, result, done } = await generate()
    act(() => result.current.cancelSuggestionWaiting())
    await act(async () => {
      expect(await done).toBe(false)
    })
    expect(result.current.suggestionError).toBeInstanceOf(AiQueueLeftError)
    expect(result.current.suggestionWaiting).toBeNull()
    expect(result.current.generatingSuggestions).toBe(false)
    expect(result.current.suggestionDraft.sourceText).toBe(SOURCE)
    expect(requestsTo(fetchMock, SUGGEST)).toHaveLength(1)
  })
})

describe('a resposta do último pedido que se perdeu', () => {
  let database: LocalDatabase
  beforeEach(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    database = await openLocalDatabase()
    await database.activateSession(scope)
    setSessionContext({ scope, csrfToken: 'csrf' })
  })
  afterEach(() => {
    database.close()
    setSessionContext({ scope: null, csrfToken: null })
    vi.unstubAllGlobals()
  })

  async function loseAnswer() {
    const fetchMock = routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
      [SUGGEST]: (init, call) =>
        call === 1
          ? Promise.reject(new TypeError('rede'))
          : Response.json({
              operation_id: (jsonBody(init!) as { operation_id: string }).operation_id,
              status: 'ready',
              candidates: [{ question: 'P', answer: 'R', subject: 'Algoritmos' }],
            }),
    })
    const { result } = renderHook(() => useFlashcards({ scope }))
    await waitFor(() => expect(result.current.ready).toBe(true))
    act(() => {
      result.current.updateSuggestionDraft({ subject: 'Algoritmos', sourceText: SOURCE, count: 2 })
    })
    expect(result.current.suggestionResultUnknown).toBe(false)
    await act(async () => void (await result.current.generateSuggestions()))
    expect(result.current.suggestionResultUnknown).toBe(true)
    return { fetchMock, result }
  }

  it('o reenvio usa a mesma operação, sem fila, e encerra a dúvida', async () => {
    const { fetchMock, result } = await loseAnswer()
    await act(async () => void (await result.current.generateSuggestions()))
    expect(result.current.suggestionDraft.candidates).toHaveLength(1)
    expect(result.current.suggestionResultUnknown).toBe(false)
    const [first, second] = requestsTo(fetchMock, SUGGEST).map(jsonBody)
    expect(second).toEqual(first)
    expect(requestsTo(fetchMock, QUEUE)).toHaveLength(0)
  })

  it('mudar o texto é outro pedido, e volta a depender da cota', async () => {
    const { result } = await loseAnswer()
    act(() => {
      result.current.updateSuggestionDraft({ sourceText: 'Outro texto.' })
    })
    expect(result.current.suggestionResultUnknown).toBe(false)
  })
})

describe('a fila e a cota no editor de sugestões', () => {
  const editor = (props: Partial<SuggestionEditorProps>) => (
    <SuggestionEditor
      draft={{ ...emptySuggestionDraft(null), subject: 'Algoritmos', sourceText: SOURCE }}
      decks={[]}
      writeStatus="idle"
      generating={false}
      waiting={null}
      quota={null}
      resultUnknown={false}
      saving={false}
      error={null}
      successCount={null}
      frozen={false}
      onChange={vi.fn()}
      onUpdateCandidate={vi.fn()}
      onRemoveCandidate={vi.fn()}
      onGenerate={vi.fn(() => true)}
      onCancelWaiting={vi.fn()}
      onSaveSelected={vi.fn(() => true)}
      {...props}
    />
  )
  const mount = (props: Partial<SuggestionEditorProps>) => renderWithI18n(editor(props))

  it('cota zero libera só o reenvio de um pedido sem resultado conhecido', () => {
    const onGenerate = vi.fn(() => true)
    mount({ quota: { ...quotaFixture, remaining: 0 }, resultUnknown: true, onGenerate })
    const generate = screen.getByTestId('suggestions-generate')
    expect(generate).toBeEnabled()
    fireEvent.click(generate)
    expect(onGenerate).toHaveBeenCalledTimes(1)
  })

  it('mostra a posição, e sair da fila leva o foco do Cancelar ao botão de gerar', async () => {
    const onCancelWaiting = vi.fn()
    const { container, rerender } = mount({ generating: true, waiting: 0, onCancelWaiting })
    expect(screen.getByTestId('ai-queue')).toHaveTextContent('Você é o próximo.')
    expect((await axe.run(container)).violations).toEqual([])
    const cancel = screen.getByRole('button', { name: 'Cancelar' })
    cancel.focus()
    fireEvent.click(cancel)
    expect(onCancelWaiting).toHaveBeenCalledTimes(1)
    // A vez chegou: o pedido segue, e a cota já mostra zero.
    rerender(editor({ generating: true, quota: { ...quotaFixture, remaining: 0 } }))
    expect(screen.getByTestId('suggestions-generate')).toHaveFocus()
  })

  it.each([
    [new AiQueueLeftError(), 'Você saiu da fila. Seu texto ficou guardado.', false],
    [
      new AiQueueError('full'),
      'A Kairya está muito ocupada agora. Seu texto ficou guardado.',
      true,
    ],
  ])('%s tem texto próprio', (error, text, danger) => {
    mount({ error })
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(text)
    expect(alert.classList.contains('text-feedback-danger')).toBe(danger)
  })

  it('cota zero: gerar desabilitado com o motivo, e o texto segue editável', () => {
    const onGenerate = vi.fn(() => true)
    mount({ quota: { ...quotaFixture, remaining: 0 }, onGenerate })
    const generate = screen.getByTestId('suggestions-generate')
    expect(generate).toBeDisabled()
    expect(generate).toHaveAccessibleDescription(/Seus 6 pedidos de hoje acabaram/)
    expect(screen.getByDisplayValue(SOURCE)).toBeEnabled()
    fireEvent.submit(generate.closest('form')!)
    expect(onGenerate).not.toHaveBeenCalled()
  })
})
