import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import { openLocalDatabase } from '../../shared/storage/localDatabase'
import type { SessionScope } from '../../shared/types/account'
import { fakeAudio, memoryStorage, type FakeAudio } from '../../test/audioDoubles'
import { pendingUntilAborted, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { flushPendingEffects } from '../../test/flushEffects'
import { renderWithI18n } from '../../test/i18n'
import { KairyaBubble } from '../kairya'
import type { JournalPage } from './journalApi'
import { StudyJournalPanel, type StudyJournalPanelHandle } from './StudyJournalPanel'

const pageAll30: JournalPage = {
  timezone: 'America/Sao_Paulo',
  days: 30,
  kind: 'all',
  items: [
    {
      id: 'focus:1',
      kind: 'focus',
      occurred_at: '2026-12-06T18:00:00Z',
      civil_date: '2026-12-06',
      title: 'Foco curto',
      subtitle: null,
      xp_delta: null,
      metadata: { mission_id: 1, duration_seconds: 45 },
    },
    {
      id: 'focus:2',
      kind: 'focus',
      occurred_at: '2026-12-06T17:00:00Z',
      civil_date: '2026-12-06',
      title: 'Foco medio',
      subtitle: null,
      xp_delta: null,
      metadata: { mission_id: 1, duration_seconds: 1500 },
    },
    {
      id: 'focus:3',
      kind: 'focus',
      occurred_at: '2026-12-06T16:00:00Z',
      civil_date: '2026-12-06',
      title: 'Foco longo',
      subtitle: null,
      xp_delta: null,
      metadata: { mission_id: 1, duration_seconds: 4500 },
    },
    {
      id: 'focus:4',
      kind: 'focus',
      occurred_at: '2026-12-06T15:30:00Z',
      civil_date: '2026-12-06',
      title: 'Foco sem duracao',
      subtitle: null,
      xp_delta: null,
      metadata: {},
    },
    {
      id: 'mission:1',
      kind: 'mission',
      occurred_at: '2026-12-05T15:00:00Z',
      civil_date: '2026-12-05',
      title: 'Missao diaria concluida',
      subtitle: 'diaria',
      xp_delta: 40,
      metadata: { mission_id: 1, mission_type: 'diaria' },
    },
    {
      id: 'mission:2',
      kind: 'mission',
      occurred_at: '2026-12-05T14:00:00Z',
      civil_date: '2026-12-05',
      title: 'Missao avulsa concluida',
      subtitle: 'avulsa',
      xp_delta: 20,
      metadata: { mission_id: 2, mission_type: 'avulsa' },
    },
    {
      id: 'mission:3',
      kind: 'mission',
      occurred_at: '2026-12-05T13:00:00Z',
      civil_date: '2026-12-05',
      title: 'Missao especial concluida',
      subtitle: 'especial',
      xp_delta: 660,
      metadata: { mission_id: 3, mission_type: 'especial' },
    },
    {
      id: 'mission:4',
      kind: 'mission',
      occurred_at: '2026-12-05T12:30:00Z',
      civil_date: '2026-12-05',
      title: 'Missao tipo desconhecido',
      subtitle: null,
      xp_delta: null,
      metadata: { mission_type: 'outra' },
    },
    {
      id: 'evaluation:1',
      kind: 'evaluation',
      occurred_at: '2026-12-04T15:00:00Z',
      civil_date: '2026-12-04',
      title: 'Avaliacao atende',
      subtitle: 'atende',
      xp_delta: 20,
      metadata: { verdict: 'atende' },
    },
    {
      id: 'evaluation:2',
      kind: 'evaluation',
      occurred_at: '2026-12-04T14:00:00Z',
      civil_date: '2026-12-04',
      title: 'Avaliacao parcial',
      subtitle: 'parcial',
      xp_delta: null,
      metadata: { verdict: 'parcial' },
    },
    {
      id: 'evaluation:3',
      kind: 'evaluation',
      occurred_at: '2026-12-04T13:00:00Z',
      civil_date: '2026-12-04',
      title: 'Avaliacao ajustes',
      subtitle: 'nao_atende',
      xp_delta: null,
      metadata: { verdict: 'nao_atende' },
    },
    {
      id: 'evaluation:4',
      kind: 'evaluation',
      occurred_at: '2026-12-04T12:00:00Z',
      civil_date: '2026-12-04',
      title: 'Avaliacao desconhecida',
      subtitle: null,
      xp_delta: null,
      metadata: { verdict: 'x' },
    },
    {
      id: 'reschedule:1',
      kind: 'reschedule',
      occurred_at: '2026-12-03T15:00:00Z',
      civil_date: '2026-12-03',
      title: 'Reagendamento por tempo',
      subtitle: 'falta_de_tempo',
      xp_delta: null,
      metadata: { reason: 'falta_de_tempo', new_deadline: '2026-12-10T23:59:00Z' },
    },
    {
      id: 'reschedule:2',
      kind: 'reschedule',
      occurred_at: '2026-12-03T14:00:00Z',
      civil_date: '2026-12-03',
      title: 'Reagendamento por dificuldade',
      subtitle: 'dificuldade',
      xp_delta: null,
      metadata: { reason: 'dificuldade' },
    },
    {
      id: 'reschedule:3',
      kind: 'reschedule',
      occurred_at: '2026-12-03T13:00:00Z',
      civil_date: '2026-12-03',
      title: 'Reagendamento por prioridade',
      subtitle: 'mudanca_de_prioridade',
      xp_delta: null,
      metadata: { reason: 'mudanca_de_prioridade' },
    },
    {
      id: 'reschedule:4',
      kind: 'reschedule',
      occurred_at: '2026-12-03T12:00:00Z',
      civil_date: '2026-12-03',
      title: 'Reagendamento so prazo',
      subtitle: null,
      xp_delta: null,
      metadata: { reason: 'outro', new_deadline: '2026-12-11T12:00:00Z' },
    },
    {
      id: 'achievement:first_steps',
      kind: 'achievement',
      occurred_at: '2026-12-02T15:00:00Z',
      civil_date: '2026-12-02',
      title: 'Primeiros passos',
      subtitle: 'Conclua a sua primeira missão.',
      xp_delta: null,
      metadata: { code: 'first_steps' },
    },
    {
      id: 'flashcards:1',
      kind: 'flashcards',
      occurred_at: '2026-12-01T15:00:00Z',
      civil_date: '2026-12-01',
      title: 'Baralho SQL',
      subtitle: 'remembered',
      xp_delta: null,
      metadata: { result: 'remembered', subject: 'Consultas' },
    },
    {
      id: 'flashcards:2',
      kind: 'flashcards',
      occurred_at: '2026-12-01T14:00:00Z',
      civil_date: '2026-12-01',
      title: 'Baralho Redes',
      subtitle: 'again',
      xp_delta: null,
      metadata: { result: 'again', subject: '' },
    },
    {
      id: 'flashcards:3',
      kind: 'flashcards',
      occurred_at: '2026-12-01T13:00:00Z',
      civil_date: '2026-12-01',
      title: 'Baralho Extra',
      subtitle: null,
      xp_delta: null,
      metadata: { result: 'unknown' },
    },
  ],
  next_cursor: 'page-2',
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('StudyJournalPanel', () => {
  it('renderiza loading, erro com retry, empty e stale warning com acessibilidade', async () => {
    let call = 0
    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': (init) => {
        call++
        if (call === 1) return pendingUntilAborted(init, call)
        if (call === 2) return Response.json({ detail: 'down' }, { status: 503 })
        if (call === 3) {
          return Response.json({
            timezone: 'America/Sao_Paulo',
            days: 30,
            kind: 'all',
            items: [],
            next_cursor: null,
          })
        }
        return Response.json({ detail: 'err' }, { status: 500 })
      },
    })

    const loadingView = renderWithI18n(<StudyJournalPanel />)
    expect(screen.getByTestId('journal-loading')).toHaveTextContent(/Carregando diário/)
    loadingView.unmount()

    const ref = createRef<StudyJournalPanelHandle>()
    const errorView = renderWithI18n(<StudyJournalPanel ref={ref} />)
    const retry = await screen.findByTestId('journal-retry')
    expect(screen.getByTestId('journal-error')).toBeVisible()
    expect((await axe.run(errorView.container)).violations).toEqual([])

    fireEvent.click(retry)
    expect(await screen.findByTestId('journal-empty')).toBeVisible()
    expect(
      screen.getByAltText('Diário de crônicas fechado com fita jade sobre mesa de estudo'),
    ).toHaveAttribute('src', '/art/empty/journal.webp')
    expect((await axe.run(errorView.container)).violations).toEqual([])

    act(() => {
      ref.current?.refresh()
    })
    expect(await screen.findByTestId('journal-stale')).toBeVisible()
    fireEvent.click(screen.getByTestId('journal-refresh'))
    expect(await screen.findByTestId('journal-error')).toBeVisible()
  })

  it('agrupa por dia civil, formata todos os 6 tipos, filtra por tipo/janela e carrega mais com cursor', async () => {
    let page2Calls = 0
    const fetchMock = routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () => Response.json(pageAll30),
      'GET /api/progress/journal?kind=all&days=30&limit=20&cursor=page-2': () => {
        page2Calls++
        if (page2Calls === 1) {
          return Response.json({ detail: 'err' }, { status: 500 })
        }
        return Response.json({
          timezone: 'America/Sao_Paulo',
          days: 30,
          kind: 'all',
          items: [
            {
              id: 'mission:99',
              kind: 'mission',
              occurred_at: '2026-11-30T15:00:00Z',
              civil_date: '2026-11-30',
              title: 'Missao da pagina 2',
              subtitle: 'diaria',
              xp_delta: 20,
              metadata: { mission_type: 'diaria' },
            },
          ],
          next_cursor: null,
        })
      },
      'GET /api/progress/journal?kind=mission&days=30&limit=20': () =>
        Response.json({
          timezone: 'America/Sao_Paulo',
          days: 30,
          kind: 'mission',
          items: [pageAll30.items[4]],
          next_cursor: null,
        }),
      'GET /api/progress/journal?kind=mission&days=7&limit=20': () =>
        Response.json({
          timezone: 'America/Sao_Paulo',
          days: 7,
          kind: 'mission',
          items: [],
          next_cursor: null,
        }),
    })

    const ref = createRef<StudyJournalPanelHandle>()
    const view = renderWithI18n(<StudyJournalPanel ref={ref} />, { locale: 'en' })

    expect(await screen.findByTestId('journal-timeline')).toBeVisible()
    const dayGroups = screen.getAllByTestId('journal-day-group')
    expect(dayGroups).toHaveLength(6)
    expect(dayGroups[4]).toHaveTextContent('1 entry')
    expect(dayGroups[0]).toHaveTextContent('4 entries')

    expect(screen.getByText('45s focus')).toBeVisible()
    expect(screen.getByText('25 min focus')).toBeVisible()
    expect(screen.getByText('1h 15m focus')).toBeVisible()
    expect(screen.getByText('+40 XP')).toBeVisible()
    expect(screen.getByText('Meets criteria')).toBeVisible()
    expect(screen.getByText('Remembered · Consultas')).toBeVisible()
    expect((await axe.run(view.container)).violations).toEqual([])

    // Erro ao carregar mais exibe alerta inline preservando os itens ja carregados
    fireEvent.click(screen.getByTestId('journal-load-more'))
    expect(await screen.findByTestId('journal-load-more-error')).toBeVisible()
    expect(screen.getAllByTestId('journal-entry')).toHaveLength(20)

    // Nova tentativa de carregar mais anexa a pagina 2 e oculta o botao quando next_cursor === null
    fireEvent.click(screen.getByTestId('journal-load-more'))
    await waitFor(() => {
      expect(screen.getAllByTestId('journal-entry')).toHaveLength(21)
    })
    expect(screen.queryByTestId('journal-load-more')).toBeNull()
    expect(screen.getByText('Missao da pagina 2')).toBeVisible()

    // Filtra por categoria 'mission'
    fireEvent.click(screen.getByTestId('journal-filter-kind-mission'))
    expect(screen.getByTestId('journal-filter-kind-mission')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await waitFor(() => {
      const entries = within(screen.getByTestId('journal-timeline')).getAllByTestId('journal-entry')
      expect(entries).toHaveLength(1)
      expect(entries[0]).toHaveAttribute('data-kind', 'mission')
    })

    // Alterna janela para 7 dias (empty)
    fireEvent.click(screen.getByTestId('journal-window-7d'))
    expect(screen.getByTestId('journal-window-7d')).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByTestId('journal-empty')).toBeVisible()
    expect(
      requestsTo(fetchMock, 'GET /api/progress/journal?kind=mission&days=7&limit=20'),
    ).toHaveLength(1)
  })

  it('mostra loadingMore e stale banner quando refresh falha em estado carregado', async () => {
    let allCalls = 0
    let resolvePage2!: (res: Response) => void
    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () => {
        allCalls++
        if (allCalls === 1) return Response.json(pageAll30)
        return Response.json({ detail: 'err' }, { status: 500 })
      },
      'GET /api/progress/journal?kind=all&days=30&limit=20&cursor=page-2': () =>
        new Promise<Response>((resolve) => {
          resolvePage2 = resolve
        }),
    })

    const ref = createRef<StudyJournalPanelHandle>()
    renderWithI18n(<StudyJournalPanel ref={ref} />)
    expect(await screen.findByTestId('journal-load-more')).toBeVisible()

    fireEvent.click(screen.getByTestId('journal-load-more'))
    const loadMoreBtn = screen.getByTestId('journal-load-more')
    expect(loadMoreBtn).toBeDisabled()
    expect(loadMoreBtn).toHaveTextContent('Carregando mais…')

    await act(async () => {
      resolvePage2(Response.json({ ...pageAll30, items: [], next_cursor: null }))
      await Promise.resolve()
    })

    act(() => {
      ref.current?.refresh()
    })
    expect(await screen.findByTestId('journal-stale')).toBeVisible()
  })

  it('exibe offline-snapshot-badge quando carregado de snapshot offline e oculta paginacao', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const scope: SessionScope = {
      accountId: 'acc-jpanel-1',
      sessionId: 'sess-jpanel-1',
      epoch: 1,
      offlineUntil: '2035-01-01T00:00:00Z',
    }
    const db = await openLocalDatabase()
    await db.activateSession(scope)
    setSessionContext({ scope, csrfToken: 'csrf-jp' })

    let fail = false
    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () =>
        fail ? Promise.reject(new TypeError('offline')) : Response.json(pageAll30),
    })

    const online = renderWithI18n(<StudyJournalPanel scope={scope} />)
    await screen.findByTestId('journal-load-more')
    online.unmount()

    fail = true
    const offline = renderWithI18n(<StudyJournalPanel scope={scope} />)
    const badge = await screen.findByTestId('offline-snapshot-badge')
    expect(badge).toHaveAttribute('role', 'status')
    expect(badge.textContent).toMatch(/Modo offline · salvo às \d{2}:\d{2}/)
    expect(screen.queryByTestId('journal-load-more')).toBeNull()
    expect((await axe.run(offline.container)).violations).toEqual([])
    setSessionContext({ scope: null, csrfToken: null })
    db.close()
  })

  it('fala journalMilestone apenas ao carregar novo marco apos a montagem, sem spam na carga inicial nem em filtros/paginacao', async () => {
    let call = 0
    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () => {
        call++
        if (call <= 3) {
          return Response.json(pageAll30)
        }
        return Response.json({
          ...pageAll30,
          items: [
            {
              id: 'achievement:seven_moons',
              kind: 'achievement',
              occurred_at: '2026-12-07T18:00:00Z',
              civil_date: '2026-12-07',
              title: 'Sete Luas',
              subtitle: 'Complete 7 dias seguidos.',
              xp_delta: null,
              metadata: { code: 'seven_moons' },
            },
            ...pageAll30.items,
          ],
        })
      },
      'GET /api/progress/journal?kind=all&days=30&limit=20&cursor=page-2': () =>
        Response.json({
          timezone: 'America/Sao_Paulo',
          days: 30,
          kind: 'all',
          items: [
            {
              id: 'mission:older',
              kind: 'mission',
              occurred_at: '2026-11-29T15:00:00Z',
              civil_date: '2026-11-29',
              title: 'Missao antiga',
              subtitle: 'diaria',
              xp_delta: 20,
              metadata: { mission_type: 'diaria' },
            },
          ],
          next_cursor: null,
        }),
      'GET /api/progress/journal?kind=achievement&days=30&limit=20': () =>
        Response.json({
          timezone: 'America/Sao_Paulo',
          days: 30,
          kind: 'achievement',
          items: [
            {
              id: 'achievement:filter_only',
              kind: 'achievement',
              occurred_at: '2026-12-02T15:00:00Z',
              civil_date: '2026-12-02',
              title: 'Conquista filtrada',
              subtitle: 'Filtro',
              xp_delta: null,
              metadata: { code: 'filter_only' },
            },
          ],
          next_cursor: null,
        }),
    })

    const elements: FakeAudio[] = []
    const ref = createRef<StudyJournalPanelHandle>()
    renderWithI18n(
      <>
        <KairyaBubble />
        <StudyJournalPanel ref={ref} />
      </>,
      {
        audio: {
          storage: memoryStorage({
            'kairyaquest.soundInvite': '1',
            'kairyaquest.sound': JSON.stringify({ voice: true, sfx: true }),
          }),
          createElement: () => {
            const element = fakeAudio()
            elements.push(element)
            return element
          },
        },
      },
    )

    // Montagem inicial nao dispara fala
    await screen.findByTestId('journal-timeline')
    flushPendingEffects()
    expect(elements).toHaveLength(0)

    // Paginacao (loadMore) nao dispara fala
    fireEvent.click(screen.getByTestId('journal-load-more'))
    await screen.findByText('Missao antiga')
    flushPendingEffects()
    expect(elements).toHaveLength(0)

    // Trocar filtro e voltar nao dispara fala
    fireEvent.click(screen.getByTestId('journal-filter-kind-achievement'))
    await screen.findByText('Conquista filtrada')
    fireEvent.click(screen.getByTestId('journal-filter-kind-all'))
    await screen.findByText('Foco curto')
    flushPendingEffects()
    expect(elements).toHaveLength(0)

    // Refresh sem novo marco nao dispara fala
    act(() => {
      ref.current?.refresh()
    })
    await waitFor(() => expect(call).toBe(3))
    flushPendingEffects()
    expect(elements).toHaveLength(0)

    // Refresh com novo marco dispara journalMilestone uma unica vez
    act(() => {
      ref.current?.refresh()
    })
    await screen.findByText('Sete Luas')
    await waitFor(() => {
      expect(elements.map((el) => el.src)).toEqual(['/audio/pt-BR/journal_milestone_1.mp3'])
    })

    // Novo refresh com os mesmos itens nao repete a fala
    act(() => {
      ref.current?.refresh()
    })
    await waitFor(() => expect(call).toBe(5))
    flushPendingEffects()
    expect(elements).toHaveLength(1)
  })
})
