import { act, fireEvent, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { flushPendingEffects } from '../../test/flushEffects'
import { renderWithI18n } from '../../test/i18n'
import { SplitMissionProposalCard } from './SplitMissionProposalCard'
import type { ActionRead, SplitMissionAction } from './types'
import { useActionKeys } from './useActionKeys'

const CONFIRM = 'POST /api/tutoring/actions/61/confirm'
const REJECT = 'POST /api/tutoring/actions/61/reject'
const BOARD = '#missions-heading'

const proposal: SplitMissionAction = {
  id: 61,
  kind: 'split_mission',
  state: 'proposta',
  payload: {
    mission_id: 14,
    mission_instructions: 'Estudar grafos e árvores completos',
    parts: [
      {
        instructions: 'Revisar representação por listas de adjacência',
        completion_criterion: 'Implementar grafo simples',
        estimated_minutes: 20,
        difficulty: 2,
        // Em Sao Paulo, 15/02 as 21:00; em Tokyo, 16/02 as 09:00.
        deadline: '2027-02-15T21:00:00-03:00',
      },
      {
        instructions: 'Resolver 3 exercícios de BFS',
        estimated_minutes: 25,
        difficulty: 3,
        deadline: '2027-02-16T21:00:00-03:00',
      },
    ],
  },
  mission_id: null,
  error_code: null,
}

const proposalWithoutInstructions: SplitMissionAction = {
  ...proposal,
  payload: {
    mission_id: 14,
    parts: proposal.payload.parts,
  },
}

const executedProposal: SplitMissionAction = {
  ...proposal,
  state: 'executada',
  mission_id: 14,
}

function Harness({
  initial,
  onMissionCreated = vi.fn(),
  onRefresh = vi.fn(),
  onGoToBoard,
}: {
  initial: SplitMissionAction
  onMissionCreated?: () => void
  onRefresh?: () => void
  onGoToBoard?: () => void
}) {
  const [action, setAction] = useState<SplitMissionAction>(initial)
  const keys = useActionKeys()
  return (
    <SplitMissionProposalCard
      action={action}
      keys={keys}
      onChanged={(changed: ActionRead) => {
        if (changed.kind === 'split_mission') {
          setAction(changed)
        }
      }}
      onMissionCreated={onMissionCreated}
      onRefresh={onRefresh}
      boardHref={BOARD}
      onGoToBoard={onGoToBoard}
    />
  )
}

const card = () => screen.getByTestId('tutor-split-proposal')
const confirmButton = () => within(card()).getByTestId('proposal-confirm')
const rejectButton = () => within(card()).getByTestId('proposal-reject')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('SplitMissionProposalCard', () => {
  it('renderiza missao original e lista numerada com criterio, dificuldade, estimativa e prazo em Sao Paulo', () => {
    renderWithI18n(<Harness initial={proposal} />)

    expect(card()).toHaveAttribute('data-action-id', '61')
    expect(card()).toHaveAttribute('data-state', 'proposta')
    expect(screen.getByTestId('split-mission-target')).toHaveTextContent(
      'Missão original: Estudar grafos e árvores completos',
    )

    const parts = screen.getAllByTestId('split-mission-part')
    expect(parts).toHaveLength(2)
    expect(parts[0]).toHaveTextContent('Parte 1: Revisar representação por listas de adjacência')
    expect(parts[0]).toHaveTextContent('Critério de conclusão: Implementar grafo simples')
    expect(parts[0]).toHaveTextContent('2 de 5')
    expect(parts[0]).toHaveTextContent('20 min')
    expect(parts[0].querySelector('time')).toHaveTextContent(/15\/02\/2027.*21:00/)

    expect(parts[1]).toHaveTextContent('Parte 2: Resolver 3 exercícios de BFS')
    expect(parts[1]).not.toHaveTextContent('Critério de conclusão:')
    expect(parts[1]).toHaveTextContent('3 de 5')
    expect(parts[1]).toHaveTextContent('25 min')

    expect(confirmButton()).toHaveClass('min-h-11')
    expect(rejectButton()).toHaveClass('min-h-11')
  })

  it('usa #mission_id quando mission_instructions nao vem e traduz em ingles', () => {
    renderWithI18n(<Harness initial={proposalWithoutInstructions} />, { locale: 'en' })

    expect(card()).toHaveTextContent('Mission split proposal')
    expect(screen.getByTestId('split-mission-target')).toHaveTextContent('Original mission: #14')
    expect(card()).toHaveTextContent('Proposed parts (2)')
    expect(screen.getAllByTestId('split-mission-part')[0]).toHaveTextContent('Part 1:')
    expect(
      screen.getByRole('button', { name: 'Confirm splitting the mission: #14' }),
    ).toBeInTheDocument()
  })

  it('confirmar envia POST, mostra Missao dividida e link para QG e dispara callbacks', async () => {
    const fetchMock = routeFetch({
      [CONFIRM]: () => Response.json({ action: executedProposal }),
    })
    const onMissionCreated = vi.fn()
    const onGoToBoard = vi.fn()
    renderWithI18n(
      <Harness initial={proposal} onMissionCreated={onMissionCreated} onGoToBoard={onGoToBoard} />,
    )

    confirmButton().focus()
    fireEvent.click(confirmButton())
    const done = await screen.findByTestId('proposal-split-done')
    expect(done).toHaveTextContent('Missão dividida')
    expect(done).toHaveFocus()
    expect(onMissionCreated).toHaveBeenCalledTimes(1)
    expect(requestsTo(fetchMock, CONFIRM).map(jsonBody)).toEqual([
      { operation_id: expect.any(String) },
    ])

    const link = screen.getByTestId('proposal-board-link')
    fireEvent.click(link)
    expect(onGoToBoard).toHaveBeenCalledTimes(1)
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
        <button type="button">Fora</button>
        <Harness initial={proposal} />
      </>,
      { locale: 'en' },
    )

    confirmButton().focus()
    fireEvent.click(confirmButton())
    screen.getByRole('button', { name: 'Fora' }).focus()
    await act(async () => {
      resolver(Response.json({ action: executedProposal }))
      await flushPendingEffects()
    })

    expect(screen.getByTestId('proposal-split-done')).toHaveTextContent('Mission split')
    expect(within(card()).getByRole('status')).toHaveTextContent(
      'Mission split: Estudar grafos e árvores completos',
    )
  })

  it('recusar envia POST e anuncia em role=status quando foco muda', async () => {
    const rejected: SplitMissionAction = { ...proposal, state: 'recusada' }
    routeFetch({ [REJECT]: () => Response.json({ action: rejected }) })
    renderWithI18n(
      <>
        <button type="button">Fora</button>
        <Harness initial={proposal} />
      </>,
    )

    rejectButton().focus()
    fireEvent.click(rejectButton())
    screen.getByRole('button', { name: 'Fora' }).focus()

    const outcome = await screen.findByTestId('proposal-rejected')
    expect(outcome).toHaveTextContent('Proposta recusada')
    expect(within(card()).getByRole('status')).toHaveTextContent(
      'Proposta de divisão recusada: Estudar grafos e árvores completos',
    )
  })

  it('falha gravada divisao_invalida exibe alerta proprio', async () => {
    const route: Route = () =>
      Response.json({ detail: 'x', code: 'divisao_invalida' }, { status: 409 })
    routeFetch({ [CONFIRM]: route })
    renderWithI18n(<Harness initial={proposal} />)

    fireEvent.click(confirmButton())
    const failure = await screen.findByTestId('proposal-expired')
    expect(failure).toHaveAttribute('role', 'alert')
    expect(failure).toHaveTextContent(
      'Não foi possível dividir esta missão: apenas avulsas em aberto podem ser divididas.',
    )
  })

  it('falha sem resposta em confirm mostra texto proprio da divisao', async () => {
    routeFetch({ [CONFIRM]: () => Promise.reject(new TypeError('Failed to fetch')) })
    renderWithI18n(<Harness initial={proposal} />)

    fireEvent.click(confirmButton())
    const alert = await screen.findByTestId('proposal-failure')
    expect(alert).toHaveTextContent(
      'Não foi possível confirmar a divisão: sem conexão. Tentar de novo é seguro: nada será duplicado.',
    )
  })
})
