import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { esperarAnimacoesFinitas } from './animacoes'
import {
  clearE2EEmails,
  createWebRequestContext,
  dismissDailyChrome,
  fetchE2EEmails,
  loginThroughUI,
  resetE2ERateLimits,
  seedFreshAccount,
} from './auth'
import { reiniciar } from './falso'
import { API_URL, REPO_ROOT, WEB_URL } from './servers'

const EXECUCAO = randomUUID().slice(0, 8)

async function expectNoAxeViolations(page: Page): Promise<void> {
  await esperarAnimacoesFinitas(page)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

test.beforeEach(async () => {
  await reiniciar()
  await clearE2EEmails()
})

test('cadastro/verificação/reset por e-mail loopback, cookie __Host-, logout offline A -> pending-logout sem Cookie/CSRF -> login B e pageshow/BFCache', async ({
  browser,
}) => {
  const emailA = `pwa-a-${EXECUCAO}@e2e.example.org`
  const passwordInitial = `SenhaInicialP7-${EXECUCAO}`
  const passwordReset = `SenhaNovaP7-${EXECUCAO}`
  const displayNameA = `Pessoa A ${EXECUCAO}`

  const accountB = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Pessoa B ${EXECUCAO}`,
  })

  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    await page.setViewportSize({ width: 390, height: 844 })

    // 1. Cadastro + auditoria axe mobile.
    await page.goto('/account/register')
    const registerForm = page.getByTestId('auth-register-form')
    await expect(registerForm).toBeVisible()
    await expectNoAxeViolations(page)

    await registerForm.getByLabel('Nome de exibição').fill(displayNameA)
    await registerForm.getByLabel('E-mail').fill(emailA)
    await registerForm.getByLabel('Senha').fill(passwordInitial)
    await registerForm.getByRole('button', { name: 'Criar conta' }).click()
    await expect(registerForm).toContainText('Se os dados estiverem disponíveis')

    await expect.poll(async () => (await fetchE2EEmails(emailA)).length).toBeGreaterThanOrEqual(1)
    const verifyEmails = await fetchE2EEmails(emailA)
    const verifyToken = verifyEmails[0]?.token
    expect(verifyToken).toBeTruthy()

    // 2. Confirmacao de e-mail removendo o fragmento antes do POST.
    await page.goto(`/account/verify-email#token=${verifyToken!}`)
    const verifyPanel = page.getByTestId('auth-verify-email')
    await expect(verifyPanel).toBeVisible()
    expect(new URL(page.url()).hash).toBe('')
    await verifyPanel.getByRole('button', { name: 'Confirmar e-mail' }).click()
    await expect(verifyPanel).toContainText(
      'E-mail confirmado. Agora você pode entrar com sua conta.',
    )

    // 3. Fluxo de recuperacao de senha pelo e-mail loopback.
    await page.goto('/account/forgot-password')
    const resetRequestPanel = page.getByTestId('auth-password-reset')
    await resetRequestPanel.getByLabel('E-mail').fill(emailA)
    await resetRequestPanel.getByRole('button', { name: 'Enviar instruções' }).click()
    await expect(resetRequestPanel).toContainText('Se o e-mail estiver cadastrado')

    await expect.poll(async () => (await fetchE2EEmails(emailA)).length).toBeGreaterThanOrEqual(2)
    const allEmailsA = await fetchE2EEmails(emailA)
    const resetToken = allEmailsA[1]?.token
    expect(resetToken).toBeTruthy()

    await page.goto(`/account/reset-password#token=${resetToken!}`)
    const resetConfirmPanel = page.getByTestId('auth-password-reset')
    expect(new URL(page.url()).hash).toBe('')
    await resetConfirmPanel.getByLabel('Nova senha').fill(passwordReset)
    await resetConfirmPanel.getByRole('button', { name: 'Salvar nova senha' }).click()
    await expect(resetConfirmPanel).toContainText(
      'Senha redefinida. Entre novamente com a nova senha.',
    )

    // 4. Login com a nova senha e verificacao do cookie __Host-kq/session.
    await expectNoAxeViolations(page)
    await loginThroughUI(page, { email: emailA, password: passwordReset })

    const cookies = await context.cookies([WEB_URL])
    const sessionCookie = cookies.find((cookie) => cookie.name === '__Host-kairyaquest-session')
    expect(sessionCookie).toBeDefined()
    expect(sessionCookie?.secure).toBe(true)
    expect(sessionCookie?.httpOnly).toBe(true)
    expect(sessionCookie?.sameSite).toBe('Lax')
    expect(sessionCookie?.path).toBe('/')
    expect(sessionCookie?.domain).toBe('127.0.0.1')
    const sessionCookieA = sessionCookie!.value

    // Sessao de A esta ativa antes do logout offline.
    const meBeforeLogout = await fetch(`${API_URL}/api/me`, {
      headers: { Cookie: `__Host-kairyaquest-session=${sessionCookieA}` },
    })
    expect(meBeforeLogout.status).toBe(200)

    // Criar rascunho privado de A, visitar /campaigns e abrir aba B stale em /campaigns.
    const secretDraftA = `Rascunho privado A ${EXECUCAO}`
    await page.getByTestId('tutor-sheet-open').click()
    await page.getByTestId('tutor-input').fill(secretDraftA)
    await page.getByTestId('tutor-sheet-close').click()
    await page.getByTestId('nav-campaigns').click()
    await expect(page.getByTestId('campaigns')).toBeVisible()

    const staleTabA = await context.newPage()
    await staleTabA.goto('/campaigns')
    await expect(staleTabA.getByTestId('campaigns')).toBeVisible()

    await page.getByTestId('nav-sessions').click()
    await page.getByTestId('account-tab-sessions').click()
    const sessionsPanel = page.getByTestId('auth-session-list')
    await expect(sessionsPanel).toBeVisible()
    await expectNoAxeViolations(page)

    // Monitorar chamadas pending-logout para comprovar envio sem Cookie, CSRF ou X-Session-ID.
    let pendingLogoutHeaders: Record<string, string> | null = null
    let pendingLogoutStatus: number | null = null
    context.on('response', async (response) => {
      const url = new URL(response.url())
      if (response.request().method() === 'POST' && url.pathname === '/api/auth/pending-logout') {
        pendingLogoutHeaders = await response.request().allHeaders()
        pendingLogoutStatus = response.status()
      }
    })

    // 5. Logout offline de A descartando rascunho local e enfileirando pending-logout.
    await context.setOffline(true)
    await sessionsPanel.getByRole('button', { name: 'Sair deste aparelho' }).click()
    const confirmLogout = page.getByRole('dialog').getByRole('button', { name: 'Confirmar saída' })
    await expect(confirmLogout).toBeVisible()
    await confirmLogout.click()
    await expect(page.getByTestId('auth-login-form')).toBeVisible()

    // Voltar/pageshow (BFCache simulado em aba que ainda segurava estado de A) desmonta arvore privada imediatamente.
    await staleTabA.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await expect(staleTabA.getByTestId('account-gate-error')).toContainText(
      'Sua sessão offline expirou',
    )
    await expect(staleTabA.getByTestId('campaigns')).toHaveCount(0)
    await staleTabA.getByRole('button', { name: 'Ir para entrar' }).click()
    await expect(staleTabA.getByTestId('auth-login-form')).toBeVisible()

    // 6. Reconectar -> drenar pending-logout sem Cookie/CSRF -> entrar em B -> BFCache/voltar-avancar.
    await context.setOffline(false)
    await loginThroughUI(page, accountB)
    await expect.poll(() => pendingLogoutStatus).toBe(200)
    expect(pendingLogoutHeaders).not.toBeNull()
    expect(pendingLogoutHeaders!['cookie']).toBeUndefined()
    expect(pendingLogoutHeaders!['x-csrf-token']).toBeUndefined()
    expect(pendingLogoutHeaders!['x-session-id']).toBeUndefined()

    // Cookie antigo de A foi revogado no servidor pela fila pending-logout.
    const meAfterPendingLogout = await fetch(`${API_URL}/api/me`, {
      headers: { Cookie: `__Host-kairyaquest-session=${sessionCookieA}` },
    })
    expect(meAfterPendingLogout.status).toBe(401)

    // Conta B intacta e sem estado privado de A, inclusive em voltar/avancar e pageshow.
    await page.getByTestId('tutor-sheet-open').click()
    await expect(page.getByTestId('tutor-input')).toHaveValue('')
    await page.getByTestId('tutor-sheet-close').click()
    await page.getByTestId('nav-drafts').click()
    await expect(page.getByTestId('drafts-page')).not.toContainText('Conversa com a Kairya')

    await page.getByTestId('nav-campaigns').click()
    await page.goBack()
    await page.goForward()
    await expect(page.getByTestId('campaigns')).toBeVisible()

    await staleTabA.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await expect(staleTabA.getByTestId('side-nav')).toBeVisible()
    await staleTabA.getByTestId('nav-drafts').click()
    await expect(staleTabA.getByTestId('drafts-page')).not.toContainText('Conversa com a Kairya')
  } finally {
    await context.close()
  }
})

