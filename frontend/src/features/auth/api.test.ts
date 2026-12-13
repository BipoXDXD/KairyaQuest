import { afterEach, expect, it, vi } from 'vitest'
import * as api from './api'
import { setSessionContext } from '../../shared/api/sessionContext'
const id = '00000000-0000-4000-8000-000000000001'
export const me = {
  display_name: 'Nome',
  locale: 'pt-BR',
  account_id: id,
  session_id: id,
  email: 'a@example.test',
  email_verified: false,
  offline_until: '2035-01-01T00:00:00Z',
}
afterEach(() => {
  vi.unstubAllGlobals()
  setSessionContext({ scope: null, csrfToken: null })
})
it('contratos de login, confirmação, recuperação e logout-all usam somente os corpos fixados', async () => {
  const bodies: unknown[] = []
  const paths: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit) => {
      paths.push(input)
      bodies.push(init.body === undefined ? null : JSON.parse(init.body as string))
      return Response.json(
        input.endsWith('/login')
          ? {
              account: me,
              csrf_token: 'csrf',
              pending_revocation: {
                session_id: id,
                revocation_token: 'cap',
                expires_at: '2035-01-01T00:00:00Z',
              },
            }
          : input.endsWith('/csrf')
            ? { csrf_token: 'csrf' }
            : {
                status:
                  input.endsWith('/request') || input.endsWith('/register') ? 'accepted' : 'ok',
              },
      )
    }),
  )
  expect(await api.getCsrf()).toBe('csrf')
  expect((await api.login({ email: 'a', password: 'senha' }, 'csrf')).account).toEqual(me)
  await api.register({ email: 'a', password: 'senha', display_name: 'Nome' }, 'csrf')
  await api.requestEmailVerification('a', 'csrf')
  await api.confirmEmailVerification('token', 'csrf')
  await api.requestPasswordReset('a', 'csrf')
  await api.confirmPasswordReset('token', 'nova', 'csrf')
  await api.logoutAll()
  await api.logout()
  await api.revokeSession(id)
  expect(paths).toEqual([
    '/api/auth/csrf',
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/email-verification/request',
    '/api/auth/email-verification/confirm',
    '/api/auth/password-reset/request',
    '/api/auth/password-reset/confirm',
    '/api/auth/logout-all',
    '/api/auth/logout',
    '/api/auth/sessions/' + id,
  ])
  expect(bodies).toEqual([
    null,
    { email: 'a', password: 'senha' },
    { email: 'a', password: 'senha', display_name: 'Nome' },
    { email: 'a' },
    { token: 'token' },
    { email: 'a' },
    { token: 'token', password: 'nova' },
    {},
    {},
    {},
  ])
})
it('não aceita contrato inválido nem deriva token de sessão de metadados', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ account: { ...me, locale: 'outro' }, csrf_token: 'csrf' }),
      ),
  )
  await expect(api.login({ email: 'a', password: 'x' }, 'csrf')).rejects.toMatchObject({
    kind: 'format',
  })
})
it('erro de conta é genérico e detalhe do servidor não vaza', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ code: 'invalid_credentials', detail: 'email existe' }, { status: 401 }),
      ),
  )
  await expect(api.login({ email: 'a', password: 'x' }, 'csrf')).rejects.toMatchObject({
    status: 401,
    code: 'invalid_credentials',
    message: 'O servidor respondeu 401.',
  })
})

it('sessões próprias são decodificadas e a capacidade pending envia só os campos permitidos', async () => {
  const times = {
    created_at: '2026-12-04T00:00:00Z',
    last_seen_at: '2026-12-04T01:00:00Z',
    idle_expires_at: '2035-01-01T00:00:00Z',
    expires_at: '2035-01-01T00:00:00Z',
  }
  const calls: { path: string; init: RequestInit }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      calls.push({ path, init })
      return Response.json(
        path.endsWith('/sessions')
          ? { sessions: [{ session_id: id, ...times, current: true }] }
          : { status: 'ok' },
      )
    }),
  )
  expect(await api.getSessions()).toEqual([{ session_id: id, ...times, current: true }])
  await api.dispatchPendingLogout({
    session_id: id,
    revocation_token: 'cap',
    expires_at: '2035-01-01T00:00:00Z',
    state: 'pending',
  })
  expect(calls[1]?.path).toBe('/api/auth/pending-logout')
  expect(calls[1]?.init.credentials).toBe('omit')
  expect(JSON.parse(calls[1]!.init.body as string)).toEqual({
    session_id: id,
    revocation_token: 'cap',
  })
})
it.each(['en', null] as const)('preserva locale suportado %s', (locale) =>
  expect(api.decodeMe({ ...me, locale })).toEqual({ ...me, locale }),
)
it('aceita timestamps UTC com microssegundos emitidos pelo backend', () => {
  const withMicroseconds = { ...me, offline_until: '2035-01-01T00:00:00.047900Z' }
  expect(api.decodeMe(withMicroseconds)).toEqual(withMicroseconds)
})
it.each([
  null,
  [],
  { ...me, locale: 'outro' },
  { ...me, email_verified: 1 },
  { ...me, display_name: '' },
  { ...me, account_id: 'bad' },
  { ...me, offline_until: 'hoje' },
  { ...me, offline_until: '2035-99-99T00:00:00Z' },
])('recusa metadados de conta inválidos %#', (value) => expect(() => api.decodeMe(value)).toThrow())
it.each([
  { session_id: id, revocation_token: 'cap', expires_at: '2035-01-01T00:00:00Z', state: 'invalid' },
  {
    session_id: id,
    revocation_token: 'cap',
    expires_at: '2035-01-01T00:00:00Z',
    state: 'pending',
    extra: true,
  },
  { session_id: id, revocation_token: 'cap', expires_at: '2020-01-01T00:00:00Z', state: 'pending' },
])('não habilita capacidade inválida %#', (value) =>
  expect(() => api.decodePendingRevocation(value)).toThrow(),
)
it('available nunca despacha logout automático', async () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  await expect(
    api.dispatchPendingLogout({
      session_id: id,
      revocation_token: 'cap',
      expires_at: '2035-01-01T00:00:00Z',
      state: 'available',
    }),
  ).rejects.toMatchObject({ kind: 'format' })
  expect(fetcher).not.toHaveBeenCalled()
})
it.each([
  {
    account: me,
    csrf_token: '',
    pending_revocation: {
      session_id: id,
      revocation_token: 'cap',
      expires_at: '2035-01-01T00:00:00Z',
    },
  },
  {
    account: me,
    csrf_token: 'csrf',
    pending_revocation: {
      session_id: '00000000-0000-4000-8000-000000000002',
      revocation_token: 'cap',
      expires_at: '2035-01-01T00:00:00Z',
    },
  },
])('não associa login e capacidade de sessões diferentes %#', async (value) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(value)))
  await expect(api.login({ email: 'a', password: 'x' }, 'csrf')).rejects.toMatchObject({
    kind: 'format',
  })
})
it.each([{}, { sessions: [{ current: 'yes' }] }, { sessions: [null] }])(
  'lista de sessões malformada falha sem expor dados %#',
  async (value) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(value)))
    await expect(api.getSessions()).rejects.toMatchObject({ kind: 'format' })
  },
)
it('não anuncia sucesso de confirmação com status desconhecido', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ status: 'accepted' })))
  await expect(api.confirmEmailVerification('token', 'csrf')).rejects.toMatchObject({
    kind: 'format',
  })
})

