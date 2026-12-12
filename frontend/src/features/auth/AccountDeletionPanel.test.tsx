import { act, fireEvent, screen, within } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityCoordinator } from '../../pwa/activityCoordinator'
import { ApiError, ApiTimeoutError } from '../../shared/api/client'
import type { MeRead, SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import { renderWithI18n } from '../../test/i18n'
import { DataPrivacySection } from './DataPrivacySection'
import { fetchAccountExport, requestAccountDeletion } from './privacyApi'

vi.mock('./privacyApi', () => ({ fetchAccountExport: vi.fn(), requestAccountDeletion: vi.fn() }))

const SENT =
  'Pedido recebido. O link chegará em ana@example.org e vale por 30 minutos. Se não chegar, peça outro. Sua conta continua ativa até você confirmar.'

// O pedido vive fora da seção, por sessão: cada teste usa a sua.
let scope: SessionScope

function newScope(): SessionScope {
  return {
    accountId: '11111111-1111-4111-8111-111111111111',
    sessionId: crypto.randomUUID(),
    epoch: 1,
    offlineUntil: '2035-01-01T00:00:00Z',
  }
}

function accountOf({ accountId, sessionId, offlineUntil }: SessionScope): MeRead {
  return {
    display_name: 'Ana',
    locale: 'pt-BR',
    account_id: accountId,
    session_id: sessionId,
    email: 'ana@example.org',
    email_verified: true,
    offline_until: offlineUntil,
  }
}

function renderSection({
  withAccount = true,
  locale = 'pt-BR',
  ...props
}: {
  withAccount?: boolean
  locale?: 'pt-BR' | 'en'
  readOnly?: boolean
  activity?: ActivityPort
} = {}) {
  return renderWithI18n(
    <DataPrivacySection scope={scope} account={withAccount ? accountOf(scope) : null} {...props} />,
    { locale },
  )
}

function pendingRequest() {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  vi.mocked(requestAccountDeletion).mockReturnValue(
    new Promise<void>((onResolve, onReject) => {
      resolve = onResolve
      reject = onReject
    }),
  )
  return { resolve, reject }
}

function panel() {
  return within(screen.getByRole('region', { name: 'Excluir conta' }))
}

function deleteButton(): HTMLElement {
  return screen.getByTestId('account-deletion-request')
}

function openDialog(): HTMLElement {
  fireEvent.click(deleteButton())
  return screen.getByRole('dialog', { name: 'Pedir a exclusão da conta?' })
}

async function confirmRequest(): Promise<void> {
  const dialog = openDialog()
  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enviar link' }))
  })
}

