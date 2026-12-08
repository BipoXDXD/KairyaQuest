import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { APP_PATHS } from '../../app/routes'
import { renderWithI18n } from '../../test/i18n'
import { LegalFooterLinks } from './index'

describe('LegalFooterLinks', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', APP_PATHS.login)
  })

  afterEach(() => {
    cleanup()
  })

  it('renderiza links de privacidade e termos com alvos minimos e tokens semanticos em pt-BR', () => {
    renderWithI18n(<LegalFooterLinks />)

    const nav = screen.getByRole('navigation', { name: 'Documentos legais' })
    expect(nav).toBeVisible()

    const privacyLink = screen.getByRole('link', { name: 'Política de Privacidade' })
    const termsLink = screen.getByRole('link', { name: 'Termos de Uso' })

    expect(privacyLink).toHaveAttribute('href', APP_PATHS.privacy)
    expect(termsLink).toHaveAttribute('href', APP_PATHS.terms)

    for (const link of [privacyLink, termsLink]) {
      expect(link.className).toContain('min-h-11')
      expect(link.className).toContain('text-text-muted')
      expect(link.className).toContain('hover:text-text-primary')
      expect(link.className).toContain('focus-visible:outline-focus-ring')
    }
  })

  it('renderiza em ingles e navega via SPA apenas no clique primario sem modificadores', () => {
    renderWithI18n(<LegalFooterLinks />, { locale: 'en' })

    expect(screen.getByRole('navigation', { name: 'Legal documents' })).toBeVisible()
    const privacyLink = screen.getByRole('link', { name: 'Privacy Policy' })
    const termsLink = screen.getByRole('link', { name: 'Terms of Use' })

    // Clique com modificador (Ctrl/Cmd) nao intercepta a navegacao SPA
    fireEvent.click(privacyLink, { ctrlKey: true })
    expect(window.location.pathname).toBe(APP_PATHS.login)

    // Clique primario intercepta e navega para /privacy e /terms
    fireEvent.click(privacyLink)
    expect(window.location.pathname).toBe(APP_PATHS.privacy)

    fireEvent.click(termsLink)
    expect(window.location.pathname).toBe(APP_PATHS.terms)
  })
})
