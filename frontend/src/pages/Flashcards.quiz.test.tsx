import { createRef, type Ref } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listOutbox, recordReview, saveDownload, type CardRead } from '../features/flashcards'
import type { QuizOptions, QuizRequeue } from '../features/quizzes'
import { setSessionContext } from '../shared/api/sessionContext'
import type { Locale } from '../shared/i18n/locale'
import { openLocalDatabase, type LocalDatabase } from '../shared/storage/localDatabase'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../shared/types/activity'
import { jsonBody, requestsTo, routeFetch, type Route } from '../test/fetchRoutes'
import { renderWithI18n } from '../test/i18n'
import { ANSWERING, COMPLETED, COMPLETION, GRADING, OPTIONS } from '../test/quizServer'
import { stubViewport } from '../test/viewport'
import { Flashcards, type FlashcardsPageProps } from './Flashcards'

const NOW = '2026-12-12T14:09:00Z'
const LATER = '2026-12-30T09:00:00Z'
const SYNC = 'POST /api/flashcards/reviews/sync'
const DECKS = 'GET /api/flashcards/decks'
const QUIZ_OPTIONS = 'GET /api/quizzes/options'
const QUIZ_SAVE_3 = 'PUT /api/quizzes/7/responses/3'
const QUIZ_REQUEUE = 'POST /api/quizzes/7/requeue'
const NOT_SENT = 'Suas revisões ainda não foram enviadas. Sincronize e tente de novo.'

const scope: SessionScope = {
  accountId: 'user-a',
  sessionId: '11111111-1111-4111-8111-111111111111',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

type PageHandle = NonNullable<FlashcardsPageProps['ref']> extends Ref<infer T> ? T : never

function makeCard(overrides: Partial<CardRead> = {}): CardRead {
  return {
    id: 10,
    deck_id: 1,
    question: 'O que é uma chave estrangeira?',
    answer: 'Coluna que referencia outra tabela.',
    subject: 'SQL',
    content_version: 1,
    review_version: 0,
    step: 0,
    due_at: '2026-12-12T09:00:00Z',
    created_at: '2026-11-01T12:00:00Z',
    last_reviewed_at: null,
    ...overrides,
  }
}

const deck = {
  id: 1,
  title: 'Banco de dados',
  mission_id: null,
  content_version: 1,
  created_at: '2026-11-01T12:00:00Z',
  updated_at: '2026-11-01T12:00:00Z',
}

function download(card: CardRead) {
  return saveDownload(scope, {
    schema_version: 1,
    schedule_version: 1,
    account_id: scope.accountId,
    generated_at: '2026-12-12T10:00:00Z',
    deck,
    cards: [card],
  })
}

const decksRoute: Route = () =>
  Response.json({
    items: [{ ...deck, card_count: 1, due_count: 1 }],
    next_cursor: null,
    total_decks: 1,
  })

const freeOptions: QuizOptions = { ...OPTIONS, open: null }

const openAnsweringOptions: QuizOptions = {
  ...OPTIONS,
  open: {
    id: 7,
    subject_title: 'Banco de dados',
    state: 'answering',
    question_count: 5,
    deadline_at: ANSWERING.deadline_at,
  },
}

const openGradingOptions: QuizOptions = {
  ...OPTIONS,
  open: {
    id: 7,
    subject_title: 'Banco de dados',
    state: 'grading',
    question_count: 5,
    deadline_at: null,
  },
}

const markedGrading = {
  ...GRADING,
  items: GRADING.items.map((item) => ({ ...item, mark: item.mark ?? ('wrong' as const) })),
}

/** O servidor aceita a revisão e devolve o cartão uma versão à frente. */
const reviewed = makeCard({
  review_version: 1,
  step: 1,
  due_at: LATER,
  last_reviewed_at: '2026-12-12T14:00:00Z',
})

function syncRoute(status: 'applied' | 'conflict'): Route {
  return (init) => {
    const { events } = jsonBody(init!) as { events: { operation_id: string }[] }
    return Response.json({
      schema_version: 1,
      schedule_version: 1,
      generated_at: NOW,
      results: events.map(({ operation_id }) => ({
        operation_id,
        card_id: 10,
        status,
        reason: status === 'conflict' ? 'review_changed' : null,
        effective_at: status === 'conflict' ? null : '2026-12-12T14:00:00Z',
        received_at: NOW,
      })),
      cards: [reviewed],
    })
  }
}

async function mount(
  props: Partial<FlashcardsPageProps> = {},
  {
    routes = {},
    locale,
    options = freeOptions,
  }: { routes?: Record<string, Route>; locale?: Locale; options?: QuizOptions } = {},
) {
  const fetchMock = routeFetch({
    [DECKS]: decksRoute,
    [QUIZ_OPTIONS]: () => Response.json(options),
    ...routes,
  })
  const view = renderWithI18n(
    <Flashcards scope={scope} initialSection="quiz" now={() => NOW} {...props} />,
    { locale },
  )
  await waitFor(() => expect(requestsTo(fetchMock, DECKS)).toHaveLength(1))
  await act(async () => undefined)
  return { ...view, fetchMock }
}

async function openAnswering(
  props: Partial<FlashcardsPageProps> = {},
  options: { routes?: Record<string, Route>; locale?: Locale } = {},
) {
  const mounted = await mount(props, {
    ...options,
    options: openAnsweringOptions,
    routes: {
      'GET /api/quizzes/7': () => Response.json(ANSWERING),
      [QUIZ_SAVE_3]: () => Response.json({ position: 3, saved_at: NOW }),
      ...options.routes,
    },
  })
  await click(options.locale === 'en' ? 'Continue' : 'Continuar')
  await screen.findByText('O que faz um INNER JOIN?')
  return mounted
}

async function openCompleted(
  props: Partial<FlashcardsPageProps> = {},
  routes: Record<string, Route> = {},
) {
  const mounted = await mount(props, {
    routes: {
      'GET /api/quizzes/7': () => Response.json(COMPLETED),
      [QUIZ_REQUEUE]: () =>
        Response.json({
          requeued: 1,
          skipped: 0,
          generated_at: NOW,
          cards: [{ ...reviewed, due_at: NOW }],
        } satisfies QuizRequeue),
      ...routes,
    },
  })
  await click('Ver respostas do último')
  await screen.findByRole('button', { name: 'Trazer 2 errados para hoje' })
  return mounted
}

const click = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole('button', { name })))
const tab = (name: string) =>
  within(screen.getByRole('navigation', { name: 'Seções de flashcards' })).getByRole('button', {
    name,
  })
