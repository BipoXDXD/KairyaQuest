import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { Locale } from '../../shared/i18n/locale'
import { openLocalDatabase } from '../../shared/storage/localDatabase'
import { saveSnapshot } from '../../shared/storage/snapshotCache'
import { requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { readSource } from '../../test/readSource'
import { parseWeeklyProgress, type WeeklyProgress } from './weeklyApi'
import { WeeklySummaryPanel } from './WeeklySummaryPanel'

const DEFAULT = 'GET /api/progress/weekly'
const PREVIOUS = 'GET /api/progress/weekly?week=previous'

const current = parseWeeklyProgress(
  JSON.parse(readSource('../tests/fixtures/weekly_progress.json')),
)
const previous: WeeklyProgress = {
  ...current,
  week: 'previous',
  period: { start: '2026-11-30', end: '2026-12-06' },
  comparison_period: { start: '2026-11-23', end: '2026-11-29' },
  daily_focus: ['11-30', '12-01', '12-02', '12-03', '12-04', '12-05', '12-06'].map((day) => ({
    date: `2026-${day}`,
    focus_minutes: 10,
  })),
}
const nothing = {
  focus_minutes: 0,
  missions_completed: 0,
  flashcards_reviewed: 0,
  retention_percent: null,
  quizzes_completed: 0,
}

const answer =
  (body: unknown): Route =>
  () =>
    Response.json(body)

function mount(
  routes: Record<string, Route>,
  options: { locale?: Locale; isOffline?: boolean } = {},
) {
  const fetchMock = routeFetch(routes)
  const actions = {
    onOpenHeadquarters: vi.fn(),
    onOpenFlashcards: vi.fn(),
    onOpenMission: vi.fn(),
    onPlanWithKairya: vi.fn(),
  }
  const view = renderWithI18n(
    <WeeklySummaryPanel isOffline={options.isOffline ?? false} {...actions} />,
    { locale: options.locale },
  )
  return { ...view, ...actions, fetchMock }
}

const planButton = () => screen.getByRole('button', { name: 'Planejar com a Kairya' })

async function expectNoViolations(container: HTMLElement) {
  expect((await axe.run(container)).violations).toEqual([])
}

describe('WeeklySummaryPanel', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('mostra a semana, a comparação, os totais e os dias', async () => {
    const { container } = mount({ [DEFAULT]: answer(current) })

    const panel = screen.getByRole('region', { name: 'Sua semana' })
    expect(
      await within(panel).findByText(
        '7 a 11 de dezembro, comparada com segunda a sexta da semana anterior',
      ),
    ).toBeVisible()
    const totals = within(panel).getByTestId('week-totals')
    expect(
      [...totals.children].map((total) => [...total.children].map((el) => el.textContent)),
    ).toEqual([
      ['Foco', '3 h 20 min', '+40 min'],
      ['Missões', '5', 'igual'],
      ['Cartões', '48', '12 a menos'],
      ['Retenção', '82%', '+7 pontos'],
    ])
    expect(within(panel).getByRole('list', { name: 'Foco por dia' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Esta semana' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('button', { name: 'Semana passada' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    for (const button of within(panel).getAllByRole('button')) {
      expect(button).toHaveClass('min-h-11')
    }
    await expectNoViolations(container)
  })

  it('a queda tem o mesmo tom da alta, nunca a cor de erro', async () => {
    const { container } = mount({ [DEFAULT]: answer(current) })
    const drop = await screen.findByText('12 a menos')
    expect(drop).toHaveClass('text-text-muted')
    expect(drop.className).toBe(screen.getByText('+40 min').className)
    expect(container.querySelector('.text-feedback-danger')).toBeNull()
  })

  it('a cor da lanterna fica só nas barras e no botão principal', async () => {
    const { container } = mount({ [DEFAULT]: answer(current) })
    await screen.findByTestId('week-totals')
    const lit = [...container.querySelectorAll('[class*="action-primary"]')]
    expect(lit.filter((element) => element.closest('[data-testid="week-bar"]') === null)).toEqual([
      planButton(),
    ])
  })

  it('a atenção mantém a ordem do servidor e cada item leva ao seu lugar', async () => {
    const view = mount({ [DEFAULT]: answer(current) })
    const list = await screen.findByRole('list', { name: 'O que merece atenção' })
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => [...item.children].map((el) => el.textContent)),
    ).toEqual([
      ['2 missões atrasadas', 'Ver missões'],
      ['12 cartões para revisar', 'Revisar'],
      ['“Derivadas” recebeu avaliação parcial', 'Abrir missão'],
    ])

    fireEvent.click(within(list).getByRole('button', { name: 'Ver missões' }))
    expect(view.onOpenHeadquarters).toHaveBeenCalledOnce()
    fireEvent.click(within(list).getByRole('button', { name: 'Revisar' }))
    expect(view.onOpenFlashcards).toHaveBeenCalledOnce()
    fireEvent.click(within(list).getByRole('button', { name: 'Abrir missão' }))
    expect(view.onOpenMission).toHaveBeenCalledExactlyOnceWith(41)
  })

  it('sem nada para atender, a lista some e o botão da Kairya continua', async () => {
    mount({ [DEFAULT]: answer({ ...current, attention: [] }) })
    await screen.findByTestId('week-totals')
    expect(screen.queryByText('O que merece atenção')).toBeNull()
    expect(planButton()).toBeEnabled()
  })

  it('semana em branco convida a começar, sem números nem barras; atenção e botão ficam', async () => {
    const { container } = mount({
      [DEFAULT]: answer({
        ...current,
        totals: nothing,
        quiz_results: null,
        daily_focus: current.daily_focus.map(({ date }) => ({ date, focus_minutes: 0 })),
      }),
    })
    expect(
      await screen.findByText('Sua semana ainda está em branco. Comece pelo que está aberto.'),
    ).toBeVisible()
    expect(screen.queryByTestId('week-totals')).toBeNull()
    expect(screen.queryByRole('list', { name: 'Foco por dia' })).toBeNull()
    expect(screen.getByRole('list', { name: 'O que merece atenção' })).toBeVisible()
    expect(planButton()).toBeEnabled()
    await expectNoViolations(container)
  })

  it.each<[Locale, string, WeeklyProgress, string]>([
    [
      'pt-BR',
      'a atual sem nada em aberto',
      { ...current, totals: nothing, quiz_results: null, attention: [] },
      'Sua semana ainda está em branco. Planeje o primeiro passo com a Kairya.',
    ],
    [
      'en',
      'a atual sem nada em aberto',
      { ...current, totals: nothing, quiz_results: null, attention: [] },
      'Your week is still blank. Plan your first step with Kairya.',
    ],
    [
      'pt-BR',
      'a passada',
      { ...previous, totals: nothing, quiz_results: null },
      'Semana passada sem registros. Que tal um passo pequeno hoje?',
    ],
    [
      'en',
      'a passada',
      { ...previous, totals: nothing, quiz_results: null, attention: [] },
      'Nothing recorded last week. How about a small step today?',
    ],
  ])('semana em branco (%s): %s tem texto próprio', async (locale, _case, summary, text) => {
    mount({ [DEFAULT]: answer(summary) }, { locale })
    expect(await screen.findByText(text)).toBeVisible()
    expect(screen.queryByTestId('week-totals')).toBeNull()
  })

  it('o botão da atenção não encolhe nem quebra, qualquer que seja o título', async () => {
    mount({ [DEFAULT]: answer(current) })
    const list = await screen.findByRole('list', { name: 'O que merece atenção' })
    for (const button of within(list).getAllByRole('button')) {
      expect(button.parentElement).toHaveClass('shrink-0', 'whitespace-nowrap')
    }
  })

  it.each([
    ['focus_minutes', '1 min'],
    ['missions_completed', '1'],
    ['flashcards_reviewed', '1'],
  ] as const)('basta um total acima de zero para a grade aparecer: %s', async (field, text) => {
    mount({ [DEFAULT]: answer({ ...current, totals: { ...nothing, [field]: 1 } }) })
    const totals = await screen.findByTestId('week-totals')
    expect(within(totals).getByText(text)).toBeVisible()
    expect(within(totals).getByText('sem revisões')).toBeVisible()
    expect(within(totals).getByText('sem base para comparar')).toBeVisible()
  })

  it.each<[Locale, string]>([
    ['pt-BR', '2 simulados: 14 certas, 4 parciais e 2 erradas'],
    ['en', '2 practice tests: 14 correct, 4 partial and 2 wrong'],
  ])('os simulados são uma linha abaixo dos quatro números (%s)', async (locale, text) => {
    const { container } = mount(
      {
        [DEFAULT]: answer({
          ...current,
          totals: { ...current.totals, quizzes_completed: 2 },
          quiz_results: { correct: 14, partial: 4, wrong: 2 },
        }),
      },
      { locale },
    )
    const totals = await screen.findByTestId('week-totals')
    expect(totals.children).toHaveLength(4)
    expect(screen.getByText(text)).toBe(totals.nextElementSibling)
    await expectNoViolations(container)
  })

  it('sem simulado na semana não há linha', async () => {
    mount({
      [DEFAULT]: answer({
        ...current,
        totals: { ...current.totals, quizzes_completed: 0 },
        quiz_results: null,
      }),
    })
    expect((await screen.findByTestId('week-totals')).nextElementSibling).toBeNull()
    expect(screen.queryByText(/simulado/)).toBeNull()
  })

  it('a semana só com simulado não está em branco', async () => {
    mount({
      [DEFAULT]: answer({
        ...current,
        totals: { ...nothing, quizzes_completed: 1 },
        quiz_results: { correct: 5, partial: 0, wrong: 0 },
      }),
    })
    expect(await screen.findByTestId('week-totals')).toBeVisible()
    expect(screen.getByText('1 simulado: 5 certas, 0 parciais e 0 erradas')).toBeVisible()
    expect(screen.queryByText(/ainda está em branco/)).toBeNull()
  })

  it('ao trocar de semana, segura a altura enquanto carrega e depois solta', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(420)
    let release!: (response: Response) => void
    const { container } = mount({
      [DEFAULT]: answer(current),
      [PREVIOUS]: () =>
        new Promise((resolve) => {
          release = resolve
        }),
    })
    await screen.findByTestId('week-totals')

    fireEvent.click(screen.getByRole('button', { name: 'Semana passada' }))

    expect(screen.getByRole('button', { name: 'Semana passada' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('status')).toHaveTextContent('Carregando a sua semana…')
    expect(screen.getByTestId('week-content').style.minHeight).toBe('420px')
    await expectNoViolations(container)

    await act(async () => release(Response.json(previous)))
    expect(
      await screen.findByText(
        '30 de novembro a 6 de dezembro, comparada com segunda a domingo da semana anterior',
      ),
    ).toBeVisible()
    expect(screen.getByTestId('week-content').style.minHeight).toBe('')
  })

  it('a falha diz o que houve e tentar de novo carrega', async () => {
    const { container } = mount({
      [DEFAULT]: (_init, call) =>
        call === 1 ? new Response(null, { status: 500 }) : Response.json(current),
    })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('O servidor não conseguiu atender o pedido.')
    expect(screen.queryByRole('button', { name: 'Planejar com a Kairya' })).toBeNull()
    await expectNoViolations(container)

    fireEvent.click(within(alert).getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByTestId('week-totals')).toBeVisible()
  })

  it('o botão da Kairya chama quem abre a conversa', async () => {
    const view = mount({ [DEFAULT]: answer(current) })
    await screen.findByTestId('week-totals')
    expect(planButton()).not.toHaveAccessibleDescription()
    fireEvent.click(planButton())
    expect(view.onPlanWithKairya).toHaveBeenCalledOnce()
  })

  it.each<[Locale, string, string]>([
    ['pt-BR', 'Planejar com a Kairya', 'A Kairya precisa de internet para planejar com você.'],
    ['en', 'Plan with Kairya', 'Kairya needs an internet connection to plan with you.'],
  ])('sem internet, o botão fica desativado e diz por quê (%s)', async (locale, name, reason) => {
    const view = mount({ [DEFAULT]: answer(current) }, { locale, isOffline: true })
    const button = await screen.findByRole('button', { name })

    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription(reason)
    expect(screen.getByText(reason)).toBeVisible()
    // Continua no caminho do Tab: é assim que o motivo é ouvido.
    button.focus()
    expect(button).toHaveFocus()
    fireEvent.click(button)
    expect(view.onPlanWithKairya).not.toHaveBeenCalled()
    await expectNoViolations(view.container)
  })

  it.each([
    ['de hoje, avisa a hora', '2026-12-06T15:00:00Z', 'Modo offline · salvo às 12:05'],
    [
      'de outro dia, avisa também a data',
      '2026-12-07T15:00:00Z',
      'Modo offline · salvo em 6 de dezembro, às 00:05',
    ],
  ])('a cópia do aparelho %s e mostra as datas dela', async (_case, now, badge) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) })
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const scope = {
      accountId: 'acc-week-panel',
      sessionId: 'sess-week-panel',
      epoch: 1,
      offlineUntil: '2035-01-01T00:00:00Z',
    }
    const database = await openLocalDatabase()
    await database.activateSession(scope)
    setSessionContext({ scope, csrfToken: 'csrf-week' })
    await saveSnapshot(scope, 'week-previous', previous, '2026-12-06T03:05:00.000Z')
    const fetchMock = routeFetch({ [DEFAULT]: () => Promise.reject(new TypeError('sem rede')) })
    try {
      renderWithI18n(
        <WeeklySummaryPanel
          scope={scope}
          isOffline
          onOpenHeadquarters={vi.fn()}
          onOpenFlashcards={vi.fn()}
          onOpenMission={vi.fn()}
          onPlanWithKairya={vi.fn()}
        />,
      )
      expect((await screen.findByTestId('week-offline-badge')).textContent).toBe(badge)
      expect(screen.getByText(/^30 de novembro a 6 de dezembro/)).toBeVisible()
      expect(screen.getByRole('button', { name: 'Semana passada' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      expect(requestsTo(fetchMock, DEFAULT)).toHaveLength(1)
    } finally {
      setSessionContext({ scope: null, csrfToken: null })
      database.close()
    }
  })

  it('com o dado do servidor, não há aviso de cópia', async () => {
    mount({ [DEFAULT]: answer(current) })
    await screen.findByTestId('week-totals')
    await waitFor(() => expect(screen.queryByTestId('week-offline-badge')).toBeNull())
  })
})
