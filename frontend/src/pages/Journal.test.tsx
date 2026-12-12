import { createRef, type ComponentProps } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StudyJournalPanelHandle } from '../features/progression'
import { setSessionContext } from '../shared/api/sessionContext'
import { openLocalDatabase } from '../shared/storage/localDatabase'
import type { SessionScope } from '../shared/types/account'
import { requestsTo, routeFetch } from '../test/fetchRoutes'
import { renderWithI18n } from '../test/i18n'
import { readSource } from '../test/readSource'
import { Journal } from './Journal'
import { JOURNAL_HEADING_ID } from './headings'

const JOURNAL = 'GET /api/progress/journal?kind=all&days=30&limit=20'
const WEEK = 'GET /api/progress/weekly'
const weekly = JSON.parse(readSource('../tests/fixtures/weekly_progress.json')) as Record<
  string,
  unknown
>

/** A página com as ações que o teste não usa já preenchidas. */
function JournalPage(props: Partial<ComponentProps<typeof Journal>>) {
  return (
    <Journal
      isOffline={false}
      onOpenHeadquarters={vi.fn()}
      onOpenFlashcards={vi.fn()}
      onOpenMission={vi.fn()}
      onPlanWithKairya={vi.fn()}
      {...props}
    />
  )
}

const emptyJournal = () =>
  Response.json({
    timezone: 'America/Sao_Paulo',
    days: 30,
    kind: 'all',
    items: [],
    next_cursor: null,
  })

