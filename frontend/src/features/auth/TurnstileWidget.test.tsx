import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithI18n } from '../../test/i18n'
import { TURNSTILE_SCRIPT_URL, TurnstileWidget } from './TurnstileWidget'

interface RenderOptions {
  sitekey: string
  action: string
  theme: string
  language: string
  callback: (token: string) => void
  'expired-callback': () => void
  'error-callback': () => void
}

function installTurnstileStub() {
  let latestOptions: RenderOptions | null = null
  const render = vi.fn((_el: HTMLElement, options: RenderOptions) => {
    latestOptions = options
    return 'widget-1'
  })
  const reset = vi.fn()
  const remove = vi.fn()
  window.turnstile = { render, reset, remove }
  return {
    render,
    reset,
    remove,
    triggerToken: (token: string) => latestOptions?.callback(token),
    triggerExpired: () => latestOptions?.['expired-callback'](),
    triggerError: () => latestOptions?.['error-callback'](),
    options: () => latestOptions,
  }
}

describe('TurnstileWidget', () => {
  afterEach(() => {
    delete window.turnstile
    document.querySelectorAll(`script[src="${TURNSTILE_SCRIPT_URL}"]`).forEach((el) => el.remove())
    vi.restoreAllMocks()
  })

  it('carrega script sob demanda, renderiza no idioma e tema escuro, reseta e remove no unmount', async () => {
    const onToken = vi.fn()
    const { container, rerender, unmount } = renderWithI18n(
      <TurnstileWidget siteKey="sitekey-01" resetSignal={0} onToken={onToken} />,
      { locale: 'en' },
    )

    const script = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_URL}"]`,
    )
    expect(script).not.toBeNull()
    expect(script?.async).toBe(true)
    expect(script?.defer).toBe(true)
    expect(screen.getByText('Security check')).toBeVisible()
    expect((await axe.run(container)).violations).toEqual([])

    const stub = installTurnstileStub()
    act(() => {
      script!.dispatchEvent(new Event('load'))
    })

    expect(stub.render).toHaveBeenCalledTimes(1)
    expect(stub.options()).toMatchObject({
      sitekey: 'sitekey-01',
      action: 'register',
      theme: 'dark',
      language: 'en',
    })

    act(() => {
      stub.triggerToken('tok-ok')
    })
    expect(onToken).toHaveBeenCalledWith('tok-ok')

    act(() => {
      stub.triggerExpired()
    })
    expect(onToken).toHaveBeenLastCalledWith(null)
    expect(screen.getByRole('status')).toHaveTextContent(/The security check expired/)

    rerender(<TurnstileWidget siteKey="sitekey-01" resetSignal={1} onToken={onToken} />)
    expect(stub.reset).toHaveBeenCalledWith('widget-1')
    expect(screen.queryByText(/The security check expired/)).toBeNull()

    unmount()
    expect(stub.remove).toHaveBeenCalledWith('widget-1')
  })

  it('reusa window.turnstile existente em pt-BR e trata erro de carregamento/widget com recarga', async () => {
    const onToken = vi.fn()
    const view = renderWithI18n(
      <TurnstileWidget siteKey="sitekey-02" resetSignal={0} onToken={onToken} />,
      { locale: 'pt-BR' },
    )

    const firstScript = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_URL}"]`,
    )
    expect(firstScript).not.toBeNull()

    // Erro de carregamento remove o script quebrado e oferece botao para recarregar
    act(() => {
      firstScript!.dispatchEvent(new Event('error'))
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Não foi possível carregar a verificação de segurança.',
    )
    expect(document.querySelector(`script[src="${TURNSTILE_SCRIPT_URL}"]`)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Recarregar verificação' }))
    expect(document.activeElement).toBe(screen.getByTestId('auth-turnstile-section'))
    expect(screen.getByRole('status')).toHaveTextContent('Carregando verificação de segurança…')
    const secondScript = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_URL}"]`,
    )
    expect(secondScript).not.toBeNull()

    const stub = installTurnstileStub()
    act(() => {
      secondScript!.dispatchEvent(new Event('load'))
    })
    expect(stub.options()).toMatchObject({
      sitekey: 'sitekey-02',
      language: 'pt-br',
    })

    act(() => {
      stub.triggerError()
    })
    expect(onToken).toHaveBeenLastCalledWith(null)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Não foi possível carregar a verificação de segurança.',
    )
    expect((await axe.run(view.container)).violations).toEqual([])
    view.unmount()

    // Quando window.turnstile ja existe antes de montar, renderiza no microtask e cancela se desmontar antes
    const stub2 = installTurnstileStub()
    const earlyUnmount = renderWithI18n(
      <TurnstileWidget siteKey="sitekey-03-cancel" resetSignal={0} onToken={onToken} />,
    )
    earlyUnmount.unmount()
    await Promise.resolve()
    expect(stub2.render).not.toHaveBeenCalled()

    renderWithI18n(<TurnstileWidget siteKey="sitekey-03" resetSignal={0} onToken={onToken} />)
    await waitFor(() => expect(stub2.render).toHaveBeenCalledTimes(1))
  })

  it('reusa tag script ja presente no documento enquanto carrega e ignora eventos apos desmontar', () => {
    const existing = document.createElement('script')
    existing.src = TURNSTILE_SCRIPT_URL
    document.head.appendChild(existing)

    const onToken = vi.fn()
    const { unmount } = renderWithI18n(
      <TurnstileWidget siteKey="sitekey-04" resetSignal={1} onToken={onToken} />,
    )
    expect(document.querySelectorAll(`script[src="${TURNSTILE_SCRIPT_URL}"]`)).toHaveLength(1)

    // resetSignal > 0 antes do widget montar nao chama reset
    const stub = installTurnstileStub()
    unmount()
    act(() => {
      existing.dispatchEvent(new Event('load'))
    })
    expect(stub.render).not.toHaveBeenCalled()
  })

  it('mostra erro quando script dispara load sem expor window.turnstile e remove tag ao falhar apos unmount', () => {
    const onToken = vi.fn()
    const view1 = renderWithI18n(
      <TurnstileWidget siteKey="sitekey-05" resetSignal={0} onToken={onToken} />,
    )
    const script = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_URL}"]`,
    )
    expect(script).not.toBeNull()

    act(() => {
      script!.dispatchEvent(new Event('load'))
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Não foi possível carregar a verificação de segurança.',
    )
    expect(document.querySelector(`script[src="${TURNSTILE_SCRIPT_URL}"]`)).toBeNull()
    expect(onToken).toHaveBeenLastCalledWith(null)
    view1.unmount()

    // Desmontar enquanto o script carrega e depois falhar nao deixa tag morta no document.head
    const view2 = renderWithI18n(
      <TurnstileWidget siteKey="sitekey-06" resetSignal={0} onToken={onToken} />,
    )
    const danglingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_URL}"]`,
    )
    expect(danglingScript).not.toBeNull()
    view2.unmount()
    act(() => {
      danglingScript!.dispatchEvent(new Event('error'))
    })
    expect(document.querySelector(`script[src="${TURNSTILE_SCRIPT_URL}"]`)).toBeNull()
  })
})
