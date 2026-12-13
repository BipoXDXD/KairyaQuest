import { act, fireEvent, screen, within } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, ApiTimeoutError } from '../../shared/api/client'
import { downloadFile } from '../../shared/lib/downloadFile'
import { ActivityCoordinator } from '../../pwa/activityCoordinator'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import { renderWithI18n } from '../../test/i18n'
import { DataPrivacySection } from './DataPrivacySection'
import { fetchAccountExport } from './privacyApi'

vi.mock('./privacyApi', () => ({ fetchAccountExport: vi.fn(), requestAccountDeletion: vi.fn() }))
vi.mock('../../shared/lib/downloadFile', () => ({ downloadFile: vi.fn() }))

function newScope(): SessionScope {
  return {
    accountId: '11111111-1111-4111-8111-111111111111',
    sessionId: crypto.randomUUID(),
    epoch: 1,
    offlineUntil: '2035-01-01T00:00:00Z',
  }
}

// O download vive fora da seção, por sessão: cada teste usa a sua.
let scope: SessionScope

const exported = { content: '{"schema_version":1}', filename: 'kairyaquest-export-2026-12-11.json' }

function renderSection({
  readOnly = false,
  activity,
  locale = 'pt-BR',
}: { readOnly?: boolean; activity?: ActivityPort; locale?: 'pt-BR' | 'en' } = {}) {
  return renderWithI18n(
    <DataPrivacySection scope={scope} activity={activity} readOnly={readOnly} />,
    { locale },
  )
}

function pendingExport() {
  let resolve!: (file: typeof exported) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<typeof exported>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  vi.mocked(fetchAccountExport).mockReturnValue(promise)
  return { resolve, reject }
}

function downloadButton(): HTMLElement {
  return screen.getByRole('button', { name: 'Baixar meus dados' })
}

function exportStatus(): HTMLElement {
  return within(screen.getByTestId('account-data-section')).getByRole('status')
}