it.each([1, { ...me, display_name: 1 }])('não coage estrutura ou texto de resposta %#', (value) =>
  expect(() => api.decodeMe(value)).toThrow(),
)

it('updateProfileDisplayName e changePassword validam contrato de resposta', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ display_name: 'Ana', locale: 'en' }))
      .mockResolvedValueOnce(Response.json({ display_name: 'Ana', locale: 'fr' }))
      .mockResolvedValueOnce(
        Response.json({ status: 'ok', revoked_sessions: 1, csrf_token: 'next-csrf' }),
      )
      .mockResolvedValueOnce(
        Response.json({ status: 'ok', revoked_sessions: -1, csrf_token: 'next-csrf' }),
      ),
  )

  await expect(api.updateProfileDisplayName('Ana')).resolves.toEqual({
    display_name: 'Ana',
    locale: 'en',
  })
  await expect(api.updateProfileDisplayName('Ana')).rejects.toMatchObject({ kind: 'format' })

  await expect(
    api.changePassword({ current_password: 'old-password-15', new_password: 'new-password-15' }),
  ).resolves.toEqual({ status: 'ok', revoked_sessions: 1, csrf_token: 'next-csrf' })
  await expect(
    api.changePassword({ current_password: 'old-password-15', new_password: 'new-password-15' }),
  ).rejects.toMatchObject({ kind: 'format' })
})

it('getAuthProviders valida resposta booleana do Google e turnstile_site_key', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ google: true, turnstile_site_key: 'sitekey-1' }))
      .mockResolvedValueOnce(Response.json({ google: false, turnstile_site_key: null }))
      .mockResolvedValueOnce(Response.json({ google: 'yes', turnstile_site_key: null }))
      .mockResolvedValueOnce(Response.json({ google: true, turnstile_site_key: '' }))
      .mockResolvedValueOnce(Response.json({ google: true, turnstile_site_key: 123 })),
  )
  await expect(api.getAuthProviders()).resolves.toEqual({
    google: true,
    turnstile_site_key: 'sitekey-1',
  })
  await expect(api.getAuthProviders()).resolves.toEqual({
    google: false,
    turnstile_site_key: null,
  })
  await expect(api.getAuthProviders()).rejects.toMatchObject({ kind: 'format' })
  await expect(api.getAuthProviders()).rejects.toMatchObject({ kind: 'format' })
  await expect(api.getAuthProviders()).rejects.toMatchObject({ kind: 'format' })
})

it('register envia turnstile_token somente quando informado', async () => {
  const fetcher = vi
    .fn()
    .mockImplementation(() => Response.json({ status: 'accepted' }, { status: 202 }))
  vi.stubGlobal('fetch', fetcher)

  await api.register(
    { email: 'a@example.org', password: 'Password!1', display_name: 'Ana' },
    'csrf-1',
  )
  await api.register(
    {
      email: 'b@example.org',
      password: 'Password!1',
      display_name: 'Bia',
      turnstile_token: 'tok-abc',
    },
    'csrf-2',
  )

  const bodyWithout = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)) as Record<
    string,
    unknown
  >
  const bodyWith = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body)) as Record<string, unknown>
  expect(bodyWithout).toEqual({
    email: 'a@example.org',
    password: 'Password!1',
    display_name: 'Ana',
  })
  expect(bodyWith).toEqual({
    email: 'b@example.org',
    password: 'Password!1',
    display_name: 'Bia',
    turnstile_token: 'tok-abc',
  })
})
