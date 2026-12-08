import { createRef } from 'react'
import { act, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StudyJournalPanelHandle } from '../features/progression'
import { setSessionContext } from '../shared/api/sessionContext'
import { openLocalDatabase } from '../shared/storage/localDatabase'
import type { SessionScope } from '../shared/types/account'
import { requestsTo, routeFetch } from '../test/fetchRoutes'
import { renderWithI18n } from '../test/i18n'
import { Journal } from './Journal'
import { JOURNAL_HEADING_ID } from './headings'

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
      'GET /api/progress/journal?kind=all&days=30&limit=20': emptyJournal,
    })

    const view = renderWithI18n(<Journal />)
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
      'GET /api/progress/journal?kind=all&days=30&limit=20': () => {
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
    renderWithI18n(<Journal ref={ref} />, { locale: 'en' })

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Journal — study timeline')
    expect(await screen.findByTestId('journal-empty')).toBeVisible()

    act(() => {
      ref.current?.refresh()
    })

    await waitFor(() => {
      expect(screen.getByText('Updated mission')).toBeVisible()
    })
    expect(
      requestsTo(fetchMock, 'GET /api/progress/journal?kind=all&days=30&limit=20'),
    ).toHaveLength(2)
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
      'GET /api/progress/journal?kind=all&days=30&limit=20': () =>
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

    const online = renderWithI18n(<Journal scope={scope} />)
    await screen.findByText('Missão salva offline')
    online.unmount()

    fail = true
    renderWithI18n(<Journal scope={scope} />)
    expect(await screen.findByTestId('offline-snapshot-badge')).toBeVisible()
    expect(screen.getByText('Missão salva offline')).toBeVisible()
    setSessionContext({ scope: null, csrfToken: null })
    db.close()
  })
})
