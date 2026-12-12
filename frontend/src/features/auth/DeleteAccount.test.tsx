import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { DeleteAccount, type SessionStore } from './index'

const CSRF_ROUTE = 'GET /api/auth/csrf'
const CONFIRM_ROUTE = 'POST /api/account-deletion/confirm'
const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111'
const TOKEN = 'segredo-1'

const purgeDeletedAccount = vi.fn<SessionStore['purgeDeletedAccount']>()
const onNavigate = vi.fn<(path: string) => void>()

const deleted: Route = () => Response.json({ status: 'deleted', account_id: ACCOUNT_ID })
const refused =
  (status: number, code: string): Route =>
  () =>
    Response.json({ code }, { status })
const unreachable: Route = () => Promise.reject(new TypeError('sem rede'))

function stubConfirm(...answers: Route[]) {
  return routeFetch({
    [CSRF_ROUTE]: (_init, call) => Response.json({ csrf_token: `csrf-${String(call)}` }),
    [CONFIRM_ROUTE]: (init, call) => answers[call - 1](init, call),
  })
}

function openPage(
  hash = `#token=${TOKEN}`,
  opts: { locale?: 'pt-BR' | 'en'; strict?: boolean } = {},
) {
  window.history.replaceState(null, '', `/account/delete${hash}`)
  return renderWithI18n(
    <DeleteAccount
      store={{ purgeDeletedAccount } as unknown as SessionStore}
      homeHref="/headquarters"
      loginHref="/account/login"
      accountHref="/account/sessions"
      onNavigate={onNavigate}
    />,
    opts,
  )
}

const confirmButton = () => screen.getByRole('button', { name: 'Excluir definitivamente' })
const heading = (name: string) => screen.findByRole('heading', { name })
/** O título entra no DOM antes de o efeito mover o foco: espera o foco, e não só o título. */
const focusedHeading = (name: string) =>
  waitFor(() => expect(screen.getByRole('heading', { name })).toHaveFocus())

beforeEach(() => {
  purgeDeletedAccount.mockReset().mockResolvedValue(undefined)
  onNavigate.mockReset()
})

