import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { I18nProvider } from '../shared/i18n/I18nProvider'
import { InstallController, type InstallOptions } from './installController'
import { InstallNotice } from './InstallNotice'

const controllers: InstallController[] = []
afterEach(() => controllers.splice(0).forEach((controller) => controller.dispose()))

function setup(navigator: InstallOptions['navigator'] = {}, locale: 'pt-BR' | 'en' = 'pt-BR') {
  const target = new EventTarget()
  const media = Object.assign(new EventTarget(), { matches: false })
  const controller = new InstallController({ target, media, navigator })
  controllers.push(controller)
  const view = render(
    <I18nProvider initialLocale={locale}>
      <InstallNotice controller={controller} />
    </I18nProvider>,
  )
  return { target, controller, view }
}

it('sem mecanismo oferece orientação no navegador, sem botão inoperante', () => {
  setup()
  expect(screen.getByRole('heading', { name: 'Adicionar à tela inicial' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Instalar app' })).toBeNull()
  const help = screen.getByText('Como adicionar à tela inicial')
  fireEvent.click(help)
  expect(help.closest('details')).toHaveAttribute('open')
  expect(screen.getByText(/No Android/)).toBeVisible()
  expect(screen.getByText(/No iPhone com Safari/)).toBeVisible()
})

it('descoberta não toma foco ou abre prompt; clique mantém foco durante consentimento', async () => {
  const { target } = setup()
  let calls = 0
  let choose!: (value: { outcome: 'accepted' }) => void
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: () => {
      calls++
      return Promise.resolve()
    },
    userChoice: new Promise<{ outcome: 'accepted' }>((resolve) => {
      choose = resolve
    }),
  })
  const help = screen.getByText('Como adicionar à tela inicial')
  help.focus()
  act(() => {
    target.dispatchEvent(event)
  })
  expect(calls).toBe(0)
  expect(help).toHaveFocus()
  const button = screen.getByRole('button', { name: 'Instalar app' })
  button.focus()
  fireEvent.click(button)
  expect(calls).toBe(1)
  expect(button).toHaveFocus()
  expect(button).toHaveAttribute('aria-busy', 'true')
  fireEvent.click(button)
  expect(calls).toBe(1)
  await act(async () => {
    choose({ outcome: 'accepted' })
  })
  expect(screen.getByRole('status')).toHaveTextContent('Pedido de instalação aceito.')
  expect(screen.queryByRole('button', { name: 'Instalar app' })).toBeNull()
  act(() => {
    target.dispatchEvent(new Event('appinstalled'))
  })
  expect(screen.queryByRole('heading', { name: 'Adicionar à tela inicial' })).toBeNull()
})

it('erro da API moderna fica visível e mantém ação disponível para tentar de novo', async () => {
  let attempts = 0
  setup({
    install: async () => {
      attempts++
      throw new DOMException('synthetic', 'DataError')
    },
  })
  const button = screen.getByRole('button', { name: 'Instalar app' })
  button.focus()
  fireEvent.click(button)
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('Não foi possível iniciar a instalação.'),
  )
  expect(button).toHaveFocus()
  expect(button).not.toHaveAttribute('aria-busy')
  fireEvent.click(button)
  await waitFor(() => expect(attempts).toBe(2))
})

it('cancelar não anuncia instalação concluída nem impede continuar pela página', async () => {
  setup({
    install: async () => {
      throw new DOMException('synthetic', 'AbortError')
    },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Instalar app' }))
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Instalação cancelada.'))
  expect(screen.getByText('Como adicionar à tela inicial')).toBeInTheDocument()
})

it('API moderna concluída não distingue abrir de instalar nem declara instalação física', async () => {
  const { controller } = setup({ install: () => Promise.resolve() })
  fireEvent.click(screen.getByRole('button', { name: 'Instalar app' }))
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent(
      'O navegador concluiu a ação de instalar ou abrir o app.',
    ),
  )
  expect(controller.getSnapshot().installed).toBe(false)
  expect(screen.queryByRole('button', { name: 'Instalar app' })).toBeNull()
})

it('instruções e ação preservam inglês', () => {
  setup({}, 'en')
  expect(screen.getByRole('heading', { name: 'Add to your home screen' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Install app' })).toBeNull()
  fireEvent.click(screen.getByText('How to add to your home screen'))
  expect(screen.getByText(/On Android/)).toBeVisible()
  expect(screen.getByText(/On iPhone with Safari/)).toBeVisible()
})

it('modo app já conhecido não repete oferta de instalação', () => {
  setup({ standalone: true })
  expect(screen.queryByRole('heading', { name: 'Adicionar à tela inicial' })).toBeNull()
})

it('no iOS Safari não-standalone abre ajuda automaticamente e permite dispensar o aviso', () => {
  setup({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  })
  const help = screen.getByText('Como adicionar à tela inicial')
  expect(help.closest('details')).toHaveAttribute('open')
  expect(screen.getByTestId('pwa-install-ios-hint')).toHaveTextContent(
    'Compartilhar → Adicionar à Tela de Início',
  )
  const dismiss = screen.getByTestId('pwa-install-dismiss')
  expect(dismiss).toHaveClass('min-h-11')
  fireEvent.click(dismiss)
  expect(screen.queryByTestId('pwa-install-notice')).toBeNull()
})
