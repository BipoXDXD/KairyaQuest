import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { controlledStream, sseFrame, streamResponse } from '../../test/sse'
import { flushPendingEffects } from '../../test/flushEffects'
import { renderWithI18n } from '../../test/i18n'
import { RequestEvaluationProposalCard } from './RequestEvaluationProposalCard'
import type { ActionRead, RequestEvaluationAction } from './types'
import { useActionKeys } from './useActionKeys'

const CONFIRM = 'POST /api/tutoring/actions/63/confirm'
const REJECT = 'POST /api/tutoring/actions/63/reject'
const BOARD = '#missions-heading'

const proposal: RequestEvaluationAction = {
  id: 63,
  kind: 'request_reward_evaluation',
  state: 'proposta',
  payload: {
    mission_id: 30,
    mission_instructions: 'Resolver lista de cálculo integral',
  },
  mission_id: null,
  error_code: null,
}

const proposalFallback: RequestEvaluationAction = {
  ...proposal,
  payload: { mission_id: 30 },
}

const executedProposal: RequestEvaluationAction = {
  ...proposal,
  state: 'executada',
  mission_id: 30,
}

function Harness({
  initial,
  onMissionCreated = vi.fn(),
  onRefresh = vi.fn(),
  onGoToBoard,
}: {
  initial: RequestEvaluationAction
  onMissionCreated?: () => void
  onRefresh?: () => void
  onGoToBoard?: () => void
}) {
  const [action, setAction] = useState<RequestEvaluationAction>(initial)
  const keys = useActionKeys()
  return (
    <RequestEvaluationProposalCard
      action={action}
      keys={keys}
      onChanged={(changed: ActionRead) => {
        if (changed.kind === 'request_reward_evaluation') {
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

const card = () => screen.getByTestId('tutor-evaluation-proposal')
const confirmButton = () => within(card()).getByTestId('proposal-confirm')
const rejectButton = () => within(card()).getByTestId('proposal-reject')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('RequestEvaluationProposalCard', () => {
  it('renderiza missao alvo e explicacao sobre avaliacao da evidencia registrada', () => {
    renderWithI18n(<Harness initial={proposal} />)

    expect(card()).toHaveAttribute('data-action-id', '63')
    expect(card()).toHaveAttribute('data-state', 'proposta')
    expect(screen.getByTestId('request-evaluation-target')).toHaveTextContent(
      'Missão alvo: Resolver lista de cálculo integral',
    )
    expect(card()).toHaveTextContent(
      'Ao confirmar, a Kairya avaliará a evidência já registrada nesta missão.',
    )
    expect(confirmButton()).toHaveClass('min-h-11')
    expect(rejectButton()).toHaveClass('min-h-11')
  })

  it('usa #mission_id quando mission_instructions nao vem e traduz em ingles', () => {
    renderWithI18n(<Harness initial={proposalFallback} />, { locale: 'en' })

    expect(card()).toHaveTextContent('Reward evaluation proposal')
    expect(screen.getByTestId('request-evaluation-target')).toHaveTextContent('Target mission: #30')
    expect(card()).toHaveTextContent(
      'When confirmed, Kairya will evaluate the evidence already recorded for this mission.',
    )
  })

  it('confirmar com veredito atende, feedback e bonus + subida de nivel exibe tudo e anuncia', async () => {
    let resolver!: (response: Response) => void
    const fetchMock = routeFetch({
      [CONFIRM]: () =>
        new Promise<Response>((resolve) => {
          resolver = resolve
        }),
    })
    const onMissionCreated = vi.fn()
    renderWithI18n(
      <>
        <button type="button">Fora</button>
        <Harness initial={proposal} onMissionCreated={onMissionCreated} />
      </>,
    )

    confirmButton().focus()
    fireEvent.click(confirmButton())
    screen.getByRole('button', { name: 'Fora' }).focus()

    await act(async () => {
      resolver(
        Response.json({
          action: executedProposal,
          evaluation: {
            state: 'concluida',
            verdict: 'atende',
            feedback: 'Demonstrações completas e bem estruturadas.',
            error_code: null,
            model: 'openai/gpt-oss-20b',
            finished_at: '2027-02-15T18:00:00Z',
          },
          reward: {
            xp_awarded: 45,
            xp_total: 245,
            level_before: 2,
            level_after: 3,
            achievements_unlocked: [],
          },
        }),
      )
      await flushPendingEffects()
    })

    expect(requestsTo(fetchMock, CONFIRM).map(jsonBody)).toEqual([
      { operation_id: expect.any(String) },
    ])
    expect(onMissionCreated).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('proposal-evaluation-done')).toHaveTextContent('Avaliação concluída')
    expect(screen.getByTestId('proposal-evaluation-verdict')).toHaveTextContent('Critério atendido')
    expect(screen.getByTestId('proposal-evaluation-feedback')).toHaveTextContent(
      'Demonstrações completas e bem estruturadas.',
    )
    expect(screen.getByTestId('proposal-evaluation-bonus-xp')).toHaveTextContent('+45 XP de bônus')
    expect(screen.getByTestId('proposal-evaluation-level-up')).toHaveTextContent(
      'Nível 3 alcançado',
    )
    expect(within(card()).getByRole('status')).toHaveTextContent(
      'Avaliação concluída (Critério atendido), +45 XP de bônus: Resolver lista de cálculo integral',
    )
  })

  it('confirmar com veredito parcial sem bonus nem feedback exibe veredito e anuncia sem XP', async () => {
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
      resolver(
        Response.json({
          action: executedProposal,
          evaluation: {
            state: 'concluida',
            verdict: 'parcial',
            feedback: '',
            error_code: null,
            model: 'openai/gpt-oss-20b',
            finished_at: '2027-02-15T18:00:00Z',
          },
          reward: null,
        }),
      )
      await flushPendingEffects()
    })

    expect(screen.getByTestId('proposal-evaluation-verdict')).toHaveTextContent('Partly met')
    expect(screen.queryByTestId('proposal-evaluation-feedback')).toBeNull()
    expect(screen.queryByTestId('proposal-evaluation-reward')).toBeNull()
    expect(within(card()).getByRole('status')).toHaveTextContent(
      'Evaluation completed (Partly met): Resolver lista de cálculo integral',
    )
  })

  it('confirmar com reward sem subir de nivel nao exibe level up e acao executada do historico oculta resumo', async () => {
    routeFetch({
      [CONFIRM]: () =>
        Response.json({
          action: executedProposal,
          evaluation: null,
          reward: {
            xp_awarded: 20,
            xp_total: 120,
            level_before: 2,
            level_after: 2,
            achievements_unlocked: [],
          },
        }),
    })
    const onGoToBoard = vi.fn()
    const { unmount } = renderWithI18n(<Harness initial={proposal} onGoToBoard={onGoToBoard} />)

    confirmButton().focus()
    fireEvent.click(confirmButton())
    const done = await screen.findByTestId('proposal-evaluation-done')
    expect(done).toHaveFocus()
    expect(screen.queryByTestId('proposal-evaluation-verdict')).toBeNull()
    expect(screen.getByTestId('proposal-evaluation-bonus-xp')).toHaveTextContent('+20 XP de bônus')
    expect(screen.queryByTestId('proposal-evaluation-level-up')).toBeNull()
    fireEvent.click(screen.getByTestId('proposal-board-link'))
    expect(onGoToBoard).toHaveBeenCalledTimes(1)
    unmount()

    renderWithI18n(<Harness initial={executedProposal} />)
    expect(screen.getByTestId('proposal-evaluation-done')).toHaveTextContent('Avaliação concluída')
    expect(screen.queryByTestId('proposal-evaluation-summary')).toBeNull()
  })

  it('anuncia desfecho padrao quando confirmacao retorna sem evaluation nem reward e foco saiu', async () => {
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
    )

    confirmButton().focus()
    fireEvent.click(confirmButton())
    screen.getByRole('button', { name: 'Fora' }).focus()
    await act(async () => {
      resolver(Response.json({ action: executedProposal }))
      await flushPendingEffects()
    })

    expect(within(card()).getByRole('status')).toHaveTextContent(
      'Avaliação concluída: Resolver lista de cálculo integral',
    )
  })

  it('recusar envia POST e anuncia em role=status quando foco muda', async () => {
    const rejected: RequestEvaluationAction = { ...proposal, state: 'recusada' }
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
      'Proposta de avaliação recusada: Resolver lista de cálculo integral',
    )
  })

  it.each([
    ['sem_evidencia', 'Esta missão ainda não tem evidência para a Kairya avaliar.'],
    ['avaliacao_ja_concluida', 'Esta missão já possui uma avaliação concluída.'],
    ['provedor_indisponivel', 'A Kairya não conseguiu avaliar esta entrega agora.'],
    ['tempo_esgotado', 'A avaliação demorou demais e não pôde ser concluída.'],
    ['avaliacao_invalida', 'A Kairya respondeu fora da rubrica nesta avaliação.'],
  ])('falha gravada %s exibe alerta proprio', async (code, message) => {
    const route: Route = () => Response.json({ detail: 'x', code }, { status: 409 })
    routeFetch({ [CONFIRM]: route })
    renderWithI18n(<Harness initial={proposal} />)

    fireEvent.click(confirmButton())
    const failure = await screen.findByTestId('proposal-expired')
    expect(failure).toHaveAttribute('role', 'alert')
    expect(failure).toHaveTextContent(message)
  })

  it('falha missao_nao_encontrada oferece Atualizar a conversa', async () => {
    const onRefresh = vi.fn()
    routeFetch({
      [CONFIRM]: () =>
        Response.json({ detail: 'x', code: 'missao_nao_encontrada' }, { status: 404 }),
    })
    renderWithI18n(<Harness initial={proposal} onRefresh={onRefresh} />)

    fireEvent.click(confirmButton())
    const refreshBtn = await screen.findByTestId('proposal-refresh')
    fireEvent.click(refreshBtn)
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('falha sem resposta em confirm mostra texto proprio da avaliacao', async () => {
    routeFetch({ [CONFIRM]: () => Promise.reject(new TypeError('Failed to fetch')) })
    renderWithI18n(<Harness initial={proposal} />)

    fireEvent.click(confirmButton())
    const alert = await screen.findByTestId('proposal-failure')
    expect(alert).toHaveTextContent(
      'Não foi possível confirmar a avaliação: sem conexão. Tentar de novo é seguro: nada será duplicado.',
    )
  })
})

describe('a fila no cartão de avaliação', () => {
  const QUEUE = 'POST /api/ai/queue'
  const limited = () =>
    Response.json({ code: 'ai_limit_exceeded' }, { status: 429, headers: { 'Retry-After': '20' } })
  const done = () => Response.json({ action: executedProposal })

  async function waitInQueue() {
    const queue = controlledStream()
    const fetchMock = routeFetch({
      [CONFIRM]: (_init, call) => (call === 1 ? limited() : done()),
      [QUEUE]: () => queue.response,
    })
    const view = renderWithI18n(<Harness initial={proposal} />)
    confirmButton().focus()
    fireEvent.click(confirmButton())
    await waitFor(() => expect(requestsTo(fetchMock, QUEUE)).toHaveLength(1))
    act(() => queue.push(sseFrame('queued', { ahead: 1 })))
    expect(await screen.findByTestId('ai-queue')).toHaveTextContent('1 pessoa na sua frente.')
    const cancel = screen.getByRole('button', { name: 'Cancelar' })
    cancel.focus()
    return { queue, fetchMock, cancel, ...view }
  }

  it('vaga ocupada: espera a vez e confirma com a mesma chave, sem perder o foco', async () => {
    const { queue, fetchMock, container } = await waitInQueue()
    expect(rejectButton()).toBeDisabled()
    expect((await axe.run(container)).violations).toEqual([])
    act(() => queue.push(sseFrame('ready', {})))
    expect(await screen.findByTestId('proposal-evaluation-done')).toHaveFocus()
    const [first, second] = requestsTo(fetchMock, CONFIRM).map(jsonBody)
    expect(second).toEqual(first)
  })

  it('cancelar devolve o foco ao Confirmar, sem tom de erro, e repete com a mesma chave', async () => {
    const { fetchMock, cancel } = await waitInQueue()
    fireEvent.click(cancel)
    const failure = await screen.findByTestId('proposal-failure')
    expect(failure).toHaveTextContent('Você saiu da fila. Sua entrega ficou guardada.')
    expect(failure).not.toHaveClass('text-feedback-danger')
    expect(confirmButton()).toHaveFocus()
    fireEvent.click(confirmButton())
    await screen.findByTestId('proposal-evaluation-done')
    const [first, second] = requestsTo(fetchMock, CONFIRM).map(jsonBody)
    expect(second).toEqual(first)
  })

  it('fila cheia não fala em limite diário', async () => {
    routeFetch({ [CONFIRM]: limited, [QUEUE]: () => streamResponse([sseFrame('full', {})]) })
    renderWithI18n(<Harness initial={proposal} />)
    fireEvent.click(confirmButton())
    const failure = await screen.findByTestId('proposal-failure')
    expect(failure).toHaveTextContent(
      'A Kairya está muito ocupada agora. Sua entrega ficou guardada.',
    )
    expect(failure).not.toHaveTextContent(/limite|hoje|diário/)
  })
})