beforeEach(() => {
  scope = newScope()
  vi.mocked(fetchAccountExport).mockReset()
  vi.mocked(requestAccountDeletion).mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('pedido de exclusão da conta', () => {
  it('explica o efeito e que o pedido só envia um e-mail, sem violações do axe', async () => {
    const view = renderSection()

    expect(
      panel().getByText(
        'Apaga a conta e todo o histórico. Não dá para desfazer. Baixe seus dados antes, se quiser.',
      ),
    ).toBeVisible()
    expect(
      panel().getByText(
        'O pedido só envia um link para o seu e-mail. Nada é apagado até você abrir o link e confirmar.',
      ),
    ).toBeVisible()
    expect(deleteButton()).toHaveAccessibleName('Excluir minha conta')
    // O único botão primário da aba é o de baixar.
    expect(deleteButton()).toHaveAttribute('data-variant', 'secondary')
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('abre a confirmação, e cancelar não pede nada e devolve o foco', async () => {
    const view = renderSection()
    deleteButton().focus()
    const dialog = openDialog()

    expect(dialog).toHaveAccessibleDescription(
      'Vamos enviar um link para ana@example.org. Nada é apagado até você abrir o link e confirmar.',
    )
    expect((await axe.run(view.container)).violations).toEqual([])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(requestAccountDeletion).not.toHaveBeenCalled()
    expect(deleteButton()).toHaveFocus()
  })

  it('confirmar envia o pedido, fecha o diálogo e anuncia para onde foi o link', async () => {
    vi.mocked(requestAccountDeletion).mockResolvedValue(undefined)
    const view = renderSection()
    expect(panel().getByRole('status')).toHaveTextContent('')
    deleteButton().focus()

    await confirmRequest()

    expect(requestAccountDeletion).toHaveBeenCalledExactlyOnceWith(scope)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(panel().getByRole('status')).toHaveTextContent(SENT)
    expect(deleteButton()).toHaveFocus()
    expect(deleteButton()).not.toHaveAttribute('aria-busy')
    expect(deleteButton()).toHaveAccessibleName('Pedir outro link')
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('depois do pedido, o botão pede outro link pelo mesmo diálogo, também em inglês', async () => {
    vi.mocked(requestAccountDeletion).mockResolvedValue(undefined)
    const view = renderSection()
    await confirmRequest()

    // `openDialog` exige o mesmo título de antes.
    expect(openDialog()).toBeVisible()
    view.unmount()
    renderSection({ locale: 'en' })

    expect(screen.getByRole('region', { name: 'Delete account' })).toBeVisible()
    expect(deleteButton()).toHaveAccessibleName('Request another link')
  })

  it('sem a conta carregada, fala do e-mail da conta sem inventar endereço', async () => {
    vi.mocked(requestAccountDeletion).mockResolvedValue(undefined)
    renderSection({ withAccount: false })

    await confirmRequest()

    expect(panel().getByRole('status')).toHaveTextContent(
      'Pedido recebido. O link chegará no e-mail da sua conta e vale por 30 minutos. Se não chegar, peça outro. Sua conta continua ativa até você confirmar.',
    )
  })

  it('ignora o segundo clique na confirmação e os cliques durante o envio', () => {
    pendingRequest()
    renderSection()
    const confirm = within(openDialog()).getByRole('button', { name: 'Enviar link' })

    // Os dois cliques no mesmo `act`: o segundo chega antes do novo render.
    act(() => {
      confirm.click()
      confirm.click()
    })

    expect(requestAccountDeletion).toHaveBeenCalledTimes(1)
    expect(deleteButton()).toHaveAttribute('aria-busy', 'true')
    expect(deleteButton()).toHaveAccessibleName('Enviando o link…')
    fireEvent.click(deleteButton())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each([
    [
      'e-mail indisponível',
      new ApiError('x', 503, 'email_unavailable'),
      'O envio de e-mails está indisponível agora. Tente mais tarde ou escreva para avisos@kairyaquest.io.',
    ],
    [
      '503 de outra causa',
      new ApiError('x', 503, 'database_unavailable'),
      'Não foi possível pedir a exclusão agora. Tente de novo.',
    ],
    [
      '429',
      new ApiError('x', 429, 'auth_rate_limited'),
      'Muitos pedidos em pouco tempo. Espere até uma hora e tente de novo.',
    ],
    [
      'rede',
      new ApiError('x', null, null, { kind: 'network' }),
      'Sem conexão com o servidor. Confira sua internet e veja se o link chegou ao seu e-mail antes de tentar de novo.',
    ],
    [
      'prazo',
      new ApiTimeoutError(),
      'O servidor não confirmou o pedido. Veja se o link chegou ao seu e-mail antes de pedir outro.',
    ],
    [
      'queda no meio',
      new ApiError('x', 202, null, { kind: 'interrupted' }),
      'O servidor não confirmou o pedido. Veja se o link chegou ao seu e-mail antes de pedir outro.',
    ],
    [
      'resposta estranha',
      new ApiError('x', 202, null, { kind: 'format' }),
      'O servidor não confirmou o pedido. Veja se o link chegou ao seu e-mail antes de pedir outro.',
    ],
    [
      'resposta que não é JSON',
      new SyntaxError('x'),
      'O servidor não confirmou o pedido. Veja se o link chegou ao seu e-mail antes de pedir outro.',
    ],
    ['defeito', new Error('x'), 'Não foi possível pedir a exclusão agora. Tente de novo.'],
  ])('fecha o diálogo e mostra o texto próprio da falha: %s', async (_name, error, text) => {
    vi.mocked(requestAccountDeletion).mockRejectedValue(error)
    const view = renderSection()

    await confirmRequest()

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(panel().getByRole('alert')).toHaveTextContent(text)
    expect(panel().getByRole('status')).toHaveTextContent('')
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('depois de uma falha, pedir de novo limpa o erro', async () => {
    vi.mocked(requestAccountDeletion)
      .mockRejectedValueOnce(new ApiError('x', 500, null))
      .mockResolvedValueOnce(undefined)
    renderSection()

    await confirmRequest()
    expect(screen.getByRole('alert')).toBeVisible()
    await confirmRequest()

    expect(screen.queryByRole('alert')).toBeNull()
    expect(panel().getByRole('status')).toHaveTextContent(SENT)
  })

  it('offline desativa o botão com a explicação e volta ao reconectar', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const view = renderSection()

    expect(deleteButton()).toBeDisabled()
    expect(deleteButton()).toHaveAccessibleDescription(
      'Você está offline. Conecte-se para pedir a exclusão.',
    )
    expect((await axe.run(view.container)).violations).toEqual([])

    onLine.mockReturnValue(true)
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    expect(deleteButton()).toBeEnabled()
    expect(deleteButton()).not.toHaveAccessibleDescription()
  })

  it('em modo leitura desativa o botão e explica a pausa', () => {
    renderSection({ readOnly: true })

    expect(deleteButton()).toBeDisabled()
    expect(deleteButton()).toHaveAccessibleDescription(
      'Pedido pausado durante a atualização do app.',
    )
  })

  it('se a atualização do app começa com o diálogo aberto, confirmar não envia e a tela explica', () => {
    const activity = new ActivityCoordinator()
    renderSection({ activity })
    const confirm = within(openDialog()).getByRole('button', { name: 'Enviar link' })

    act(() => {
      activity.tryFreeze(activity.getSnapshot().revision)
      confirm.click()
    })

    expect(requestAccountDeletion).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(deleteButton()).toHaveAccessibleDescription(
      'Pedido pausado durante a atualização do app.',
    )
  })

  it('sair da aba não perde o pedido: na volta segue ocupado, sem outro envio, e conta o desfecho', async () => {
    const activity = new ActivityCoordinator()
    const pending = pendingRequest()
    const first = renderSection({ activity })
    await confirmRequest()
    first.unmount()
    expect(activity.getSnapshot().busy).toBe(true)

    const second = renderSection({ activity })
    expect(deleteButton()).toHaveAttribute('aria-busy', 'true')
    expect(deleteButton()).toHaveAccessibleDescription(
      'O envio continua mesmo se você mudar de tela.',
    )
    fireEvent.click(deleteButton())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect((await axe.run(second.container)).violations).toEqual([])

    await act(async () => {
      pending.resolve()
    })
    expect(requestAccountDeletion).toHaveBeenCalledTimes(1)
    expect(panel().getByRole('status')).toHaveTextContent(SENT)
    expect(activity.getSnapshot().busy).toBe(false)
  })

  it('outra sessão não vê o pedido da anterior', async () => {
    vi.mocked(requestAccountDeletion).mockResolvedValue(undefined)
    const first = renderSection()
    await confirmRequest()
    first.unmount()

    scope = newScope()
    renderSection()

    expect(panel().getByRole('status')).toHaveTextContent('')
  })

  it('não se mistura com a exportação: cada painel mostra só o próprio estado', async () => {
    pendingRequest()
    renderSection()
    await confirmRequest()

    const exportButton = screen.getByRole('button', { name: 'Baixar meus dados' })
    expect(exportButton).toBeEnabled()
    expect(exportButton).not.toHaveAttribute('aria-busy')
    expect(exportButton).not.toHaveAccessibleDescription()
    expect(fetchAccountExport).not.toHaveBeenCalled()
  })

  it('fala inglês', async () => {
    vi.mocked(requestAccountDeletion).mockResolvedValue(undefined)
    renderSection({ locale: 'en' })
    expect(screen.getByRole('region', { name: 'Delete account' })).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send link' }))
    })

    expect(screen.getByTestId('account-deletion-status')).toHaveTextContent(
      'Request received. The link will arrive at ana@example.org and is valid for 30 minutes. If it does not arrive, request another. Your account stays active until you confirm.',
    )
  })
})