const answerField = (locale: Locale = 'pt-BR') =>
  screen.getByLabelText(locale === 'en' ? 'Your answer (optional)' : 'Sua resposta (opcional)')

let db: LocalDatabase

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openLocalDatabase()
  await db.activateSession(scope)
  setSessionContext({ scope, csrfToken: 'csrf-a' })
})

afterEach(() => {
  db.close()
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('pages/Flashcards: aba Simulado', () => {
  it.each<[Locale, string, string]>([
    ['pt-BR', 'Seções de flashcards', 'Simulado'],
    ['en', 'Flashcards sections', 'Practice test'],
  ])('é a quinta aba, numa grade de duas colunas no celular (%s)', async (locale, nav, name) => {
    stubViewport('mobile')
    const { container } = await mount({ initialSection: undefined }, { locale })
    const tabs = within(screen.getByRole('navigation', { name: nav })).getAllByRole('button')
    expect(tabs).toHaveLength(5)
    expect(tabs[4]).toHaveAccessibleName(name)
    expect(tabs[4]).toHaveClass('min-h-11')
    expect(tabs[4].parentElement).toHaveClass('grid-cols-2', 'sm:flex-wrap')
    expect(screen.queryByTestId('quiz-panel')).toBeNull()

    await act(async () => fireEvent.click(tabs[4]))
    expect(tabs[4]).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('quiz-panel').parentElement).toHaveClass('min-w-0')
    expect((await axe.run(container)).violations).toEqual([])
  })

  it('entrega ao simulado a matéria, a rede e os caminhos para fora', async () => {
    const onReward = vi.fn()
    const onOpenSubjects = vi.fn()
    await mount({ initialQuizSubjectId: 5, onReward, onOpenSubjects })
    expect(screen.getByRole('combobox', { name: 'Matéria' })).toHaveDisplayValue('Cálculo')

    await click('Ir para Matérias')
    expect(onOpenSubjects).toHaveBeenCalledOnce()

    // Concluir simulado com recompensa avisa onReward
    const gradingView = await mount(
      { onReward },
      {
        options: openGradingOptions,
        routes: {
          'GET /api/quizzes/7': () => Response.json(GRADING),
          'PUT /api/quizzes/7/marks': () => Response.json(markedGrading),
          'POST /api/quizzes/7/complete': () => Response.json(COMPLETION),
        },
      },
    )
    const panels = screen.getAllByTestId('quiz-panel')
    await act(async () =>
      fireEvent.click(within(panels[1]!).getByRole('button', { name: 'Continuar' })),
    )
    await within(panels[1]!).findByRole('button', { name: 'Marcar as que faltam como erradas' })
    await act(async () =>
      fireEvent.click(
        within(panels[1]!).getByRole('button', { name: 'Marcar as que faltam como erradas' }),
      ),
    )
    await act(async () =>
      fireEvent.click(within(panels[1]!).getByRole('button', { name: 'Concluir simulado' })),
    )
    expect(onReward).toHaveBeenCalledOnce()
    gradingView.unmount()
  })

  it('sem matéria escolhida, sem rede e com o app travado, o simulado fica sabendo', async () => {
    const snapshot: ActivitySnapshot = { revision: 1, busy: false, frozen: true }
    const activity: ActivityPort = {
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
      tryStart: () => null,
      tryFreeze: () => null,
    }
    await mount({ activity })
    expect(screen.getByRole('combobox', { name: 'Matéria' })).toHaveDisplayValue('Banco de dados')
    expect(screen.getByText('Esta sessão está só para leitura agora.')).toBeVisible()

    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(screen.getByText('O simulado precisa de internet.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Começar simulado' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    online.mockRestore()
  })

  it('sem quem ouça, onReward e onOpenSubjects opcionais não quebram a tela', async () => {
    await mount({ initialQuizSubjectId: 5 })
    await click('Ir para Matérias')
    expect(screen.getByTestId('quiz-panel')).toBeVisible()

    const gradingView = await mount(
      {},
      {
        options: openGradingOptions,
        routes: {
          'GET /api/quizzes/7': () => Response.json(GRADING),
          'PUT /api/quizzes/7/marks': () => Response.json(markedGrading),
          'POST /api/quizzes/7/complete': () => Response.json(COMPLETION),
        },
      },
    )
    const panels = screen.getAllByTestId('quiz-panel')
    await act(async () =>
      fireEvent.click(within(panels[1]!).getByRole('button', { name: 'Continuar' })),
    )
    await within(panels[1]!).findByRole('button', { name: 'Marcar as que faltam como erradas' })
    await act(async () =>
      fireEvent.click(
        within(panels[1]!).getByRole('button', { name: 'Marcar as que faltam como erradas' }),
      ),
    )
    await act(async () =>
      fireEvent.click(within(panels[1]!).getByRole('button', { name: 'Concluir simulado' })),
    )
    expect(within(panels[1]!).getByText('+20 XP')).toBeVisible()
    gradingView.unmount()
  })

  it('criar cartões abre o editor sem perder o rascunho, com o foco na aba', async () => {
    await mount({ initialSection: 'editor' })
    fireEvent.change(screen.getByLabelText('Título do baralho'), { target: { value: 'Redes' } })
    await act(async () => fireEvent.click(tab('Simulado')))
    fireEvent.change(await screen.findByRole('combobox', { name: 'Matéria' }), {
      target: { value: '4' },
    })
    const createBtn = screen.getByRole('button', { name: 'Criar cartões' })
    createBtn.focus()
    await act(async () => fireEvent.click(createBtn))
    expect(screen.getByLabelText('Título do baralho')).toHaveValue('Redes')
    expect(tab('Criar e editar')).toHaveFocus()
  })

  describe('trazer os errados', () => {
    it('envia a fila antes, e só então traz; a revisão offline não se perde', async () => {
      await download(makeCard())
      await recordReview(scope, 10, 'remembered', '2026-12-12T14:00:00Z')
      const onDueCountChange = vi.fn()
      const { fetchMock } = await openCompleted(
        { onDueCountChange },
        {
          [SYNC]: syncRoute('applied'),
          [QUIZ_REQUEUE]: async () => {
            // Neste ponto a revisão já está no servidor.
            expect(await listOutbox(scope)).toEqual([])
            return Response.json({
              requeued: 1,
              skipped: 0,
              generated_at: NOW,
              cards: [{ ...reviewed, due_at: NOW }],
            } satisfies QuizRequeue)
          },
        },
      )

      await click('Trazer 2 errados para hoje')
      await screen.findByText('Pronto: 1 na revisão de hoje.')

      expect(requestsTo(fetchMock, SYNC)).toHaveLength(1)
      expect(requestsTo(fetchMock, QUIZ_REQUEUE)).toHaveLength(1)
      expect(screen.getByText('Nenhum conflito')).toBeVisible()
      expect(screen.queryByText(NOT_SENT)).toBeNull()
      expect(requestsTo(fetchMock, DECKS)).toHaveLength(2)
      expect(onDueCountChange).toHaveBeenLastCalledWith(1)
    })

    it('com a fila vazia, traz direto', async () => {
      const { fetchMock } = await openCompleted()
      await click('Trazer 2 errados para hoje')
      await screen.findByText('Pronto: 1 na revisão de hoje.')
      expect(requestsTo(fetchMock, SYNC)).toHaveLength(0)
      expect(requestsTo(fetchMock, QUIZ_REQUEUE)).toHaveLength(1)
    })

    it('se o envio falha, avisa e não traz; sincronizar pelo painel limpa o aviso', async () => {
      await download(makeCard())
      const event = await recordReview(scope, 10, 'remembered', '2026-12-12T14:00:00Z')
      const { container, fetchMock } = await openCompleted(
        {},
        {
          [SYNC]: (init, call) =>
            call === 1 ? new Response(null, { status: 503 }) : syncRoute('applied')(init, call),
        },
      )

      await click('Trazer 2 errados para hoje')
      const notice = await screen.findByText(NOT_SENT)
      expect(notice).toHaveAttribute('role', 'alert')
      expect(requestsTo(fetchMock, QUIZ_REQUEUE)).toHaveLength(0)
      expect(await listOutbox(scope)).toEqual([event])
      expect((await axe.run(container)).violations).toEqual([])

      await click('Sincronizar revisões')
      await waitFor(() => expect(screen.queryByText(NOT_SENT)).toBeNull())
      await click('Trazer 2 errados para hoje')
      await screen.findByText('Pronto: 1 na revisão de hoje.')
    })

    it('revisão recusada pelo servidor: avisa e não traz', async () => {
      await download(makeCard())
      await recordReview(scope, 10, 'remembered', '2026-12-12T14:00:00Z')
      const { fetchMock } = await openCompleted({}, { [SYNC]: syncRoute('conflict') })
      await click('Trazer 2 errados para hoje')
      expect(await screen.findByText(NOT_SENT)).toBeVisible()
      expect(requestsTo(fetchMock, QUIZ_REQUEUE)).toHaveLength(0)
    })

    it('conflito pendente no aparelho: avisa e não traz até o aluno descartar', async () => {
      await download(makeCard())
      await recordReview(scope, 10, 'remembered', '2026-12-12T14:00:00Z')
      // Outro aparelho revisou antes: a revisão local vira conflito.
      await download(makeCard({ review_version: 3, step: 2, due_at: LATER }))
      const { fetchMock } = await openCompleted()
      await click('Trazer 2 errados para hoje')
      expect(await screen.findByText(NOT_SENT)).toBeVisible()
      expect(requestsTo(fetchMock, QUIZ_REQUEUE)).toHaveLength(0)

      await click('Descartar conflito local')
      await waitFor(() => expect(screen.queryByText(NOT_SENT)).toBeNull())
      await click('Trazer 2 errados para hoje')
      await screen.findByText('Pronto: 1 na revisão de hoje.')
    })

    it('revisão feita em outra aba durante o envio continua na fila: avisa e não traz', async () => {
      await download(makeCard())
      await recordReview(scope, 10, 'remembered', '2026-12-12T14:00:00Z')
      const { fetchMock } = await openCompleted(
        {},
        {
          [SYNC]: async (init, call) => {
            await recordReview(scope, 10, 'again', '2026-12-12T14:05:00Z')
            return syncRoute('applied')(init, call)
          },
        },
      )
      await click('Trazer 2 errados para hoje')
      expect(await screen.findByText(NOT_SENT)).toBeVisible()
      expect(await listOutbox(scope)).toHaveLength(1)
      expect(requestsTo(fetchMock, QUIZ_REQUEUE)).toHaveLength(0)
    })
  })

  describe('resposta ainda não salva', () => {
    it('flush e hasPendingWrites da página somam os do simulado', async () => {
      const ref = createRef<PageHandle>()
      const { fetchMock } = await openAnswering({ ref })
      expect(ref.current!.hasPendingWrites()).toBe(false)
      fireEvent.change(answerField(), { target: { value: 'Linhas com par' } })
      expect(ref.current!.hasPendingWrites()).toBe(true)
      await act(() => ref.current!.flush())
      expect(requestsTo(fetchMock, QUIZ_SAVE_3)).toHaveLength(1)
      expect(ref.current!.hasPendingWrites()).toBe(false)
    })

    it('fora da aba do simulado, flush cuida só dos cartões', async () => {
      const ref = createRef<PageHandle>()
      const { fetchMock } = await mount({ ref, initialSection: 'library' })
      await act(() => ref.current!.flush())
      expect(requestsTo(fetchMock, QUIZ_SAVE_3)).toHaveLength(0)
      expect(ref.current!.hasPendingWrites()).toBe(false)
    })

    it('trocar de aba salva antes de desmontar', async () => {
      let saved!: (res: Response) => void
      await openAnswering(
        {},
        {
          routes: {
            [QUIZ_SAVE_3]: () =>
              new Promise((resolve) => {
                saved = resolve
              }),
          },
        },
      )
      fireEvent.change(answerField(), { target: { value: 'Linhas com par' } })
      tab('Baralhos').focus()
      await act(async () => fireEvent.click(tab('Baralhos')))

      expect(screen.getByTestId('quiz-panel')).toBeVisible()
      expect(screen.getByText('Salvando sua resposta antes de sair…')).toBeVisible()

      await act(async () => saved(Response.json({ position: 3, saved_at: NOW })))
      expect(screen.queryByTestId('quiz-panel')).toBeNull()
      expect(screen.getByTestId('flashcards-deck-list')).toBeVisible()
      expect(tab('Baralhos')).toHaveFocus()
    })

    it.each<[Locale, string, string, string, string]>([
      [
        'pt-BR',
        'Estudar',
        'Simulado',
        'Sua resposta ainda não foi salva. Se sair agora, o último trecho se perde.',
        'Continuar no simulado',
      ],
      [
        'en',
        'Study',
        'Practice test',
        'Your answer isn’t saved yet. If you leave now, the last part is lost.',
        'Stay in the practice test',
      ],
    ])(
      'se flush rejeitar ao trocar de aba (%s), mantém Simulado aberto, exibe aviso e preserva o texto pendente',
      async (locale, targetTab, quizTab, warning, stayLabel) => {
        const leaveLabel = locale === 'en' ? 'Leave without saving' : 'Sair sem salvar'
        const navLabel = locale === 'en' ? 'Flashcards sections' : 'Seções de flashcards'
        const { container } = await openAnswering(
          {},
          {
            locale,
            routes: {
              [QUIZ_SAVE_3]: () => Promise.reject(new TypeError('sem rede')),
            },
          },
        )
        fireEvent.change(answerField(locale), { target: { value: 'Texto não salvo' } })
        await act(async () =>
          fireEvent.click(
            within(screen.getByRole('navigation', { name: navLabel })).getByRole('button', {
              name: targetTab,
            }),
          ),
        )

        expect(screen.getByRole('alert')).toHaveTextContent(warning)
        expect(screen.getByTestId('quiz-panel')).toBeVisible()
        expect(answerField(locale)).toHaveValue('Texto não salvo')
        expect((await axe.run(container)).violations).toEqual([])

        await click(stayLabel)
        expect(screen.queryByRole('alert')).toBeNull()
        expect(screen.getByTestId('quiz-panel')).toBeVisible()
        expect(answerField(locale)).toHaveValue('Texto não salvo')

        // Quando o botão focado ("Continuar no simulado") sai da tela, o foco volta para a aba Simulado.
        await act(async () =>
          fireEvent.click(
            within(screen.getByRole('navigation', { name: navLabel })).getByRole('button', {
              name: targetTab,
            }),
          ),
        )
        screen.getByRole('button', { name: stayLabel }).focus()
        await click(stayLabel)
        expect(
          within(screen.getByRole('navigation', { name: navLabel })).getByRole('button', {
            name: quizTab,
          }),
        ).toHaveFocus()

        await act(async () =>
          fireEvent.click(
            within(screen.getByRole('navigation', { name: navLabel })).getByRole('button', {
              name: targetTab,
            }),
          ),
        )
        screen.getByRole('button', { name: leaveLabel }).focus()
        await click(leaveLabel)
        expect(screen.queryByTestId('quiz-panel')).toBeNull()
        expect(screen.getByTestId('flashcards-review-session')).toBeVisible()
        expect(
          within(screen.getByRole('navigation', { name: navLabel })).getByRole('button', {
            name: targetTab,
          }),
        ).toHaveFocus()
      },
    )

    it('texto digitado enquanto salvava não some: o aluno é avisado', async () => {
      let releaseFirst!: (res: Response) => void
      await openAnswering(
        {},
        {
          routes: {
            [QUIZ_SAVE_3]: (_init, call) =>
              call === 1
                ? new Promise((resolve) => {
                    releaseFirst = resolve
                  })
                : Promise.reject(new TypeError('sem rede')),
          },
        },
      )
      fireEvent.change(answerField(), { target: { value: 'Trecho 1' } })
      await act(async () => fireEvent.click(tab('Baralhos')))
      fireEvent.change(answerField(), { target: { value: 'Trecho 1 e 2' } })
      await act(async () => releaseFirst(Response.json({ position: 3, saved_at: NOW })))

      expect(screen.getByRole('alert')).toHaveTextContent('Sua resposta ainda não foi salva.')
      expect(screen.getByTestId('quiz-panel')).toBeVisible()
      expect(answerField()).toHaveValue('Trecho 1 e 2')
    })

    it('a última escolha vale: desistir de sair ignora o salvamento que chega depois', async () => {
      const saves: ((res: Response) => void)[] = []
      await openAnswering(
        {},
        {
          routes: {
            [QUIZ_SAVE_3]: () => new Promise((resolve) => saves.push(resolve)),
          },
        },
      )
      fireEvent.change(answerField(), { target: { value: 'Rascunho' } })
      await act(async () => fireEvent.click(tab('Baralhos')))
      await act(async () => fireEvent.click(tab('Simulado')))
      expect(screen.queryByText('Salvando sua resposta antes de sair…')).toBeNull()
      await act(async () => saves[0](Response.json({ position: 3, saved_at: NOW })))
      expect(screen.getByTestId('quiz-panel')).toBeVisible()
    })

    it('falha que chega depois de desistir também é ignorada', async () => {
      let fail!: (error: Error) => void
      await openAnswering(
        {},
        {
          routes: {
            [QUIZ_SAVE_3]: () => new Promise((_resolve, reject) => (fail = reject)),
          },
        },
      )
      fireEvent.change(answerField(), { target: { value: 'Rascunho' } })
      await act(async () => fireEvent.click(tab('Baralhos')))
      await click('Continuar no simulado')
      await act(async () => fail(new TypeError('sem rede')))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.getByTestId('quiz-panel')).toBeVisible()
    })
  })
})