beforeEach(() => {
  scope = newScope()
  vi.mocked(fetchAccountExport).mockReset()
  vi.mocked(downloadFile).mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('DataPrivacySection', () => {
  it('explica o que entra no arquivo e o que fica de fora, sem violações do axe', async () => {
    const view = renderSection()

    expect(screen.getByRole('region', { name: 'Baixar seus dados' })).toBe(
      screen.getByTestId('account-data-section'),
    )
    expect(
      screen.getByText(
        'Um arquivo JSON com perfil, missões, matérias, flashcards, simulados, progresso e conversas com a Kairya.',
      ),
    ).toBeVisible()
    expect(
      screen.getByText('Rascunhos e revisões ainda não enviados deste aparelho não entram.'),
    ).toBeVisible()
    expect(downloadButton()).toBeEnabled()
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('em inglês, explica que os simulados entram na exportação', () => {
    renderSection({ locale: 'en' })
    expect(
      screen.getByText(
        'A JSON file with your profile, missions, subjects, flashcards, practice tests, progress, and conversations with Kairya.',
      ),
    ).toBeVisible()
  })

  it('baixa o arquivo, anuncia o nome e libera o botão', async () => {
    vi.mocked(fetchAccountExport).mockResolvedValue(exported)
    const view = renderSection()
    expect(exportStatus()).toHaveTextContent('')

    await act(async () => {
      fireEvent.click(downloadButton())
    })

    expect(fetchAccountExport).toHaveBeenCalledExactlyOnceWith(scope)
    expect(downloadFile).toHaveBeenCalledExactlyOnceWith({
      ...exported,
      mediaType: 'application/json',
    })
    expect(exportStatus()).toHaveTextContent('Arquivo kairyaquest-export-2026-12-11.json pronto.')
    expect(downloadButton()).not.toHaveAttribute('aria-busy')
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('ignora o segundo clique enquanto baixa', () => {
    vi.mocked(fetchAccountExport).mockReturnValue(new Promise(() => undefined))
    renderSection()
    const button = downloadButton()

    // Os dois cliques no mesmo `act`: o segundo chega antes do novo render.
    act(() => {
      button.click()
      button.click()
    })

    expect(fetchAccountExport).toHaveBeenCalledTimes(1)
    expect(button).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(button)
    expect(fetchAccountExport).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'rede',
      new ApiError('x', null, null, { kind: 'network' }),
      'Sem conexão com o servidor. Confira sua internet e tente de novo.',
    ],
    [
      'prazo',
      new ApiTimeoutError(),
      'O servidor demorou demais para responder. Tente de novo em alguns minutos.',
    ],
    [
      'queda no meio',
      new ApiError('x', 200, null, { kind: 'interrupted' }),
      'Sem conexão com o servidor. Confira sua internet e tente de novo.',
    ],
    [
      '429',
      new ApiError('x', 429, 'auth_rate_limited'),
      'Muitos downloads em pouco tempo. Espere até uma hora e tente de novo.',
    ],
    [
      'servidor',
      new ApiError('x', 500, null),
      'Não foi possível baixar seus dados agora. Tente de novo.',
    ],
    ['defeito', new Error('x'), 'Não foi possível baixar seus dados agora. Tente de novo.'],
  ])('mostra o texto próprio da falha: %s', async (_name, error, text) => {
    vi.mocked(fetchAccountExport).mockRejectedValue(error)
    const view = renderSection()

    await act(async () => {
      fireEvent.click(downloadButton())
    })

    expect(screen.getByRole('alert')).toHaveTextContent(text)
    expect(exportStatus()).toHaveTextContent('')
    expect(downloadFile).not.toHaveBeenCalled()
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('conta a falha quando o navegador não salva o arquivo', async () => {
    vi.mocked(fetchAccountExport).mockResolvedValue(exported)
    vi.mocked(downloadFile).mockImplementation(() => {
      throw new Error('clique bloqueado')
    })
    renderSection()

    await act(async () => {
      fireEvent.click(downloadButton())
    })

    expect(screen.getByRole('alert')).toBeVisible()
    expect(exportStatus()).toHaveTextContent('')
  })

  it('depois de uma falha, tentar de novo limpa o erro e baixa', async () => {
    vi.mocked(fetchAccountExport)
      .mockRejectedValueOnce(new ApiError('x', 500, null))
      .mockResolvedValueOnce(exported)
    renderSection()

    await act(async () => {
      fireEvent.click(downloadButton())
    })
    expect(screen.getByRole('alert')).toBeVisible()
    await act(async () => {
      fireEvent.click(downloadButton())
    })

    expect(screen.queryByRole('alert')).toBeNull()
    expect(downloadFile).toHaveBeenCalledTimes(1)
  })

  it('em modo leitura desativa o botão e liga a explicação a ele', async () => {
    const view = renderSection({ readOnly: true })

    expect(downloadButton()).toBeDisabled()
    expect(downloadButton()).toHaveAccessibleDescription(
      'Download pausado durante a atualização do app.',
    )
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('offline desativa o botão com a explicação e volta ao reconectar', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const view = renderSection()

    expect(downloadButton()).toBeDisabled()
    expect(downloadButton()).toHaveAccessibleDescription(
      'Você está offline. Conecte-se para baixar seus dados.',
    )
    expect((await axe.run(view.container)).violations).toEqual([])

    onLine.mockReturnValue(true)
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    expect(downloadButton()).toBeEnabled()
    expect(downloadButton()).not.toHaveAccessibleDescription()

    onLine.mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(downloadButton()).toBeDisabled()
  })

  it('sair da aba não perde o download: ao voltar, o botão segue ocupado e explicado', async () => {
    const pending = pendingExport()
    const first = renderSection()
    fireEvent.click(downloadButton())
    first.unmount()

    const second = renderSection()
    const button = screen.getByTestId('account-export-download')
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveAccessibleName('Baixando seus dados…')
    expect(button).toHaveAccessibleDescription('O download continua mesmo se você mudar de tela.')
    fireEvent.click(button)
    expect(fetchAccountExport).toHaveBeenCalledTimes(1)
    expect((await axe.run(second.container)).violations).toEqual([])

    await act(async () => {
      pending.resolve(exported)
    })
    expect(downloadFile).toHaveBeenCalledTimes(1)
    expect(exportStatus()).toHaveTextContent('Arquivo kairyaquest-export-2026-12-11.json pronto.')
    expect(downloadButton()).toBeEnabled()
  })

  it('conta, na volta, o desfecho do download que terminou com a aba fechada', async () => {
    const pending = pendingExport()
    const first = renderSection()
    fireEvent.click(downloadButton())
    first.unmount()
    await act(async () => {
      pending.reject(new ApiError('x', 500, null))
    })

    renderSection()

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Não foi possível baixar seus dados agora. Tente de novo.',
    )
  })

  it('outra sessão não vê nem perde o próprio download para o da anterior', async () => {
    const previous = pendingExport()
    const first = renderSection()
    fireEvent.click(downloadButton())
    first.unmount()

    scope = newScope()
    renderSection()
    expect(downloadButton()).not.toHaveAttribute('aria-busy')
    pendingExport()
    fireEvent.click(downloadButton())
    expect(fetchAccountExport).toHaveBeenCalledTimes(2)

    // A resposta atrasada da sessão anterior não mexe no estado desta.
    await act(async () => {
      previous.reject(new ApiError('x', 401, 'authentication_required'))
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId('account-export-download')).toHaveAttribute('aria-busy', 'true')
  })

  it('segura a atualização do app até o download terminar, mesmo fora da aba', async () => {
    const activity = new ActivityCoordinator()
    const pending = pendingExport()
    const view = renderSection({ activity })
    fireEvent.click(downloadButton())
    expect(activity.tryFreeze(activity.getSnapshot().revision)).toBeNull()

    view.unmount()
    expect(activity.getSnapshot().busy).toBe(true)

    await act(async () => {
      pending.resolve(exported)
    })
    expect(activity.getSnapshot().busy).toBe(false)
  })

  it('libera a atualização do app também quando o download falha', async () => {
    const activity = new ActivityCoordinator()
    vi.mocked(fetchAccountExport).mockRejectedValue(new Error('x'))
    renderSection({ activity })

    await act(async () => {
      fireEvent.click(downloadButton())
    })

    expect(activity.getSnapshot().busy).toBe(false)
  })

  it('durante a atualização do app não baixa e explica por quê', () => {
    const activity = new ActivityCoordinator()
    renderSection({ activity })
    const button = downloadButton()

    // Congela e clica no mesmo `act`: o botão ainda não foi desativado.
    act(() => {
      activity.tryFreeze(activity.getSnapshot().revision)
      button.click()
    })

    expect(fetchAccountExport).not.toHaveBeenCalled()
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription('Download pausado durante a atualização do app.')
  })

  it('fala inglês', () => {
    renderSection({ locale: 'en' })

    expect(screen.getByRole('region', { name: 'Download your data' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Download my data' })).toBeEnabled()
  })
})
