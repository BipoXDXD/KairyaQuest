import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { esperarAnimacoesFinitas } from './animacoes'
import { clearE2EEmails, configureFakeTurnstile, fetchE2EEmails, resetE2ERateLimits } from './auth'
import { reiniciar } from './falso'

interface TurnstileStubState {
  renderCount: number
  resetCount: number
  sitekeys: string[]
  actions: Array<string | undefined>
  emitToken: (token: string) => void
  emitExpired: () => void
}

const TURNSTILE_STUB_SCRIPT = `
(() => {
  let latestOpts = null;
  const state = {
    renderCount: 0,
    resetCount: 0,
    sitekeys: [],
    actions: [],
    emitToken(token) {
      if (latestOpts && typeof latestOpts.callback === 'function') {
        latestOpts.callback(token);
      }
    },
    emitExpired() {
      if (latestOpts && typeof latestOpts['expired-callback'] === 'function') {
        latestOpts['expired-callback']();
      }
    },
  };
  window.__turnstileStub = state;
  window.turnstile = {
    render(container, opts) {
      latestOpts = opts;
      state.renderCount += 1;
      state.sitekeys.push(opts.sitekey);
      state.actions.push(opts.action);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-testid', 'e2e-turnstile-solve');
      btn.textContent = 'Confirmar verificação de teste';
      btn.style.minHeight = '44px';
      btn.style.padding = '8px 16px';
      btn.style.borderRadius = '8px';
      btn.style.border = '1px solid #8a94a6';
      btn.style.background = '#10151f';
      btn.style.color = '#f5f2eb';
      btn.style.cursor = 'pointer';
      btn.addEventListener('click', () => state.emitToken('e2e-valid-token'));
      container.replaceChildren(btn);
      return 'e2e-widget-' + String(state.renderCount);
    },
    reset() {
      state.resetCount += 1;
    },
    remove(container) {
      if (container && typeof container.replaceChildren === 'function') {
        container.replaceChildren();
      }
    },
  };
})();
`

async function installTurnstileStub(page: Page): Promise<void> {
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript; charset=utf-8',
      body: TURNSTILE_STUB_SCRIPT,
    })
  })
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

async function runSignupWithTurnstileFlow(page: Page, email: string): Promise<void> {
  const registerPayloads: Array<{ email?: string; turnstile_token?: string | null }> = []
  await installTurnstileStub(page)
  page.on('request', (req) => {
    if (req.url().endsWith('/api/auth/register') && req.method() === 'POST') {
      registerPayloads.push(
        JSON.parse(req.postData() ?? '{}') as { email?: string; turnstile_token?: string | null },
      )
    }
  })

  await page.goto('/account/register')
  await expect(page.getByTestId('auth-register-form')).toBeVisible()
  const widget = page.getByTestId('auth-turnstile-widget')
  await expect(widget).toBeVisible()
  const solveBtn = page.getByTestId('e2e-turnstile-solve')
  await expect(solveBtn).toBeVisible()

  const solveBox = await solveBtn.boundingBox()
  expect(solveBox).not.toBeNull()
  expect(solveBox?.height ?? 0).toBeGreaterThanOrEqual(44)

  const submitBtn = page.getByRole('button', { name: 'Criar conta' })
  expect((await submitBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)

  await expectCleanLayoutAndAxe(page)

  // Preenche campos válidos, mas sem concluir desafio: bloqueia no cliente sem POST
  await page.getByLabel('Nome de exibição').fill('Estudante Turnstile')
  await page.getByLabel('E-mail').fill(email)
  await page.getByLabel('Senha').fill('SenhaForte!1')
  await submitBtn.click()
  await expect(page.getByRole('alert')).toHaveText(
    'Conclua a verificação de segurança antes de criar a conta.',
  )
  expect(registerPayloads).toHaveLength(0)

  // Emite token recusado -> backend retorna 403 fail-closed, exibe erro e reseta widget
  await page.evaluate(() => {
    const win = window as unknown as { __turnstileStub: TurnstileStubState }
    win.__turnstileStub.emitToken('e2e-bad-token')
  })
  await expect(page.getByRole('alert')).toHaveCount(0)
  const rejectedResponsePromise = page.waitForResponse(
    (res) => res.url().endsWith('/api/auth/register') && res.request().method() === 'POST',
  )
  await submitBtn.click()
  const rejectedResponse = await rejectedResponsePromise
  expect(rejectedResponse.status()).toBe(403)
  expect(await rejectedResponse.json()).toMatchObject({ code: 'turnstile_failed' })

  await expect(page.getByRole('alert')).toHaveText(
    'Não foi possível confirmar a verificação de segurança. Tente novamente.',
  )
  const stubAfterReject = await page.evaluate(() => {
    const win = window as unknown as { __turnstileStub: TurnstileStubState }
    return {
      resetCount: win.__turnstileStub.resetCount,
      sitekeys: win.__turnstileStub.sitekeys,
      actions: win.__turnstileStub.actions,
    }
  })
  expect(stubAfterReject.resetCount).toBe(1)
  expect(stubAfterReject.sitekeys).toEqual(['e2e-turnstile-site-key'])
  expect(stubAfterReject.actions).toEqual(['register'])
  expect(await fetchE2EEmails(email)).toHaveLength(0)

  // Conclui desafio válido -> 202, mensagem neutra e e-mail entregue na caixa sintética
  await solveBtn.click()
  const acceptedResponsePromise = page.waitForResponse(
    (res) => res.url().endsWith('/api/auth/register') && res.request().method() === 'POST',
  )
  await submitBtn.click()
  const acceptedResponse = await acceptedResponsePromise
  expect(acceptedResponse.status()).toBe(202)
  await expect(page.getByText(/Se os dados estiverem disponíveis/)).toBeVisible()

  expect(registerPayloads).toHaveLength(2)
  expect(registerPayloads[0]?.turnstile_token).toBe('e2e-bad-token')
  expect(registerPayloads[1]?.turnstile_token).toBe('e2e-valid-token')

  await expect.poll(async () => (await fetchE2EEmails(email)).length).toBe(1)
  await expectCleanLayoutAndAxe(page)
}

test.beforeEach(async () => {
  await reiniciar()
  await clearE2EEmails()
  await resetE2ERateLimits()
})

test('desktop 1440x900 e mobile 390x844: cadastro exige Turnstile, trata recusa 403 fail-closed, aceita token válido e mantém axe limpo', async ({
  browser,
}) => {
  await configureFakeTurnstile({
    enabled: true,
    site_key: 'e2e-turnstile-site-key',
    accept_tokens: ['e2e-valid-token'],
  })

  const desktopContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    ignoreHTTPSErrors: true,
  })
  const desktopPage = await desktopContext.newPage()
  try {
    await runSignupWithTurnstileFlow(desktopPage, 'turnstile-desktop@example.org')
  } finally {
    await desktopContext.close()
  }

  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    ignoreHTTPSErrors: true,
  })
  const mobilePage = await mobileContext.newPage()
  try {
    await runSignupWithTurnstileFlow(mobilePage, 'turnstile-mobile@example.org')
  } finally {
    await mobileContext.close()
  }
})
