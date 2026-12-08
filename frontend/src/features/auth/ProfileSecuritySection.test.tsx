import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { getSessionContext, setSessionContext } from '../../shared/api/sessionContext'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import type { MeRead, SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import * as authApi from './api'
import { ProfileSecuritySection, SessionStore } from './index'

const scopeA: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const accountA: MeRead = {
  display_name: 'Estudante',
  locale: 'pt-BR',
  account_id: scopeA.accountId,
  session_id: scopeA.sessionId,
  email: 'pessoa@example.com',
  email_verified: true,
  offline_until: '2035-01-01T00:00:00Z',
}

let db: LocalDatabase

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openLocalDatabase()
  await db.activateSession(scopeA)
  setSessionContext({ scope: scopeA, csrfToken: 'csrf-old' })
})

afterEach(() => {
  db.close()
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('ProfileSecuritySection', () => {
  it('atualiza display_name via PATCH /api/me e reflete no SessionStore mantendo acessibilidade', async () => {
    const store = new SessionStore(() => Promise.resolve(db))
    routeFetch({
      'GET /api/me': () => Response.json(accountA),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-old' }),
      'PATCH /api/me': () => Response.json({ display_name: 'Novo Nome', locale: 'pt-BR' }),
    })
    const activeScope = await store.bootstrap()

    const view = renderWithI18n(
      <ProfileSecuritySection
        scope={activeScope}
        account={store.getSnapshot().account}
        store={store}
      />,
    )

    expect(screen.getByTestId('auth-profile-email')).toHaveTextContent('pessoa@example.com')
    expect(screen.getByTestId('profile-display-name-input')).toHaveValue('Estudante')
    expect(screen.getByTestId('password-revocation-warning')).toHaveTextContent(
      /todas as outras sessões ativas/,
    )
    expect((await axe.run(view.container)).violations).toEqual([])

    // Validação local: vazio, NUL e > 80 caracteres
    fireEvent.change(screen.getByTestId('profile-display-name-input'), { target: { value: '   ' } })
    fireEvent.submit(screen.getByTestId('auth-profile-form'))
    expect(screen.getByText('Informe como deseja ser chamado.')).toBeVisible()

    for (const invalidName of ['a\u0000b', 'a\tb', 'a\x7fb']) {
      fireEvent.change(screen.getByTestId('profile-display-name-input'), {
        target: { value: invalidName },
      })
      fireEvent.submit(screen.getByTestId('auth-profile-form'))
      expect(screen.getByText(/Remova caracteres inválidos/)).toBeVisible()
    }

    fireEvent.change(screen.getByTestId('profile-display-name-input'), {
      target: { value: 'x'.repeat(81) },
    })
    fireEvent.submit(screen.getByTestId('auth-profile-form'))
    expect(screen.getByText(/no máximo 80 caracteres/)).toBeVisible()

    // Envio válido
    fireEvent.change(screen.getByTestId('profile-display-name-input'), {
      target: { value: '  Novo Nome  ' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('auth-profile-form'))
    })

    expect(screen.getByTestId('profile-save-status')).toHaveTextContent(
      'Nome de exibição atualizado.',
    )
    expect(store.getSnapshot().account?.display_name).toBe('Novo Nome')
  })

  it('troca senha via POST /api/auth/password/change, avisa revogação e atualiza CSRF sem invalidar sessão', async () => {
    const store = new SessionStore(() => Promise.resolve(db))
    let mode: 'wrong' | 'rejected' | 'ok' = 'wrong'
    let revokedReturn = 2
    const fetchMock = routeFetch({
      'GET /api/me': () => Response.json(accountA),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-old' }),
      'POST /api/auth/password/change': () => {
        if (mode === 'wrong') {
          return Response.json({ code: 'invalid_credentials', detail: 'bad' }, { status: 401 })
        }
        if (mode === 'rejected') {
          return Response.json({ code: 'validation', detail: 'same' }, { status: 422 })
        }
        return Response.json({
          status: 'ok',
          revoked_sessions: revokedReturn,
          csrf_token: `csrf-rotated-${String(revokedReturn)}`,
        })
      },
      'PATCH /api/me': () => Response.json({ display_name: 'Ana', locale: 'pt-BR' }),
    })
    const activeScope = await store.bootstrap()
    const onPasswordChanged = vi.fn()

    renderWithI18n(
      <ProfileSecuritySection
        scope={activeScope}
        account={store.getSnapshot().account}
        store={store}
        onPasswordChanged={onPasswordChanged}
      />,
    )

    // Validação local: vazio e igual à senha atual
    fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    expect(screen.getByText('Informe sua senha atual.')).toBeVisible()
    expect(screen.getByText('Informe sua senha.')).toBeVisible()

    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'SenhaAtual😀!1' },
    })
    fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    expect(screen.getByText(/Use apenas caracteres ASCII padrão na senha/)).toBeVisible()

    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'SenhaAtualForte!1' },
    })
    fireEvent.change(screen.getByTestId('security-new-password'), {
      target: { value: 'SenhaAtualForte!1' },
    })
    fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    expect(screen.getByText(/diferente da senha atual/)).toBeVisible()

    // 401 senha atual incorreta
    fireEvent.change(screen.getByTestId('security-new-password'), {
      target: { value: 'NovaSenhaForte!1' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    })
    expect(await screen.findByTestId('security-password-error')).toHaveTextContent(
      'A senha atual está incorreta.',
    )
    expect(screen.getByTestId('security-current-password')).toHaveValue('')
    expect(screen.getByTestId('security-new-password')).toHaveValue('')

    // 422 senha rejeitada
    mode = 'rejected'
    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'SenhaAtual😀!1' },
    })
    fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    expect(screen.getByText(/Use apenas caracteres ASCII padrão na senha/)).toBeVisible()

    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'SenhaAtualForte!1' },
    })
    fireEvent.change(screen.getByTestId('security-new-password'), {
      target: { value: 'NovaSenhaForte!1' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    })
    expect(await screen.findByTestId('security-password-error')).toHaveTextContent(
      /A nova senha não foi aceita/,
    )

    // Sucesso (2 sessões revogadas -> plural + CSRF rotacionado)
    mode = 'ok'
    revokedReturn = 2
    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'SenhaAtual😀!1' },
    })
    fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    expect(screen.getByText(/Use apenas caracteres ASCII padrão na senha/)).toBeVisible()

    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'SenhaAtualForte!1' },
    })
    fireEvent.change(screen.getByTestId('security-new-password'), {
      target: { value: 'NovaSenhaForte!2' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    })

    expect(screen.getByTestId('security-password-status')).toHaveTextContent(
      'Senha alterada e 2 outras sessões encerradas.',
    )
    expect(onPasswordChanged).toHaveBeenCalledWith(2)
    expect(getSessionContext().csrfToken).toBe('csrf-rotated-2')
    expect(screen.getByTestId('security-current-password')).toHaveValue('')
    expect(screen.getByTestId('security-new-password')).toHaveValue('')

    // Próxima mutação envia o novo X-CSRF-Token
    fireEvent.change(screen.getByTestId('profile-display-name-input'), {
      target: { value: 'Ana' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('auth-profile-form'))
    })
    const patchCalls = requestsTo(fetchMock, 'PATCH /api/me')
    expect(new Headers(patchCalls[0].headers).get('X-CSRF-Token')).toBe('csrf-rotated-2')
  })

  it('funciona sem store (atualiza updateCsrfToken direto), trata erro 422/429/rede, activity e offline', async () => {
    let patchMode: '422' | '500' = '422'
    let pwdMode: '429' | 'ok' = '429'
    const fetchMock = routeFetch({
      'PATCH /api/me': () =>
        patchMode === '422'
          ? Response.json({ detail: 'bad' }, { status: 422 })
          : Response.json({ detail: 'err' }, { status: 500 }),
      'POST /api/auth/password/change': () =>
        pwdMode === '429'
          ? Response.json({ detail: 'limit' }, { status: 429 })
          : Response.json({ status: 'ok', revoked_sessions: 0, csrf_token: 'csrf-standalone' }),
    })

    renderWithI18n(<ProfileSecuritySection scope={scopeA} />, { locale: 'en' })

    fireEvent.change(screen.getByTestId('profile-display-name-input'), {
      target: { value: 'Bob' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('auth-profile-form'))
    })
    expect(await screen.findByTestId('profile-save-error')).toHaveTextContent(
      /Could not validate the display name/,
    )

    patchMode = '500'
    await act(async () => {
      fireEvent.submit(screen.getByTestId('auth-profile-form'))
    })
    expect(await screen.findByTestId('profile-save-error')).toHaveTextContent(
      /Could not complete the request/,
    )

    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'CurrentPassForte!1' },
    })
    fireEvent.change(screen.getByTestId('security-new-password'), {
      target: { value: 'NewPassForte!1' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    })
    expect(await screen.findByTestId('security-password-error')).toHaveTextContent(
      /Too many attempts/,
    )

    pwdMode = 'ok'
    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'CurrentPassForte!1' },
    })
    fireEvent.change(screen.getByTestId('security-new-password'), {
      target: { value: 'NewPassForte!1' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    })
    expect(screen.getByTestId('security-password-status')).toHaveTextContent(
      'Password updated. No other sessions needed to be signed out.',
    )
    expect(getSessionContext().csrfToken).toBe('csrf-standalone')
    expect(jsonBody(requestsTo(fetchMock, 'POST /api/auth/password/change')[0])).toEqual({
      current_password: 'CurrentPassForte!1',
      new_password: 'NewPassForte!1',
    })

    // tryStart() bloqueado + eventos online/offline
    const snap: ActivitySnapshot = { revision: 0, busy: false, frozen: false }
    const blockedActivity: ActivityPort = {
      getSnapshot: () => snap,
      subscribe: () => () => undefined,
      tryStart: () => null,
      tryFreeze: () => null,
    }
    const blockedView = renderWithI18n(
      <ProfileSecuritySection scope={scopeA} account={accountA} activity={blockedActivity} />,
    )
    const inputs = screen.getAllByTestId('profile-display-name-input')
    fireEvent.change(inputs[1], { target: { value: 'Carlos' } })
    fireEvent.submit(screen.getAllByTestId('auth-profile-form')[1])
    expect(await screen.findByText(/Não foi possível concluir a solicitação/)).toBeVisible()

    fireEvent.change(screen.getAllByTestId('security-current-password')[1], {
      target: { value: 'CurrentPassForte!1' },
    })
    fireEvent.change(screen.getAllByTestId('security-new-password')[1], {
      target: { value: 'NewPassForte!1' },
    })
    fireEvent.submit(screen.getAllByTestId('auth-password-change-form')[1])
    await waitFor(() => {
      expect(screen.getAllByTestId('security-password-error')).toHaveLength(1)
    })

    // Offline desabilita submissão
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(screen.getAllByTestId('profile-save-submit')[1]).toBeDisabled()
    blockedView.unmount()
  })

  it('cobre guards de duplo submit, unmount em voo e readOnly', async () => {
    let resolveProfile!: (res: Response) => void
    let rejectProfile!: (err: unknown) => void
    let rejectPassword!: (err: unknown) => void
    let resolvePassword!: (res: Response) => void
    let profileAttempt = 0
    let passwordAttempt = 0
    routeFetch({
      'PATCH /api/me': () =>
        ++profileAttempt === 1
          ? new Promise<Response>((resolve) => {
              resolveProfile = resolve
            })
          : new Promise<Response>((_, reject) => {
              rejectProfile = reject
            }),
      'POST /api/auth/password/change': () => {
        passwordAttempt++
        if (passwordAttempt === 1) {
          return new Promise<Response>((resolve) => {
            resolvePassword = resolve
          })
        }
        if (passwordAttempt === 2) {
          return new Promise<Response>((_, reject) => {
            rejectPassword = reject
          })
        }
        return Response.json({ detail: 'server error' }, { status: 500 })
      },
    })

    const view = renderWithI18n(<ProfileSecuritySection scope={scopeA} account={accountA} />)
    fireEvent.submit(screen.getByTestId('auth-profile-form'))
    fireEvent.submit(screen.getByTestId('auth-profile-form'))
    expect(screen.getByTestId('profile-save-submit')).toHaveAttribute('aria-busy', 'true')
    view.unmount()
    await act(async () => {
      resolveProfile(Response.json({ display_name: 'X', locale: 'pt-BR' }))
    })

    const viewErr = renderWithI18n(<ProfileSecuritySection scope={scopeA} account={accountA} />)
    fireEvent.submit(screen.getByTestId('auth-profile-form'))
    viewErr.unmount()
    await act(async () => {
      rejectProfile(new TypeError('offline'))
    })

    const view2 = renderWithI18n(<ProfileSecuritySection scope={scopeA} account={accountA} />)
    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'CurrentPassForte!1' },
    })
    fireEvent.change(screen.getByTestId('security-new-password'), {
      target: { value: 'NewPassForte!1' },
    })
    fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    view2.unmount()
    await act(async () => {
      resolvePassword(Response.json({ status: 'ok', revoked_sessions: 1, csrf_token: 'c' }))
    })

    const view2Err = renderWithI18n(<ProfileSecuritySection scope={scopeA} account={accountA} />)
    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'CurrentPassForte!1' },
    })
    fireEvent.change(screen.getByTestId('security-new-password'), {
      target: { value: 'NewPassForte!1' },
    })
    fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    view2Err.unmount()
    await act(async () => {
      rejectPassword(new TypeError('offline'))
    })

    // 500 e erro não-ApiError em changePassword
    const viewErr500 = renderWithI18n(<ProfileSecuritySection scope={scopeA} account={accountA} />)
    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'CurrentPassForte!1' },
    })
    fireEvent.change(screen.getByTestId('security-new-password'), {
      target: { value: 'NewPassForte!1' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    })
    expect(await screen.findByTestId('security-password-error')).toBeVisible()

    vi.spyOn(authApi, 'changePassword').mockRejectedValueOnce(new Error('unexpected'))
    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'CurrentPassForte!1' },
    })
    fireEvent.change(screen.getByTestId('security-new-password'), {
      target: { value: 'NewPassForte!1' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    })
    expect(await screen.findByTestId('security-password-error')).toBeVisible()

    for (const err of [
      new ApiError('bad', 400, 'password_not_configured'),
      new ApiError('bad', 400, 'invalid_auth_token'),
      new ApiError('bad', 400, 'invalid_credentials'),
      new ApiError('bad', 400, 'weak_password'),
    ]) {
      vi.spyOn(authApi, 'changePassword').mockRejectedValueOnce(err)
      fireEvent.change(screen.getByTestId('security-current-password'), {
        target: { value: 'CurrentPassForte!1' },
      })
      fireEvent.change(screen.getByTestId('security-new-password'), {
        target: { value: 'NewPassForte!1' },
      })
      await act(async () => {
        fireEvent.submit(screen.getByTestId('auth-password-change-form'))
      })
      expect(await screen.findByTestId('security-password-error')).toBeVisible()
    }
    viewErr500.unmount()

    // readOnly desabilita e ignora submit direto
    renderWithI18n(<ProfileSecuritySection scope={scopeA} account={accountA} readOnly />)
    expect(screen.getByTestId('profile-save-submit')).toBeDisabled()
    fireEvent.submit(screen.getByTestId('auth-profile-form'))
    fireEvent.submit(screen.getByTestId('auth-password-change-form'))
  })
})
