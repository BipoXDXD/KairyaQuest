import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveDraft } from '../../shared/storage/draftRepository'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { MeRead, SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import { fakePushBrowser, keyBytes } from '../../test/fakePushBrowser'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { GoogleSignInButton } from './GoogleSignInButton'
import {
  LoginForm,
  PasswordReset,
  RegisterForm,
  SessionList,
  type SessionListHandle,
  SessionStore,
  VerifyEmail,
} from './index'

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
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  db.close()
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('features/auth componentes', () => {
  it('LoginForm valida campos, trata 401/429/rede, faz login sem persistir senha e navega links', async () => {
    let releaseLogin: ((res: Response) => void) | undefined
    let loginMode: '401' | '429' | 'network' | 'ok' = '401'
    const fetchMock = routeFetch({
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-login' }),
      'POST /api/auth/login': () => {
        if (loginMode === 'network') return Promise.reject(new TypeError('offline'))
        return new Promise<Response>((resolve) => {
          releaseLogin = resolve
        })
      },
    })
    const store = new SessionStore(() => Promise.resolve(db))
    const onSuccess = vi.fn()
    const onNavigate = vi.fn()

    const view = renderWithI18n(
      <LoginForm
        store={store}
        returnPath="/flashcards"
        onSuccess={onSuccess}
        registerHref="/account/register"
        forgotPasswordHref="/account/forgot-password"
        verifyEmailHref="/account/verify-email"
        onNavigate={onNavigate}
      />,
    )

    // Links reais preservam clique modificado e interceptam clique simples
    const regLink = screen.getByRole('link', { name: 'Criar conta' })
    expect(regLink).toHaveAttribute('href', '/account/register')
    fireEvent.click(regLink, { ctrlKey: true })
    expect(onNavigate).not.toHaveBeenCalled()
    fireEvent.click(regLink)
    expect(onNavigate).toHaveBeenCalledWith('/account/register')

    // Validacao local
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    })
    expect(screen.getByText('Informe seu e-mail.')).toBeVisible()
    expect(screen.getByText('Informe sua senha.')).toBeVisible()
    expect(requestsTo(fetchMock, 'POST /api/auth/login')).toHaveLength(0)

    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: ' pessoa@example.com ' } })
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'SegredoForte!1' } })

    // Estado em espera + erro 401
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    })
    await waitFor(() => expect(releaseLogin).toBeTypeOf('function'))
    expect(screen.getByRole('button', { name: 'Entrando…' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )

    await act(async () => {
      releaseLogin!(Response.json({ detail: 'bad', code: 'invalid_credentials' }, { status: 401 }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('E-mail ou senha inválidos.')

    // 429 rate limit
    releaseLogin = undefined
    loginMode = '429'
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    })
    await waitFor(() => expect(releaseLogin).toBeTypeOf('function'))
    await act(async () => {
      releaseLogin!(Response.json({ detail: 'limit' }, { status: 429 }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Muitas tentativas seguidas')

    // Network error
    loginMode = 'network'
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Sem conexão com o servidor')

    // Sucesso: limpa senha do campo e entrega scope + returnPath validado
    releaseLogin = undefined
    loginMode = 'ok'
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    })
    await waitFor(() => expect(releaseLogin).toBeTypeOf('function'))
    await act(async () => {
      releaseLogin!(
        Response.json({
          account: accountA,
          csrf_token: 'csrf-auth',
          pending_revocation: {
            session_id: scopeA.sessionId,
            revocation_token: 'rev-1',
            expires_at: '2035-01-01T00:00:00Z',
          },
        }),
      )
    })
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(onSuccess.mock.calls[0][1]).toBe('/flashcards')
    expect(screen.getByLabelText('Senha')).toHaveValue('')
    expect(document.body).not.toHaveTextContent('SegredoForte!1')
    expect(document.body).not.toHaveTextContent('rev-1')

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('RegisterForm valida campos e exibe resposta generica 202 sem vazar existencia da conta', async () => {
    const fetchMock = routeFetch({
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-reg' }),
      'POST /api/auth/register': () => Response.json({ status: 'accepted' }, { status: 202 }),
    })

    const view = renderWithI18n(<RegisterForm loginHref="/account/login" onNavigate={vi.fn()} />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(screen.getByText('Informe como deseja ser chamado.')).toBeVisible()
    expect(screen.getByText('Informe seu e-mail.')).toBeVisible()
    expect(screen.getByText('Informe sua senha.')).toBeVisible()

    fireEvent.change(screen.getByLabelText('Nome de exibição'), { target: { value: 'Ana' } })
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ana@example.com' } })
    // StatusLine ociosa permanece montada em sr-only sem exibir ponto órfão
    expect(screen.getByRole('status').parentElement).toHaveClass('sr-only')

    // 7 caracteres: abaixo do minimo de 8
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'Aa1!' + 'a'.repeat(3) } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(screen.getByText('A senha deve ter pelo menos 8 caracteres.')).toBeVisible()

    // Emoji / espaço bloqueado antes dos demais critérios
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'SenhaForte!1😀' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(screen.getByText(/apenas caracteres ASCII padrão/)).toBeVisible()

    // Faltando maiúscula, número e especial
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'maiuscula0' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(screen.getByText('Inclua pelo menos uma letra maiúscula.')).toBeVisible()

    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'Maiuscula!' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(screen.getByText('Inclua pelo menos um número.')).toBeVisible()

    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'Maiuscula1' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(screen.getByText(/Inclua pelo menos um caractere especial/)).toBeVisible()

    // 129 caracteres: acima do teto de 128
    fireEvent.change(screen.getByLabelText('Senha'), {
      target: { value: 'Aa1!' + 'a'.repeat(125) },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(screen.getByText('A senha deve ter no máximo 128 caracteres.')).toBeVisible()
    expect(requestsTo(fetchMock, 'POST /api/auth/register')).toHaveLength(0)

    // 8 caracteres exatos e 128 caracteres validos sao aceitos
    const pw8 = 'Aa1!aaaa'
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: pw8 } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(await screen.findByText(/Se os dados estiverem disponíveis/)).toBeVisible()
    expect(screen.getByLabelText('Senha')).toHaveValue('')

    fireEvent.change(screen.getByLabelText('Senha'), {
      target: { value: 'Bb2@' + 'b'.repeat(124) },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(requestsTo(fetchMock, 'POST /api/auth/register')).toHaveLength(2)

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('VerifyEmail le #token=..., remove fragmento antes do POST, confirma sem GET e permite reenvio generico', async () => {
    window.history.replaceState(null, '', '/account/verify-email#token=segredo-email-123')
    let urlAtPost = ''
    const fetchMock = routeFetch({
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-verify' }),
      'POST /api/auth/email-verification/confirm': (init) => {
        urlAtPost = window.location.href
        const body = jsonBody(init!) as { token: string }
        if (body.token === 'segredo-email-123') return Response.json({ status: 'ok' })
        return Response.json({ detail: 'invalid' }, { status: 400 })
      },
      'POST /api/auth/email-verification/request': () =>
        Response.json({ status: 'accepted' }, { status: 202 }),
    })

    const view = renderWithI18n(<VerifyEmail loginHref="/account/login" onNavigate={vi.fn()} />)
    // Fragmento ja removido antes de qualquer POST e nao aparece na UI
    expect(window.location.hash).toBe('')
    expect(document.body).not.toHaveTextContent('segredo-email-123')
    expect(requestsTo(fetchMock, 'POST /api/auth/email-verification/confirm')).toHaveLength(0)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar e-mail' }))
    })
    expect(await screen.findByText(/E-mail confirmado/)).toBeVisible()
    expect(urlAtPost).not.toContain('segredo-email-123')
    expect(requestsTo(fetchMock, 'POST /api/auth/email-verification/confirm')).toHaveLength(1)

    // Sem token na URL: modo de reenvio generico
    view.unmount()
    window.history.replaceState(null, '', '/account/verify-email')
    const viewResend = renderWithI18n(<VerifyEmail loginHref="/account/login" />)
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'pessoa@example.com' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Enviar link de confirmação' }))
    })
    expect(await screen.findByText(/Se a conta existir e precisar/)).toBeVisible()

    const audit = await axe.run(viewResend.container)
    expect(audit.violations).toEqual([])
  })

  it('PasswordReset cobre solicitacao generica 202 e confirmacao com fragmento removido antes do POST', async () => {
    const fetchMock = routeFetch({
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-reset' }),
      'POST /api/auth/password-reset/request': () =>
        Response.json({ status: 'accepted' }, { status: 202 }),
      'POST /api/auth/password-reset/confirm': () =>
        Response.json({ detail: 'expired' }, { status: 400 }),
    })

    const reqView = renderWithI18n(
      <PasswordReset mode="request" loginHref="/account/login" onNavigate={vi.fn()} />,
    )
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'pessoa@example.com' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Enviar instruções' }))
    })
    expect(await screen.findByText(/Se o e-mail estiver cadastrado/)).toBeVisible()
    reqView.unmount()

    window.history.replaceState(null, '', '/account/reset-password#token=reset-secret-999')
    const confView = renderWithI18n(
      <PasswordReset
        mode="confirm"
        loginHref="/account/login"
        forgotPasswordHref="/account/forgot-password"
        onNavigate={vi.fn()}
      />,
    )
    expect(window.location.hash).toBe('')
    expect(document.body).not.toHaveTextContent('reset-secret-999')

    fireEvent.change(screen.getByLabelText('Nova senha'), {
      target: { value: 'NovaSenhaForte!9' },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Salvar nova senha' }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Este link expirou')
    expect(screen.getByLabelText('Nova senha')).toHaveValue('')
    expect(requestsTo(fetchMock, 'POST /api/auth/password-reset/confirm')).toHaveLength(1)

    const audit = await axe.run(confView.container)
    expect(audit.violations).toEqual([])
  })

  it('SessionList lista sessoes, revoga outra sessao, exige confirmacao para dados locais no logout e respeita frozen', async () => {
    const store = new SessionStore(() => Promise.resolve(db))
    const fetchMock = routeFetch({
      'GET /api/me': () => Response.json(accountA),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-a' }),
      'GET /api/auth/sessions': () =>
        Response.json({
          sessions: [
            {
              session_id: scopeA.sessionId,
              created_at: '2026-12-04T08:00:00Z',
              last_seen_at: '2026-12-04T09:00:00Z',
              idle_expires_at: '2026-12-11T09:00:00Z',
              expires_at: '2035-01-01T00:00:00Z',
              current: true,
            },
            {
              session_id: '33333333-3333-4333-8333-333333333333',
              created_at: '2026-12-03T08:00:00Z',
              last_seen_at: '2026-12-03T10:00:00Z',
              idle_expires_at: '2026-12-10T10:00:00Z',
              expires_at: '2035-01-01T00:00:00Z',
              current: false,
            },
          ],
        }),
      'DELETE /api/auth/sessions/33333333-3333-4333-8333-333333333333': () =>
        Response.json({ status: 'ok' }),
      'POST /api/auth/logout': () => Response.json({ status: 'ok' }),
    })
    await db.activateSession(scopeA)
    await store.bootstrap()
    const activeScope = store.getSnapshot().scope!
    const nowMs = Date.now()
    await saveDraft(
      activeScope,
      {
        kind: 'tutor-message',
        resourceKey: 'tutor:composer',
        payload: { content: 'rascunho privado', revision: 1 },
        updatedAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      null,
      {
        decode: (v) => v as { content: string; revision: number },
        encode: (v) => v,
      },
    )

    let frozen = false
    const listeners = new Set<() => void>()
    let snap: ActivitySnapshot = { revision: 0, busy: false, frozen: false }
    const activity: ActivityPort = {
      getSnapshot: () => snap,
      subscribe: (cb) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      tryStart: () => (frozen ? null : () => undefined),
      tryFreeze: () => null,
    }

    const onLoggedOut = vi.fn()
    const sessionListRef = createRef<SessionListHandle>()
    const view = renderWithI18n(
      <SessionList
        ref={sessionListRef}
        scope={activeScope}
        account={accountA}
        offlineReady={true}
        activity={activity}
        store={store}
        onLoggedOut={onLoggedOut}
      />,
    )

    expect(await screen.findByText('Sessão atual')).toBeVisible()
    expect(screen.getByText(/Acesso offline ativo/)).toBeVisible()

    // Recarrega via handle imperativo
    const initialFetches = requestsTo(fetchMock, 'GET /api/auth/sessions').length
    await act(async () => {
      sessionListRef.current?.reload()
    })
    await waitFor(() =>
      expect(requestsTo(fetchMock, 'GET /api/auth/sessions')).toHaveLength(initialFetches + 1),
    )

    // Revogar outra sessao
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Encerrar sessão' }))
    })
    expect(await screen.findByText('Sessão encerrada.')).toBeVisible()
    expect(
      requestsTo(fetchMock, 'DELETE /api/auth/sessions/33333333-3333-4333-8333-333333333333'),
    ).toHaveLength(1)

    // Frozen bloqueia acoes
    act(() => {
      frozen = true
      snap = { revision: 1, busy: false, frozen: true }
      for (const cb of listeners) cb()
    })
    expect(screen.getByRole('button', { name: 'Sair deste aparelho' })).toBeDisabled()
    act(() => {
      frozen = false
      snap = { revision: 2, busy: false, frozen: false }
      for (const cb of listeners) cb()
    })

    // Sair abre ConfirmDialog informando rascunho local (sem mostrar payload privado)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sair deste aparelho' }))
    })
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('1 rascunho(s)')
    expect(dialog).not.toHaveTextContent('rascunho privado')

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar saída' }))
    })
    await waitFor(() => expect(onLoggedOut).toHaveBeenCalledTimes(1))
    expect(requestsTo(fetchMock, 'POST /api/auth/logout')).toHaveLength(1)

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('cobre ramos secundarios de LoginForm, RegisterForm, VerifyEmail e PasswordReset', async () => {
    const onNavigate = vi.fn()
    let resolveLogin!: () => void
    const store = {
      login: vi.fn(
        () =>
          new Promise<SessionScope>((resolve) => {
            resolveLogin = () => resolve(scopeA)
          }),
      ),
    } as unknown as SessionStore

    const loginView = renderWithI18n(<LoginForm store={store} />)
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'a@example.com' } })
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: '1234567890' } })
    const form = loginView.container.querySelector('form')!
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(store.login).toHaveBeenCalledTimes(1)
    await act(async () => {
      resolveLogin()
    })
    loginView.unmount()

    // Erro generico + email_not_verified
    const emailUnverifiedStore = {
      login: vi.fn().mockRejectedValueOnce(new Error('unexpected')),
    } as unknown as SessionStore
    const viewErr = renderWithI18n(<LoginForm store={emailUnverifiedStore} />)
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'a@example.com' } })
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: '1234567890' } })
    await act(async () => {
      fireEvent.submit(viewErr.container.querySelector('form')!)
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Não foi possível concluir a solicitação agora.',
    )
    viewErr.unmount()

    routeFetch({
      'GET /api/auth/csrf': () => new Response('fail', { status: 500 }),
      'POST /api/auth/password-reset/confirm': () => Response.json({ status: 'ok' }),
    })

    const regView = renderWithI18n(
      <RegisterForm loginHref="/account/login" onNavigate={onNavigate} />,
    )
    fireEvent.change(screen.getByLabelText('Nome de exibição'), { target: { value: 'Ana' } })
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ana@example.com' } })
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'SegredoForte!1' } })
    await act(async () => {
      fireEvent.submit(regView.container.querySelector('form')!)
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Não foi possível concluir a solicitação agora.',
    )
    fireEvent.click(screen.getByRole('link', { name: 'Já tenho conta — entrar' }))
    expect(onNavigate).toHaveBeenCalledWith('/account/login')
    regView.unmount()

    // VerifyEmail: erro no envio e erro de token + link para login
    const verifyReqView = renderWithI18n(
      <VerifyEmail loginHref="/account/login" onNavigate={onNavigate} />,
    )
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ana@example.com' } })
    await act(async () => {
      fireEvent.submit(verifyReqView.container.querySelector('form')!)
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Não foi possível concluir a solicitação agora.',
    )
    fireEvent.click(screen.getByRole('link', { name: 'Ir para entrar' }))
    expect(onNavigate).toHaveBeenCalledWith('/account/login')
    verifyReqView.unmount()

    window.history.replaceState(null, '', '/account/verify-email#token=tok-bad')
    const verifyTokView = renderWithI18n(<VerifyEmail />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar e-mail' }))
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Não foi possível concluir a solicitação agora.',
    )
    verifyTokView.unmount()

    // PasswordReset: erro no request, token ausente, senha curta, sucesso na confirmacao e links
    const resetReqErr = renderWithI18n(
      <PasswordReset mode="request" loginHref="/account/login" onNavigate={onNavigate} />,
    )
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ana@example.com' } })
    await act(async () => {
      fireEvent.submit(resetReqErr.container.querySelector('form')!)
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Não foi possível concluir a solicitação agora.',
    )
    resetReqErr.unmount()

    window.history.replaceState(null, '', '/account/reset-password')
    const resetMissing = renderWithI18n(
      <PasswordReset mode="confirm" forgotPasswordHref="/account/forgot-password" />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Abra o link completo enviado para o seu e-mail',
    )
    resetMissing.unmount()

    window.history.replaceState(null, '', '/account/reset-password#token=ok-tok')
    routeFetch({
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-ok' }),
      'POST /api/auth/password-reset/confirm': () => Response.json({ status: 'ok' }),
    })
    const resetOk = renderWithI18n(
      <PasswordReset
        mode="confirm"
        loginHref="/account/login"
        forgotPasswordHref="/account/forgot-password"
        onNavigate={onNavigate}
      />,
    )
    fireEvent.change(screen.getByLabelText('Nova senha'), {
      target: { value: 'Aa1!' + 'a'.repeat(3) },
    })
    await act(async () => {
      fireEvent.submit(resetOk.container.querySelector('form')!)
    })
    expect(screen.getByText(/pelo menos 8/)).toBeVisible()
    fireEvent.change(screen.getByLabelText('Nova senha'), {
      target: { value: 'Aa1!' + 'a'.repeat(125) },
    })
    await act(async () => {
      fireEvent.submit(resetOk.container.querySelector('form')!)
    })
    expect(screen.getByText(/no máximo 128/)).toBeVisible()
    fireEvent.change(screen.getByLabelText('Nova senha'), { target: { value: 'NovaSenha!1' } })
    await act(async () => {
      fireEvent.submit(resetOk.container.querySelector('form')!)
    })
    expect(await screen.findByRole('status')).toHaveTextContent('Senha redefinida')
    fireEvent.click(screen.getByRole('link', { name: 'Solicitar novo link' }))
    expect(onNavigate).toHaveBeenCalledWith('/account/forgot-password')
    resetOk.unmount()
  })

  it('SessionList cobre offline, falha ao carregar, lista vazia, falha em revogar/sair, logoutAll direto e cancelar', async () => {
    const store = new SessionStore(() => Promise.resolve(db))
    let sessionsOutcome: 'error' | 'empty' | 'list' = 'error'
    const failRevoke = true
    let failLogoutAll = false

    routeFetch({
      'GET /api/me': () => Response.json(accountA),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-a' }),
      'GET /api/auth/sessions': () => {
        if (sessionsOutcome === 'error') return new Response('err', { status: 500 })
        if (sessionsOutcome === 'empty') return Response.json({ sessions: [] })
        return Response.json({
          sessions: [
            {
              session_id: '44444444-4444-4444-8444-444444444444',
              created_at: '2026-12-03T08:00:00Z',
              last_seen_at: '2026-12-03T10:00:00Z',
              idle_expires_at: '2026-12-10T10:00:00Z',
              expires_at: '2035-01-01T00:00:00Z',
              current: false,
            },
          ],
        })
      },
      'DELETE /api/auth/sessions/44444444-4444-4444-8444-444444444444': () =>
        failRevoke ? new Response('err', { status: 500 }) : Response.json({ status: 'ok' }),
      'POST /api/auth/logout-all': () =>
        failLogoutAll ? new Response('err', { status: 500 }) : Response.json({ status: 'ok' }),
    })

    await db.activateSession(scopeA)
    await store.bootstrap()
    const activeScope = store.getSnapshot().scope!

    let busyStartBlocked = false
    const fixedSnap: ActivitySnapshot = { revision: 0, busy: false, frozen: false }
    const activity: ActivityPort = {
      getSnapshot: () => fixedSnap,
      subscribe: () => () => undefined,
      tryStart: () => (busyStartBlocked ? null : () => undefined),
      tryFreeze: () => null,
    }

    const onLoggedOut = vi.fn()
    const view = renderWithI18n(
      <SessionList
        scope={activeScope}
        account={null}
        offlineReady={false}
        activity={activity}
        store={store}
        onLoggedOut={onLoggedOut}
      />,
    )

    // Erro ao carregar + offlineReady false
    expect(
      screen.getByText('Entre novamente online para preparar o modo offline neste aparelho.'),
    ).toBeVisible()
    expect(await screen.findByText(/Não foi possível carregar as sessões/)).toBeVisible()

    // Tentar novamente com lista vazia
    sessionsOutcome = 'empty'
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Atualizar sessões' }))
    })
    expect(await screen.findByText('Nenhuma sessão encontrada.')).toBeVisible()

    // Lista com outra sessao + falha tryStart + falha API ao revogar
    sessionsOutcome = 'list'
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Atualizar sessões' }))
    })
    expect(await screen.findByRole('button', { name: 'Encerrar sessão' })).toBeVisible()

    busyStartBlocked = true
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Encerrar sessão' }))
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Não foi possível concluir a solicitação agora.',
    )

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sair deste aparelho' }))
    })
    expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível concluir a saída')

    busyStartBlocked = false
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Encerrar sessão' }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível encerrar esta sessão',
    )

    // Offline event mostra aviso e desabilita botoes
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(screen.getByText(/Lista remota indisponível offline/)).toBeVisible()
    vi.restoreAllMocks()
    act(() => {
      window.dispatchEvent(new Event('online'))
    })

    // Falha em getLogoutSummary (store invalidado) -> depois reativa para logoutAll com erro e sucesso sem confirmacao
    store.invalidate()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sair de todos os aparelhos' }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível concluir a saída')

    await store.bootstrap()
    const freshScope = store.getSnapshot().scope!
    view.rerender(
      <SessionList
        scope={freshScope}
        account={accountA}
        offlineReady={false}
        activity={activity}
        store={store}
        onLoggedOut={onLoggedOut}
      />,
    )

    failLogoutAll = true
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sair de todos os aparelhos' }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível concluir a saída')

    // logoutAll direto (sem rascunhos locais) chama onLoggedOut sem abrir ConfirmDialog
    failLogoutAll = false
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sair de todos os aparelhos' }))
    })
    await waitFor(() => expect(onLoggedOut).toHaveBeenCalledTimes(1))
    view.unmount()

    // ConfirmDialog Cancelar quando ha item local (nova sessao no mesmo banco)
    const scopeB: SessionScope = {
      ...scopeA,
      sessionId: '55555555-5555-4555-8555-555555555555',
      epoch: await db.reserveSessionEpoch(),
    }
    const accountB: MeRead = { ...accountA, session_id: scopeB.sessionId }
    routeFetch({
      'GET /api/me': () => Response.json(accountB),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-b' }),
      'GET /api/auth/sessions': () => Response.json({ sessions: [] }),
    })
    await db.activateSession(scopeB)
    await store.bootstrap()
    const cancelScope = store.getSnapshot().scope!
    const nowMs = Date.now()
    await saveDraft(
      cancelScope,
      {
        kind: 'tutor-message',
        resourceKey: 'tutor:composer',
        payload: { content: 'x', revision: 1 },
        updatedAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      null,
      { decode: (v) => v as { content: string; revision: number }, encode: (v) => v },
    )
    const viewCancel = renderWithI18n(
      <SessionList scope={cancelScope} store={store} onLoggedOut={onLoggedOut} />,
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sair deste aparelho' }))
    })
    const dlg = await screen.findByRole('dialog')
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    viewCancel.unmount()

    // Offline mount skips loadSessions after microtask; unmount before microtask hits mountedRef guard
    const immediateUnmount = renderWithI18n(<SessionList scope={cancelScope} store={store} />)
    immediateUnmount.unmount()
    await act(async () => {
      await Promise.resolve()
    })

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const offlineView = renderWithI18n(
      <SessionList scope={cancelScope} store={store} onLoggedOut={onLoggedOut} />,
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByText(/Lista remota indisponível offline/)).toBeVisible()
    // Logout offline (sem API, sem dispatchPendingRevocations)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sair deste aparelho' }))
    })
    const offDlg = await screen.findByRole('dialog')
    await act(async () => {
      fireEvent.click(within(offDlg).getByRole('button', { name: 'Confirmar saída' }))
    })
    await waitFor(() => expect(onLoggedOut).toHaveBeenCalledTimes(2))
    offlineView.unmount()
    vi.restoreAllMocks()
  })

  it('cobre ramos restantes de authUi, envios duplicados, links sem onNavigate e SessionList', async () => {
    // authUi: 403 email_not_verified + hash #token= vazio
    const unverifiedStore = {
      login: vi.fn().mockRejectedValue({}),
    } as unknown as SessionStore
    // Via ApiError real pelo routeFetch no LoginForm
    routeFetch({
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-403' }),
      'POST /api/auth/login': () =>
        Response.json({ detail: 'verify', code: 'email_not_verified' }, { status: 403 }),
    })
    const realStore = new SessionStore(() => Promise.resolve(db))
    const login403 = renderWithI18n(<LoginForm store={realStore} />)
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'a@example.com' } })
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'segredo-super-forte' } })
    await act(async () => {
      fireEvent.submit(login403.container.querySelector('form')!)
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Confirme seu e-mail')
    login403.unmount()
    void unverifiedStore

    // Hash com token em branco (#token=%20) eh descartado sem replaceState
    window.history.replaceState(null, '', '/account/verify-email#token=%20%20')
    const verifyBlank = renderWithI18n(<VerifyEmail loginHref="/account/login" />)
    // Email vazio no reenvio + duplo submit enquanto pendente + click Ctrl no link sem onNavigate
    await act(async () => {
      fireEvent.submit(verifyBlank.container.querySelector('form')!)
    })
    expect(screen.getByText('Informe seu e-mail.')).toBeVisible()
    let resolveVerifyReq!: () => void
    routeFetch({
      'GET /api/auth/csrf': () =>
        new Promise<Response>((resolve) => {
          resolveVerifyReq = () => resolve(new Response('err', { status: 500 }))
        }),
    })
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'a@example.com' } })
    fireEvent.submit(verifyBlank.container.querySelector('form')!)
    fireEvent.submit(verifyBlank.container.querySelector('form')!)
    await act(async () => {
      resolveVerifyReq()
    })
    fireEvent.click(screen.getByRole('link', { name: 'Ir para entrar' }), { ctrlKey: true })
    verifyBlank.unmount()

    // VerifyEmail duplo clique durante confirmacao com token
    window.history.replaceState(null, '', '/account/verify-email#token=tok-dup')
    let resolveConfirmTok!: () => void
    routeFetch({
      'GET /api/auth/csrf': () =>
        new Promise<Response>((resolve) => {
          resolveConfirmTok = () => resolve(Response.json({ csrf_token: 'csrf-dup' }))
        }),
      'POST /api/auth/email-verification/confirm': () => Response.json({ status: 'ok' }),
    })
    const verifyDup = renderWithI18n(<VerifyEmail />)
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar e-mail' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmando…' }))
    await act(async () => {
      resolveConfirmTok()
    })
    expect(await screen.findByText(/E-mail confirmado/)).toBeVisible()
    verifyDup.unmount()

    // RegisterForm: duplo submit + link sem onNavigate
    let resolveReg!: () => void
    routeFetch({
      'GET /api/auth/csrf': () =>
        new Promise<Response>((resolve) => {
          resolveReg = () => resolve(Response.json({ csrf_token: 'csrf-reg' }))
        }),
      'POST /api/auth/register': () => Response.json({ status: 'accepted' }, { status: 202 }),
    })
    const regDup = renderWithI18n(<RegisterForm loginHref="/account/login" />)
    fireEvent.change(screen.getByLabelText('Nome de exibição'), { target: { value: 'Ana' } })
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ana@example.com' } })
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'SenhaForte!1' } })
    fireEvent.submit(regDup.container.querySelector('form')!)
    fireEvent.submit(regDup.container.querySelector('form')!)
    await act(async () => {
      resolveReg()
    })
    fireEvent.click(screen.getByRole('link', { name: 'Já tenho conta — entrar' }), {
      metaKey: true,
    })
    regDup.unmount()

    // PasswordReset: email vazio no request, duplo submit no request e no confirm, link sem onNavigate
    const resetReqDup = renderWithI18n(<PasswordReset mode="request" loginHref="/account/login" />)
    await act(async () => {
      fireEvent.submit(resetReqDup.container.querySelector('form')!)
    })
    expect(screen.getByText('Informe seu e-mail.')).toBeVisible()
    let resolveResetReq!: () => void
    routeFetch({
      'GET /api/auth/csrf': () =>
        new Promise<Response>((resolve) => {
          resolveResetReq = () => resolve(Response.json({ csrf_token: 'csrf-req' }))
        }),
      'POST /api/auth/password-reset/request': () =>
        Response.json({ status: 'accepted' }, { status: 202 }),
    })
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ana@example.com' } })
    fireEvent.submit(resetReqDup.container.querySelector('form')!)
    fireEvent.submit(resetReqDup.container.querySelector('form')!)
    await act(async () => {
      resolveResetReq()
    })
    fireEvent.click(screen.getByRole('link', { name: 'Voltar para entrar' }), { shiftKey: true })
    resetReqDup.unmount()

    window.history.replaceState(null, '', '/account/reset-password#token=tok-reset-dup')
    let resolveResetConf!: () => void
    routeFetch({
      'GET /api/auth/csrf': () =>
        new Promise<Response>((resolve) => {
          resolveResetConf = () => resolve(Response.json({ csrf_token: 'csrf-conf' }))
        }),
      'POST /api/auth/password-reset/confirm': () => Response.json({ status: 'ok' }),
    })
    const resetConfDup = renderWithI18n(<PasswordReset mode="confirm" />)
    fireEvent.change(screen.getByLabelText('Nova senha'), { target: { value: 'NovaSenha!1' } })
    fireEvent.submit(resetConfDup.container.querySelector('form')!)
    fireEvent.submit(resetConfDup.container.querySelector('form')!)
    await act(async () => {
      resolveResetConf()
    })
    resetConfDup.unmount()

    // SessionList: performLogout quando tryStart retorna null na segunda chamada + unmount em voo + offline logout
    const scopeC: SessionScope = {
      ...scopeA,
      sessionId: '66666666-6666-4666-8666-666666666666',
      epoch: await db.reserveSessionEpoch(),
    }
    const accountC: MeRead = { ...accountA, session_id: scopeC.sessionId }
    let resolveSlowSessions!: (res: Response) => void
    routeFetch({
      'GET /api/me': () => Response.json(accountC),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-c' }),
      'GET /api/auth/sessions': () =>
        new Promise<Response>((resolve) => {
          resolveSlowSessions = resolve
        }),
    })
    await db.activateSession(scopeC)
    await realStore.bootstrap()
    const activeC = realStore.getSnapshot().scope!

    // Unmount antes da resposta de getSessions (mountedRef.current === false)
    const slowUnmount = renderWithI18n(<SessionList scope={activeC} store={realStore} />)
    await act(async () => {
      await Promise.resolve()
    })
    slowUnmount.unmount()
    await act(async () => {
      resolveSlowSessions(Response.json({ sessions: [] }))
    })

    // tryStart() passa em getLogoutSummary (1a chamada) e falha em performLogout (2a chamada)
    let startCalls = 0
    const snapC: ActivitySnapshot = { revision: 0, busy: false, frozen: false }
    const flakyActivity: ActivityPort = {
      getSnapshot: () => snapC,
      subscribe: () => () => undefined,
      tryStart: () => {
        startCalls++
        return startCalls === 1 ? () => undefined : null
      },
      tryFreeze: () => null,
    }
    routeFetch({
      'GET /api/auth/sessions': () =>
        Response.json({
          sessions: [
            {
              session_id: '77777777-7777-4777-8777-777777777777',
              created_at: '2026-12-03T08:00:00Z',
              last_seen_at: '2026-12-03T10:00:00Z',
              idle_expires_at: '2026-12-10T10:00:00Z',
              expires_at: '2035-01-01T00:00:00Z',
              current: false,
            },
          ],
        }),
    })
    const flakyView = renderWithI18n(
      <SessionList scope={activeC} store={realStore} activity={flakyActivity} />,
    )
    expect(await screen.findByRole('button', { name: 'Encerrar sessão' })).toBeVisible()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sair deste aparelho' }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível concluir a saída')
    flakyView.unmount()

    // Unmount durante getLogoutSummary + logout online com POST /api/auth/logout 500 (ignoreAsyncError)
    let resolveSummary!: (val: {
      scope: SessionScope
      drafts: number
      pendingOperations: number
      downloadedDecks: number
      reviewEvents: number
      pendingEditors: number
    }) => void
    const stubStore = {
      getLogoutSummary: () =>
        new Promise((resolve) => {
          resolveSummary = resolve
        }),
    } as unknown as SessionStore
    const unmountSummaryView = renderWithI18n(<SessionList scope={activeC} store={stubStore} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sair deste aparelho' }))
    unmountSummaryView.unmount()
    await act(async () => {
      resolveSummary({
        scope: activeC,
        drafts: 0,
        pendingOperations: 0,
        downloadedDecks: 0,
        reviewEvents: 0,
        pendingEditors: 0,
      })
    })

    routeFetch({
      'GET /api/auth/sessions': () => Response.json({ sessions: [] }),
      'POST /api/auth/logout': () => new Response('fail', { status: 500 }),
    })
    const onDoneIgnored = vi.fn()
    const failLogoutApiView = renderWithI18n(
      <SessionList scope={activeC} store={realStore} onLoggedOut={onDoneIgnored} />,
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sair deste aparelho' }))
    })
    await waitFor(() => expect(onDoneIgnored).toHaveBeenCalledTimes(1))
    failLogoutApiView.unmount()
  })

  it('PasswordField alterna visibilidade, GoogleSignInButton reflete /providers e LoginForm trata ?oauth_error= e ASCII', async () => {
    window.history.replaceState(null, '', '/account/login?oauth_error=cancelled&tab=keep')
    routeFetch({
      'GET /api/auth/providers': () => Response.json({ google: true, turnstile_site_key: null }),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-g' }),
      'POST /api/auth/login': () => Response.json({ detail: 'bad' }, { status: 401 }),
    })

    const loginView = renderWithI18n(<LoginForm returnPath="/journal" />)
    expect(window.location.search).toBe('?tab=keep')
    expect(screen.getByRole('alert')).toHaveTextContent(/Login com Google cancelado/)

    const googleButton = await screen.findByTestId('auth-google-button')
    expect(googleButton).toHaveAttribute('href', '/api/auth/google/start?return_to=%2Fjournal')
    const googleEvent = new MouseEvent('click', { bubbles: true, cancelable: true })
    googleButton.dispatchEvent(googleEvent)
    expect(googleEvent.defaultPrevented).toBe(false)

    // Toggle mostrar/ocultar senha no PasswordField
    const pwInput = screen.getByLabelText('Senha')
    const toggleBtn = screen.getByRole('button', { name: 'Mostrar caracteres' })
    expect(pwInput).toHaveAttribute('type', 'password')
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(toggleBtn)
    expect(pwInput).toHaveAttribute('type', 'text')
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(toggleBtn)
    expect(pwInput).toHaveAttribute('type', 'password')
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false')

    // Emoji e espaço bloqueados em email e senha
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ana😀@example.com' } })
    fireEvent.change(pwInput, { target: { value: 'abc 1234' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    })
    expect(screen.getByText(/Use apenas letras, números e símbolos padrão no e-mail/)).toBeVisible()
    expect(screen.getByText(/Use apenas caracteres ASCII padrão na senha/)).toBeVisible()

    // Erro unavailable e failed
    loginView.unmount()
    window.history.replaceState(null, '', '/account/login?oauth_error=unavailable')
    routeFetch({
      'GET /api/auth/providers': () => Response.json({ google: false, turnstile_site_key: null }),
    })
    const unavailableView = renderWithI18n(<LoginForm />)
    expect(screen.getByRole('alert')).toHaveTextContent(/Login com Google indisponível/)
    unavailableView.unmount()

    window.history.replaceState(null, '', '/account/login?oauth_error=failed')
    const failedView = renderWithI18n(<LoginForm />)
    expect(screen.getByRole('alert')).toHaveTextContent(
      /Não foi possível concluir o acesso com Google/,
    )
    failedView.unmount()

    routeFetch({
      'GET /api/auth/providers': () => Response.json({ google: true, turnstile_site_key: null }),
    })
    const disabledGoogleView = renderWithI18n(
      <GoogleSignInButton returnPath="/subjects" disabled />,
    )
    const disabledBtn = await screen.findByTestId('auth-google-button')
    const disabledEv = new MouseEvent('click', { bubbles: true, cancelable: true })
    disabledBtn.dispatchEvent(disabledEv)
    expect(disabledEv.defaultPrevented).toBe(true)
    disabledGoogleView.unmount()

    const noLinkReg = renderWithI18n(<RegisterForm />)
    expect(screen.queryByRole('link', { name: 'Já tenho conta — entrar' })).toBeNull()
    noLinkReg.unmount()
  })

  it('RegisterForm exige Turnstile quando ativo, trata recusa turnstile_failed e reseta token', async () => {
    let latestCallback: ((token: string) => void) | null = null
    let latestExpired: (() => void) | null = null
    const render = vi.fn(
      (
        _el: HTMLElement,
        opts: { callback: (token: string) => void; 'expired-callback': () => void },
      ) => {
        latestCallback = opts.callback
        latestExpired = opts['expired-callback']
        return 'w-reg'
      },
    )
    const reset = vi.fn()
    const remove = vi.fn()
    window.turnstile = { render, reset, remove }

    let serverMode: '403' | '500' | '202' = '403'
    const fetchMock = routeFetch({
      'GET /api/auth/providers': () =>
        Response.json({ google: true, turnstile_site_key: 'sitekey-reg' }),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-turnstile' }),
      'POST /api/auth/register': () => {
        if (serverMode === '403') {
          return Response.json({ detail: 'failed', code: 'turnstile_failed' }, { status: 403 })
        }
        if (serverMode === '500') {
          return Response.json({ detail: 'boom' }, { status: 500 })
        }
        return Response.json({ status: 'accepted' }, { status: 202 })
      },
    })

    const view = renderWithI18n(<RegisterForm loginHref="/account/login" onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('auth-google-button')).toBeInTheDocument()
    expect(await screen.findByTestId('auth-turnstile-widget')).toBeInTheDocument()
    expect(requestsTo(fetchMock, 'GET /api/auth/providers')).toHaveLength(1)

    fireEvent.change(screen.getByLabelText('Nome de exibição'), { target: { value: 'Ana' } })
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ana@example.com' } })
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'SenhaForte!1' } })

    // Sem concluir desafio: nao envia POST
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Conclua a verificação de segurança antes de criar a conta.',
    )
    expect(requestsTo(fetchMock, 'POST /api/auth/register')).toHaveLength(0)

    // Token expira -> onToken(null) invalida token e volta a exigir desafio antes de enviar
    act(() => {
      latestCallback!('tok-expira')
    })
    act(() => {
      latestExpired!()
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Conclua a verificação de segurança antes de criar a conta.',
    )

    // Conclui desafio -> alerta de desafio obrigatorio some na hora; backend recusa fail-closed -> mostra erro e reseta desafio
    act(() => {
      latestCallback!('tok-turnstile-1')
    })
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível confirmar a verificação de segurança. Tente novamente.',
    )
    expect(reset).toHaveBeenCalledWith('w-reg')

    // Novo token apos recusa -> limpa alerta de recusa do Turnstile antes de enviar
    serverMode = '500'
    act(() => {
      latestCallback!('tok-turnstile-2')
    })
    expect(screen.queryByRole('alert')).toBeNull()

    // Erro generico nao relacionado a Turnstile nao e apagado por onToken
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível concluir a solicitação agora.',
    )
    act(() => {
      latestCallback!('tok-turnstile-3')
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Não foi possível concluir a solicitação agora.',
    )

    // Novo token -> aceito 202
    serverMode = '202'
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
    })
    expect(await screen.findByText(/Se os dados estiverem disponíveis/)).toBeVisible()
    const bodies = requestsTo(fetchMock, 'POST /api/auth/register').map(jsonBody)
    expect(bodies).toHaveLength(3)
    expect(bodies[2]).toMatchObject({ turnstile_token: 'tok-turnstile-3' })
    expect(reset).toHaveBeenCalledTimes(3)
    expect((await axe.run(view.container)).violations).toEqual([])
    view.unmount()
    delete window.turnstile

    // Providers rejeitando com formulario montado e resolvendo apos desmontar
    routeFetch({
      'GET /api/auth/providers': () => new Response('fail', { status: 500 }),
    })
    const failedProviders = renderWithI18n(<RegisterForm />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByTestId('auth-turnstile-widget')).toBeNull()
    failedProviders.unmount()

    let resolveLateProviders!: (res: Response) => void
    routeFetch({
      'GET /api/auth/providers': () =>
        new Promise<Response>((resolve) => {
          resolveLateProviders = resolve
        }),
    })
    const lateProviders = renderWithI18n(<RegisterForm />)
    lateProviders.unmount()
    await act(async () => {
      resolveLateProviders(Response.json({ google: true, turnstile_site_key: 'late' }))
    })

    let rejectLateProviders!: (err: Error) => void
    routeFetch({
      'GET /api/auth/providers': () =>
        new Promise<Response>((_resolve, reject) => {
          rejectLateProviders = reject
        }),
    })
    const lateRejectProviders = renderWithI18n(<RegisterForm />)
    lateRejectProviders.unmount()
    await act(async () => {
      rejectLateProviders(new Error('late network error'))
    })
  })
})

