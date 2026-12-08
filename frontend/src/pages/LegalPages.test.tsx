import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_PATHS } from '../app/routes'
import { renderWithI18n } from '../test/i18n'
import { LEGAL_HEADING_ID } from './headings'
import { PrivacyPolicyPage, TermsOfUsePage } from './LegalPages'

describe('LegalPages', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', APP_PATHS.privacy)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('PrivacyPolicyPage renderiza conteudo completo, contato LGPD e botao voltar ao login quando anonimo', () => {
    const onNavigate = vi.fn()
    renderWithI18n(<PrivacyPolicyPage authenticated={false} onNavigate={onNavigate} />)

    expect(screen.getByTestId('privacy-page')).toBeVisible()
    const heading = screen.getByRole('heading', { level: 1, name: 'Política de Privacidade' })
    expect(heading).toHaveAttribute('id', LEGAL_HEADING_ID)
    expect(heading).toHaveAttribute('tabindex', '-1')

    expect(screen.getByText(/Google API Services User Data Policy/)).toBeVisible()
    expect(screen.getByText(/Groq Free/)).toBeVisible()
    expect(screen.getByText(/openai\/gpt-oss-20b/)).toBeVisible()
    expect(screen.getByText(/Zoho Mail/)).toBeVisible()
    expect(screen.getByText(/IndexedDB/)).toBeVisible()
    expect(screen.getByRole('link', { name: 'avisos@kairyaquest.io' })).toHaveAttribute(
      'href',
      'mailto:avisos@kairyaquest.io',
    )

    const backLink = screen.getByRole('link', { name: 'Voltar ao login' })
    expect(backLink).toHaveAttribute('href', APP_PATHS.login)
    expect(backLink.className).toContain('min-h-11')

    // Clique com modificador nao chama onNavigate
    fireEvent.click(backLink, { metaKey: true })
    expect(onNavigate).not.toHaveBeenCalled()

    // Clique primario navega para login e para /terms
    fireEvent.click(backLink)
    expect(onNavigate).toHaveBeenCalledWith(APP_PATHS.login)

    const termsLink = screen.getByRole('link', { name: 'Termos de Uso' })
    expect(termsLink).toHaveAttribute('href', APP_PATHS.terms)
    fireEvent.click(termsLink)
    expect(onNavigate).toHaveBeenCalledWith(APP_PATHS.terms)
  })

  it('TermsOfUsePage renderiza em ingles e exibe Voltar ao aplicativo quando autenticado', () => {
    const onNavigate = vi.fn()
    renderWithI18n(<TermsOfUsePage authenticated onNavigate={onNavigate} />, { locale: 'en' })

    expect(screen.getByTestId('terms-page')).toBeVisible()
    expect(screen.getByRole('heading', { level: 1, name: 'Terms of Use' })).toBeVisible()
    expect(screen.getByText(/Groq Free \(openai\/gpt-oss-20b\)/)).toBeVisible()
    expect(screen.getByText(/Zoho Mail/)).toBeVisible()
    expect(screen.getByText(/IndexedDB/)).toBeVisible()

    const backLink = screen.getByRole('link', { name: 'Back to app' })
    expect(backLink).toHaveAttribute('href', APP_PATHS.headquarters)
    fireEvent.click(backLink)
    expect(onNavigate).toHaveBeenCalledWith(APP_PATHS.headquarters)

    const privacyLink = screen.getByRole('link', { name: 'Privacy Policy' })
    expect(privacyLink).toHaveAttribute('href', APP_PATHS.privacy)
    fireEvent.click(privacyLink)
    expect(onNavigate).toHaveBeenCalledWith(APP_PATHS.privacy)
  })

  it('alterna idioma localmente sem enviar PATCH /api/me e usa defaults ao omitir props', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    renderWithI18n(<PrivacyPolicyPage />)

    fireEvent.click(screen.getByRole('button', { name: 'EN, English' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible()
    expect(fetchSpy).not.toHaveBeenCalled()

    // Default onNavigate navega diretamente via navigationStore
    fireEvent.click(screen.getByRole('link', { name: 'Terms of Use' }))
    expect(window.location.pathname).toBe(APP_PATHS.terms)

    cleanup()
    renderWithI18n(<TermsOfUsePage />)
    expect(screen.getByRole('link', { name: 'Voltar ao login' })).toHaveAttribute(
      'href',
      APP_PATHS.login,
    )
  })
})
