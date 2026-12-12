import { act, fireEvent, screen, within } from '@testing-library/react'
import { renderWithI18n } from '../../test/i18n'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActionDecisions } from './actionDecisions'
import { translate } from '../../shared/i18n/catalog'
import { en } from '../../shared/i18n/messages/en'
import { useLocale } from '../../shared/i18n/useLocale'
import { formatDeadline } from '../../shared/lib/deadline'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { flushPendingEffects } from '../../test/flushEffects'
import { RescheduleProposalCard } from './RescheduleProposalCard'
import type { ActionRead, RescheduleMissionAction } from './types'
import { useActionKeys, type ActionKeys } from './useActionKeys'

const CONFIRM = 'POST /api/tutoring/actions/31/confirm'
const REJECT = 'POST /api/tutoring/actions/31/reject'
const INSTRUCTIONS = 'Resumir o capítulo 3'
const BOARD = '#missions-heading'

// Os dois prazos caem em dias diferentes em SP e no fuso do processo (Tokyo):
// o texto so bate se o cartao formatar em SP.
const PREVIOUS = '2026-10-02T21:00:00Z'
const PROPOSED = '2026-10-05T21:00:00Z'

const proposta: RescheduleMissionAction = {
  id: 31,
  kind: 'reschedule_mission',
  state: 'proposta',
  payload: {
    mission_id: 12,
    new_deadline: PROPOSED,
    reason: 'falta_de_tempo',
    instructions: INSTRUCTIONS,
    previous_deadline: PREVIOUS,
  },
  mission_id: null,
  error_code: null,
}

const executada: RescheduleMissionAction = { ...proposta, state: 'executada', mission_id: 12 }

const networkFailure: Route = () => Promise.reject(new TypeError('Failed to fetch'))
const PENDING: Route = () => new Promise<Response>(() => undefined)
const withCode =
  (status: number, code: string): Route =>
  () =>
    Response.json({ detail: 'x', code }, { status })

const INVALIDATED_TEXT =
  'A missão mudou desde a proposta e não pôde ser reagendada. Peça à Kairya uma nova proposta.'
const EXPIRED_TEXT = 'O prazo desta proposta já passou. Peça à Kairya uma nova proposta.'