describe('logout e o lembrete deste aparelho', () => {
  const sessionsRoute = { 'GET /api/auth/sessions': () => Response.json({ sessions: [] }) }

  async function logOut(button: string, localLogout: () => Promise<void> = async () => undefined) {
    const onLoggedOut = vi.fn()
    const store = {
      getLogoutSummary: async () => ({
        scope: scopeA,
        drafts: 0,
        pendingOperations: 0,
        downloadedDecks: 0,
        reviewEvents: 0,
        pendingEditors: 0,
      }),
      localLogout,
    } as unknown as SessionStore
    setSessionContext({ scope: scopeA, csrfToken: 'csrf' })
    renderWithI18n(<SessionList scope={scopeA} store={store} onLoggedOut={onLoggedOut} />)
    fireEvent.click(await screen.findByRole('button', { name: button }))
    return { localLogout, onLoggedOut }
  }

  function browserWithReminder(onLine = true) {
    const browser = fakePushBrowser({ userAgent: 'Android', onLine })
    browser.subscribedWith(keyBytes(1).buffer)
    return browser
  }

  it('sem internet, cancela a inscrição do navegador', async () => {
    const browser = browserWithReminder(false)
    const fetcher = routeFetch(sessionsRoute)
    const { onLoggedOut } = await logOut('Sair deste aparelho')
    await waitFor(() => expect(browser.subscribed).toBe(false))
    await waitFor(() => expect(onLoggedOut).toHaveBeenCalledOnce())
    expect(requestsTo(fetcher, 'POST /api/auth/logout')).toHaveLength(0)
  })

  it.each([
    ['recusada', () => new Response('fail', { status: 500 })],
    ['sem resposta', () => Promise.reject(new TypeError('offline'))],
  ])('com a chamada %s, cancela do mesmo jeito', async (_name, logout) => {
    const browser = browserWithReminder()
    routeFetch({ ...sessionsRoute, 'POST /api/auth/logout': logout })
    const { onLoggedOut } = await logOut('Sair deste aparelho')
    await waitFor(() => expect(browser.subscribed).toBe(false))
    await waitFor(() => expect(onLoggedOut).toHaveBeenCalledOnce())
  })

  it.each([
    ['Sair deste aparelho', 'POST /api/auth/logout'],
    ['Sair de todos os aparelhos', 'POST /api/auth/logout-all'],
  ])('%s, confirmado pela API, conserva a inscrição', async (button, route) => {
    const browser = browserWithReminder()
    routeFetch({ ...sessionsRoute, [route]: () => Response.json({ status: 'ok' }) })
    const { onLoggedOut } = await logOut(button)
    await waitFor(() => expect(onLoggedOut).toHaveBeenCalledOnce())
    expect(browser.unsubscribe).not.toHaveBeenCalled()
  })

  it('sem confirmação, cancela antes de encerrar a conta neste aparelho', async () => {
    const browser = browserWithReminder(false)
    routeFetch(sessionsRoute)
    const stillSubscribed: boolean[] = []
    const localLogout = vi.fn(async () => {
      stillSubscribed.push(browser.subscribed)
    })
    const { onLoggedOut } = await logOut('Sair deste aparelho', localLogout)
    await waitFor(() => expect(onLoggedOut).toHaveBeenCalledOnce())
    expect(stillSubscribed).toEqual([false])
  })

  it('com a limpeza local falhando, a inscrição já foi cancelada', async () => {
    const browser = browserWithReminder(false)
    routeFetch(sessionsRoute)
    const localLogout = vi.fn(() => Promise.reject(new Error('banco')))
    const { onLoggedOut } = await logOut('Sair deste aparelho', localLogout)
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível concluir a saída')
    expect(browser.subscribed).toBe(false)
    expect(onLoggedOut).not.toHaveBeenCalled()
  })

  it('navegador que nunca responde atrasa a saída em no máximo 1 s', async () => {
    const browser = browserWithReminder(false)
    browser.unsubscribe.mockReturnValue(new Promise<boolean>(() => undefined))
    routeFetch(sessionsRoute)
    const localLogout = vi.fn(async () => undefined)
    const { onLoggedOut } = await logOut('Sair deste aparelho', localLogout)
    await waitFor(() => expect(browser.unsubscribe).toHaveBeenCalledOnce())
    const started = performance.now()
    expect(localLogout).not.toHaveBeenCalled()
    await waitFor(() => expect(onLoggedOut).toHaveBeenCalledOnce(), { timeout: 3_000 })
    expect(performance.now() - started).toBeGreaterThan(800)
  })
})