test('SW em espera durante digitação (frozen readonly + recuperação pós-reload) e URL profunda offline com voltar/avançar', async ({
  browser,
  playwright,
}) => {
  const accountA = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `SW A ${EXECUCAO}`,
  })
  const builtSwPath = path.join(REPO_ROOT, 'frontend/dist/sw.js')
  const builtSw = fs.readFileSync(builtSwPath, 'utf8')
  const nextBuildSw = builtSw
    .replace(/"buildId":"[^"]+"/, '"buildId":"e2e-sw-next-build-2"')
    .replace('e.skipWaiting()', '(await new Promise((r)=>setTimeout(r,450)),e.skipWaiting())')
  expect(nextBuildSw).toContain('e2e-sw-next-build-2')
  expect(nextBuildSw).toContain('setTimeout(r,450)')

  const webAdmin = await playwright.request.newContext({
    baseURL: WEB_URL,
    ignoreHTTPSErrors: true,
  })
  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    await loginThroughUI(page, accountA)

    // URL profunda offline + voltar/avançar enquanto totalmente offline.
    await page.getByTestId('nav-flashcards').click()
    await expect(page.getByTestId('flashcards-deck-list')).toBeVisible()

    await context.setOffline(true)
    const deepPage = await context.newPage()
    await deepPage.goto('/flashcards')
    await expect(deepPage.getByTestId('flashcards-deck-list')).toBeVisible()
    await deepPage.goto('/drafts')
    await expect(deepPage.getByTestId('drafts-page')).toBeVisible()
    await deepPage.goBack()
    await expect(deepPage.getByTestId('flashcards-deck-list')).toBeVisible()
    await deepPage.goForward()
    await expect(deepPage.getByTestId('drafts-page')).toBeVisible()
    await deepPage.close()

    await context.setOffline(false)
    await page.getByTestId('nav-headquarters').click()
    const tutorInput = page.getByTestId('tutor-input')
    await expect(tutorInput).toBeVisible()

    const acceptedDraft = `Texto aceito SW ${EXECUCAO}`
    await tutorInput.fill('Rascunho inicial')

    // Servir nova versao real do SW em HTTPS preview para o Chromium detectar update real via reg.update().
    const overrideRes = await webAdmin.put('/_e2e/sw-override', { data: nextBuildSw })
    expect(overrideRes.status()).toBe(204)
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration()
      await registration?.update()
    })

    const updateHeading = page.getByRole('heading', { name: 'Atualização disponível' })
    const updateButton = page.getByRole('button', { name: 'Atualizar agora' })
    await expect(updateHeading).toBeVisible()
    await expect(updateButton).toBeVisible()

    // Enquanto o SW aguarda, usuario continua podendo editar normalmente.
    await expect(tutorInput).not.toHaveAttribute('readonly', '')
    await tutorInput.fill(acceptedDraft)
    await page.waitForTimeout(120)

    // Ao acionar Atualizar agora, atividade congela (readonly / aria-readonly) durante ativacao e recarrega com o texto salvo.
    const reloadPromise = page.waitForEvent('load')
    await updateButton.click()
    await expect(tutorInput).toHaveAttribute('readonly', '')
    await expect(tutorInput).toHaveAttribute('aria-readonly', 'true')
    await tutorInput.focus()
    await page.keyboard.type('X')
    await expect(tutorInput).toHaveValue(acceptedDraft)

    await reloadPromise
    await expect(page.getByTestId('tutor-input')).toHaveValue(acceptedDraft)
    await expect(page.getByRole('heading', { name: 'Atualização disponível' })).toHaveCount(0)
  } finally {
    await webAdmin.delete('/_e2e/sw-override').catch(() => undefined)
    await webAdmin.dispose()
    await context.close()
  }
})

