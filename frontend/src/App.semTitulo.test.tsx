import { fireEvent, screen } from '@testing-library/react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, expect, it, vi } from 'vitest'
import App from './App'
import { SessionStore } from './features/auth'
import { routeFetch } from './test/fetchRoutes'
import { renderWithI18n } from './test/i18n'
import { stubViewport } from './test/viewport'

// Campanhas sem o titulo de nivel 1: o foco pos-navegacao nao acha alvo.
vi.mock('./pages/Campaigns', () => ({ Campaigns: () => <p data-testid="campaigns-stub" /> }))
vi.mock('./pages/Headquarters', () => ({ Headquarters: () => <p data-testid="hq-stub" /> }))

afterEach(() => {
  vi.unstubAllGlobals()
})

it('navegar para uma area sem titulo no DOM nao lança e a area abre', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  window.history.replaceState(null, '', '/headquarters')
  stubViewport('desktop')
  routeFetch({
    'GET /api/me': () =>
      Response.json({
        display_name: 'Estudante',
        locale: 'pt-BR',
        account_id: '11111111-1111-4111-8111-111111111111',
        session_id: '22222222-2222-4222-8222-222222222222',
        email: 'estudante@example.com',
        email_verified: true,
        offline_until: '2035-01-01T00:00:00Z',
      }),
    'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-sem-titulo' }),
  })
  renderWithI18n(<App store={new SessionStore()} />)

  fireEvent.click(await screen.findByTestId('nav-campaigns', undefined, { timeout: 5000 }))

  expect(await screen.findByTestId('campaigns-stub')).toBeInTheDocument()
  expect(screen.getByTestId('nav-campaigns')).toHaveAttribute('aria-current', 'page')
})
