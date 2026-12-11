import { act, fireEvent, screen } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, ApiTimeoutError } from '../../shared/api/client'
import { downloadFile } from '../../shared/lib/downloadFile'
import type { MeRead, SessionScope } from '../../shared/types/account'
import { renderWithI18n } from '../../test/i18n'
import { DataPrivacySection } from './DataPrivacySection'
import { fetchAccountExport } from './privacyApi'

vi.mock('./privacyApi', () => ({ fetchAccountExport: vi.fn() }))
vi.mock('../../shared/lib/downloadFile', () => ({ downloadFile: vi.fn() }))

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const account: MeRead | null = null
const exported = { content: '{"schema_version":1}', filename: 'kairyaquest-export-2026-12-11.json' }

function renderSection(readOnly = false, locale?: 'pt-BR' | 'en') {
  return renderWithI18n(
    <DataPrivacySection scope={scope} account={account} readOnly={readOnly} />,
    ...(locale === undefined ? [] : [{ locale }]),
  )
}

function downloadButton(): HTMLElement {
  return screen.getByRole('button', { name: 'Baixar meus dados' })
}

beforeEach(() => {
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
        'Um arquivo JSON com perfil, missões, matérias, flashcards, progresso e conversas com a Kairya.',
      ),
    ).toBeVisible()
    expect(
      screen.getByText('Rascunhos e revisões ainda não enviados deste aparelho não entram.'),
    ).toBeVisible()
    expect(downloadButton()).toBeEnabled()
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('baixa o arquivo, anuncia o nome e libera o botão', async () => {
    vi.mocked(fetchAccountExport).mockResolvedValue(exported)
    const view = renderSection()
    expect(screen.getByRole('status')).toHaveTextContent('')

    await act(async () => {
      fireEvent.click(downloadButton())
    })

    expect(fetchAccountExport).toHaveBeenCalledExactlyOnceWith(scope)
    expect(downloadFile).toHaveBeenCalledExactlyOnceWith({
      ...exported,
      mediaType: 'application/json',
    })
    expect(screen.getByRole('status')).toHaveTextContent(
      'Arquivo kairyaquest-export-2026-12-11.json pronto.',
    )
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
      'Sem conexão com o servidor. Confira sua internet e tente de novo.',
    ],
    [
      'queda no meio',
      new ApiError('x', 200, null, { kind: 'interrupted' }),
      'Sem conexão com o servidor. Confira sua internet e tente de novo.',
    ],
    [
      '429',
      new ApiError('x', 429, 'rate_limited'),
      'Você baixou seus dados várias vezes em pouco tempo. Espere até uma hora e tente de novo.',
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
    expect(screen.getByRole('status')).toHaveTextContent('')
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
    expect(screen.getByRole('status')).toHaveTextContent('')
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
    const view = renderSection(true)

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

  it('fala inglês', () => {
    renderSection(false, 'en')

    expect(screen.getByRole('region', { name: 'Download your data' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Download my data' })).toBeEnabled()
  })
})
