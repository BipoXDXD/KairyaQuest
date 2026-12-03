import { act, fireEvent, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { flushPendingEffects } from '../../test/flushEffects'
import { renderWithI18n } from '../../test/i18n'
import { PlanProposalCard } from './PlanProposalCard'
import type { ActionRead, ProposePlanAction } from './types'
import { useActionKeys } from './useActionKeys'

const CONFIRM = 'POST /api/tutoring/actions/51/confirm'
const REJECT = 'POST /api/tutoring/actions/51/reject'
const CAMPAIGNS = '#campaigns'
const BOARD = '#missions-heading'

const makeDays = () =>
  Array.from({ length: 7 }, (_, i) => ({
    instructions: `Treino do dia ${String(i + 1)}`,
    completion_criterion: `Criterio ${String(i + 1)}`,
    difficulty: (i % 5) + 1,
    estimated_minutes: 20 + i * 5,
  }))

const createProposal: ProposePlanAction = {
  id: 51,
  kind: 'propose_plan',
  state: 'proposta',
  payload: {
    week_start: '2026-09-21',
    days: makeDays(),
    bonus: {
      instructions: 'Resolver simulado completo da semana',
      completion_criterion: 'Entregar simulado corrigido',
      estimated_minutes: 60,
    },
    mode: 'create',
    preserved_days: [],
    special_preserved: false,
  },
  mission_id: null,
  plan_id: null,
  error_code: null,
}

const replanProposal: ProposePlanAction = {
  ...createProposal,
  payload: {
    ...createProposal.payload,
    mode: 'replan',
    preserved_days: ['2026-09-21', '2026-09-22', '2026-09-23'],
    special_preserved: true,
  },
}

const executedProposal: ProposePlanAction = {
  ...createProposal,
  state: 'executada',
  plan_id: 77,
}

function Harness({
  initial,
  onMissionCreated = vi.fn(),
  onRefresh = vi.fn(),
  campaignsHref,
  onGoToCampaigns,
}: {
  initial: ProposePlanAction
  onMissionCreated?: () => void
  onRefresh?: () => void
  campaignsHref?: string
  onGoToCampaigns?: () => void
}) {
  const [action, setAction] = useState<ProposePlanAction>(initial)
  const keys = useActionKeys()
  return (
    <PlanProposalCard
      action={action}
      keys={keys}
      onChanged={(changed: ActionRead) => {
        if (changed.kind === 'propose_plan') {
          setAction(changed)
        }
      }}
      onMissionCreated={onMissionCreated}
      onRefresh={onRefresh}
      boardHref={BOARD}
      campaignsHref={campaignsHref}
      onGoToCampaigns={onGoToCampaigns}
    />
  )
}

const card = () => screen.getByTestId('tutor-plan-proposal')
const confirmButton = () => within(card()).getByTestId('proposal-confirm')
const rejectButton = () => within(card()).getByTestId('proposal-reject')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('PlanProposalCard', () => {
  it('renderiza modo create com prova destacada e 7 dias recolhidos', () => {
    renderWithI18n(<Harness initial={createProposal} />)

    expect(card()).toHaveAttribute('data-action-id', '51')
    expect(card()).toHaveAttribute('data-state', 'proposta')
    expect(screen.getByTestId('plan-proposal-week')).toHaveTextContent(
      'Semana de segunda-feira, 21/09',
    )
    expect(screen.getByTestId('plan-proposal-mode')).toHaveTextContent('Novo plano')
    expect(screen.getByTestId('plan-proposal-mode')).toHaveAttribute('data-tone', 'neutral')

    const special = screen.getByTestId('plan-proposal-special')
    expect(special).toHaveTextContent('Prova da semana')
    expect(special).toHaveTextContent('Resolver simulado completo da semana')
    expect(special).toHaveTextContent('Entregar simulado corrigido')
    expect(special).toHaveTextContent('5 de 5')
    expect(special).toHaveTextContent('60 min')
    expect(screen.queryByTestId('plan-proposal-special-preserved')).toBeNull()

    const days = screen.getAllByTestId('plan-proposal-day')
    expect(days).toHaveLength(7)
    for (const day of days) {
      expect(day).not.toHaveAttribute('open')
    }
    expect(days[0]).toHaveAttribute('data-day', '2026-09-21')
    expect(days[0].querySelector('summary')).toHaveTextContent('segunda-feira · Treino do dia 1')
    expect(days[0]).toHaveTextContent('Criterio 1')
    expect(days[0]).toHaveTextContent('1 de 5')
    expect(days[0]).toHaveTextContent('20 min')
    expect(screen.queryByTestId('plan-proposal-day-preserved')).toBeNull()
  })

  it('renderiza modo replan marcando apenas os dias preservados e especial preservada', () => {
    renderWithI18n(<Harness initial={replanProposal} />)

    expect(screen.getByTestId('plan-proposal-mode')).toHaveTextContent('Replanejamento parcial')
    expect(screen.getByTestId('plan-proposal-mode')).toHaveAttribute('data-tone', 'action')
    expect(screen.getByTestId('plan-proposal-special-preserved')).toHaveTextContent('Preservada')

    const days = screen.getAllByTestId('plan-proposal-day')
    expect(within(days[0]).getByTestId('plan-proposal-day-preserved')).toHaveTextContent(
      'Preservado',
    )
    expect(within(days[1]).getByTestId('plan-proposal-day-preserved')).toHaveTextContent(
      'Preservado',
    )
    expect(within(days[2]).getByTestId('plan-proposal-day-preserved')).toHaveTextContent(
      'Preservado',
    )
    expect(within(days[3]).queryByTestId('plan-proposal-day-preserved')).toBeNull()
    expect(within(days[6]).queryByTestId('plan-proposal-day-preserved')).toBeNull()
  })

  it('em ingles, traduz cabecalho, badges, especial, dias e desfechos', () => {
    renderWithI18n(<Harness initial={replanProposal} />, { locale: 'en' })

    expect(card()).toHaveTextContent('Weekly plan proposal')
    expect(screen.getByTestId('plan-proposal-week')).toHaveTextContent('Week of Monday, 09/21')
    expect(screen.getByTestId('plan-proposal-mode')).toHaveTextContent('Partial replan')
    expect(screen.getByTestId('plan-proposal-special')).toHaveTextContent('Weekly trial')
    expect(screen.getByTestId('plan-proposal-special-preserved')).toHaveTextContent('Preserved')
    expect(screen.getAllByTestId('plan-proposal-day')[0]).toHaveTextContent(
      'Monday · Treino do dia 1',
    )
    expect(screen.getAllByTestId('plan-proposal-day-preserved')[0]).toHaveTextContent('Preserved')
  })

  it('confirmar envia POST, mostra Plano criado e link para Campanhas e dispara callbacks', async () => {
    const fetchMock = routeFetch({
      [CONFIRM]: () =>
        Response.json({
          action: executedProposal,
          mission: null,
          plan: { week_start: '2026-09-21' },
        }),
    })
    const onMissionCreated = vi.fn()
    const onGoToCampaigns = vi.fn()
    renderWithI18n(
      <Harness
        initial={createProposal}
        onMissionCreated={onMissionCreated}
        campaignsHref={CAMPAIGNS}
        onGoToCampaigns={onGoToCampaigns}
      />,
    )

    confirmButton().focus()
    fireEvent.click(confirmButton())
    const confirmed = await screen.findByTestId('proposal-plan-confirmed')
    expect(confirmed).toHaveTextContent('Plano criado')
    expect(confirmed).toHaveFocus()
    expect(onMissionCreated).toHaveBeenCalledTimes(1)
    expect(requestsTo(fetchMock, CONFIRM).map(jsonBody)).toEqual([
      { operation_id: expect.any(String) },
    ])

    const link = screen.getByTestId('proposal-campaigns-link')
    expect(link).toHaveTextContent('Ver em Campanhas')
    expect(link).toHaveAttribute('href', CAMPAIGNS)
    fireEvent.click(link)
    expect(onGoToCampaigns).toHaveBeenCalledTimes(1)
  })

  it('anuncia em ingles quando o foco ja saiu do botao antes da confirmacao', async () => {
    let resolver!: (response: Response) => void
    routeFetch({
      [CONFIRM]: () =>
        new Promise<Response>((resolve) => {
          resolver = resolve
        }),
    })
    renderWithI18n(
      <>
        <button type="button">Outro lugar</button>
        <Harness initial={createProposal} />
      </>,
      { locale: 'en' },
    )

    confirmButton().focus()
    fireEvent.click(confirmButton())
    screen.getByRole('button', { name: 'Outro lugar' }).focus()
    await act(async () => {
      resolver(Response.json({ action: executedProposal, plan: { week_start: '2026-09-21' } }))
      await flushPendingEffects()
    })

    expect(screen.getByTestId('proposal-plan-confirmed')).toHaveTextContent('Plan created')
    expect(screen.getByTestId('proposal-campaigns-link')).toHaveAttribute('href', '#campaigns')
    expect(within(card()).getByRole('status')).toHaveTextContent(
      'Weekly plan confirmed: Monday, 09/21',
    )
  })

  it('recusar envia POST e anuncia em role=status quando foco muda', async () => {
    const rejected: ProposePlanAction = { ...createProposal, state: 'recusada' }
    routeFetch({ [REJECT]: () => Response.json({ action: rejected }) })
    renderWithI18n(
      <>
        <button type="button">Fora</button>
        <Harness initial={createProposal} />
      </>,
    )

    rejectButton().focus()
    fireEvent.click(rejectButton())
    screen.getByRole('button', { name: 'Fora' }).focus()

    const outcome = await screen.findByTestId('proposal-rejected')
    expect(outcome).toHaveTextContent('Proposta recusada')
    expect(within(card()).getByRole('status')).toHaveTextContent(
      'Proposta de plano recusada: segunda-feira, 21/09',
    )
  })

  it.each([
    ['semana_encerrada', 'Esta semana já terminou e não pode mais ser planejada.'],
    ['semana_distante', 'Só é possível planejar esta semana ou a próxima.'],
    ['plano_nao_replanejavel', 'Não restam treinos pendentes para alterar neste plano semanal.'],
    ['proposta_invalida', 'Esta proposta não pôde ser executada.'],
  ])('falha gravada %s exibe alerta proprio', async (code, message) => {
    const route: Route = () => Response.json({ detail: 'x', code }, { status: 409 })
    routeFetch({ [CONFIRM]: route })
    renderWithI18n(<Harness initial={createProposal} />)

    fireEvent.click(confirmButton())
    const failure = await screen.findByTestId('proposal-expired')
    expect(failure).toHaveAttribute('role', 'alert')
    expect(failure).toHaveTextContent(message)
  })

  it('falha sem resposta em confirm mostra texto proprio do plano', async () => {
    routeFetch({ [CONFIRM]: () => Promise.reject(new TypeError('Failed to fetch')) })
    renderWithI18n(<Harness initial={createProposal} />)

    fireEvent.click(confirmButton())
    const alert = await screen.findByTestId('proposal-failure')
    expect(alert).toHaveTextContent(
      'Não foi possível confirmar o plano: sem conexão. Tentar de novo é seguro: nada será duplicado.',
    )
  })
})