describe('DeleteAccount', () => {
  it('abrir a página não chama a API e tira o token da URL e da tela', async () => {
    const fetchMock = stubConfirm()
    const view = openPage(undefined, { strict: true })

    expect(window.location.pathname).toBe('/account/delete')
    expect(window.location.hash).toBe('')
    expect(document.documentElement.outerHTML).not.toContain(TOKEN)
    expect(await heading('Excluir sua conta')).toBeVisible()
    expect(
      screen.getByText(
        'Ao confirmar, a conta do e-mail que recebeu este link e todo o histórico dela são apagados agora. Rascunhos e revisões dela ainda não enviados, guardados neste navegador, também somem. Cópias de segurança podem guardar os dados por até 7 meses. Não dá para desfazer.',
      ),
    ).toBeVisible()
    expect(confirmButton()).toBeEnabled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('confirma uma vez só, mesmo com clique duplo, e trava "Manter a conta" durante o envio', async () => {
    let answer!: (response: Response) => void
    const fetchMock = stubConfirm(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve
        }),
    )
    const view = openPage()
    const button = confirmButton()

    // No mesmo lote o botão ainda não foi redesenhado: só a guarda síncrona barra o segundo.
    act(() => {
      button.click()
      button.click()
    })
    await waitFor(() => expect(answer).toBeTypeOf('function'))
    expect(screen.getByRole('button', { name: 'Excluindo…' })).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('button', { name: 'Manter a conta' })).toBeDisabled()
    await act(async () => {
      answer(Response.json({ status: 'deleted', account_id: ACCOUNT_ID }))
    })

    await focusedHeading('Sua conta foi excluída')
    const requests = requestsTo(fetchMock, CONFIRM_ROUTE)
    expect(requests).toHaveLength(1)
    expect(jsonBody(requests[0])).toEqual({ token: TOKEN })
    expect(new Headers(requests[0].headers).get('X-CSRF-Token')).toBe('csrf-1')
    expect(purgeDeletedAccount.mock.calls).toEqual([[ACCOUNT_ID]])
    expect(
      screen.getByText(
        'A conta e o histórico de estudos foram apagados. Cópias de segurança podem guardar os dados por até 7 meses.',
      ),
    ).toBeVisible()
    expect(screen.getByText(/outro aparelho/)).toHaveTextContent(
      /24 horas.*limpar os dados do site/,
    )
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect((await axe.run(view.container)).violations).toEqual([])

    const link = screen.getByRole('link', { name: 'Ir para a entrada' })
    expect(link).toHaveAttribute('href', '/account/login')
    fireEvent.click(link)
    expect(onNavigate).toHaveBeenCalledWith('/account/login')
  })

  it('falha de rede permite repetir, e a repetição termina em sucesso', async () => {
    const fetchMock = stubConfirm(unreachable, deleted)
    openPage()

    fireEvent.click(confirmButton())
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não recebemos a resposta do servidor.',
    )
    expect(purgeDeletedAccount).not.toHaveBeenCalled()

    fireEvent.click(confirmButton())
    await focusedHeading('Sua conta foi excluída')
    expect(screen.queryByRole('alert')).toBeNull()
    const requests = requestsTo(fetchMock, CONFIRM_ROUTE)
    expect(requests.map(jsonBody)).toEqual([{ token: TOKEN }, { token: TOKEN }])
    expect(new Headers(requests[1].headers).get('X-CSRF-Token')).toBe('csrf-2')
  })

  it.each([
    ['429', refused(429, 'rate_limited'), 'Muitas tentativas'],
    ['403', refused(403, 'forbidden'), 'Não foi possível confirmar a exclusão agora.'],
    [
      'resposta fora do contrato',
      (() => Response.json({ status: 'ok' })) satisfies Route,
      'Não foi possível confirmar a exclusão agora.',
    ],
    [
      'defeito inesperado',
      (() => undefined as unknown as Response) satisfies Route,
      'Não foi possível confirmar a exclusão agora.',
    ],
  ])('%s mostra o erro, sem o token, e mantém o botão', async (_name, answer, message) => {
    stubConfirm(answer)
    openPage()

    fireEvent.click(confirmButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(confirmButton()).toBeEnabled()
    expect(document.documentElement.outerHTML).not.toContain(TOKEN)
    expect(purgeDeletedAccount).not.toHaveBeenCalled()
  })

  it.each(['', '#token=', '#outro=1'])(
    'sem token (%j) manda abrir de novo o link do e-mail, sem roubar o foco',
    async (hash) => {
      const fetchMock = stubConfirm()
      const view = openPage(hash)

      expect(await heading('Abra de novo o link do e-mail')).not.toHaveFocus()
      expect(
        screen.getByText(
          'Esta página precisa do link completo que enviamos. Se ele não funcionar, peça outro em Conta → Seus dados.',
        ),
      ).toBeVisible()
      expect(screen.queryByText(/não vale mais/)).toBeNull()
      expect(screen.queryByRole('button')).toBeNull()
      fireEvent.click(screen.getByRole('link', { name: 'Abrir Conta' }))
      expect(onNavigate).toHaveBeenCalledWith('/account/sessions')
      expect(fetchMock).not.toHaveBeenCalled()
      expect((await axe.run(view.container)).violations).toEqual([])
    },
  )

  it.each([
    ['400', refused(400, 'invalid_auth_token')],
    ['422 de token malformado', refused(422, 'validation_error')],
  ])('com %s diz que o link não vale mais e leva o foco ao título', async (_name, answer) => {
    stubConfirm(answer)
    openPage()

    fireEvent.click(confirmButton())

    await focusedHeading('Este link não vale mais')
    expect(screen.getByText(/Conta → Seus dados/)).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
    expect(purgeDeletedAccount).not.toHaveBeenCalled()
  })

  it('falha da limpeza local mantém o sucesso e orienta a limpar os dados do site', async () => {
    stubConfirm(deleted)
    purgeDeletedAccount.mockRejectedValue(new Error('IndexedDB indisponível'))
    openPage()

    fireEvent.click(confirmButton())

    expect(await heading('Sua conta foi excluída')).toBeVisible()
    expect(await screen.findByRole('alert')).toHaveTextContent(/Limpe os dados do site/)
  })

  it('uma limpeza local que não termina não atrasa o aviso de sucesso', async () => {
    stubConfirm(deleted)
    purgeDeletedAccount.mockReturnValue(new Promise(() => undefined))
    openPage()

    fireEvent.click(confirmButton())

    await focusedHeading('Sua conta foi excluída')
  })

  it('"Manter a conta" navega para o app sem chamar a API', () => {
    const fetchMock = stubConfirm()
    openPage()

    fireEvent.click(screen.getByRole('button', { name: 'Manter a conta' }))

    expect(onNavigate.mock.calls).toEqual([['/headquarters']])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('tem a versão em inglês', async () => {
    stubConfirm(deleted)
    openPage(undefined, { locale: 'en' })

    expect(
      screen.getByText(
        'When you confirm, the account for the email that received this link and all its history are deleted right away. Its unsent drafts and reviews stored in this browser are erased too. Backups may keep the data for up to 7 months. This cannot be undone.',
      ),
    ).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }))

    expect(await heading('Your account was deleted')).toBeVisible()
    expect(
      screen.getByText(
        'The account and its study history were deleted. Backups may keep the data for up to 7 months.',
      ),
    ).toBeVisible()
  })

  it('tem a versão em inglês do link incompleto', async () => {
    stubConfirm()
    openPage('', { locale: 'en' })

    expect(await heading('Open the link in your email again')).toBeVisible()
    expect(
      screen.getByText(
        'This page needs the full link we sent. If it does not work, request another in Account → Your data.',
      ),
    ).toBeVisible()
  })

  describe('outro link aberto na mesma aba', () => {
    const OTHER_TOKEN = 'segredo-2'

    /** O que o navegador faz ao abrir um link que só muda o fragmento: não recarrega a página. */
    function followLink(hash: string) {
      act(() => {
        window.history.pushState(null, '', `/account/delete${hash}`)
        window.dispatchEvent(new HashChangeEvent('hashchange'))
      })
    }

    it('troca o link vencido pelo novo, limpa a URL e só confirma no botão', async () => {
      const fetchMock = stubConfirm(refused(400, 'invalid_auth_token'), deleted)
      openPage()
      fireEvent.click(confirmButton())
      await focusedHeading('Este link não vale mais')

      followLink(`#token=${OTHER_TOKEN}`)

      expect(window.location.hash).toBe('')
      expect(await heading('Excluir sua conta')).toBeVisible()
      expect(requestsTo(fetchMock, CONFIRM_ROUTE)).toHaveLength(1)
      fireEvent.click(confirmButton())
      await focusedHeading('Sua conta foi excluída')
      expect(requestsTo(fetchMock, CONFIRM_ROUTE).map(jsonBody)).toEqual([
        { token: TOKEN },
        { token: OTHER_TOKEN },
      ])
    })

    it('tira da tela o erro do link anterior', async () => {
      stubConfirm(unreachable)
      openPage()
      fireEvent.click(confirmButton())
      expect(await screen.findByRole('alert')).toBeVisible()

      followLink(`#token=${OTHER_TOKEN}`)

      expect(screen.queryByRole('alert')).toBeNull()
      expect(confirmButton()).toBeEnabled()
    })

    it('não interrompe a confirmação em andamento, e a repetição usa o link dela', async () => {
      let dropConnection!: () => void
      const fetchMock = stubConfirm(
        () =>
          new Promise<Response>((_resolve, reject) => {
            dropConnection = () => reject(new TypeError('sem rede'))
          }),
        deleted,
      )
      openPage()
      fireEvent.click(confirmButton())
      await waitFor(() => expect(dropConnection).toBeTypeOf('function'))

      followLink(`#token=${OTHER_TOKEN}`)

      expect(window.location.hash).toBe('')
      expect(screen.getByRole('button', { name: 'Excluindo…' })).toBeVisible()
      await act(async () => {
        dropConnection()
      })
      expect(await screen.findByRole('alert')).toBeVisible()
      fireEvent.click(confirmButton())
      await focusedHeading('Sua conta foi excluída')
      expect(requestsTo(fetchMock, CONFIRM_ROUTE).map(jsonBody)).toEqual([
        { token: TOKEN },
        { token: TOKEN },
      ])
    })

    it('um fragmento sem token não muda a tela', async () => {
      stubConfirm()
      openPage('')

      followLink('#outro=1')

      expect(await heading('Abra de novo o link do e-mail')).toBeVisible()
    })

    it('depois de abrir sem token, o link completo leva à confirmação', async () => {
      stubConfirm()
      openPage('')

      followLink(`#token=${OTHER_TOKEN}`)

      expect(await heading('Excluir sua conta')).toBeVisible()
      expect(confirmButton()).toBeEnabled()
    })
  })
})
