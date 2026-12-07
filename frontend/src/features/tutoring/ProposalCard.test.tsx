import { act, fireEvent, screen, within } from '@testing-library/react'
import { translate } from '../../shared/i18n/catalog'
import { en } from '../../shared/i18n/messages/en'
import { formatDeadline } from '../../shared/lib/deadline'
import { renderWithI18n } from '../../test/i18n'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActivityProvider } from '../../shared/activity/useActivity'
import { routeFetch, type Route } from '../../test/fetchRoutes'
import { ProposalCard } from './ProposalCard'
import type { ActionRead } from './types'
import { useActionKeys } from './useActionKeys'
import { useLocale } from '../../shared/i18n/useLocale'
import { jsonBody, requestsTo } from '../../test/fetchRoutes'

const CONFIRM = 'POST /api/tutoring/actions/5/confirm'
const REJECT = 'POST /api/tutoring/actions/5/reject'
const INSTRUCTIONS = 'Estudar grafos por 40 minutos'
const BOARD = '#missions-heading'

const proposta: ActionRead = {
  id: 5,
  kind: 'create_mission',
  state: 'proposta',
  payload: {
    instructions: INSTRUCTIONS,
    completion_criterion: 'Resumo de uma pagina',
    difficulty: 2,
    estimated_minutes: 40,
    // Em Sao Paulo, 15/02 as 21:00; no fuso do processo (Tokyo), 16/02 as 09:00.
    deadline: '2027-02-15T21:00:00-03:00',
  },
  mission_id: null,
  error_code: null,
}

const executada: ActionRead = { ...proposta, state: 'executada', mission_id: 40 }

const networkFailure: Route = () => Promise.reject(new TypeError('Failed to fetch'))
const PENDING: Route = () => new Promise<Response>(() => undefined)

/**
 * O cartao como o painel o usa: a acao mora ACIMA dele e muda pelo
 * `onChanged`, e as chaves vem do registro do painel.
 */
function Harness({
  initial,
  onMissionCreated = vi.fn(),
  onRefresh = vi.fn(),
  onGoToBoard,
}: {
  initial: ActionRead
  onMissionCreated?: () => void
  onRefresh?: () => void
  onGoToBoard?: () => void
}) {
  const [action, setAction] = useState(initial)
  const keys = useActionKeys()
  return (
    <ProposalCard
      action={action}
      keys={keys}
      onChanged={setAction}
      onMissionCreated={onMissionCreated}
      onRefresh={onRefresh}
      boardHref={BOARD}
      onGoToBoard={onGoToBoard}
    />
  )
}

function card(): HTMLElement {
  return screen.getByTestId('tutor-proposal')
}

function confirmButton(): HTMLElement {
  return screen.getByTestId('proposal-confirm')
}

