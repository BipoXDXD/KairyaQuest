import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Area } from '../../app/areas'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import fixture from './contract.fixture.json'
import { FeedbackDialog } from './FeedbackDialog'

const KEY = 'POST /api/me/feedback'
const scopeA: SessionScope = {
  accountId: 'a',
  sessionId: 'sa',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const scopeB: SessionScope = { ...scopeA, accountId: 'b', sessionId: 'sb', epoch: 2 }
const created: Route = () => Response.json(fixture.response, { status: 201 })
const SENT = 'Opinião enviada. Obrigada por ajudar a melhorar o app.'

function Harness({ screen: area, scope }: { screen: Area; scope: SessionScope }) {
  const [open, setOpen] = useState(false)
  return (
    <main>
      <button type="button" onClick={() => setOpen(true)}>
        abrir
      </button>
      <FeedbackDialog open={open} screen={area} scope={scope} onClose={() => setOpen(false)} />
    </main>
  )
}

function mount(route: Route = created, locale: 'pt-BR' | 'en' = 'pt-BR') {
  const fetchMock = routeFetch({ [KEY]: route })
  const view = renderWithI18n(<Harness screen="flashcards" scope={scopeA} />, { locale })
  const opener = screen.getByRole('button', { name: 'abrir' })
  opener.focus()
  fireEvent.click(opener)
  return { fetchMock, opener, ...view }
}

const field = () => screen.getByRole<HTMLTextAreaElement>('textbox')
const send = () => screen.getByTestId('feedback-send')
const write = (value: string) => fireEvent.change(field(), { target: { value } })
const escape = () =>
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
const bodies = (fetchMock: ReturnType<typeof routeFetch>) =>
  requestsTo(fetchMock, KEY).map(jsonBody) as { operation_id: string; body: string }[]

beforeEach(() => setSessionContext({ scope: scopeA, csrfToken: 'csrf' }))
afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('FeedbackDialog', () => {
  it('abre com o foco no campo, diz o que vai junto e passa no axe', async () => {
    const { container } = mount()
    expect(screen.getByRole('dialog', { name: 'Enviar opinião' })).toHaveAttribute('open')
    expect(field()).toHaveFocus()
    expect(field()).toHaveAccessibleDescription(
      /Vão junto: a tela Flashcards e o número da sua conta\. A conversa com a Kairya não vai\./,
    )
    expect(field()).toHaveAccessibleDescription(/0\/1000/)
    expect(send()).toBeDisabled()
    expect((await axe.run(container)).violations).toEqual([])
  })

  it('em inglês', () => {
    mount(created, 'en')
    expect(screen.getByRole('dialog', { name: 'Send feedback' })).toBeInTheDocument()
    expect(field()).toHaveAccessibleDescription(
      /Sent along: the Flashcards screen and your account number\. Your chat with Kairya is not\./,
    )
  })

  it('envia o texto aparado e a tela; agradece em região viva que já existia', async () => {
    const { fetchMock } = mount()
    const status = screen.getByTestId('feedback-status')
    expect(status).toHaveAttribute('role', 'status')
    write('  Gostei dos cartões.  ')
    fireEvent.click(send())
    await waitFor(() => expect(status).toHaveTextContent(SENT))
    expect(jsonBody(requestsTo(fetchMock, KEY)[0]!)).toEqual({
      operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      body: 'Gostei dos cartões.',
      screen: 'flashcards',
    })
    expect(field()).toHaveValue('')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fechar' })).toHaveFocus())
    write('Mais uma')
    expect(status).not.toHaveTextContent(SENT)
  })

  it('Esc fecha, devolve o foco e guarda o rascunho; a outra conta não o vê', () => {
    const { opener, rerender } = mount()
    write('Rascunho')
    escape()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
    fireEvent.click(opener)
    expect(field()).toHaveValue('Rascunho')
    rerender(<Harness screen="flashcards" scope={scopeB} />)
    expect(field()).toHaveValue('')
  })

  it('o navegador que fecha por conta própria avisa uma vez só', () => {
    mount()
    const dialog = screen.getByRole<HTMLDialogElement>('dialog')
    fireEvent(dialog, new Event('cancel', { cancelable: false }))
    expect(screen.getByRole('dialog')).toBe(dialog)
    fireEvent(dialog, new Event('close'))
    expect(screen.getByRole('dialog')).toBe(dialog)
    dialog.removeAttribute('open')
    fireEvent(dialog, new Event('close'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('só espaços não envia; texto acima do limite fica inteiro e avisa', () => {
    const { fetchMock } = mount()
    write('   ')
    expect(send()).toBeDisabled()
    write('😀'.repeat(1000))
    expect(send()).toBeEnabled()
    expect(field()).toHaveAccessibleDescription(/1000\/1000/)
    write('a'.repeat(1002))
    expect(field()).toHaveValue('a'.repeat(1002))
    expect(field()).toBeInvalid()
    expect(field()).toHaveAccessibleDescription(/1002\/1000/)
    expect(
      screen.getByText('Passou 2 caracteres do limite de 1000. Encurte para enviar.'),
    ).toBeVisible()
    write('a'.repeat(1001))
    expect(
      screen.getByText('Passou 1 caractere do limite de 1000. Encurte para enviar.'),
    ).toBeVisible()
    expect(send()).toBeDisabled()
    fireEvent.submit(field().closest('form')!)
    expect(requestsTo(fetchMock, KEY)).toHaveLength(0)
  })

  it.each([
    [
      429,
      'ai_limit_exceeded',
      'Você já enviou várias opiniões nesta hora. Seu texto continua aqui: tente mais tarde.',
    ],
    [429, 'rate_limited', 'Muitos pedidos ao mesmo tempo. Espere um instante e tente de novo.'],
    [422, null, 'Não deu para guardar este texto. Tire símbolos incomuns e envie de novo.'],
    [
      503,
      'banco_ocupado',
      'Não deu para enviar agora. Tentar de novo é seguro: a opinião não vai repetida.',
    ],
  ])('falha %i %s: texto próprio, e reenvia com a mesma operação', async (status, code, text) => {
    const { fetchMock } = mount((init, call) =>
      call === 1 ? Response.json({ code }, { status }) : created(init, call),
    )
    write('Opinião')
    fireEvent.click(send())
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(field()).toHaveValue('Opinião')
    fireEvent.click(send())
    await waitFor(() => expect(screen.getByTestId('feedback-status')).toHaveTextContent(SENT))
    expect(screen.queryByRole('alert')).toBeNull()
    const [first, second] = bodies(fetchMock)
    expect(second).toEqual(first)
  })

  it('editar depois da falha, ou a operação já usada, gera outra', async () => {
    const { fetchMock } = mount((init, call) =>
      call === 1
        ? Response.json({}, { status: 500 })
        : call === 2
          ? Response.json({ code: 'feedback_operation_reused' }, { status: 409 })
          : created(init, call),
    )
    write('Um')
    fireEvent.click(send())
    await screen.findByRole('alert')
    write('Dois')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(send())
    await screen.findByRole('alert')
    fireEvent.click(send())
    await waitFor(() => expect(screen.getByTestId('feedback-status')).toHaveTextContent(SENT))
    expect(new Set(bodies(fetchMock).map((body) => body.operation_id)).size).toBe(3)
  })

  it('o reenvio de outra tela mantém a tela de onde a opinião saiu', async () => {
    const { fetchMock, opener, rerender } = mount((init, call) =>
      call === 1 ? Response.json({}, { status: 500 }) : created(init, call),
    )
    write('Opinião')
    fireEvent.click(send())
    await screen.findByRole('alert')
    escape()
    rerender(<Harness screen="journal" scope={scopeA} />)
    fireEvent.click(opener)
    expect(screen.getByText(/Vão junto: a tela Flashcards/)).toBeVisible()
    fireEvent.click(send())
    await waitFor(() => expect(screen.getByTestId('feedback-status')).toHaveTextContent(SENT))
    const [first, second] = bodies(fetchMock)
    expect(second).toEqual(first)
    expect(screen.getByText(/Vão junto: a tela Diário/)).toBeVisible()
  })

  it('sem internet não envia e diz o que fazer; rede que cai tem o mesmo texto', async () => {
    const { fetchMock } = mount(() => Promise.reject(new TypeError('rede')))
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    write('Opinião')
    fireEvent.click(send())
    const text = 'Sem conexão. Seu texto continua aqui: envie quando a internet voltar.'
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(requestsTo(fetchMock, KEY)).toHaveLength(0)
    online.mockReturnValue(true)
    fireEvent.click(send())
    await waitFor(() => expect(requestsTo(fetchMock, KEY)).toHaveLength(1))
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
  })

  it('a internet que cai durante o envio explica a falha, qualquer que seja ela', async () => {
    mount(() => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      return Response.json({}, { status: 502 })
    })
    write('Opinião')
    fireEvent.click(send())
    expect(await screen.findByRole('alert')).toHaveTextContent('Sem conexão.')
  })

  it('a sessão que mudou no meio não perde o texto', async () => {
    const { fetchMock } = mount()
    write('Opinião')
    setSessionContext({ scope: scopeB, csrfToken: 'csrf-b' })
    fireEvent.click(send())
    expect(await screen.findByRole('alert')).toHaveTextContent('Não deu para enviar agora.')
    expect(field()).toHaveValue('Opinião')
    expect(requestsTo(fetchMock, KEY)).toHaveLength(0)
  })

  it('sem elemento focado antes de abrir, fechar não tenta devolver o foco', () => {
    routeFetch({})
    const dialog = (open: boolean) => (
      <FeedbackDialog open={open} screen="journal" scope={scopeA} onClose={vi.fn()} />
    )
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(null)
    const { rerender } = renderWithI18n(dialog(true))
    vi.restoreAllMocks()
    expect(() => rerender(dialog(false))).not.toThrow()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('enquanto envia: campo travado, um pedido só, e fechar não perde o resultado', async () => {
    let release: (response: Response) => void = () => undefined
    const { fetchMock, opener } = mount(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    )
    write('Opinião')
    fireEvent.click(send())
    await waitFor(() => expect(send()).toHaveTextContent('Enviando…'))
    expect(field()).toHaveAttribute('readonly')
    fireEvent.submit(field().closest('form')!)
    expect(requestsTo(fetchMock, KEY)).toHaveLength(1)
    escape()
    await act(async () => {
      release(Response.json(fixture.response, { status: 201 }))
      await Promise.resolve()
    })
    fireEvent.click(opener)
    await waitFor(() => expect(field()).toHaveValue(''))
    expect(screen.getByTestId('feedback-status')).toHaveTextContent(SENT)
  })
})
