import { createRef } from 'react'
import { act, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LanternTrailHandle } from '../features/campaigns'
import { requestsTo, routeFetch } from '../test/fetchRoutes'
import { renderWithI18n } from '../test/i18n'
import { Campaigns } from './Campaigns'
import { CAMPAIGNS_HEADING_ID } from './headings'

const semPlano = () => Response.json({ plan: null, streak: 0, days_to_milestone: 7 })
const analyticsVazio = () =>
  Response.json({
    window_days: 30,
    timezone: 'America/Sao_Paulo',
    daily_activity: [],
    due_forecast_7d: [],
    deck_retention: [],
  })

describe('Campaigns', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('anuncia Campanhas no titulo de nivel 1, dentro da secao, focavel por programa', async () => {
    routeFetch({
      'GET /api/plans/current': semPlano,
      'GET /api/progress/analytics?days=30': analyticsVazio,
    })

    renderWithI18n(<Campaigns />)

    const section = screen.getByTestId('campaigns')
    const heading = within(section).getByRole('heading', { level: 1 })
    expect(heading).toHaveTextContent('Campanhas — planos de estudo')
    // O `App` leva o foco a este titulo depois de navegar (decisao K5 do
    // plano do C): precisa do `id` combinado e de ser focavel sem entrar na
    // ordem do Tab.
    expect(heading).toHaveAttribute('id', CAMPAIGNS_HEADING_ID)
    expect(heading).toHaveAttribute('tabindex', '-1')
    // Aguarda o `GET /api/plans/current` da montagem assentar: sem isto, a
    // resposta chega depois do fim do teste e o React avisa "not wrapped in
    // act(...)".
    expect(await screen.findByTestId('trail-no-plan')).toBeInTheDocument()
    expect(await screen.findByTestId('study-analytics-panel')).toBeInTheDocument()
  })

  it('o cabeçalho da área usa a cena de Campanhas', async () => {
    routeFetch({
      'GET /api/plans/current': semPlano,
      'GET /api/progress/analytics?days=30': analyticsVazio,
    })

    renderWithI18n(<Campaigns />)

    const header = screen.getByRole('heading', { level: 1 }).closest('header')
    expect(header).toHaveClass('area-hero', 'area-hero--campaigns')
    expect(await screen.findByTestId('trail-no-plan')).toBeInTheDocument()
  })

  it('o texto do hero fica sobre um Panel surface, não sobre a imagem', async () => {
    routeFetch({
      'GET /api/plans/current': semPlano,
      'GET /api/progress/analytics?days=30': analyticsVazio,
    })

    renderWithI18n(<Campaigns />)

    const panel = screen.getByRole('heading', { level: 1 }).closest('[data-elevation]')
    expect(panel).toHaveAttribute('data-elevation', 'surface')
    expect(panel).toHaveTextContent('A semana inteira, dia a dia, e a missão especial.')
    expect(await screen.findByTestId('trail-no-plan')).toBeInTheDocument()
  })

  it('o h1 continua sendo o primeiro heading', async () => {
    routeFetch({
      'GET /api/plans/current': semPlano,
      'GET /api/progress/analytics?days=30': analyticsVazio,
    })

    renderWithI18n(<Campaigns />)

    expect(await screen.findByTestId('trail-no-plan')).toBeInTheDocument()
    expect(screen.getAllByRole('heading')[0]).toBe(screen.getByRole('heading', { level: 1 }))
  })

  it('em inglês, o título e a nota vêm do catálogo', async () => {
    routeFetch({
      'GET /api/plans/current': semPlano,
      'GET /api/progress/analytics?days=30': analyticsVazio,
    })

    renderWithI18n(<Campaigns />, { locale: 'en' })

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Campaigns — study plans')
    expect(
      screen.getByText('The whole week, day by day, and the special mission.'),
    ).toBeInTheDocument()
    expect(await screen.findByTestId('trail-no-plan')).toBeInTheDocument()
    expect(await screen.findByTestId('study-analytics-empty')).toBeInTheDocument()
  })

  it('compoe a trilha de lanternas da semana, abaixo do titulo da area', async () => {
    routeFetch({
      'GET /api/plans/current': semPlano,
      'GET /api/progress/analytics?days=30': analyticsVazio,
    })

    renderWithI18n(<Campaigns />)

    expect(await screen.findByTestId('trail-no-plan')).toBeInTheDocument()
    const trilha = screen.getByRole('region', { name: 'Trilha de lanternas da semana' })
    expect(within(screen.getByTestId('campaigns')).getByTestId('campaign-trail')).toBe(trilha)
    expect(
      within(screen.getByTestId('campaigns')).getByTestId('study-analytics-panel'),
    ).toBeVisible()
  })

  it('em ingles, o cabecalho sai do catalogo', async () => {
    routeFetch({
      'GET /api/plans/current': semPlano,
      'GET /api/progress/analytics?days=30': analyticsVazio,
    })

    renderWithI18n(<Campaigns />, { locale: 'en' })

    const section = screen.getByTestId('campaigns')
    expect(within(section).getByRole('heading', { level: 1 })).toHaveTextContent(
      'Campaigns — study plans',
    )
    expect(section).toHaveTextContent('The whole week, day by day, and the special mission.')
    expect(await screen.findByTestId('trail-no-plan')).toBeInTheDocument()
  })

  it('encaminha ref (LanternTrailHandle) para atualizar a trilha em silencio', async () => {
    let streak = 0
    const fetchMock = routeFetch({
      'GET /api/plans/current': () =>
        Response.json({ plan: null, streak, days_to_milestone: 7 - streak }),
      'GET /api/progress/analytics?days=30': analyticsVazio,
    })
    const ref = createRef<LanternTrailHandle>()

    renderWithI18n(<Campaigns ref={ref} />)
    expect(await screen.findByTestId('trail-streak')).toHaveTextContent(
      'Sequência: 0 dias seguidos',
    )

    streak = 1
    act(() => {
      ref.current?.refresh()
    })

    await waitFor(() => {
      expect(screen.getByTestId('trail-streak')).toHaveTextContent('Sequência: 1 dia seguido')
    })
    expect(requestsTo(fetchMock, 'GET /api/plans/current')).toHaveLength(2)
  })

  it('organiza trilha (7 cols) e analytics (5 cols) em grid desktop 12 cols e passa axe', async () => {
    routeFetch({
      'GET /api/plans/current': semPlano,
      'GET /api/progress/analytics?days=30': analyticsVazio,
    })

    const view = renderWithI18n(<Campaigns />)
    expect(await screen.findByTestId('trail-no-plan')).toBeInTheDocument()
    expect(await screen.findByTestId('study-analytics-empty')).toBeInTheDocument()

    const trail = screen.getByTestId('campaign-trail')
    const analytics = screen.getByTestId('study-analytics-panel')
    expect(trail.parentElement).toHaveClass('min-w-0', 'lg:col-span-7')
    expect(analytics.parentElement).toHaveClass('min-w-0', 'lg:col-span-5')
    expect(trail.parentElement?.parentElement).toHaveClass(
      'flex',
      'flex-col',
      'gap-6',
      'lg:grid',
      'lg:grid-cols-12',
      'lg:items-start',
    )
    expect((await axe.run(view.container)).violations).toEqual([])
  })
})
