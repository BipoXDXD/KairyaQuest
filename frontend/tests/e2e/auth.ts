import {
  expect,
  type APIRequestContext,
  type APIResponse,
  type BrowserContext,
  type Page,
  type PlaywrightWorkerArgs,
  type Route,
} from '@playwright/test'
import { diaCivil } from './datas'
import { API_URL, WEB_URL } from './servers'

export interface SeededAccount {
  user_id: number
  account_id: string
  email: string
  password: string
  display_name: string
  locale: 'pt-BR' | 'en' | null
  session_id: string
  session_cookie: string
  revocation_token: string
  csrf_token: string
}

export interface RecordedE2EEmail {
  to: string
  subject: string
  body: string
  token: string | null
}

export interface MeReadPayload {
  display_name: string
  locale: 'pt-BR' | 'en' | null
  account_id: string
  session_id: string
  email: string
  email_verified: boolean
  offline_until: string
}

export interface SeedAccountOptions {
  mode?: 'legacy' | 'fresh'
  email?: string
  password?: string
  display_name?: string
  locale?: 'pt-BR' | 'en' | null
  issue_session?: boolean
}

export async function seedAccount(options: SeedAccountOptions = {}): Promise<SeededAccount> {
  const response = await fetch(`${API_URL}/_e2e/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mode: options.mode ?? 'fresh',
      ...(options.email !== undefined ? { email: options.email } : {}),
      ...(options.password !== undefined ? { password: options.password } : {}),
      ...(options.display_name !== undefined ? { display_name: options.display_name } : {}),
      ...('locale' in options ? { locale: options.locale } : {}),
      issue_session: options.issue_session ?? true,
    }),
  })
  const rawBody = await response.text()
  expect(response.status, rawBody).toBe(201)
  return JSON.parse(rawBody) as SeededAccount
}

export async function seedLegacyAccount(
  options: { locale?: 'pt-BR' | 'en' | null } = {},
): Promise<SeededAccount> {
  return seedAccount({
    mode: 'legacy',
    issue_session: true,
    ...('locale' in options ? { locale: options.locale } : {}),
  })
}

export async function seedFreshAccount(
  options: Omit<SeedAccountOptions, 'mode'> = {},
): Promise<SeededAccount> {
  return seedAccount({ mode: 'fresh', ...options })
}

export function sessionCookieForWeb(sessionCookie: string) {
  return {
    name: '__Host-kairyaquest-session',
    value: sessionCookie,
    url: WEB_URL,
    httpOnly: true,
    secure: true,
    sameSite: 'Lax' as const,
  }
}

export async function attachSession(
  context: BrowserContext,
  account: Pick<SeededAccount, 'session_cookie'>,
): Promise<void> {
  await context.addCookies([sessionCookieForWeb(account.session_cookie)])
}

export async function createWebRequestContext(
  playwright: PlaywrightWorkerArgs['playwright'],
  account: Pick<SeededAccount, 'session_cookie' | 'csrf_token' | 'session_id'>,
): Promise<APIRequestContext> {
  return playwright.request.newContext({
    baseURL: WEB_URL,
    ignoreHTTPSErrors: true,
    storageState: {
      cookies: [
        {
          name: '__Host-kairyaquest-session',
          value: account.session_cookie,
          domain: new URL(WEB_URL).hostname,
          path: '/',
          expires: -1,
          httpOnly: true,
          secure: true,
          sameSite: 'Lax' as const,
        },
      ],
      origins: [],
    },
    extraHTTPHeaders: {
      Origin: WEB_URL,
      'X-CSRF-Token': account.csrf_token,
      'X-Session-ID': account.session_id,
    },
  })
}

export async function createApiWithClockContext(
  playwright: PlaywrightWorkerArgs['playwright'],
  account: Pick<SeededAccount, 'session_cookie' | 'csrf_token' | 'session_id'>,
): Promise<APIRequestContext> {
  const inner = await playwright.request.newContext({
    baseURL: API_URL,
    extraHTTPHeaders: {
      Origin: WEB_URL,
      Cookie: `__Host-kairyaquest-session=${account.session_cookie}`,
      'X-Session-ID': account.session_id,
    },
  })
  let currentCsrf = account.csrf_token

  const refreshCsrf = async () => {
    const res = await inner.get('/api/auth/csrf')
    if (res.ok()) {
      const payload = (await res.json()) as { csrf_token?: string }
      if (typeof payload.csrf_token === 'string' && payload.csrf_token.length > 0) {
        currentCsrf = payload.csrf_token
      }
    }
  }

  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === 'post' || prop === 'patch' || prop === 'put' || prop === 'delete') {
        const method = target[prop].bind(target) as (
          url: string,
          options?: Parameters<APIRequestContext['post']>[1],
        ) => Promise<APIResponse>
        return async (url: string, options?: Parameters<APIRequestContext['post']>[1]) => {
          const response = await method(url, {
            ...options,
            headers: {
              'X-CSRF-Token': currentCsrf,
              ...options?.headers,
            },
          })
          if (url === '/_e2e/clock' && response.ok()) {
            await refreshCsrf()
          }
          return response
        }
      }
      const value: unknown = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

export function meReadFromSeed(
  account: Pick<SeededAccount, 'display_name' | 'locale' | 'account_id' | 'session_id' | 'email'>,
  overrides: Partial<MeReadPayload> = {},
): MeReadPayload {
  return {
    display_name: account.display_name,
    locale: account.locale,
    account_id: account.account_id,
    session_id: account.session_id,
    email: account.email,
    email_verified: true,
    offline_until: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    ...overrides,
  }
}

export async function fetchE2EEmails(to?: string): Promise<RecordedE2EEmail[]> {
  const url = new URL(`${API_URL}/_e2e/emails`)
  if (to !== undefined) {
    url.searchParams.set('to', to)
  }
  const response = await fetch(url)
  const rawBody = await response.text()
  expect(response.status, rawBody).toBe(200)
  const payload = JSON.parse(rawBody) as { emails: RecordedE2EEmail[] }
  return payload.emails
}

export async function clearE2EEmails(): Promise<void> {
  const response = await fetch(`${API_URL}/_e2e/emails`, { method: 'DELETE' })
  expect(response.status, await response.text()).toBe(204)
}

export async function resetE2ERateLimits(): Promise<void> {
  const response = await fetch(`${API_URL}/_e2e/rate-limits`, { method: 'DELETE' })
  expect(response.status, await response.text()).toBe(204)
}

/** O Google de mentira da API do E2E. `reiniciar()` e `resetFakeGoogleOAuth` o desligam. */
export async function configureFakeGoogleOAuth(options: {
  enabled: boolean
  subject?: string
  email?: string
  display_name?: string
  fail_reason?: 'failed' | 'cancelled' | 'unavailable' | null
}): Promise<void> {
  const response = await fetch(`${API_URL}/_e2e/google-oauth`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(options),
  })
  expect(response.status, await response.text()).toBe(204)
}

export async function resetFakeGoogleOAuth(): Promise<void> {
  const response = await fetch(`${API_URL}/_e2e/google-oauth`, { method: 'DELETE' })
  expect(response.status, await response.text()).toBe(204)
}

/** O Turnstile de mentira da API do E2E. `reiniciar()` e `resetFakeTurnstile` o desligam. */
export async function configureFakeTurnstile(options: {
  enabled: boolean
  site_key?: string
  accept_tokens?: string[]
  fail?: boolean
}): Promise<void> {
  const response = await fetch(`${API_URL}/_e2e/turnstile`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(options),
  })
  expect(response.status, await response.text()).toBe(204)
}

export async function resetFakeTurnstile(): Promise<void> {
  const response = await fetch(`${API_URL}/_e2e/turnstile`, { method: 'DELETE' })
  expect(response.status, await response.text()).toBe(204)
}

/**
 * Entra com a conta de `configureFakeGoogleOAuth`. A ida ao Google vira a volta
 * dele: o navegador nunca sai do loopback. O contexto precisa de
 * `ignoreHTTPSErrors`, porque `route.fetch` nao usa o certificado liberado no
 * Chromium.
 */
export async function loginWithFakeGoogle(page: Page): Promise<void> {
  await page.route('**/api/auth/google/start*', async (route) => {
    const start = await route.fetch({ maxRedirects: 0 })
    expect(start.status()).toBe(303)
    const state = new URL(start.headers().location).searchParams.get('state') ?? ''
    const callback = new URL('/api/auth/google/callback', WEB_URL)
    callback.search = new URLSearchParams({ code: 'e2e-ok-code', state }).toString()
    await route.fulfill({
      response: start,
      headers: { ...start.headers(), location: callback.href },
    })
  })
  await page.goto('/account/login')
  await page.getByTestId('auth-google-button').click()
  await expect(page.getByTestId('headquarters')).toBeVisible()
}

export async function fetchViaApi(route: Route): Promise<APIResponse> {
  const target = new URL(route.request().url())
  return route.fetch({ url: `${API_URL}${target.pathname}${target.search}` })
}

export async function dismissDailyChrome(context: BrowserContext): Promise<void> {
  await context.addInitScript(
    ({ greetingKey, day }) => {
      try {
        if (window.localStorage.getItem(greetingKey) === null) {
          window.localStorage.setItem(greetingKey, day)
        }
        if (window.localStorage.getItem('kairyaquest.soundInvite') === null) {
          window.localStorage.setItem('kairyaquest.soundInvite', '1')
        }
      } catch {
        // Ignore opaque origins.
      }
    },
    { greetingKey: 'kairyaquest.lastGreeting', day: diaCivil(new Date()) },
  )
}

export async function waitForServiceWorkerReady(page: Page): Promise<void> {
  await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) {
      throw new Error('navigator.serviceWorker indisponivel')
    }
    const registration = await navigator.serviceWorker.ready
    if (!registration.active) {
      throw new Error('Service Worker nao atingiu estado active')
    }
  })
}

export async function loginThroughUI(
  page: Page,
  credentials: { email: string; password: string },
  options: { waitForSw?: boolean } = {},
): Promise<void> {
  await page.goto('/account/login')
  const form = page.getByTestId('auth-login-form')
  await expect(form).toBeVisible()
  await form.getByLabel('E-mail').fill(credentials.email)
  await form.getByLabel('Senha').fill(credentials.password)
  await form.getByRole('button', { name: 'Entrar', exact: true }).click()
  await expect(page.getByTestId('side-nav')).toBeVisible()
  if (options.waitForSw !== false) {
    await waitForServiceWorkerReady(page)
  }
}