/** O cartao como o painel o usa: a acao mora ACIMA e muda pelo `onChanged`. */
function Harness({
  initial,
  onMissionCreated = vi.fn(),
  onRefresh = vi.fn(),
  onGoToBoard,
}: {
  initial: RescheduleMissionAction
  onMissionCreated?: () => void
  onRefresh?: () => void
  onGoToBoard?: () => void
}) {
  const [action, setAction] = useState<RescheduleMissionAction>(initial)
  const keys = useActionKeys()
  return (
    <RescheduleProposalCard
      action={action}
      keys={keys}
      onChanged={(changed: ActionRead) => {
        // O backend devolve a mesma acao; o `kind` nao muda numa decisao.
        if (changed.kind === 'reschedule_mission') {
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

function card(): HTMLElement {
  return screen.getByTestId('tutor-reschedule-proposal')
}

function confirmButton(): HTMLElement {
  return within(card()).getByTestId('proposal-confirm')
}

function rejectButton(): HTMLElement {
  return within(card()).getByTestId('proposal-reject')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('RescheduleProposalCard', () => {
  it('R1 mostra a missao, o prazo atual, o proposto e o motivo em texto', () => {
    renderWithI18n(<Harness initial={proposta} />)

    expect(card()).toHaveAttribute('data-action-id', '31')
    expect(card()).toHaveAttribute('data-state', 'proposta')
    expect(
      within(card()).getByRole('heading', { name: 'Proposta de reagendamento' }),
    ).toBeInTheDocument()
    expect(screen.getByTestId('reschedule-instructions')).toHaveTextContent(INSTRUCTIONS)

    // "Prazo atual" e o RETRATO do backend (`previous_deadline`), nunca o novo.
    const atual = screen.getByTestId('reschedule-previous-deadline')
    expect(atual.tagName).toBe('TIME')
    expect(atual).toHaveAttribute('dateTime', PREVIOUS)
    expect(atual).toHaveTextContent(formatDeadline(PREVIOUS, 'pt-BR'))
    expect(atual).toHaveTextContent(/02\/10\/2026.*18:00/)

    const proposto = screen.getByTestId('reschedule-new-deadline')
    expect(proposto.tagName).toBe('TIME')
    expect(proposto).toHaveAttribute('dateTime', PROPOSED)
    expect(proposto).toHaveTextContent(formatDeadline(PROPOSED, 'pt-BR'))
    expect(proposto).toHaveTextContent(/05\/10\/2026.*18:00/)

    expect(card()).toHaveTextContent(`Prazo atual${formatDeadline(PREVIOUS, 'pt-BR')}`)
    expect(card()).toHaveTextContent(`Prazo proposto${formatDeadline(PROPOSED, 'pt-BR')}`)
    expect(screen.getByTestId('reschedule-reason')).toHaveTextContent('Motivo: Falta de tempo')
    // O valor cru do motivo nunca vai para a tela.
    expect(card()).not.toHaveTextContent('falta_de_tempo')
  })

  it.each([
    ['dificuldade', 'Motivo: Dificuldade'],
    ['falta_de_tempo', 'Motivo: Falta de tempo'],
    ['mudanca_de_prioridade', 'Motivo: Mudança de prioridade'],
  ] as const)('R2 o motivo %s vira texto', (reason, text) => {
    renderWithI18n(<Harness initial={{ ...proposta, payload: { ...proposta.payload, reason } }} />)

    expect(screen.getByTestId('reschedule-reason')).toHaveTextContent(text)
  })

  it('R3 Confirmar e Recusar dizem qual missao reagendam', () => {
    renderWithI18n(<Harness initial={proposta} />)

    expect(screen.getByRole('button', { name: `Confirmar o reagendamento: ${INSTRUCTIONS}` })).toBe(
      confirmButton(),
    )
    expect(screen.getByRole('button', { name: `Recusar o reagendamento: ${INSTRUCTIONS}` })).toBe(
      rejectButton(),
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('R4 clique duplo no Confirmar faz UM POST: os dois botoes desabilitados em voo', () => {
    const fetchMock = routeFetch({ [CONFIRM]: PENDING })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(confirmButton())
    fireEvent.click(confirmButton())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(confirmButton()).toHaveTextContent('Confirmando…')
    expect(confirmButton()).toBeDisabled()
    expect(rejectButton()).toBeDisabled()
  })

  it('R4 clique duplo no Recusar faz UM POST', () => {
    const fetchMock = routeFetch({ [REJECT]: PENDING })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(rejectButton())
    fireEvent.click(rejectButton())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(rejectButton()).toHaveTextContent('Recusando…')
    expect(rejectButton()).toBeDisabled()
    expect(confirmButton()).toBeDisabled()
  })

  it('R5 confirmada: Prazo reagendado, o link do quadro, e o quadro recarrega', async () => {
    routeFetch({
      [CONFIRM]: () =>
        Response.json({ action: executada, mission: { id: 12, instructions: INSTRUCTIONS } }),
    })
    const onMissionCreated = vi.fn()
    const onGoToBoard = vi.fn()
    renderWithI18n(
      <Harness initial={proposta} onMissionCreated={onMissionCreated} onGoToBoard={onGoToBoard} />,
    )

    fireEvent.click(confirmButton())

    expect(await screen.findByTestId('proposal-rescheduled')).toHaveTextContent('Prazo reagendado')
    expect(card()).toHaveAttribute('data-state', 'executada')
    // F22: o callback significa "o quadro mudou".
    expect(onMissionCreated).toHaveBeenCalledTimes(1)
    expect(within(card()).queryByRole('button')).not.toBeInTheDocument()
    const link = within(card()).getByRole('link', { name: 'Ver no Quartel-General' })
    expect(link).toHaveAttribute('href', BOARD)
    fireEvent.click(link)
    expect(onGoToBoard).toHaveBeenCalledTimes(1)
  })

  it('R5 executada sem onGoToBoard: o link segue so pelo href', () => {
    renderWithI18n(<Harness initial={executada} />)

    const link = screen.getByRole('link', { name: 'Ver no Quartel-General' })
    expect(link).toHaveAttribute('href', BOARD)
    fireEvent.click(link)
    expect(screen.getByTestId('proposal-rescheduled')).toHaveTextContent('Prazo reagendado')
  })

  it('R6 recusada: marcada, sem botoes nem link', () => {
    renderWithI18n(<Harness initial={{ ...proposta, state: 'recusada' }} />)

    expect(screen.getByTestId('proposal-rejected')).toHaveTextContent('Proposta recusada')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it.each([
    ['prazo_expirado', EXPIRED_TEXT],
    ['reagendamento_invalido', INVALIDATED_TEXT],
    ['outro', 'Esta proposta não pôde ser executada. Peça à Kairya uma nova proposta.'],
  ])('R7 falhou com %s: o texto certo, sem botoes', (code, text) => {
    renderWithI18n(<Harness initial={{ ...proposta, state: 'falhou', error_code: code }} />)

    expect(screen.getByTestId('proposal-expired')).toHaveTextContent(text)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(card()).not.toHaveTextContent(code)
  })

  it('R8 confirmar com 409 reagendamento_invalido leva o cartao a falhou, sem recarregar', async () => {
    const fetchMock = routeFetch({ [CONFIRM]: withCode(409, 'reagendamento_invalido') })
    const onRefresh = vi.fn()
    const onMissionCreated = vi.fn()
    renderWithI18n(
      <Harness initial={proposta} onRefresh={onRefresh} onMissionCreated={onMissionCreated} />,
    )

    fireEvent.click(confirmButton())

    expect(await screen.findByTestId('proposal-expired')).toHaveTextContent(INVALIDATED_TEXT)
    expect(card()).toHaveAttribute('data-state', 'falhou')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onRefresh).not.toHaveBeenCalled()
    expect(onMissionCreated).not.toHaveBeenCalled()
  })

  it('R9 confirmar com 422 prazo_expirado leva o cartao a falhou pelo prazo', async () => {
    const fetchMock = routeFetch({ [CONFIRM]: withCode(422, 'prazo_expirado') })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(confirmButton())

    expect(await screen.findByTestId('proposal-expired')).toHaveTextContent(EXPIRED_TEXT)
    expect(card()).toHaveAttribute('data-state', 'falhou')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('R14 a falha gravada AGORA e anunciada: o texto novo nasce dentro de um alerta', async () => {
    // O clique some com o botao focado e com o alerta da falha que repete; sem
    // um alerta novo, quem usa leitor de tela fica sem saber que a proposta caiu.
    routeFetch({ [CONFIRM]: withCode(409, 'reagendamento_invalido') })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(confirmButton())

    const alert = await screen.findByRole('alert')
    expect(alert).toBe(screen.getByTestId('proposal-expired'))
    expect(alert).toHaveTextContent(INVALIDATED_TEXT)
  })

  it('R15 o prazo expirado gravado agora tambem e anunciado', async () => {
    routeFetch({ [CONFIRM]: withCode(422, 'prazo_expirado') })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(confirmButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(EXPIRED_TEXT)
  })

  it('R16 uma falha que ja veio gravada do historico NAO e anunciada de novo', () => {
    // Abrir a conversa nao pode falar, ao leitor de tela, todas as propostas
    // que cairam em dias anteriores.
    renderWithI18n(
      <Harness initial={{ ...proposta, state: 'falhou', error_code: 'reagendamento_invalido' }} />,
    )

    expect(screen.getByTestId('proposal-expired')).toHaveTextContent(INVALIDATED_TEXT)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('R10 falha de rede: o aviso fala do prazo, e o Confirmar vira Tentar de novo', async () => {
    routeFetch({ [CONFIRM]: networkFailure })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(confirmButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível confirmar o reagendamento: sem conexão. Tentar de novo é seguro: nada será duplicado.',
    )
    expect(confirmButton()).toHaveAccessibleName(`Tentar de novo o reagendamento: ${INSTRUCTIONS}`)
    expect(confirmButton()).toBeEnabled()
    expect(rejectButton()).toHaveAccessibleName(`Recusar o reagendamento: ${INSTRUCTIONS}`)
  })

  it('R11 ja decidida: Atualizar a conversa no lugar dos botoes', async () => {
    routeFetch({ [CONFIRM]: withCode(409, 'transicao_ilegal') })
    const onRefresh = vi.fn()
    renderWithI18n(<Harness initial={proposta} onRefresh={onRefresh} />)

    fireEvent.click(confirmButton())

    const refresh = await screen.findByTestId('proposal-refresh')
    expect(screen.queryByTestId('proposal-confirm')).not.toBeInTheDocument()
    fireEvent.click(refresh)
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('R12 recusar: um POST sem corpo, o cartao marcado, e o quadro nao recarrega', async () => {
    const fetchMock = routeFetch({
      [REJECT]: () => Response.json({ action: { ...proposta, state: 'recusada' } }),
    })
    const onMissionCreated = vi.fn()
    renderWithI18n(<Harness initial={proposta} onMissionCreated={onMissionCreated} />)

    fireEvent.click(rejectButton())

    expect(await screen.findByTestId('proposal-rejected')).toHaveTextContent('Proposta recusada')
    expect(card()).toHaveAttribute('data-state', 'recusada')
    expect(requestsTo(fetchMock, REJECT).map((init) => jsonBody(init))).toEqual([{}])
    expect(within(card()).queryByRole('button')).not.toBeInTheDocument()
    expect(onMissionCreated).not.toHaveBeenCalled()
  })

  it('R13 falha ao recusar: o Recusar vira Tentar de novo, e o Confirmar volta ao normal', async () => {
    routeFetch({ [REJECT]: networkFailure })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(rejectButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível recusar a proposta: sem conexão. Tentar de novo é seguro.',
    )
    expect(rejectButton()).toHaveAccessibleName(`Tentar de novo o reagendamento: ${INSTRUCTIONS}`)
    expect(rejectButton()).toBeEnabled()
    expect(confirmButton()).toHaveAccessibleName(`Confirmar o reagendamento: ${INSTRUCTIONS}`)
    expect(confirmButton()).toBeEnabled()
  })
})

/**
 * Os mesmos textos em ingles, lidos do catalogo `en`: os casos PT acima fixam
 * o literal; estes provam que o cartao troca de catalogo.
 */
describe('RescheduleProposalCard em ingles', () => {
  const target = translate('en', 'tutoring.reschedule.target', { instructions: INSTRUCTIONS })

  it('E1 rotulos, motivo e os nomes dos botoes', () => {
    renderWithI18n(<Harness initial={proposta} />, { locale: 'en' })

    expect(
      within(card()).getByRole('heading', { name: en['tutoring.reschedule.title'] }),
    ).toBeInTheDocument()
    expect(card()).toHaveTextContent(
      `${en['tutoring.reschedule.previousDeadline']}${formatDeadline(PREVIOUS, 'en')}`,
    )
    expect(card()).toHaveTextContent(
      `${en['tutoring.reschedule.newDeadline']}${formatDeadline(PROPOSED, 'en')}`,
    )
    expect(screen.getByTestId('reschedule-reason')).toHaveTextContent(
      `${en['tutoring.reschedule.reason']} ${en['missions.rescheduleReason.lackOfTime']}`,
    )
    expect(confirmButton()).toHaveAccessibleName(`${en['tutoring.decision.confirm']} ${target}`)
    expect(rejectButton()).toHaveAccessibleName(`${en['tutoring.decision.reject']} ${target}`)
  })

  it('E2 executada: Prazo reagendado e o link do quadro', () => {
    renderWithI18n(<Harness initial={executada} />, { locale: 'en' })

    expect(screen.getByTestId('proposal-rescheduled')).toHaveTextContent(
      en['tutoring.reschedule.done'],
    )
    expect(
      within(card()).getByRole('link', { name: en['tutoring.proposal.boardLink'] }),
    ).toBeInTheDocument()
  })

  it('E3 recusada', () => {
    renderWithI18n(<Harness initial={{ ...proposta, state: 'recusada' }} />, { locale: 'en' })

    expect(screen.getByTestId('proposal-rejected')).toHaveTextContent(
      en['tutoring.proposal.rejected'],
    )
  })
})

const SUCCESS_DECISIONS = [
  {
    attempted: 'confirm',
    route: CONFIRM,
    state: 'executada',
    outcomeId: 'proposal-rescheduled',
    visible: { 'pt-BR': 'Prazo reagendado', en: 'Deadline rescheduled' },
    announcement: {
      'pt-BR': `Prazo reagendado: ${INSTRUCTIONS}`,
      en: `Deadline rescheduled: ${INSTRUCTIONS}`,
    },
  },
  {
    attempted: 'reject',
    route: REJECT,
    state: 'recusada',
    outcomeId: 'proposal-rejected',
    visible: { 'pt-BR': 'Proposta recusada', en: 'Proposal declined' },
    announcement: {
      'pt-BR': `Proposta recusada: ${INSTRUCTIONS}`,
      en: `Proposal declined: ${INSTRUCTIONS}`,
    },
  },
] as const

type SuccessfulDecision = (typeof SUCCESS_DECISIONS)[number]

function successfulResponse(
  decision: SuccessfulDecision,
  original: RescheduleMissionAction = proposta,
): Response {
  const action: RescheduleMissionAction = {
    ...original,
    state: decision.state,
    mission_id: decision.attempted === 'confirm' ? original.payload.mission_id : null,
  }
  return Response.json({
    action,
    ...(decision.attempted === 'confirm'
      ? {
          mission: { id: original.payload.mission_id, instructions: original.payload.instructions },
        }
      : {}),
  })
}

function heldResponse() {
  let resolve: (response: Response) => void = () => {
    throw new Error('O pedido ainda nao recebeu seu resolvedor')
  }
  const response = new Promise<Response>((ready) => {
    resolve = ready
  })
  return { response, reply: (value: Response) => resolve(value) }
}

/** Controles externos permitem observar foco, rascunho, GET e desmontagem reais. */
function FeedbackHarness({
  initial = proposta,
  fromHistory,
  hidden = false,
  mounted = true,
  actionKeys,
  deferLocalUpdate = false,
  hideOutcome = false,
}: {
  initial?: RescheduleMissionAction
  fromHistory?: RescheduleMissionAction
  hidden?: boolean
  mounted?: boolean
  actionKeys?: ActionKeys
  deferLocalUpdate?: boolean
  hideOutcome?: boolean
}) {
  const [action, setAction] = useState(initial)
  const [queued, setQueued] = useState<RescheduleMissionAction | null>(null)
  const [draft, setDraft] = useState('')
  const generatedKeys = useActionKeys()
  const { locale, setLocale } = useLocale()
  return (
    <>
      {hideOutcome && <style>{'[data-testid="proposal-rescheduled"] { display: none; }'}</style>}
      {queued !== null && (
        <button
          type="button"
          onClick={() => {
            setAction(queued)
            setQueued(null)
          }}
        >
          Aplicar retorno
        </button>
      )}
      <label>
        Rascunho da conversa
        <input value={draft} onChange={(event) => setDraft(event.target.value)} />
      </label>
      <button type="button" onClick={() => void setLocale(locale === 'pt-BR' ? 'en' : 'pt-BR')}>
        Trocar idioma
      </button>
      <div hidden={hidden}>
        {mounted && (
          <RescheduleProposalCard
            action={fromHistory ?? action}
            keys={actionKeys ?? generatedKeys}
            onChanged={(changed) => {
              if (changed.kind === 'reschedule_mission') {
                if (deferLocalUpdate) setQueued(changed)
                else setAction(changed)
              }
            }}
            onMissionCreated={() => undefined}
            onRefresh={() => undefined}
            boardHref={BOARD}
          />
        )}
      </div>
    </>
  )
}

function decisionButton(decision: SuccessfulDecision): HTMLElement {
  return within(card()).getByTestId(
    decision.attempted === 'confirm' ? 'proposal-confirm' : 'proposal-reject',
  )
}

describe.each(['pt-BR', 'en'] as const)('desfecho acessivel do reagendamento em %s', (locale) => {
  it.each(SUCCESS_DECISIONS)(
    '$attempted local foca o texto pronto e deixa o canal de status vazio',
    async (decision) => {
      const fetchMock = routeFetch({ [decision.route]: () => successfulResponse(decision) })
      const view = renderWithI18n(<FeedbackHarness />, { locale, strict: true })
      const button = decisionButton(decision)
      button.focus()

      fireEvent.click(button)

      const outcome = await screen.findByTestId(decision.outcomeId)
      expect(outcome).toHaveTextContent(decision.visible[locale])
      expect(outcome).toHaveFocus()
      expect(outcome).toHaveAttribute('tabindex', '-1')
      expect(outcome).toHaveAccessibleDescription(INSTRUCTIONS)
      expect(outcome).not.toHaveAttribute('role', 'status')
      expect(outcome).not.toHaveAttribute('aria-live')
      expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
      expect(requestsTo(fetchMock, decision.route)).toHaveLength(1)
      expect(
        new Headers(requestsTo(fetchMock, decision.route)[0]?.headers).get('Content-Type'),
      ).toBe('application/json')

      const editor = screen.getByLabelText('Rascunho da conversa')
      editor.focus()
      view.rerender(<FeedbackHarness />)
      flushPendingEffects()
      expect(editor).toHaveFocus()
      expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
    },
  )

  it.each(SUCCESS_DECISIONS)(
    '$attempted preserva quem mudou de foco e publica somente um anuncio contextual',
    async (decision) => {
      const held = heldResponse()
      routeFetch({ [decision.route]: () => held.response })
      const view = renderWithI18n(<FeedbackHarness />, { locale, strict: true })
      const status = within(card()).getByRole('status')
      expect(status).toBeEmptyDOMElement()
      decisionButton(decision).focus()
      fireEvent.click(decisionButton(decision))
      const editor = screen.getByLabelText('Rascunho da conversa')
      editor.focus()
      fireEvent.change(editor, { target: { value: 'Ainda estou escrevendo' } })

      await act(async () => held.reply(successfulResponse(decision)))

      expect(await screen.findByTestId(decision.outcomeId)).toHaveTextContent(
        decision.visible[locale],
      )
      expect(editor).toHaveFocus()
      expect(editor).toHaveValue('Ainda estou escrevendo')
      expect(within(card()).getByRole('status')).toBe(status)
      expect(status).toHaveTextContent(decision.announcement[locale])
      expect(screen.getByTestId(decision.outcomeId)).not.toHaveAttribute('role', 'status')
      view.rerender(<FeedbackHarness />)
      flushPendingEffects()
      expect(editor).toHaveFocus()
      expect(status).toHaveTextContent(decision.announcement[locale])
    },
  )

  it.each(SUCCESS_DECISIONS)('$state vindo do historico nao toma foco nem anuncia', (decision) => {
    renderWithI18n(<FeedbackHarness initial={{ ...proposta, state: decision.state }} />, {
      locale,
      strict: true,
    })
    flushPendingEffects()

    expect(screen.getByTestId(decision.outcomeId)).toHaveTextContent(decision.visible[locale])
    expect(screen.getByTestId(decision.outcomeId)).not.toHaveFocus()
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
  })
})

describe('origem e consumo do desfecho do reagendamento', () => {
  it('reutilizar o cartao para outra identidade limpa o anuncio anterior sem tomar foco', async () => {
    const held = heldResponse()
    routeFetch({ [CONFIRM]: () => held.response })
    const view = renderWithI18n(<FeedbackHarness />)
    confirmButton().focus()
    fireEvent.click(confirmButton())
    const editor = screen.getByLabelText('Rascunho da conversa')
    editor.focus()
    await act(async () => held.reply(successfulResponse(SUCCESS_DECISIONS[0])))
    const status = within(card()).getByRole('status')
    expect(status).toHaveTextContent(`Prazo reagendado: ${INSTRUCTIONS}`)

    view.rerender(
      <FeedbackHarness
        fromHistory={{
          ...executada,
          id: 32,
          payload: { ...executada.payload, instructions: 'Outra proposta' },
        }}
      />,
    )
    flushPendingEffects()

    expect(card()).toHaveAttribute('data-action-id', '32')
    expect(screen.getByTestId('reschedule-instructions')).toHaveTextContent('Outra proposta')
    expect(status).toBeEmptyDOMElement()
    expect(editor).toHaveFocus()
    expect(screen.getByTestId('proposal-rescheduled')).not.toHaveFocus()
  })

  it('o retorno aguarda as props do dono antes de comunicar o resultado presente no DOM', async () => {
    routeFetch({ [CONFIRM]: () => successfulResponse(SUCCESS_DECISIONS[0]) })
    renderWithI18n(<FeedbackHarness deferLocalUpdate />)
    const origin = confirmButton()
    origin.focus()
    fireEvent.click(origin)

    const apply = await screen.findByRole('button', { name: 'Aplicar retorno' })
    flushPendingEffects()
    expect(screen.queryByTestId('proposal-rescheduled')).not.toBeInTheDocument()
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
    expect(origin).toHaveFocus()
    fireEvent.click(apply)

    expect(await screen.findByTestId('proposal-rescheduled')).toHaveFocus()
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
  })

  it('resultado oculto por CSS nao recebe foco ou anuncio nem repete ao ficar visivel', async () => {
    routeFetch({ [CONFIRM]: () => successfulResponse(SUCCESS_DECISIONS[0]) })
    const view = renderWithI18n(<FeedbackHarness hideOutcome />)
    confirmButton().focus()
    fireEvent.click(confirmButton())

    const result = await screen.findByTestId('proposal-rescheduled')
    flushPendingEffects()
    expect(result).not.toBeVisible()
    expect(result).not.toHaveFocus()
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
    view.rerender(<FeedbackHarness />)
    flushPendingEffects()

    expect(result).toBeVisible()
    expect(result).not.toHaveFocus()
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
  })

  it('retirar o container do documento durante o pedido descarta o feedback sem replay', async () => {
    const held = heldResponse()
    routeFetch({ [CONFIRM]: () => held.response })
    const view = renderWithI18n(<FeedbackHarness />)
    confirmButton().focus()
    fireEvent.click(confirmButton())

    await act(async () => view.container.remove())
    await act(async () => held.reply(successfulResponse(SUCCESS_DECISIONS[0])))
    const result = within(view.container).getByTestId('proposal-rescheduled')
    const status = within(view.container).getByRole('status')
    expect(result.isConnected).toBe(false)
    expect(result).not.toHaveFocus()
    expect(status).toBeEmptyDOMElement()
    document.body.append(view.container)
    flushPendingEffects()

    expect(result.isConnected).toBe(true)
    expect(result).not.toHaveFocus()
    expect(status).toBeEmptyDOMElement()
  })

  it('apontar uma area vazia durante a espera nao devolve o foco ao desfecho', async () => {
    const held = heldResponse()
    routeFetch({ [CONFIRM]: () => held.response })
    renderWithI18n(<FeedbackHarness />)
    confirmButton().focus()
    fireEvent.click(confirmButton())

    fireEvent.pointerDown(document.body)
    await act(async () => held.reply(successfulResponse(SUCCESS_DECISIONS[0])))

    expect(await screen.findByTestId('proposal-rescheduled')).not.toHaveFocus()
    expect(within(card()).getByRole('status')).toHaveTextContent(
      `Prazo reagendado: ${INSTRUCTIONS}`,
    )
  })

  it('ponteiro anterior ao pedido e no proprio controle nao cancela a recuperacao de foco', async () => {
    const held = heldResponse()
    routeFetch({ [CONFIRM]: () => held.response })
    renderWithI18n(<FeedbackHarness />)
    fireEvent.pointerDown(document.body)
    const origin = confirmButton()
    origin.focus()
    fireEvent.click(origin)

    fireEvent.pointerDown(origin)
    await act(async () => held.reply(successfulResponse(SUCCESS_DECISIONS[0])))

    expect(await screen.findByTestId('proposal-rescheduled')).toHaveFocus()
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
  })

  it('Tab durante a espera preserva a navegacao mesmo que o foco termine no body', async () => {
    const held = heldResponse()
    routeFetch({ [CONFIRM]: () => held.response })
    renderWithI18n(<FeedbackHarness />)
    fireEvent.keyDown(document.body, { key: 'Tab' })
    const origin = confirmButton()
    origin.focus()
    fireEvent.click(origin)

    fireEvent.keyDown(origin, { key: 'Tab' })
    document.body.setAttribute('tabindex', '-1')
    document.body.focus()
    document.body.removeAttribute('tabindex')
    expect(document.body).toHaveFocus()
    await act(async () => held.reply(successfulResponse(SUCCESS_DECISIONS[0])))

    expect(await screen.findByTestId('proposal-rescheduled')).not.toHaveFocus()
    expect(document.body).toHaveFocus()
    expect(within(card()).getByRole('status')).toHaveTextContent(
      `Prazo reagendado: ${INSTRUCTIONS}`,
    )
  })

  it.each([
    { name: 'display none', style: { display: 'none' } },
    { name: 'visibility hidden', style: { visibility: 'hidden' } },
  ] as const)(
    '$name limpa um anuncio ja publicado e nao o repete ao reabrir',
    async ({ style }) => {
      const held = heldResponse()
      routeFetch({ [CONFIRM]: () => held.response })
      const view = renderWithI18n(
        <div>
          <FeedbackHarness />
        </div>,
      )
      const status = within(card()).getByRole('status')
      confirmButton().focus()
      fireEvent.click(confirmButton())
      const editor = screen.getByLabelText('Rascunho da conversa')
      editor.focus()
      await act(async () => held.reply(successfulResponse(SUCCESS_DECISIONS[0])))
      expect(status).toHaveTextContent(`Prazo reagendado: ${INSTRUCTIONS}`)

      await act(async () =>
        view.rerender(
          <div style={style}>
            <FeedbackHarness />
          </div>,
        ),
      )
      expect(status).toBeEmptyDOMElement()
      view.rerender(
        <div>
          <FeedbackHarness />
        </div>,
      )
      flushPendingEffects()

      expect(status).toBeEmptyDOMElement()
      expect(editor).toHaveFocus()
      expect(screen.getByTestId('proposal-rescheduled')).not.toHaveFocus()
    },
  )

  it.each(SUCCESS_DECISIONS)(
    '$state aplicado por GET/props nao se torna sucesso local',
    (decision) => {
      const view = renderWithI18n(<FeedbackHarness />, { strict: true })
      const editor = screen.getByLabelText('Rascunho da conversa')
      editor.focus()

      view.rerender(<FeedbackHarness fromHistory={{ ...proposta, state: decision.state }} />)
      flushPendingEffects()

      expect(screen.getByTestId(decision.outcomeId)).toHaveTextContent(decision.visible['pt-BR'])
      expect(editor).toHaveFocus()
      expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
    },
  )

  it('usa o idioma no consumo, e trocar locale depois nao traduz nem reemite o anuncio', async () => {
    const decision = SUCCESS_DECISIONS[0]
    const held = heldResponse()
    routeFetch({
      [CONFIRM]: () => held.response,
      'PATCH /api/me': (init) => {
        const saved: unknown = jsonBody(init ?? {})
        if (typeof saved !== 'object' || saved === null) throw new Error('Idioma sem objeto JSON')
        return Response.json({ display_name: 'Estudante', ...saved })
      },
    })
    renderWithI18n(<FeedbackHarness />, { strict: true })
    const status = within(card()).getByRole('status')
    confirmButton().focus()
    fireEvent.click(confirmButton())
    const editor = screen.getByLabelText('Rascunho da conversa')
    editor.focus()
    fireEvent.click(screen.getByRole('button', { name: 'Trocar idioma' }))
    await screen.findByText(/Confirming/)

    await act(async () => held.reply(successfulResponse(decision)))

    expect(await screen.findByTestId('proposal-rescheduled')).toHaveTextContent(
      'Deadline rescheduled',
    )
    expect(status).toHaveTextContent(`Deadline rescheduled: ${INSTRUCTIONS}`)
    expect(editor).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Trocar idioma' }))
    await screen.findByText('Prazo reagendado')
    flushPendingEffects()
    expect(editor).toHaveFocus()
    expect(status).toHaveTextContent(`Deadline rescheduled: ${INSTRUCTIONS}`)
  })

  it.each(SUCCESS_DECISIONS)(
    'segundo clique cruzado no mesmo tick nao troca a origem de $attempted',
    async (decision) => {
      const held = heldResponse()
      const fetchMock = routeFetch({ [decision.route]: () => held.response })
      renderWithI18n(<FeedbackHarness />)
      const first = decisionButton(decision)
      const ignored = decision.attempted === 'confirm' ? rejectButton() : confirmButton()
      first.focus()

      act(() => {
        fireEvent.click(first)
        fireEvent.click(ignored)
      })
      await act(async () => held.reply(successfulResponse(decision)))

      expect(await screen.findByTestId(decision.outcomeId)).toHaveFocus()
      expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
      expect(requestsTo(fetchMock, decision.route)).toHaveLength(1)
      expect(fetchMock.mock.calls).toHaveLength(1)
    },
  )

  it('uma falha nao anuncia sucesso nem impede a nova tentativa local', async () => {
    const held = heldResponse()
    routeFetch({
      [CONFIRM]: (init, call) => (call === 1 ? networkFailure(init, call) : held.response),
    })
    renderWithI18n(<FeedbackHarness />)
    confirmButton().focus()
    fireEvent.click(confirmButton())
    await screen.findByRole('alert')
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
    const retry = confirmButton()
    retry.focus()

    fireEvent.click(retry)
    await act(async () => held.reply(successfulResponse(SUCCESS_DECISIONS[0])))

    expect(await screen.findByTestId('proposal-rescheduled')).toHaveFocus()
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
  })

  it.each(['id', 'kind', 'state'] as const)(
    'resposta sem o %s esperado e encaminhada sem feedback de sucesso',
    async (difference) => {
      const held = heldResponse()
      routeFetch({ [CONFIRM]: () => held.response })
      renderWithI18n(<FeedbackHarness />)
      confirmButton().focus()
      fireEvent.click(confirmButton())
      const editor = screen.getByLabelText('Rascunho da conversa')
      editor.focus()
      const other: ActionRead =
        difference === 'kind'
          ? {
              id: proposta.id,
              kind: 'create_mission',
              state: 'executada',
              payload: {
                instructions: INSTRUCTIONS,
                completion_criterion: 'Resumo',
                difficulty: 1,
                estimated_minutes: 10,
                deadline: PROPOSED,
              },
              mission_id: 12,
              error_code: null,
            }
          : {
              ...executada,
              id: difference === 'id' ? 99 : proposta.id,
              state: difference === 'state' ? 'proposta' : 'executada',
            }

      await act(async () => held.reply(Response.json({ action: other, mission: { id: 12 } })))
      flushPendingEffects()

      expect(editor).toHaveFocus()
      expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
      if (difference === 'id') expect(card()).toHaveAttribute('data-action-id', '99')
    },
  )

  it('um cartao oculto consome sem anunciar e nao repete ao reaparecer', async () => {
    const held = heldResponse()
    routeFetch({ [CONFIRM]: () => held.response })
    const view = renderWithI18n(<FeedbackHarness />)
    const status = within(card()).getByRole('status')
    confirmButton().focus()
    fireEvent.click(confirmButton())
    const editor = screen.getByLabelText('Rascunho da conversa')
    editor.focus()
    view.rerender(<FeedbackHarness hidden />)

    await act(async () => held.reply(successfulResponse(SUCCESS_DECISIONS[0])))
    flushPendingEffects()
    expect(status).toBeEmptyDOMElement()
    view.rerender(<FeedbackHarness />)
    flushPendingEffects()

    expect(screen.getByTestId('proposal-rescheduled')).toHaveTextContent('Prazo reagendado')
    expect(editor).toHaveFocus()
    expect(within(card()).getByRole('status')).toBe(status)
    expect(status).toBeEmptyDOMElement()
  })

  it('desmontar antes da resposta nao deixa um anuncio para a nova instancia', async () => {
    const held = heldResponse()
    routeFetch({ [CONFIRM]: () => held.response })
    const view = renderWithI18n(<FeedbackHarness />)
    confirmButton().focus()
    fireEvent.click(confirmButton())
    const editor = screen.getByLabelText('Rascunho da conversa')
    editor.focus()
    view.rerender(<FeedbackHarness mounted={false} />)

    await act(async () => held.reply(successfulResponse(SUCCESS_DECISIONS[0])))
    view.rerender(<FeedbackHarness />)
    flushPendingEffects()

    expect(screen.getByTestId('proposal-rescheduled')).toHaveTextContent('Prazo reagendado')
    expect(editor).toHaveFocus()
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
  })

  it('a resposta de um cartao nao toma o foco nem anuncia no vizinho', async () => {
    const held = heldResponse()
    routeFetch({ [CONFIRM]: () => held.response })
    renderWithI18n(
      <>
        <FeedbackHarness />
        <FeedbackHarness
          initial={{
            ...proposta,
            id: 32,
            payload: { ...proposta.payload, instructions: 'Outro reagendamento' },
          }}
        />
      </>,
    )
    const [first, second] = screen.getAllByTestId('tutor-reschedule-proposal')
    if (first === undefined || second === undefined) throw new Error('Faltam os dois cartoes')
    const firstConfirm = within(first).getByTestId('proposal-confirm')
    const secondConfirm = within(second).getByTestId('proposal-confirm')
    firstConfirm.focus()
    fireEvent.click(firstConfirm)
    secondConfirm.focus()

    await act(async () => held.reply(successfulResponse(SUCCESS_DECISIONS[0])))

    expect(await within(first).findByTestId('proposal-rescheduled')).toHaveTextContent(
      'Prazo reagendado',
    )
    expect(secondConfirm).toHaveFocus()
    expect(within(first).getByRole('status')).toHaveTextContent(`Prazo reagendado: ${INSTRUCTIONS}`)
    expect(within(second).getByRole('status')).toBeEmptyDOMElement()
    expect(second).toHaveAttribute('data-state', 'proposta')
  })

  it('excecao ao obter a chave nao deixa uma tentativa presa para o proximo clique', async () => {
    const failure = new Error('UUID indisponivel')
    const errors: unknown[] = []
    const catchExpectedError = (event: ErrorEvent) => {
      if (event.error === failure) {
        errors.push(event.error)
        event.preventDefault()
      }
    }
    const keys: ActionKeys = {
      decisions: new ActionDecisions(),
      operationIdFor: () => {
        throw failure
      },
      release: () => undefined,
    }
    const decision = SUCCESS_DECISIONS[1]
    const fetchMock = routeFetch({ [REJECT]: () => successfulResponse(decision) })
    renderWithI18n(<FeedbackHarness actionKeys={keys} />)
    window.addEventListener('error', catchExpectedError)
    try {
      confirmButton().focus()
      fireEvent.click(confirmButton())
    } finally {
      window.removeEventListener('error', catchExpectedError)
    }
    expect(errors).toEqual([failure])
    expect(confirmButton()).toBeEnabled()
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()

    rejectButton().focus()
    fireEvent.click(rejectButton())

    expect(await screen.findByTestId('proposal-rejected')).toHaveFocus()
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
    expect(requestsTo(fetchMock, REJECT).map(jsonBody)).toEqual([{}])
  })
})
