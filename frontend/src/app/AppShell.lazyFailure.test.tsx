import { fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionStore } from '../features/auth'
import { setSessionContext } from '../shared/api/sessionContext'
import { openLocalDatabase } from '../shared/storage/localDatabase'
import { registerLocalWriteFlusher } from '../shared/storage/localSessionBridge'
import type { MeRead, SessionScope } from '../shared/types/account'
import { routeFetch } from '../test/fetchRoutes'
import { renderWithI18n } from '../test/i18n'
import { stubViewport } from '../test/viewport'
import { AppShell } from './AppShell'
import { navigate } from './navigationStore'
import { APP_PATHS } from './routes'

// O arquivo da página sumiu do servidor num deploy: o import rejeita.
vi.mock('../pages/Flashcards', () => {
  throw new Error('404')
})

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const account: MeRead = {
  display_name: 'Ana',
  locale: 'pt-BR',
  account_id: scope.accountId,
  session_id: scope.sessionId,
  email: 'ana@example.com',
  email_verified: true,
  offline_until: scope.offlineUntil,
}

beforeEach(async () => {
  stubViewport('desktop')
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  await (await openLocalDatabase()).activateSession(scope)
  setSessionContext({ scope, csrfToken: 'csrf' })
  routeFetch({})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

function openBrokenPage() {
  window.history.replaceState(null, '', APP_PATHS.flashcards)
  return renderWithI18n(<AppShell scope={scope} account={account} store={new SessionStore()} />)
}

const findReload = () => screen.findByRole('button', { name: 'Recarregar página' })

it('página cujo arquivo não baixou: oferece recarregar, sem violação de acessibilidade', async () => {
  const { container } = openBrokenPage()

  await findReload()
  expect(screen.getByTestId('app-error-boundary')).toHaveTextContent('Recarregue a página')
  expect((await axe.run(container)).violations).toEqual([])
})

it('sair e voltar não resolve: o `lazy` guarda a rejeição', async () => {
  openBrokenPage()
  await findReload()

  navigate(APP_PATHS.campaigns)
  await waitFor(() => expect(screen.queryByTestId('app-error-boundary')).toBeNull())
  navigate(APP_PATHS.flashcards)
  expect(await findReload()).toBeVisible()
})

it('com um rascunho por gravar, só recarrega depois dele, uma vez por clique', async () => {
  openBrokenPage()
  await findReload()

  let finishSaving: (() => void) | null = null
  let pending = true
  const stop = registerLocalWriteFlusher(scope, {
    flush: () =>
      new Promise<void>((resolve) => {
        finishSaving = () => {
          pending = false
          resolve()
        }
      }),
    hasPendingWrites: () => pending,
  })
  const reload = vi.fn()
  vi.stubGlobal('location', {
    pathname: APP_PATHS.flashcards,
    search: '',
    hash: '',
    reload,
  })
  fireEvent.click(screen.getByRole('button', { name: 'Recarregar página' }))
  expect(await screen.findByText('Salvando seu trabalho antes de atualizar…')).toBeVisible()
  // Qualquer atualização de rota ou leitura de `window.location` durante o
  // reload pendente não pode quebrar por ausência de `pathname`.
  window.dispatchEvent(new PopStateEvent('popstate'))
  expect(window.location.pathname).toBe(APP_PATHS.flashcards)
  await waitFor(() => expect(finishSaving).not.toBeNull())
  expect(reload).not.toHaveBeenCalled()

  finishSaving!()
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  stop()
})
