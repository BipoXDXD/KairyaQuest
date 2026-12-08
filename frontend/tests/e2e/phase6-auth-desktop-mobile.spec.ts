import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { esperarAnimacoesFinitas } from './animacoes'
import { reiniciar } from './falso'
import { API_URL, WEB_URL } from './servers'

async function configureFakeGoogleOAuth(options: {
  enabled: boolean
  subject?: string
  email?: string
  display_name?: string
  fail_reason?: 'failed' | 'cancelled' | 'unavailable' | null
}): Promise<void> {
  const response = await fetch(`${API_URL}/_e2e/google-oauth`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  })
  expect(response.status).toBe(204)
}

async function expectCleanLayoutAndAxe(page: Page): Promise<void> {
  await esperarAnimacoesFinitas(page)
  const overflow = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

test.beforeEach(async () => {
  await reiniciar()
})

test('desktop 1440x900 e mobile 390x844: entrada split-screen, troca de idioma deslogado sem 401, validação ASCII/senha, Google OAuth e axe limpo', async ({
  browser,
}) => {
  await configureFakeGoogleOAuth({
    enabled: true,
    subject: 'e2e-google-sub-desktop',
    email: 'google.desktop@example.org',
    display_name: 'Ana Google',
  })

  const desktopContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    ignoreHTTPSErrors: true,
  })
  const desktopPage = await desktopContext.newPage()
  const mePatchRequests: number[] = []
  desktopPage.on('response', (res) => {
    if (res.url().includes('/api/me') && res.request().method() === 'PATCH') {
      mePatchRequests.push(res.status())
    }
  })

  try {
    await desktopPage.goto('/account/login')
    const showcase = desktopPage.getByTestId('auth-desktop-showcase')
    const loginCard = desktopPage.getByTestId('auth-login-form')
    await expect(showcase).toBeVisible()
    await expect(loginCard).toBeVisible()

    const showcaseBox = await showcase.boundingBox()
    const cardBox = await loginCard.boundingBox()
    expect(showcaseBox).not.toBeNull()
    expect(cardBox).not.toBeNull()
    expect((showcaseBox?.x ?? 999) < (cardBox?.x ?? 0)).toBe(true)

    const googleButton = desktopPage.getByTestId('auth-google-button')
    await expect(googleButton).toBeVisible()
    expect((await googleButton.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)

    // Troca de idioma deslogado não dispara PATCH /api/me (401) nem exibe StatusLine de erro
    await desktopPage.getByRole('button', { name: 'EN, English' }).click()
    await expect(desktopPage.getByRole('heading', { name: 'Sign in to KairyaQuest' })).toBeVisible()
    await expect(desktopPage.getByTestId('auth-google-button')).toContainText(
      'Continue with Google',
    )
    expect(mePatchRequests).toEqual([])
    await desktopPage.getByRole('button', { name: 'PT, Português (Brasil)' }).click()
    await expect(desktopPage.getByRole('heading', { name: 'Entrar no KairyaQuest' })).toBeVisible()

    // Validação ASCII/emojis + toggle mostrar/ocultar senha no Login
    await desktopPage.getByLabel('E-mail').fill('ana😀@example.com')
    const passwordInput = desktopPage.getByLabel('Senha')
    await passwordInput.fill('abc 1234')
    const toggleChars = desktopPage.getByRole('button', { name: 'Mostrar caracteres' })
    await expect(toggleChars).toHaveAttribute('aria-pressed', 'false')
    await toggleChars.click()
    await expect(passwordInput).toHaveAttribute('type', 'text')
    await expect(toggleChars).toHaveAttribute('aria-pressed', 'true')
    await toggleChars.click()
    await expect(passwordInput).toHaveAttribute('type', 'password')
    await desktopPage.getByRole('button', { name: 'Entrar' }).click()
    await expect(
      desktopPage.getByText(/Use apenas letras, números e símbolos padrão no e-mail/),
    ).toBeVisible()
    await expect(desktopPage.getByText(/Use apenas caracteres ASCII padrão na senha/)).toBeVisible()

    await expectCleanLayoutAndAxe(desktopPage)

    // Cadastro: StatusLine ociosa não gera marcador visual órfão e checklist inline reage ao vivo
    await desktopPage.getByRole('link', { name: 'Criar conta' }).click()
    await expect(desktopPage.getByTestId('auth-register-form')).toBeVisible()
    const statusWrapperClass = await desktopPage
      .getByTestId('auth-register-form')
      .getByRole('status')
      .evaluate((el) => el.parentElement?.className ?? '')
    expect(statusWrapperClass).toContain('sr-only')

    const registerPassword = desktopPage.getByLabel('Senha')
    await registerPassword.fill('abc')
    await expect(
      desktopPage.locator('[data-testid="password-requirements"] [data-met="true"]'),
    ).toHaveCount(1)
    await registerPassword.fill('Abcdef1!')
    await expect(
      desktopPage.locator('[data-testid="password-requirements"] [data-met="true"]'),
    ).toHaveCount(5)

    await expectCleanLayoutAndAxe(desktopPage)

    // Fluxo completo Google OAuth 2.0 + PKCE (start -> Google -> callback -> /headquarters)
    await desktopPage.getByRole('link', { name: 'Já tenho conta — entrar' }).click()
    await expect(desktopPage.getByTestId('auth-google-button')).toBeVisible()

    await desktopPage.route('**/api/auth/google/start*', async (route) => {
      const startResponse = await route.fetch({ maxRedirects: 0 })
      expect(startResponse.status()).toBe(303)
      const location = startResponse.headers().location
      expect(location).toBeTruthy()
      const authUrl = new URL(location)
      expect(`${authUrl.origin}${authUrl.pathname}`).toBe(
        'https://accounts.google.com/o/oauth2/v2/auth',
      )
      expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')
      expect(authUrl.searchParams.get('scope')).toBe('openid email profile')
      expect(authUrl.searchParams.get('redirect_uri')).toBe(`${WEB_URL}/api/auth/google/callback`)
      const state = authUrl.searchParams.get('state')
      expect(state).toBeTruthy()
      await route.fulfill({
        response: startResponse,
        status: 303,
        headers: {
          ...startResponse.headers(),
          location: `${WEB_URL}/api/auth/google/callback?code=e2e-ok-code&state=${encodeURIComponent(state ?? '')}`,
        },
      })
    })

    await desktopPage.getByTestId('auth-google-button').click()
    await expect(desktopPage).toHaveURL(/\/headquarters$/)
    await expect(desktopPage.getByTestId('headquarters')).toBeVisible()
    const meResponse = await desktopPage.evaluate(async () => {
      const res = await fetch('/api/me')
      return { status: res.status, body: (await res.json()) as { display_name?: string } }
    })
    expect(meResponse.status).toBe(200)
    expect(meResponse.body.display_name).toBe('Ana Google')
  } finally {
    await desktopContext.close()
  }

  // Mobile 390x844: showcase desktop oculto, sem overflow horizontal, axe limpo e ?oauth_error=
  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    ignoreHTTPSErrors: true,
  })
  const mobilePage = await mobileContext.newPage()
  try {
    await mobilePage.goto('/account/login?oauth_error=cancelled')
    await expect(mobilePage.getByTestId('auth-desktop-showcase')).toBeHidden()
    await expect(mobilePage.getByTestId('auth-login-form')).toBeVisible()
    await expect(mobilePage.getByRole('alert')).toContainText(/Login com Google cancelado/)
    expect(new URL(mobilePage.url()).search).toBe('')
    await expect(mobilePage.getByTestId('auth-google-button')).toBeVisible()
    expect(
      (await mobilePage.getByTestId('auth-google-button').boundingBox())?.height ?? 0,
    ).toBeGreaterThanOrEqual(44)
    await expectCleanLayoutAndAxe(mobilePage)

    await mobilePage.getByRole('link', { name: 'Criar conta' }).click()
    await expect(mobilePage.getByTestId('auth-register-form')).toBeVisible()
    await expectCleanLayoutAndAxe(mobilePage)
  } finally {
    await mobileContext.close()
  }
})