describe('Journal page', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renderiza titulo h1 com JOURNAL_HEADING_ID focavel e compoe StudyJournalPanel', async () => {
    routeFetch({
      [JOURNAL]: emptyJournal,
      [WEEK]: () => Response.json(weekly),
    })

    const view = renderWithI18n(<JournalPage />)
    const section = screen.getByTestId('journal-page')
    const heading = within(section).getByRole('heading', { level: 1 })
    expect(heading).toHaveTextContent('Diário — linha do tempo de estudos')
    expect(heading).toHaveAttribute('id', JOURNAL_HEADING_ID)
    expect(heading).toHaveAttribute('tabindex', '-1')
    expect(heading.closest('header')).toHaveClass('area-hero', 'area-hero--journal')

    expect(await screen.findByTestId('study-journal-panel')).toBeVisible()
    expect(await screen.findByTestId('journal-empty')).toBeVisible()
    const emptyArt = screen.getByAltText(
      'Diário de crônicas fechado com fita jade sobre mesa de estudo',
    )
    expect(emptyArt).toHaveAttribute('src', '/art/empty/journal.webp')
    expect(emptyArt).toHaveClass('rounded-ui', 'border', 'border-border-subtle')
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('traduz cabecalho em ingles e encaminha ref para refresh silencioso', async () => {
    let call = 0
    const fetchMock = routeFetch({
      [WEEK]: () => Response.json(weekly),
      [JOURNAL]: () => {
        call++
        if (call === 1) return emptyJournal()
        return Response.json({
          timezone: 'America/Sao_Paulo',
          days: 30,
          kind: 'all',
          items: [
            {
              id: 'mission:1',
              kind: 'mission',
              occurred_at: '2026-12-06T15:00:00Z',
              civil_date: '2026-12-06',
              title: 'Updated mission',
              subtitle: 'diaria',
              xp_delta: 20,
              metadata: { mission_type: 'diaria' },
            },
          ],
          next_cursor: null,
        })
      },
    })

    const ref = createRef<StudyJournalPanelHandle>()
    renderWithI18n(<JournalPage ref={ref} />, { locale: 'en' })

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Journal — study timeline')
    expect(await screen.findByTestId('journal-empty')).toBeVisible()

    act(() => {
      ref.current?.refresh()
    })

    await waitFor(() => {
      expect(screen.getByText('Updated mission')).toBeVisible()
    })
    expect(requestsTo(fetchMock, JOURNAL)).toHaveLength(2)
  })

  it('repassa scope para leitura offline do diario', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const scope: SessionScope = {
      accountId: 'acc-journal-page-1',
      sessionId: 'sess-journal-page-1',
      epoch: 1,
      offlineUntil: '2035-01-01T00:00:00Z',
    }
    const db = await openLocalDatabase()
    await db.activateSession(scope)
    setSessionContext({ scope, csrfToken: 'csrf-jpage' })

    let fail = false
    routeFetch({
      [WEEK]: () => (fail ? Promise.reject(new TypeError('offline')) : Response.json(weekly)),
      [JOURNAL]: () =>
        fail
          ? Promise.reject(new TypeError('offline'))
          : Response.json({
              timezone: 'America/Sao_Paulo',
              days: 30,
              kind: 'all',
              items: [
                {
                  id: 'mission:1',
                  kind: 'mission',
                  occurred_at: '2026-12-06T15:00:00Z',
                  civil_date: '2026-12-06',
                  title: 'Missão salva offline',
                  subtitle: 'diaria',
                  xp_delta: 20,
                  metadata: { mission_type: 'diaria' },
                },
              ],
              next_cursor: null,
            }),
    })

    const online = renderWithI18n(<JournalPage scope={scope} />)
    await screen.findByText('Missão salva offline')
    online.unmount()

    fail = true
    renderWithI18n(<JournalPage scope={scope} isOffline />)
    expect(await screen.findByTestId('offline-snapshot-badge')).toBeVisible()
    expect(await screen.findByTestId('week-offline-badge')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Planejar com a Kairya' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(screen.getByText('Missão salva offline')).toBeVisible()
    setSessionContext({ scope: null, csrfToken: null })
    db.close()
  })
  it('poe a semana acima da linha do tempo e repassa as acoes dela', async () => {
    routeFetch({ [JOURNAL]: emptyJournal, [WEEK]: () => Response.json(weekly) })
    const actions = {
      onOpenHeadquarters: vi.fn(),
      onOpenFlashcards: vi.fn(),
      onOpenMission: vi.fn(),
      onPlanWithKairya: vi.fn(),
    }
    renderWithI18n(<JournalPage {...actions} />)

    const week = await screen.findByRole('region', { name: 'Sua semana' })
    const timeline = screen.getByTestId('study-journal-panel')
    expect(week.compareDocumentPosition(timeline)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

    fireEvent.click(await screen.findByRole('button', { name: 'Ver missões' }))
    fireEvent.click(screen.getByRole('button', { name: 'Revisar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Abrir missão' }))
    fireEvent.click(screen.getByRole('button', { name: 'Planejar com a Kairya' }))
    expect(actions.onOpenHeadquarters).toHaveBeenCalledOnce()
    expect(actions.onOpenFlashcards).toHaveBeenCalledOnce()
    expect(actions.onOpenMission).toHaveBeenCalledExactlyOnceWith(41)
    expect(actions.onPlanWithKairya).toHaveBeenCalledOnce()
  })

  it('um erro inesperado na semana deixa a linha do tempo na tela', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(Number.prototype, 'toLocaleString').mockImplementation(() => {
      throw new Error('quebra de render')
    })
    routeFetch({ [JOURNAL]: emptyJournal, [WEEK]: () => Response.json(weekly) })
    renderWithI18n(<JournalPage />)

    expect(await screen.findByTestId('app-error-boundary')).toBeVisible()
    expect(screen.queryByTestId('week-summary')).toBeNull()
    expect(await screen.findByTestId('journal-empty')).toBeVisible()
    // Um título principal só: o do Diário. O do aviso fica abaixo dele.
    expect(screen.getAllByRole('heading', { level: 1 })).toEqual([
      screen.getByRole('heading', { name: /^Diário/ }),
    ])
    expect(
      screen.getByRole('heading', { level: 2, name: 'Algo deu errado nesta área' }),
    ).toBeVisible()
    vi.restoreAllMocks()
  })
})
