import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pendingUntilAborted, routeFetch } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { StudyAnalyticsPanel, type StudyAnalyticsPanelHandle } from './StudyAnalyticsPanel'
import type { ProgressAnalytics } from './types'

const analytics30: ProgressAnalytics = {
  window_days: 30,
  timezone: 'America/Sao_Paulo',
  daily_activity: [
    {
      date: '2026-12-02',
      focus_seconds: 0,
      missions_completed: 0,
      flashcards_reviewed: 0,
      intensity_level: 0,
    },
    {
      date: '2026-12-03',
      focus_seconds: 600,
      missions_completed: 0,
      flashcards_reviewed: 1,
      intensity_level: 1,
    },
    {
      date: '2026-12-04',
      focus_seconds: 1200,
      missions_completed: 1,
      flashcards_reviewed: 2,
      intensity_level: 2,
    },
    {
      date: '2026-12-05',
      focus_seconds: 2400,
      missions_completed: 1,
      flashcards_reviewed: 4,
      intensity_level: 3,
    },
    {
      date: '2026-12-06',
      focus_seconds: 4800,
      missions_completed: 2,
      flashcards_reviewed: 10,
      intensity_level: 4,
    },
  ],
  due_forecast_7d: [
    { date: '2026-12-06', due_count: 4 },
    { date: '2026-12-07', due_count: 1 },
    { date: '2026-12-08', due_count: 0 },
    { date: '2026-12-09', due_count: 2 },
    { date: '2026-12-10', due_count: 0 },
    { date: '2026-12-11', due_count: 3 },
    { date: '2026-12-12', due_count: 0 },
  ],
  deck_retention: [
    {
      deck_id: 1,
      deck_title: 'Algoritmos',
      card_count: 12,
      due_count: 4,
      reviewed_30d: 10,
      retention_rate_30d: 0.4,
    },
    {
      deck_id: 2,
      deck_title: 'Estruturas',
      card_count: 8,
      due_count: 1,
      reviewed_30d: 6,
      retention_rate_30d: 0.65,
    },
    {
      deck_id: 3,
      deck_title: 'SQL',
      card_count: 6,
      due_count: 0,
      reviewed_30d: 10,
      retention_rate_30d: 0.9,
    },
    {
      deck_id: 4,
      deck_title: 'Novo Baralho',
      card_count: 2,
      due_count: 0,
      reviewed_30d: 0,
      retention_rate_30d: null,
    },
  ],
}

