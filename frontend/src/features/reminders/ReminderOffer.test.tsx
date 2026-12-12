import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { ReminderOffer } from './ReminderOffer'

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const GET = 'GET /api/me/reminders'
const PATCH = 'PATCH /api/me/reminders'
const QUESTION = 'Quer que eu avise com o app fechado?'
const reminders = (show_offer: boolean) => ({
  available: true,
  public_key: 'BA',
  reminder_hour: 19,
  blocked_by: null,
  show_offer,
  devices: [],
})
const offline: Route = () => Promise.reject(new TypeError('offline'))

function routes(changes: Record<string, Route> = {}) {
  return routeFetch({
    [GET]: () => Response.json(reminders(true)),
    [PATCH]: () => Response.json(reminders(false)),
    ...changes,
  })
}

beforeEach(() => setSessionContext({ scope, csrfToken: 'csrf' }))
afterEach(() => {
  vi.unstubAllGlobals()
  setSessionContext({ scope: null, csrfToken: null })
})

describe('ReminderOffer', () => {
  it('aparece com show_offer, com os dois botões ligados à pergunta', async () => {
    routes()
    const { container } = renderWithI18n(<ReminderOffer scope={scope} onConfigure={vi.fn()} />)
    expect(await screen.findByRole('group', { name: QUESTION })).toBeVisible()
    for (const name of ['Configurar', 'Agora não'])
      expect(screen.getByRole('button', { name })).toHaveClass('min-h-11')
    expect((await axe.run(container)).violations).toEqual([])
  })

  it('em inglês', async () => {
    routes()
    renderWithI18n(<ReminderOffer scope={scope} onConfigure={vi.fn()} />, { locale: 'en' })
    expect(
      await screen.findByRole('group', { name: 'Want me to remind you when the app is closed?' }),
    ).toBeVisible()
  })

  it.each([
    ['sem show_offer', () => Response.json(reminders(false))],
    ['com a leitura falhando', offline],
  ])('%s, não mostra nada', async (_name, answer) => {
    const fetcher = routes({ [GET]: answer })
    const { container } = renderWithI18n(<ReminderOffer scope={scope} onConfigure={vi.fn()} />)
    await waitFor(() => expect(requestsTo(fetcher, GET)).toHaveLength(1))
    await act(async () => undefined)
    expect(container).toBeEmptyDOMElement()
  })

  it.each([
    ['respondendo', () => Response.json(reminders(false))],
    ['falhando', offline],
  ])('"Agora não" esconde na hora e grava, com a API %s', async (_name, answer) => {
    const fetcher = routes({ [PATCH]: answer })
    const onConfigure = vi.fn()
    renderWithI18n(<ReminderOffer scope={scope} onConfigure={onConfigure} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Agora não' }))
    expect(screen.queryByRole('group')).toBeNull()
    // O botão sumiu: o foco fica no lugar dele, e não no começo da página.
    expect(document.activeElement).toHaveTextContent(/ative em Conta, Preferências/)
    await waitFor(() =>
      expect(requestsTo(fetcher, PATCH).map(jsonBody)).toEqual([{ offer_dismissed: true }]),
    )
    await act(async () => undefined)
    expect(screen.queryByRole('group')).toBeNull()
    expect(onConfigure).not.toHaveBeenCalled()
  })

  it('"Configurar" também grava, e abre as preferências sem esperar a API', async () => {
    const fetcher = routes({ [PATCH]: () => new Promise<Response>(() => undefined) })
    const onConfigure = vi.fn()
    const { container } = renderWithI18n(<ReminderOffer scope={scope} onConfigure={onConfigure} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Configurar' }))
    expect(onConfigure).toHaveBeenCalledOnce()
    expect(container).toBeEmptyDOMElement()
    await waitFor(() =>
      expect(requestsTo(fetcher, PATCH).map(jsonBody)).toEqual([{ offer_dismissed: true }]),
    )
  })

  it('some quando o aluno ativou por outro caminho e voltou à tela', async () => {
    let show = true
    routes({ [GET]: () => Response.json(reminders(show)) })
    const props = { scope, onConfigure: vi.fn() }
    const view = renderWithI18n(<ReminderOffer {...props} refreshSignal={0} />)
    expect(await screen.findByRole('group')).toBeVisible()
    show = false
    view.rerender(<ReminderOffer {...props} refreshSignal={1} />)
    await waitFor(() => expect(screen.queryByRole('group')).toBeNull())
  })

  it('uma releitura atrasada não traz de volta a oferta dispensada', async () => {
    let answer!: () => void
    const fetcher = routes({
      [GET]: (_init, call) =>
        call === 1
          ? Response.json(reminders(true))
          : new Promise<Response>(
              (resolve) => (answer = () => resolve(Response.json(reminders(true)))),
            ),
    })
    const props = { scope, onConfigure: vi.fn() }
    const view = renderWithI18n(<ReminderOffer {...props} refreshSignal={0} />)
    const dismiss = await screen.findByRole('button', { name: 'Agora não' })
    view.rerender(<ReminderOffer {...props} refreshSignal={1} />)
    await waitFor(() => expect(answer).toBeDefined())
    fireEvent.click(dismiss)
    await act(async () => answer())
    expect(screen.queryByRole('group')).toBeNull()

    view.rerender(<ReminderOffer {...props} refreshSignal={2} />)
    await act(async () => undefined)
    expect(requestsTo(fetcher, GET)).toHaveLength(2)
  })
})