test('cache HTTP private no-store A/B, zero /api/* no Cache Storage e spoof de X-Forwarded-For contra --no-proxy-headers', async ({
  browser,
  playwright,
}) => {
  const accountA = await seedFreshAccount({ locale: 'pt-BR', display_name: `Cache A ${EXECUCAO}` })
  const accountB = await seedFreshAccount({ locale: 'pt-BR', display_name: `Cache B ${EXECUCAO}` })

  const apiCacheControls: Array<{ path: string; header: string | undefined }> = []
  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    page.on('response', (response) => {
      const pathname = new URL(response.url()).pathname
      if (pathname.startsWith('/api/') && response.status() === 200) {
        apiCacheControls.push({
          path: pathname,
          header: response.headers()['cache-control'],
        })
      }
    })

    await loginThroughUI(page, accountA)
    await page.getByTestId('nav-sessions').click()
    await page.getByTestId('account-tab-sessions').click()
    await expect(page.getByTestId('auth-session-list')).toBeVisible()

    // Sair de A e entrar em B para verificar cabecalhos nos dois usuarios.
    await page
      .getByTestId('auth-session-list')
      .getByRole('button', { name: 'Sair deste aparelho' })
      .click()
    const confirmLogout = page.getByRole('dialog').getByRole('button', { name: 'Confirmar saída' })
    const loginForm = page.getByTestId('auth-login-form')
    await expect(confirmLogout.or(loginForm)).toBeVisible()
    if (await confirmLogout.isVisible()) {
      await confirmLogout.click()
    }
    await expect(loginForm).toBeVisible()
    await loginThroughUI(page, accountB)

    const readAuthenticated = () =>
      apiCacheControls.filter((item) =>
        ['/api/me', '/api/missions', '/api/progress', '/api/cycle', '/api/auth/sessions'].includes(
          item.path,
        ),
      )
    await expect.poll(() => readAuthenticated().length).toBeGreaterThanOrEqual(8)
    for (const entry of readAuthenticated()) {
      expect(entry.header, entry.path).toContain('private')
      expect(entry.header, entry.path).toContain('no-store')
    }

    // Nenhuma resposta /api/* pode entrar em qualquer bucket do Cache Storage do SW.
    const cacheInventory = await page.evaluate(async () => {
      const names = await caches.keys()
      const apiUrls: string[] = []
      for (const name of names) {
        const cache = await caches.open(name)
        const requests = await cache.keys()
        for (const req of requests) {
          if (new URL(req.url).pathname.startsWith('/api/')) {
            apiUrls.push(req.url)
          }
        }
      }
      return { names, apiUrls }
    })
    expect(cacheInventory.names.some((name) => name.startsWith('kairyaquest-precache-v1:'))).toBe(
      true,
    )
    expect(cacheInventory.apiUrls).toEqual([])
  } finally {
    await context.close()
  }

  // Spoof de X-Forwarded-For / Forwarded / X-Real-IP contra API real com --no-proxy-headers.
  // Congela o relogio da API para os 32 requests nao cruzarem uma virada de minuto UTC (:00.000).
  await resetE2ERateLimits()
  try {
    const freezeRes = await fetch(`${API_URL}/_e2e/clock`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ now: new Date().toISOString() }),
    })
    expect(freezeRes.status).toBe(200)
    const csrfRes = await fetch(`${API_URL}/api/auth/csrf`, {
      headers: { Origin: WEB_URL },
    })
    expect(csrfRes.status).toBe(200)
    const setCookie = csrfRes.headers.get('set-cookie')
    expect(setCookie).toBeTruthy()
    const preCookie = setCookie!.split(';', 1)[0]!
    const csrfBody = (await csrfRes.json()) as { csrf_token: string }

    const statuses: number[] = []
    let blockedBody: { detail?: string } | null = null
    let retryAfter: string | null = null

    for (let i = 1; i <= 32; i += 1) {
      const spoofIp = `198.51.100.${String(i)}`
      const attempt = await fetch(`${API_URL}/api/auth/login`, {
        method: 'POST',
        headers: {
          Origin: WEB_URL,
          Cookie: preCookie,
          'X-CSRF-Token': csrfBody.csrf_token,
          'X-Forwarded-For': spoofIp,
          Forwarded: `for=${spoofIp}`,
          'X-Real-IP': spoofIp,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          email: `spoof-${String(i)}@e2e.example.org`,
          password: 'WrongPassword!1',
        }),
      })
      statuses.push(attempt.status)
      if (attempt.status === 429) {
        retryAfter = attempt.headers.get('retry-after')
        blockedBody = (await attempt.json()) as { detail?: string }
        break
      }
    }

    expect(statuses.slice(0, 30).every((code) => code === 401)).toBe(true)
    expect(statuses.at(-1)).toBe(429)
    expect(retryAfter).toBeTruthy()
    expect(blockedBody?.detail).toBeTruthy()

    // Confirmar ainda que createWebRequestContext/API funciona intacto para o proximo teste apos limpar limites.
    const apiB = await createWebRequestContext(playwright, accountB)
    expect((await apiB.get('/api/me')).status()).toBe(200)
    await apiB.dispose()
  } finally {
    const unfreezeRes = await fetch(`${API_URL}/_e2e/clock`, { method: 'DELETE' })
    expect(unfreezeRes.status).toBe(204)
    await resetE2ERateLimits()
  }
})