const emptyAnalytics: ProgressAnalytics = {
  window_days: 30,
  timezone: 'America/Sao_Paulo',
  daily_activity: [
    {
      date: '2026-12-06',
      focus_seconds: 0,
      missions_completed: 0,
      flashcards_reviewed: 0,
      intensity_level: 0,
    },
  ],
  due_forecast_7d: [{ date: '2026-12-06', due_count: 0 }],
  deck_retention: [],
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('StudyAnalyticsPanel', () => {
  it('renderiza loading, erro com retry, empty e stale warning com acessibilidade', async () => {
    let call = 0
    routeFetch({
      'GET /api/progress/analytics?days=30': (init) => {
        call++
        if (call === 1) return pendingUntilAborted(init, call)
        if (call === 2) return Response.json({ detail: 'down' }, { status: 503 })
        if (call === 3) return Response.json(emptyAnalytics)
        return Response.json({ detail: 'fail' }, { status: 500 })
      },
    })

    const loadingView = renderWithI18n(<StudyAnalyticsPanel />)
    expect(screen.getByTestId('study-analytics-loading')).toHaveTextContent(/Carregando análise/)
    loadingView.unmount()

    const ref = createRef<StudyAnalyticsPanelHandle>()
    const errorView = renderWithI18n(<StudyAnalyticsPanel ref={ref} />)
    const retry = await screen.findByTestId('study-analytics-retry')
    expect(screen.getByTestId('study-analytics-error')).toBeVisible()
    expect((await axe.run(errorView.container)).violations).toEqual([])

    fireEvent.click(retry)
    expect(await screen.findByTestId('study-analytics-empty')).toBeVisible()
    expect((await axe.run(errorView.container)).violations).toEqual([])

    act(() => {
      ref.current?.refresh()
    })
    expect(await screen.findByTestId('study-analytics-stale')).toBeVisible()
    fireEvent.click(screen.getByTestId('study-analytics-refresh'))
    expect(await screen.findByTestId('study-analytics-error')).toBeVisible()
  })

  it('exibe heatmap, previsao 7d, retencao por baralho, alterna 30d/90d e suporta deck_retention vazio', async () => {
    let call30 = 0
    routeFetch({
      'GET /api/progress/analytics?days=30': () => {
        call30++
        if (call30 === 1) return Response.json(analytics30)
        return Response.json({ detail: 'err' }, { status: 500 })
      },
      'GET /api/progress/analytics?days=90': () =>
        Response.json({
          ...analytics30,
          window_days: 90,
          deck_retention: [],
        }),
    })

    const ref = createRef<StudyAnalyticsPanelHandle>()
    const view = renderWithI18n(<StudyAnalyticsPanel ref={ref} />, { locale: 'en' })

    expect(await screen.findByTestId('study-analytics-heatmap')).toBeVisible()
    const cells = screen.getAllByTestId('study-analytics-heatmap-cell')
    expect(cells).toHaveLength(5)
    expect(cells[0]).toHaveAttribute('data-intensity', '0')
    expect(cells[0]).not.toHaveAttribute('aria-label')
    expect(cells[4]).toHaveAttribute('data-intensity', '4')
    expect(screen.getByTestId('study-analytics-heatmap-range')).toHaveTextContent('12/02')
    expect(screen.getByTestId('study-analytics-heatmap-range')).toHaveTextContent('12/06')

    const forecastDays = screen.getAllByTestId('study-analytics-forecast-day')
    expect(forecastDays).toHaveLength(7)
    expect(forecastDays[0]).toHaveTextContent('Today')
    expect(forecastDays[0]).not.toHaveTextContent('2026-12-06')
    expect(forecastDays[0]).toHaveTextContent('4 cards')
    expect(forecastDays[1]).toHaveTextContent('1 card')
    expect(forecastDays[2]).toHaveTextContent('0 cards')

    const retentionList = screen.getByTestId('study-analytics-deck-retention')
    const retentionItems = within(retentionList).getAllByTestId(
      'study-analytics-deck-retention-item',
    )
    expect(retentionItems).toHaveLength(4)
    expect(retentionItems[0]).toHaveTextContent('40%')
    expect(retentionItems[1]).toHaveTextContent('65%')
    expect(retentionItems[2]).toHaveTextContent('90%')
    expect(retentionItems[3]).toHaveTextContent('No reviews (30d)')
    expect((await axe.run(view.container)).violations).toEqual([])

    // Refresh falho em loaded mostra stale banner
    act(() => {
      ref.current?.refresh()
    })
    expect(await screen.findByTestId('study-analytics-stale')).toBeVisible()

    // Troca para 90d com deck_retention vazio
    fireEvent.click(screen.getByTestId('study-analytics-window-90d'))
    expect(screen.getByTestId('study-analytics-window-90d')).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => {
      expect(screen.getByTestId('study-analytics-deck-retention')).toHaveTextContent(
        'No active decks yet.',
      )
    })
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('omite intervalo de datas quando daily_activity esta vazio mas ha deck_retention', async () => {
    routeFetch({
      'GET /api/progress/analytics?days=30': () =>
        Response.json({
          window_days: 30,
          timezone: 'America/Sao_Paulo',
          daily_activity: [],
          due_forecast_7d: [],
          deck_retention: analytics30.deck_retention,
        }),
    })

    renderWithI18n(<StudyAnalyticsPanel />)
    expect(await screen.findByTestId('study-analytics-deck-retention')).toBeVisible()
    expect(screen.queryByTestId('study-analytics-heatmap-range')).toBeNull()
  })
})
