import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import quotaFixture from '../../shared/ai/quota.fixture.json'
import { EVALUATION_TIMEOUT_MS } from '../../shared/api/client'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { Mission } from '../../shared/types/mission'
import { pendingUntilAborted, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { controlledStream, sseFrame, streamResponse } from '../../test/sse'
import { EvaluationPanel } from './EvaluationPanel'

const EVALUATE = 'POST /api/missions/7/evaluation'
const QUEUE = 'POST /api/ai/queue'
const QUOTA = 'GET /api/ai/quota'

const mission: Mission = {
  id: 7,
  instructions: 'Resolver a lista 3',
  completion_criterion: 'Dez exercícios',
  difficulty: 3,
  estimated_minutes: 45,
  mission_type: 'avulsa',
  day: null,
  deadline: '2026-12-30T13:00:00Z',
  state: 'concluida',
  availability: 'concluida',
  started_at: null,
  completed_at: '2026-12-12T12:00:00Z',
  xp: 220,
  actual_duration_minutes: null,
  verification: 'com_evidencia',
  evidence: { text: 'Resolvi os dez.', link: null },
  evaluation: null,
  reschedules: [],
}
const evaluated = () =>
  Response.json({
    evaluation: {
      state: 'concluida',
      verdict: 'parcial',
      feedback: 'Faltou um.',
      error_code: null,
      model: 'm',
      finished_at: null,
    },
    reward: null,
  })
const limited = (seconds = '20') =>
  Response.json({ code: 'ai_limit_exceeded' }, { status: 429, headers: { 'Retry-After': seconds } })
const limitedThenEvaluated: Route = (_init, call) => (call === 1 ? limited() : evaluated())

beforeEach(() => {
  setSessionContext({
    scope: { accountId: 'a', sessionId: 's', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' },
    csrfToken: 'csrf',
  })
})
afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const button = () => screen.getByTestId('evaluation-request')

describe('a fila e a cota na avaliação', () => {
  it('espera a vez, mostra a posição e chega ao veredito', async () => {
    const queue = controlledStream()
    let answer!: (response: Response) => void
    const fetchMock = routeFetch({
      [EVALUATE]: (_init, call) =>
        call === 1 ? limited() : new Promise<Response>((resolve) => (answer = resolve)),
      [QUEUE]: () => queue.response,
    })
    const { container } = renderWithI18n(<EvaluationPanel mission={mission} />)
    fireEvent.click(button())
    await waitFor(() => expect(requestsTo(fetchMock, QUEUE)).toHaveLength(1))
    act(() => queue.push(sseFrame('queued', { ahead: 1 })))
    expect(await screen.findByTestId('ai-queue')).toHaveTextContent('1 pessoa na sua frente.')
    expect(button()).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('evaluation-status-text')).toBeEmptyDOMElement()
    expect((await axe.run(container)).violations).toEqual([])
    screen.getByRole('button', { name: 'Cancelar' }).focus()
    act(() => queue.push(sseFrame('ready', {})))
    await waitFor(() => expect(screen.queryByTestId('ai-queue')).toBeNull())
    expect(button()).toHaveFocus()
    act(() => answer(evaluated()))
    expect(await screen.findByTestId('evaluation-verdict')).toBeVisible()
    expect(requestsTo(fetchMock, EVALUATE)).toHaveLength(2)
  })

  it('cancelar mantém a entrega, avisa sem tom de erro e devolve o foco', async () => {
    const queue = controlledStream()
    const fetchMock = routeFetch({
      [EVALUATE]: limitedThenEvaluated,
      [QUEUE]: () => queue.response,
    })
    renderWithI18n(<EvaluationPanel mission={mission} />)
    fireEvent.click(button())
    await waitFor(() => expect(requestsTo(fetchMock, QUEUE)).toHaveLength(1))
    act(() => queue.push(sseFrame('queued', { ahead: 0 })))
    const cancel = await screen.findByRole('button', { name: 'Cancelar' })
    cancel.focus()
    fireEvent.click(cancel)
    const left = await screen.findByTestId('evaluation-error')
    expect(left).toHaveTextContent('Você saiu da fila. Sua entrega ficou guardada.')
    expect(left).toHaveAttribute('role', 'alert')
    expect(left).not.toHaveClass('text-feedback-danger')
    expect(screen.getByText('Resolvi os dez.')).toBeVisible()
    expect(button()).toHaveFocus()
    expect(button()).toHaveTextContent('Tentar de novo')
  })

  it('fila cheia: a entrega fica e dá para tentar de novo', async () => {
    routeFetch({
      [EVALUATE]: limitedThenEvaluated,
      [QUEUE]: () => streamResponse([sseFrame('full', {})]),
    })
    renderWithI18n(<EvaluationPanel mission={mission} />)
    fireEvent.click(button())
    expect(await screen.findByTestId('evaluation-error')).toHaveTextContent(
      'A Kairya está muito ocupada agora. Sua entrega ficou guardada.',
    )
    fireEvent.click(button())
    expect(await screen.findByTestId('evaluation-verdict')).toBeVisible()
  })

  it('o prazo da avaliação começa depois da fila', async () => {
    vi.useFakeTimers()
    const queue = controlledStream()
    const signals: (AbortSignal | null | undefined)[] = []
    routeFetch({
      [EVALUATE]: (init, call) => {
        signals.push(init?.signal)
        return call === 1 ? limited() : pendingUntilAborted(init, call)
      },
      [QUEUE]: () => queue.response,
    })
    renderWithI18n(<EvaluationPanel mission={mission} />)
    const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    fireEvent.click(button())
    await advance(0)
    queue.push(sseFrame('queued', { ahead: 0 }))
    await advance(50_000)
    queue.push(sseFrame('ready', {}))
    await advance(0)
    expect(signals).toHaveLength(2)
    await advance(EVALUATION_TIMEOUT_MS - 1_000)
    expect(screen.queryByTestId('evaluation-error')).toBeNull()
    await advance(2_000)
    expect(screen.getByTestId('evaluation-error')).toBeInTheDocument()
  })

  it('cota zero desabilita o pedido com o motivo; a cota é relida depois de cada pedido', async () => {
    const fetchMock = routeFetch({
      [EVALUATE]: () => limited('3600'),
      [QUOTA]: (_init, call) => Response.json({ ...quotaFixture, remaining: call === 1 ? 1 : 0 }),
    })
    renderWithI18n(<EvaluationPanel mission={mission} describedBy="titulo" />)
    expect(await screen.findByTestId('ai-quota')).toHaveTextContent('Resta 1 de 6 pedidos')
    expect(button()).toHaveAccessibleDescription(/Resta 1 de 6/)
    fireEvent.click(button())
    await waitFor(() =>
      expect(screen.getByTestId('ai-quota')).toHaveTextContent('Seus 6 pedidos de hoje acabaram.'),
    )
    expect(button()).toBeDisabled()
    // O limite do dia não entra na fila.
    expect(requestsTo(fetchMock, QUEUE)).toHaveLength(0)
    expect(screen.getByTestId('evaluation-error')).toHaveTextContent(/limite de uso/)
  })

  it('cota zero não segura a entrega cuja resposta se perdeu: o reenvio traz o veredito', async () => {
    const fetchMock = routeFetch({
      [EVALUATE]: (_init, call) =>
        call === 1 ? Promise.reject(new TypeError('rede')) : evaluated(),
      [QUOTA]: (_init, call) => Response.json({ ...quotaFixture, remaining: call === 1 ? 1 : 0 }),
    })
    renderWithI18n(<EvaluationPanel mission={mission} />)
    await screen.findByTestId('ai-quota')
    fireEvent.click(button())
    await waitFor(() =>
      expect(screen.getByTestId('ai-quota')).toHaveTextContent('Seus 6 pedidos de hoje acabaram.'),
    )
    expect(button()).toBeEnabled()
    fireEvent.click(button())
    expect(await screen.findByTestId('evaluation-verdict')).toBeVisible()
    expect(requestsTo(fetchMock, QUEUE)).toHaveLength(0)
  })

  it('cota zero não segura uma avaliação que já estava em andamento', async () => {
    routeFetch({ [QUOTA]: () => Response.json({ ...quotaFixture, remaining: 0 }) })
    const evaluation = {
      state: 'avaliando',
      verdict: null,
      feedback: null,
      error_code: null,
      model: 'm',
      finished_at: null,
    } as const
    renderWithI18n(<EvaluationPanel mission={{ ...mission, evaluation }} />)
    await screen.findByTestId('ai-quota')
    expect(button()).toBeEnabled()
  })

  it('resposta fora do formato vira falha com Tentar de novo', async () => {
    routeFetch({ [EVALUATE]: () => Response.json({ evaluation: { state: 'nova' } }) })
    renderWithI18n(<EvaluationPanel mission={mission} />)
    fireEvent.click(button())
    expect(await screen.findByTestId('evaluation-error')).toBeVisible()
    expect(button()).toHaveTextContent('Tentar de novo')
  })
})

describe('o foco quando o botão de avaliar some', () => {
  async function evaluate(response: () => Response, focused: HTMLElement | null) {
    let answer!: (value: Response) => void
    routeFetch({
      [EVALUATE]: () => new Promise<Response>((resolve) => (answer = resolve)),
    })
    button().focus()
    fireEvent.click(button())
    focused?.focus()
    await waitFor(() => expect(answer).toBeDefined())
    act(() => answer(response()))
  }

  it('estava no botão: vai para o veredito', async () => {
    renderWithI18n(<EvaluationPanel mission={mission} />)
    await evaluate(evaluated, null)
    expect(await screen.findByTestId('evaluation-verdict')).toHaveFocus()
  })

  it('já estava em outro lugar: fica lá', async () => {
    renderWithI18n(
      <>
        <button>Outro</button>
        <EvaluationPanel mission={mission} />
      </>,
    )
    const other = screen.getByRole('button', { name: 'Outro' })
    await evaluate(evaluated, other)
    expect(await screen.findByTestId('evaluation-verdict')).toBeVisible()
    expect(other).toHaveFocus()
  })

  it('sem veredito para mostrar, nada recebe o foco', async () => {
    renderWithI18n(<EvaluationPanel mission={mission} />)
    await evaluate(() => Response.json({ code: 'missao_nao_encontrada' }, { status: 404 }), null)
    await screen.findByTestId('evaluation-error')
    expect(document.body).toHaveFocus()
  })
})
