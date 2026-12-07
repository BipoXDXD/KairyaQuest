import { act, fireEvent, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { flushPendingEffects } from '../../test/flushEffects'
import { renderWithI18n } from '../../test/i18n'
import { SubmitActivityProposalCard } from './SubmitActivityProposalCard'
import type { ActionRead, SubmitActivityAction } from './types'
import { useActionKeys } from './useActionKeys'

const CONFIRM = 'POST /api/tutoring/actions/62/confirm'
const REJECT = 'POST /api/tutoring/actions/62/reject'
const BOARD = '#missions-heading'

const proposal: SubmitActivityAction = {
  id: 62,
  kind: 'submit_activity',
  state: 'proposta',
  payload: {
    mission_id: 21,
    mission_instructions: 'Resumir capítulo 4 de Redes',
    evidence_text: 'Resumo em 5 tópicos sobre TCP/UDP e controle de congestionamento.',
  },
  mission_id: null,
  error_code: null,
}

const proposalFallback: SubmitActivityAction = {
  ...proposal,
  payload: {
    mission_id: 21,
    mission_instructions: '   ',
    evidence_text: 'Evidência resumida.',
  },
}

const executedProposal: SubmitActivityAction = {
  ...proposal,
  state: 'executada',
  mission_id: 21,
}

function Harness({
  initial,
  onMissionCreated = vi.fn(),
  onRefresh = vi.fn(),
  onGoToBoard,
}: {
  initial: SubmitActivityAction
  onMissionCreated?: () => void
  onRefresh?: () => void
  onGoToBoard?: () => void
}) {
  const [action, setAction] = useState<SubmitActivityAction>(initial)
  const keys = useActionKeys()
  return (
    <SubmitActivityProposalCard
      action={action}
      keys={keys}
      onChanged={(changed: ActionRead) => {
        if (changed.kind === 'submit_activity') {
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

const card = () => screen.getByTestId('tutor-submit-proposal')
const confirmButton = () => within(card()).getByTestId('proposal-confirm')
const rejectButton = () => within(card()).getByTestId('proposal-reject')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('SubmitActivityProposalCard', () => {
  it('renderiza missao alvo e evidencia proposta', () => {
    renderWithI18n(<Harness initial={proposal} />)

    expect(card()).toHaveAttribute('data-action-id', '62')
    expect(card()).toHaveAttribute('data-state', 'proposta')
    expect(screen.getByTestId('submit-activity-target')).toHaveTextContent(
      'Missão alvo: Resumir capítulo 4 de Redes',
    )
    expect(screen.getByTestId('submit-activity-evidence')).toHaveTextContent(
      'Resumo em 5 tópicos sobre TCP/UDP e controle de congestionamento.',
    )
    expect(confirmButton()).toHaveClass('min-h-11')
    expect(rejectButton()).toHaveClass('min-h-11')
  })

  it('usa #mission_id quando mission_instructions esta vazio e traduz em ingles', () => {
    renderWithI18n(<Harness initial={proposalFallback} />, { locale: 'en' })

    expect(card()).toHaveTextContent('Activity submission proposal')
    expect(screen.getByTestId('submit-activity-target')).toHaveTextContent('Target mission: #21')
    expect(card()).toHaveTextContent('Proposed evidence')
    expect(
      screen.getByRole('button', { name: 'Confirm submitting the activity: #21' }),
    ).toBeInTheDocument()
  })

  it('confirmar envia POST, mostra Atividade enviada e dispara callbacks', async () => {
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
    const done = await screen.findByTestId('proposal-activity-submitted')
    expect(done).toHaveTextContent('Atividade enviada')
    expect(done).toHaveFocus()
    expect(onMissionCreated).toHaveBeenCalledTimes(1)
    expect(requestsTo(fetchMock, CONFIRM).map(jsonBody)).toEqual([
      { operation_id: expect.any(String) },
    ])

    fireEvent.click(screen.getByTestId('proposal-board-link'))
    expect(onGoToBoard).toHaveBeenCalledTimes(1)
  })

  it('anuncia em ingles quando o foco saiu antes da confirmacao', async () => {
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

    expect(screen.getByTestId('proposal-activity-submitted')).toHaveTextContent(
      'Activity submitted',
    )
    expect(within(card()).getByRole('status')).toHaveTextContent(
      'Activity submitted: Resumir capítulo 4 de Redes',
    )
  })

  it('recusar envia POST e anuncia em role=status quando foco muda', async () => {
    const rejected: SubmitActivityAction = { ...proposal, state: 'recusada' }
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
      'Proposta de envio recusada: Resumir capítulo 4 de Redes',
    )
  })

  it('falha gravada envio_invalido exibe alerta proprio', async () => {
    const route: Route = () =>
      Response.json({ detail: 'x', code: 'envio_invalido' }, { status: 409 })
    routeFetch({ [CONFIRM]: route })
    renderWithI18n(<Harness initial={proposal} />)

    fireEvent.click(confirmButton())
    const failure = await screen.findByTestId('proposal-expired')
    expect(failure).toHaveAttribute('role', 'alert')
    expect(failure).toHaveTextContent(
      'Não foi possível enviar a atividade: esta missão já possui evidência registrada.',
    )
  })

  it('falha sem resposta em confirm mostra texto proprio do envio', async () => {
    routeFetch({ [CONFIRM]: () => Promise.reject(new TypeError('Failed to fetch')) })
    renderWithI18n(<Harness initial={proposal} />)

    fireEvent.click(confirmButton())
    const alert = await screen.findByTestId('proposal-failure')
    expect(alert).toHaveTextContent(
      'Não foi possível confirmar o envio: sem conexão. Tentar de novo é seguro: nada será duplicado.',
    )
  })
})