function rejectButton(): HTMLElement {
  return screen.getByTestId('proposal-reject')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ProposalCard', () => {
  it('C1 mostra instrucoes, criterio, dificuldade, minutos e prazo em Sao Paulo', () => {
    renderWithI18n(<Harness initial={proposta} />)

    expect(card()).toHaveAttribute('data-action-id', '5')
    expect(card()).toHaveAttribute('data-state', 'proposta')
    expect(within(card()).getByRole('heading', { name: 'Proposta de missão' })).toBeInTheDocument()
    expect(card()).toHaveTextContent(INSTRUCTIONS)
    expect(card()).toHaveTextContent('Critério de conclusão: Resumo de uma pagina')
    expect(screen.getByTestId('proposal-difficulty')).toHaveTextContent('2 de 5')
    expect(screen.getByTestId('proposal-estimated-minutes')).toHaveTextContent('40 min')
    const prazo = screen.getByTestId('proposal-deadline')
    expect(prazo.tagName).toBe('TIME')
    expect(prazo).toHaveAttribute('dateTime', '2027-02-15T21:00:00-03:00')
    expect(prazo).toHaveTextContent(/15\/02\/2027.*21:00/)
  })

  it('C2 Confirmar e Recusar dizem qual proposta afetam', () => {
    renderWithI18n(<Harness initial={proposta} />)

    expect(screen.getByRole('button', { name: `Confirmar a proposta: ${INSTRUCTIONS}` })).toBe(
      confirmButton(),
    )
    expect(screen.getByRole('button', { name: `Recusar a proposta: ${INSTRUCTIONS}` })).toBe(
      rejectButton(),
    )
    // Nenhum aviso antes de qualquer decisao.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('C3 confirmando: os dois botoes desabilitados', () => {
    routeFetch({ [CONFIRM]: PENDING })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(confirmButton())

    expect(confirmButton()).toHaveTextContent('Confirmando…')
    expect(confirmButton()).toBeDisabled()
    expect(rejectButton()).toBeDisabled()
    expect(rejectButton()).toHaveTextContent('Recusar')
  })

  it('C3 recusando: os dois botoes desabilitados', () => {
    routeFetch({ [REJECT]: PENDING })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(rejectButton())

    expect(rejectButton()).toHaveTextContent('Recusando…')
    expect(rejectButton()).toBeDisabled()
    expect(confirmButton()).toBeDisabled()
    expect(confirmButton()).toHaveTextContent('Confirmar')
  })

  it('C4 executada: Missao criada e o link para o quadro', async () => {
    routeFetch({
      [CONFIRM]: () =>
        Response.json({ action: executada, mission: { id: 40, instructions: INSTRUCTIONS } }),
    })
    const onMissionCreated = vi.fn()
    const onGoToBoard = vi.fn()
    renderWithI18n(
      <Harness initial={proposta} onMissionCreated={onMissionCreated} onGoToBoard={onGoToBoard} />,
    )

    fireEvent.click(confirmButton())

    expect(await screen.findByTestId('proposal-created')).toHaveTextContent('Missão criada')
    expect(card()).toHaveAttribute('data-state', 'executada')
    expect(onMissionCreated).toHaveBeenCalledTimes(1)
    expect(within(card()).queryByRole('button')).not.toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Ver no Quartel-General' })
    expect(link).toBe(screen.getByTestId('proposal-board-link'))
    expect(link).toHaveAttribute('href', BOARD)
    fireEvent.click(link)
    expect(onGoToBoard).toHaveBeenCalledTimes(1)
  })

  it('C4 executada sem onGoToBoard: o link segue so pelo href', () => {
    renderWithI18n(<Harness initial={executada} />)

    const link = screen.getByRole('link', { name: 'Ver no Quartel-General' })
    expect(link).toHaveAttribute('href', BOARD)
    fireEvent.click(link)
    expect(screen.getByTestId('proposal-created')).toHaveTextContent('Missão criada')
  })

  it('C5 recusada: marcada, sem botoes', () => {
    renderWithI18n(<Harness initial={{ ...proposta, state: 'recusada' }} />)

    expect(screen.getByTestId('proposal-rejected')).toHaveTextContent('Proposta recusada')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('C6 falhou por prazo: a explicacao e a sugestao', () => {
    renderWithI18n(
      <Harness initial={{ ...proposta, state: 'falhou', error_code: 'prazo_expirado' }} />,
    )

    expect(screen.getByTestId('proposal-expired')).toHaveTextContent(
      'O prazo desta proposta já passou. Peça à Kairya uma nova proposta.',
    )
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('C7 falhou por outro motivo: o texto generico', () => {
    renderWithI18n(<Harness initial={{ ...proposta, state: 'falhou', error_code: 'outro' }} />)

    expect(screen.getByTestId('proposal-expired')).toHaveTextContent(
      'Esta proposta não pôde ser executada. Peça à Kairya uma nova proposta.',
    )
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    // O `code` cru nunca vai para a tela.
    expect(card()).not.toHaveTextContent('outro')
  })

  it('C8 falha de rede: alerta e o Confirmar vira Tentar de novo', async () => {
    routeFetch({ [CONFIRM]: networkFailure })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(confirmButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível confirmar a missão: sem conexão. Tentar de novo é seguro: nada será duplicado.',
    )
    expect(screen.getByRole('alert')).toBe(screen.getByTestId('proposal-failure'))
    expect(screen.getByRole('button', { name: `Tentar de novo a proposta: ${INSTRUCTIONS}` })).toBe(
      confirmButton(),
    )
    expect(confirmButton()).toBeEnabled()
    expect(rejectButton()).toHaveAccessibleName(`Recusar a proposta: ${INSTRUCTIONS}`)
    expect(rejectButton()).toBeEnabled()
  })

  it('C9 refresh: Atualizar a conversa no lugar dos botoes', async () => {
    routeFetch({
      [CONFIRM]: () => Response.json({ detail: 'x', code: 'transicao_ilegal' }, { status: 409 }),
    })
    const onRefresh = vi.fn()
    renderWithI18n(<Harness initial={proposta} onRefresh={onRefresh} />)

    fireEvent.click(confirmButton())

    const refresh = await screen.findByTestId('proposal-refresh')
    expect(refresh).toHaveTextContent('Atualizar a conversa')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Esta proposta já foi decidida. Atualize a conversa para ver o estado atual.',
    )
    expect(screen.queryByTestId('proposal-confirm')).not.toBeInTheDocument()
    expect(screen.queryByTestId('proposal-reject')).not.toBeInTheDocument()
    fireEvent.click(refresh)
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('C10 falha ao recusar: o Recusar vira Tentar de novo, e o Confirmar volta ao normal', async () => {
    routeFetch({ [REJECT]: networkFailure })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(rejectButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível recusar a proposta: sem conexão. Tentar de novo é seguro.',
    )
    expect(rejectButton()).toHaveAccessibleName(`Tentar de novo a proposta: ${INSTRUCTIONS}`)
    expect(rejectButton()).toBeEnabled()
    expect(confirmButton()).toHaveAccessibleName(`Confirmar a proposta: ${INSTRUCTIONS}`)
    expect(confirmButton()).toBeEnabled()
  })

  it('a falha gravada AGORA e anunciada: o texto novo nasce dentro de um alerta', async () => {
    routeFetch({
      [CONFIRM]: () => Response.json({ detail: 'x', code: 'prazo_expirado' }, { status: 422 }),
    })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(confirmButton())

    const alert = await screen.findByRole('alert')
    expect(alert).toBe(screen.getByTestId('proposal-expired'))
    expect(alert).toHaveTextContent(
      'O prazo desta proposta já passou. Peça à Kairya uma nova proposta.',
    )
  })

  it('uma falha que ja veio gravada do historico NAO e anunciada de novo', () => {
    renderWithI18n(
      <Harness initial={{ ...proposta, state: 'falhou', error_code: 'prazo_expirado' }} />,
    )

    expect(screen.getByTestId('proposal-expired')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('o prazo expirado na confirmacao leva o cartao ao estado falhou, sem outra ida a rede', async () => {
    const fetchMock = routeFetch({
      [CONFIRM]: () => Response.json({ detail: 'x', code: 'prazo_expirado' }, { status: 422 }),
    })
    renderWithI18n(<Harness initial={proposta} />)

    fireEvent.click(confirmButton())

    expect(await screen.findByTestId('proposal-expired')).toHaveTextContent(
      'O prazo desta proposta já passou. Peça à Kairya uma nova proposta.',
    )
    expect(card()).toHaveAttribute('data-state', 'falhou')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

/**
 * Os mesmos textos em ingles, lidos do catalogo `en`: os casos PT acima fixam
 * o literal; estes provam que o cartao troca de catalogo.
 */
describe('ProposalCard em ingles', () => {
  const target = translate('en', 'tutoring.proposal.target', { instructions: INSTRUCTIONS })

  it('E1 rotulos, valores e os nomes dos botoes', () => {
    renderWithI18n(<Harness initial={proposta} />, { locale: 'en' })

    expect(
      within(card()).getByRole('heading', { name: en['tutoring.proposal.title'] }),
    ).toBeInTheDocument()
    expect(card()).toHaveTextContent(`${en['tutoring.proposal.criterion']} Resumo de uma pagina`)
    expect(card()).toHaveTextContent(en['tutoring.proposal.difficulty'])
    expect(card()).toHaveTextContent(en['tutoring.proposal.estimate'])
    expect(card()).toHaveTextContent(en['tutoring.proposal.deadline'])
    expect(screen.getByTestId('proposal-deadline')).toHaveTextContent(
      formatDeadline(proposta.payload.deadline, 'en'),
    )
    expect(screen.getByTestId('proposal-difficulty')).toHaveTextContent(
      translate('en', 'tutoring.proposal.difficultyValue', { value: 2, max: 5 }),
    )
    expect(screen.getByTestId('proposal-estimated-minutes')).toHaveTextContent(
      translate('en', 'tutoring.proposal.minutes', { minutes: 40 }),
    )
    expect(confirmButton()).toHaveAccessibleName(`${en['tutoring.decision.confirm']} ${target}`)
    expect(rejectButton()).toHaveAccessibleName(`${en['tutoring.decision.reject']} ${target}`)
  })

  it('E2 confirmando', () => {
    routeFetch({ [CONFIRM]: PENDING })
    renderWithI18n(<Harness initial={proposta} />, { locale: 'en' })

    fireEvent.click(confirmButton())
    expect(confirmButton()).toHaveTextContent(en['tutoring.decision.confirming'])
  })

  it('E2 recusando', () => {
    routeFetch({ [REJECT]: PENDING })
    renderWithI18n(<Harness initial={proposta} />, { locale: 'en' })

    fireEvent.click(rejectButton())
    expect(rejectButton()).toHaveTextContent(en['tutoring.decision.rejecting'])
  })

  it('E3 executada: Missao criada e o link do quadro', () => {
    renderWithI18n(<Harness initial={executada} />, { locale: 'en' })

    expect(screen.getByTestId('proposal-created')).toHaveTextContent(
      en['tutoring.proposal.created'],
    )
    expect(
      screen.getByRole('link', { name: en['tutoring.proposal.boardLink'] }),
    ).toBeInTheDocument()
  })

  it('E4 recusada', () => {
    renderWithI18n(<Harness initial={{ ...proposta, state: 'recusada' }} />, { locale: 'en' })

    expect(screen.getByTestId('proposal-rejected')).toHaveTextContent(
      en['tutoring.proposal.rejected'],
    )
  })

  it('E5 falha que se repete: o botao tentado vira Tentar de novo', async () => {
    routeFetch({ [CONFIRM]: networkFailure })
    renderWithI18n(<Harness initial={proposta} />, { locale: 'en' })

    fireEvent.click(confirmButton())

    await screen.findByRole('alert')
    expect(confirmButton()).toHaveAccessibleName(`${en['tutoring.retry']} ${target}`)
  })

  it('E6 falha que nao se repete: Atualizar a conversa', async () => {
    routeFetch({
      [CONFIRM]: () => Response.json({ detail: 'x', code: 'transicao_ilegal' }, { status: 409 }),
    })
    renderWithI18n(<Harness initial={proposta} />, { locale: 'en' })

    fireEvent.click(confirmButton())

    expect(await screen.findByTestId('proposal-refresh')).toHaveTextContent(
      en['tutoring.decision.refresh'],
    )
  })

  it('E7 um kind desconhecido', () => {
    const future = { ...proposta, kind: 'future_tool' } as unknown as ActionRead
    renderWithI18n(<Harness initial={future} />, { locale: 'en' })

    expect(screen.getByTestId('tutor-proposal-unknown')).toHaveTextContent(
      en['tutoring.proposal.unknown'],
    )
  })

  it('E8 despacha propose_plan para o PlanProposalCard', () => {
    const planProposal: ActionRead = {
      id: 99,
      kind: 'propose_plan',
      state: 'proposta',
      payload: {
        week_start: '2026-09-21',
        days: Array.from({ length: 7 }, (_, i) => ({
          instructions: `Dia ${String(i + 1)}`,
          completion_criterion: 'Feito',
          difficulty: 2,
          estimated_minutes: 30,
        })),
        bonus: {
          instructions: 'Simulado',
          completion_criterion: 'Corrigido',
          estimated_minutes: 45,
        },
        mode: 'create',
        preserved_days: [],
        special_preserved: false,
      },
      mission_id: null,
      plan_id: null,
      error_code: null,
    }
    renderWithI18n(<Harness initial={planProposal} />)

    expect(screen.getByTestId('tutor-plan-proposal')).toHaveAttribute('data-action-id', '99')
  })

  it('E9 despacha split_mission, submit_activity e request_reward_evaluation', () => {
    const split: ActionRead = {
      id: 101,
      kind: 'split_mission',
      state: 'proposta',
      payload: {
        mission_id: 10,
        mission_instructions: 'Ler capítulo 2',
        parts: [
          {
            instructions: 'Parte 1',
            estimated_minutes: 15,
            difficulty: 2,
            deadline: '2027-02-15T21:00:00-03:00',
          },
          {
            instructions: 'Parte 2',
            estimated_minutes: 20,
            difficulty: 2,
            deadline: '2027-02-16T21:00:00-03:00',
          },
        ],
      },
      mission_id: null,
      error_code: null,
    }
    const submit: ActionRead = {
      id: 102,
      kind: 'submit_activity',
      state: 'proposta',
      payload: {
        mission_id: 11,
        mission_instructions: 'Fazer resumo',
        evidence_text: 'Resumo completo em 3 tópicos.',
      },
      mission_id: null,
      error_code: null,
    }
    const evaluate: ActionRead = {
      id: 103,
      kind: 'request_reward_evaluation',
      state: 'proposta',
      payload: {
        mission_id: 12,
        mission_instructions: 'Resolver lista',
      },
      mission_id: null,
      error_code: null,
    }

    const first = renderWithI18n(<Harness initial={split} />)
    expect(screen.getByTestId('tutor-split-proposal')).toHaveAttribute('data-action-id', '101')
    first.unmount()

    const second = renderWithI18n(<Harness initial={submit} />)
    expect(screen.getByTestId('tutor-submit-proposal')).toHaveAttribute('data-action-id', '102')
    second.unmount()

    renderWithI18n(<Harness initial={evaluate} />)
    expect(screen.getByTestId('tutor-evaluation-proposal')).toHaveAttribute('data-action-id', '103')
  })
})

function FeedbackHarness({ shown = true }: { shown?: boolean }) {
  const { locale, setLocale } = useLocale()
  return (
    <>
      <textarea aria-label="Rascunho da Kairya" />
      <button onClick={() => void setLocale(locale === 'pt-BR' ? 'en' : 'pt-BR')}>
        Trocar idioma
      </button>
      <div hidden={!shown}>
        <Harness initial={proposta} />
      </div>
    </>
  )
}

const feedbackLocales = [
  {
    locale: 'pt-BR',
    created: 'Missão criada',
    rejected: 'Proposta recusada',
    createdAnnouncement: `Missão criada: ${INSTRUCTIONS}`,
    rejectedAnnouncement: `Proposta recusada: ${INSTRUCTIONS}`,
  },
  {
    locale: 'en',
    created: 'Mission created',
    rejected: 'Proposal declined',
    createdAnnouncement: `Mission created: ${INSTRUCTIONS}`,
    rejectedAnnouncement: `Proposal declined: ${INSTRUCTIONS}`,
  },
] as const

describe.each(feedbackLocales)('desfecho local em $locale', (texts) => {
  it.each(['confirm', 'reject'] as const)(
    '%s devolve foco ao resultado pronto, com descrição e sem anúncio duplicado',
    async (decision) => {
      const confirmed = decision === 'confirm'
      const updated = confirmed ? executada : { ...proposta, state: 'recusada' }
      routeFetch({
        [confirmed ? CONFIRM : REJECT]: () => Response.json({ action: updated }),
      })
      renderWithI18n(<Harness initial={proposta} />, { locale: texts.locale, strict: true })
      const button = confirmed ? confirmButton() : rejectButton()
      button.focus()
      fireEvent.click(button)

      const result = await screen.findByTestId(confirmed ? 'proposal-created' : 'proposal-rejected')
      expect(result).toHaveFocus()
      expect(result).toHaveTextContent(confirmed ? texts.created : texts.rejected)
      expect(result).toHaveAttribute('tabindex', '-1')
      expect(result).toHaveAccessibleDescription(INSTRUCTIONS)
      expect(result).not.toHaveAttribute('role')
      expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
    },
  )

  it.each(['confirm', 'reject'] as const)(
    '%s preserva foco e rascunho movidos, anunciando uma vez no idioma do consumo',
    async (decision) => {
      const confirmed = decision === 'confirm'
      let finish!: (response: Response) => void
      const held = new Promise<Response>((resolve) => {
        finish = resolve
      })
      routeFetch({
        [confirmed ? CONFIRM : REJECT]: () => held,
        'PATCH /api/me': () => Response.json({ locale: texts.locale === 'pt-BR' ? 'en' : 'pt-BR' }),
      })
      const view = renderWithI18n(<FeedbackHarness />, { locale: texts.locale, strict: true })
      const button = confirmed ? confirmButton() : rejectButton()
      button.focus()
      fireEvent.click(button)
      const field = screen.getByRole('textbox')
      field.focus()
      fireEvent.change(field, { target: { value: 'Minha pergunta continua aqui' } })

      await act(async () => {
        finish(
          Response.json({ action: confirmed ? executada : { ...proposta, state: 'recusada' } }),
        )
      })
      const result = await screen.findByTestId(confirmed ? 'proposal-created' : 'proposal-rejected')
      const status = within(card()).getByRole('status')
      const announcement = confirmed ? texts.createdAnnouncement : texts.rejectedAnnouncement
      expect(field).toHaveFocus()
      expect(field).toHaveValue('Minha pergunta continua aqui')
      expect(result).not.toHaveFocus()
      expect(status).toHaveTextContent(announcement)
      expect(screen.getAllByRole('status')).toHaveLength(1)

      view.rerender(<FeedbackHarness />)
      fireEvent.click(screen.getByRole('button', { name: 'Trocar idioma' }))
      await screen.findByText(
        confirmed
          ? texts.locale === 'pt-BR'
            ? 'Mission created'
            : 'Missão criada'
          : texts.locale === 'pt-BR'
            ? 'Proposal declined'
            : 'Proposta recusada',
        { exact: true },
      )
      expect(status).toHaveTextContent(announcement)
      expect(field).toHaveFocus()
    },
  )

  it.each(['executada', 'recusada'] as const)(
    'histórico %s e remontagem não focam nem anunciam desfecho',
    (state) => {
      const initial: ActionRead = { ...proposta, state }
      const view = renderWithI18n(<Harness initial={initial} />, { locale: texts.locale })
      const result = screen.getByTestId(
        state === 'executada' ? 'proposal-created' : 'proposal-rejected',
      )
      expect(result).not.toHaveFocus()
      expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
      view.unmount()
      renderWithI18n(<Harness initial={initial} />, { locale: texts.locale, strict: true })
      expect(screen.getByTestId(result.dataset.testid!)).not.toHaveFocus()
      expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
    },
  )
})

describe('origem e descarte do desfecho de criação', () => {
  function holdConfirmation() {
    let finish!: (response: Response) => void
    const response = new Promise<Response>((resolve) => {
      finish = resolve
    })
    const fetchMock = routeFetch({ [CONFIRM]: () => response })
    return { fetchMock, finish: () => finish(Response.json({ action: executada })) }
  }

  it('o blur do botão desabilitado não perde a origem da decisão', async () => {
    const held = holdConfirmation()
    renderWithI18n(<FeedbackHarness />)
    const button = confirmButton()
    button.focus()
    fireEvent.click(button)
    // Neste jsdom, blur() no botão já disabled não move activeElement.
    // Simula a perda de foco do navegador, sem passar por outro controle.
    document.body.tabIndex = -1
    document.body.focus()
    document.body.removeAttribute('tabindex')
    expect(document.body).toHaveFocus()

    await act(async () => held.finish())
    expect(await screen.findByTestId('proposal-created')).toHaveFocus()
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
  })

  it('navegar e depois deixar o foco no body não autoriza roubar foco de volta', async () => {
    const held = holdConfirmation()
    renderWithI18n(<FeedbackHarness />)
    confirmButton().focus()
    fireEvent.click(confirmButton())
    const field = screen.getByRole('textbox')
    field.focus()
    field.blur()

    await act(async () => held.finish())
    expect(await screen.findByTestId('proposal-created')).not.toHaveFocus()
    expect(document.body).toHaveFocus()
    expect(within(card()).getByRole('status')).toHaveTextContent(`Missão criada: ${INSTRUCTIONS}`)
  })

  it.each([false, true])(
    'ocultar durante a espera descarta o evento, inclusive ao reabrir antes da resposta: %s',
    async (reopenBeforeResponse) => {
      const held = holdConfirmation()
      const view = renderWithI18n(<FeedbackHarness />)
      confirmButton().focus()
      fireEvent.click(confirmButton())
      await act(async () => view.rerender(<FeedbackHarness shown={false} />))
      if (reopenBeforeResponse) {
        view.rerender(<FeedbackHarness />)
      }
      await act(async () => held.finish())
      view.rerender(<FeedbackHarness />)

      expect(screen.getByTestId('proposal-created')).not.toHaveFocus()
      expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
    },
  )

  it('desmontar enquanto aguarda não transfere o evento para a remontagem histórica', async () => {
    const held = holdConfirmation()
    const view = renderWithI18n(<FeedbackHarness />)
    confirmButton().focus()
    fireEvent.click(confirmButton())
    view.unmount()
    renderWithI18n(<Harness initial={executada} />)
    await act(async () => held.finish())

    expect(screen.getByTestId('proposal-created')).not.toHaveFocus()
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
  })

  it.each(['confirm', 'reject'] as const)(
    'o segundo clique cruzado não troca a tentativa %s já aceita nem sua origem',
    async (first) => {
      const confirmed = first === 'confirm'
      let finish!: (response: Response) => void
      const held = new Promise<Response>((resolve) => {
        finish = resolve
      })
      const fetchMock = routeFetch({ [confirmed ? CONFIRM : REJECT]: () => held })
      renderWithI18n(<Harness initial={proposta} />)
      const start = confirmed ? confirmButton() : rejectButton()
      const ignored = confirmed ? rejectButton() : confirmButton()
      act(() => {
        start.focus()
        start.click()
        ignored.focus()
        ignored.click()
      })
      await act(async () => {
        finish(
          Response.json({ action: confirmed ? executada : { ...proposta, state: 'recusada' } }),
        )
      })

      const result = await screen.findByTestId(confirmed ? 'proposal-created' : 'proposal-rejected')
      expect(result).not.toHaveFocus()
      expect(within(card()).getByRole('status')).toHaveTextContent(
        `${confirmed ? 'Missão criada' : 'Proposta recusada'}: ${INSTRUCTIONS}`,
      )
      expect(requestsTo(fetchMock, confirmed ? CONFIRM : REJECT)).toHaveLength(1)
      expect(requestsTo(fetchMock, confirmed ? REJECT : CONFIRM)).toHaveLength(0)
    },
  )

  it('falha não anuncia sucesso, e retry preserva a chave e a origem nova', async () => {
    const fetchMock = routeFetch({
      [CONFIRM]: (_init, call) =>
        call === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Response.json({ action: executada }),
    })
    renderWithI18n(<Harness initial={proposta} />)
    confirmButton().focus()
    fireEvent.click(confirmButton())
    await screen.findByRole('alert')
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
    confirmButton().focus()
    fireEvent.click(confirmButton())

    expect(await screen.findByTestId('proposal-created')).toHaveFocus()
    const bodies = requestsTo(fetchMock, CONFIRM).map(jsonBody)
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).toEqual(bodies[0])
    expect(within(card()).getByRole('status')).toBeEmptyDOMElement()
  })

  it('bloqueia decisao quando ActivityPort recusa tryStart sem estar congelado', () => {
    const busySnapshot = Object.freeze({ revision: 1, busy: true, frozen: false })
    const fetchMock = routeFetch({ [CONFIRM]: () => Response.json({ action: executada }) })
    renderWithI18n(
      <ActivityProvider
        value={{
          getSnapshot: () => busySnapshot,
          subscribe: () => () => undefined,
          tryStart: () => null,
          tryFreeze: () => null,
        }}
      >
        <Harness initial={proposta} />
      </ActivityProvider>,
    )
    fireEvent.click(confirmButton())
    expect(requestsTo(fetchMock, CONFIRM)).toHaveLength(0)
  })
})
