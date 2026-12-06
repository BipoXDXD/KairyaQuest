import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pendingUntilAborted, routeFetch } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { StudySummaryPanel, type StudySummaryPanelHandle } from './StudySummaryPanel'
import type { ProgressSummary } from './types'

const summaryData: ProgressSummary = {
  focus_seconds_7d: 2700, // 45 min
  focus_seconds_30d: 5400, // 1h 30min
  missions_completed_7d: 2,
  missions_completed_30d: 9,
  streak: 1,
  flashcards_due: 4,
  flashcards_reviewed_7d: 18,
  flashcards_retention_rate: 0.85,
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('StudySummaryPanel', () => {
  it('renderiza loading, erro com retry e estado empty com acessibilidade', async () => {
    let call = 0
    routeFetch({
      'GET /api/progress/summary': (init) => {
        call++
        if (call === 1) return pendingUntilAborted(init, call)
        if (call === 2) return Response.json({ detail: 'down' }, { status: 503 })
        return Response.json({
          focus_seconds_7d: 0,
          focus_seconds_30d: 0,
          missions_completed_7d: 0,
          missions_completed_30d: 0,
          streak: 0,
          flashcards_due: 0,
          flashcards_reviewed_7d: 0,
          flashcards_retention_rate: null,
        })
      },
    })

    const loadingView = renderWithI18n(<StudySummaryPanel />)
    expect(screen.getByTestId('study-summary-loading')).toHaveTextContent(/Carregando resumo/)
    loadingView.unmount()

    const errorView = renderWithI18n(<StudySummaryPanel />)
    const retry = await screen.findByTestId('study-summary-retry')
    expect(screen.getByTestId('study-summary-error')).toBeVisible()
    expect((await axe.run(errorView.container)).violations).toEqual([])

    fireEvent.click(retry)
    expect(await screen.findByTestId('study-summary-empty')).toBeVisible()
    expect((await axe.run(errorView.container)).violations).toEqual([])
  })

  it('alterna entre 7d e 30d, formata durações/retenção e suporta refresh silencioso com aviso stale', async () => {
    let call = 0
    routeFetch({
      'GET /api/progress/summary': () => {
        call++
        if (call === 1) return Response.json(summaryData)
        if (call === 2) {
          return Response.json({
            ...summaryData,
            focus_seconds_7d: 3600, // 1h exata
            focus_seconds_30d: 0, // 0 min
            streak: 5,
            flashcards_retention_rate: null,
          })
        }
        return Response.json({ detail: 'fail' }, { status: 500 })
      },
    })

    const ref = createRef<StudySummaryPanelHandle>()
    const view = renderWithI18n(<StudySummaryPanel ref={ref} />, { locale: 'en' })

    expect(await screen.findByTestId('study-summary-metrics')).toBeVisible()
    expect(screen.getByTestId('study-summary-focus')).toHaveTextContent('45 min')
    expect(screen.getByTestId('study-summary-missions')).toHaveTextContent('2')
    expect(screen.getByTestId('study-summary-streak')).toHaveTextContent('1 day in a row')
    expect(screen.getByTestId('study-summary-flashcards-due')).toHaveTextContent('4 due')
    expect(screen.getByTestId('study-summary-flashcards-detail')).toHaveTextContent(
      '18 reviewed in 7d · Retention (30d): 85%',
    )
    expect((await axe.run(view.container)).violations).toEqual([])

    // Troca para 30d
    fireEvent.click(screen.getByTestId('study-summary-window-30d'))
    expect(screen.getByTestId('study-summary-window-30d')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('study-summary-focus')).toHaveTextContent('1h 30min')
    expect(screen.getByTestId('study-summary-missions')).toHaveTextContent('9')

    // Refresh silencioso atualiza valores (1h exata, 0 min em 30d, retenção —)
    act(() => {
      ref.current?.refresh()
    })
    await waitFor(() => {
      expect(screen.getByTestId('study-summary-streak')).toHaveTextContent('5 days in a row')
    })
    expect(screen.getByTestId('study-summary-focus')).toHaveTextContent('0 min')
    expect(screen.getByTestId('study-summary-flashcards-detail')).toHaveTextContent(
      'Retention (30d): —',
    )
    fireEvent.click(screen.getByTestId('study-summary-window-7d'))
    expect(screen.getByTestId('study-summary-focus')).toHaveTextContent('1h')

    // Refresh falho mostra stale warning
    act(() => {
      ref.current?.refresh()
    })
    expect(await screen.findByTestId('study-summary-stale')).toBeVisible()
    fireEvent.click(screen.getByTestId('study-summary-refresh'))
    await waitFor(() => {
      expect(screen.getByTestId('study-summary-error')).toBeVisible()
    })
  })

  it('exibe aviso stale também quando o refresh silencioso falha no estado empty', async () => {
    let call = 0
    routeFetch({
      'GET /api/progress/summary': () => {
        call++
        if (call === 1) {
          return Response.json({
            focus_seconds_7d: 0,
            focus_seconds_30d: 0,
            missions_completed_7d: 0,
            missions_completed_30d: 0,
            streak: 0,
            flashcards_due: 0,
            flashcards_reviewed_7d: 0,
            flashcards_retention_rate: null,
          })
        }
        return Response.json({ detail: 'err' }, { status: 500 })
      },
    })

    const ref = createRef<StudySummaryPanelHandle>()
    renderWithI18n(<StudySummaryPanel ref={ref} />)
    expect(await screen.findByTestId('study-summary-empty')).toBeVisible()

    act(() => {
      ref.current?.refresh()
    })
    expect(await screen.findByTestId('study-summary-stale')).toBeVisible()
    fireEvent.click(screen.getByTestId('study-summary-refresh'))
    expect(await screen.findByTestId('study-summary-error')).toBeVisible()
  })
})
