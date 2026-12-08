import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { esperarAnimacoesFinitas } from './animacoes'
import { dismissDailyChrome, loginThroughUI, seedFreshAccount } from './auth'
import { campoDeHorario, instanteRelativo } from './datas'
import { reiniciar } from './falso'
import { API_URL } from './servers'

const EXECUCAO = randomUUID().slice(0, 8)
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/

async function expectNoAxeViolations(page: Page): Promise<void> {
  await esperarAnimacoesFinitas(page)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth)
}

test.beforeEach(async () => {
  await reiniciar()
})

test('estudo ativo ponta a ponta: criação com rascunho IDB + foco pause/resume/complete + resumo + mobile 390x844 e arte dojo/flashcards + axe + X-Request-ID', async ({
  browser,
}) => {
  const account = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Estudante ${EXECUCAO}`,
  })

  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    const requestIds: string[] = []
    page.on('response', (res) => {
      const url = new URL(res.url())
      if (url.pathname.startsWith('/api/')) {
        const reqId = res.headers()['x-request-id']
        if (typeof reqId === 'string') {
          requestIds.push(reqId)
        }
      }
    })

    await loginThroughUI(page, account)

    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text())
      }
    })
    page.on('pageerror', (error) => {
      pageErrors.push(error.message)
    })

    // 1. Verificar resumo inicial + banner dojo com lanterna 3D + imagem carregada.
    const summaryPanel = page.getByTestId('study-summary')
    await expect(summaryPanel).toBeVisible()
    await expect(summaryPanel.getByTestId('study-summary-empty')).toBeVisible()
    await expectNoAxeViolations(page)

    const dojoLantern = page
      .getByTestId('hq-dojo-banner')
      .locator('video[poster="/art/focus/lantern-still.webp"]')
    await expect(dojoLantern).toHaveCount(1)
    await expect(dojoLantern.locator('source[src="/art/focus/lantern-loop.webm"]')).toHaveCount(1)
    await expect(dojoLantern).toBeVisible()
    const lanternAssets = await page.evaluate(async () => {
      const [stillRes, loopRes] = await Promise.all([
        fetch('/art/focus/lantern-still.webp'),
        fetch('/art/focus/lantern-loop.webm'),
      ])
      return {
        stillStatus: stillRes.status,
        stillBytes: (await stillRes.blob()).size,
        loopStatus: loopRes.status,
        loopBytes: (await loopRes.blob()).size,
      }
    })
    expect(lanternAssets.stillStatus).toBe(200)
    expect(lanternAssets.stillBytes).toBeGreaterThan(0)
    expect(lanternAssets.loopStatus).toBe(200)
    expect(lanternAssets.loopBytes).toBeGreaterThan(0)

    // 2. Criar missão avulsa com rascunho em IndexedDB sobrevivendo a reload.
    const missionTitle = `Revisar árvore B+ ${EXECUCAO}`
    const criterionText = `Anotar invariantes de split e merge (${EXECUCAO})`
    const deadlineInput = campoDeHorario(instanteRelativo(7, 19, 30))

    await page.getByTestId('create-mission-toggle').click()
    await expect(page.getByTestId('create-mission-form')).toBeVisible()
    await page.getByTestId('create-mission-instructions').fill(missionTitle)
    await page.getByTestId('create-mission-criterion').fill(criterionText)
    await page.getByTestId('create-mission-preset-30').click()
    await page.getByTestId('create-mission-deadline').fill(deadlineInput)
    await expect(page.getByTestId('create-mission-draft-saved')).toBeVisible()

    // Reload: formulário reabre automaticamente com rascunho restaurado do IndexedDB.
    await page.reload()
    await expect(page.getByTestId('create-mission-form')).toBeVisible()
    await expect(page.getByTestId('create-mission-instructions')).toHaveValue(missionTitle)
    await expect(page.getByTestId('create-mission-criterion')).toHaveValue(criterionText)

    const createResponsePromise = page.waitForResponse(
      (res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/missions',
    )
    await page.getByTestId('create-mission-submit').click()
    const createResponse = await createResponsePromise
    expect(createResponse.status()).toBe(201)
    expect(createResponse.headers()['x-request-id']).toMatch(REQUEST_ID_RE)
    const createdMission = (await createResponse.json()) as { id: number }

    const missionCard = page
      .getByTestId('mission-item')
      .filter({ has: page.getByRole('heading', { name: missionTitle }) })
    await expect(missionCard).toBeVisible()

    // 3. Foco ao vivo: start abre sessão -> avança relógio +120s -> pause -> reload preserva -> resume -> complete.
    const t0 = Date.now()
    const lockRes = await fetch(`${API_URL}/_e2e/clock`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ now: new Date(t0).toISOString() }),
    })
    expect(lockRes.status).toBe(200)

    await missionCard.getByTestId('mission-start').click()
    await expect(missionCard.getByTestId('mission-focus-badge')).toHaveText('Em foco')
    await expect(missionCard.getByTestId('mission-focus-timer')).toBeVisible()

    const advanceRes = await fetch(`${API_URL}/_e2e/clock`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ now: new Date(t0 + 120_000).toISOString() }),
    })
    expect(advanceRes.status).toBe(200)

    const pauseResPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === `/api/missions/${String(createdMission.id)}/focus/pause`,
    )
    await missionCard.getByTestId('mission-focus-pause').click()
    const pauseRes = await pauseResPromise
    expect(pauseRes.status()).toBe(200)
    expect(pauseRes.headers()['x-request-id']).toMatch(REQUEST_ID_RE)
    await expect(missionCard.getByTestId('mission-focus-badge')).toHaveText('Em pausa')
    await expect(missionCard.getByTestId('mission-focus-timer')).toHaveText('02:00')

    // Reload preserva o estado pausado no Postgres.
    await page.reload()
    const reloadedCard = page
      .getByTestId('mission-item')
      .filter({ has: page.getByRole('heading', { name: missionTitle }) })
    await expect(reloadedCard.getByTestId('mission-focus-badge')).toHaveText('Em pausa')
    await expect(reloadedCard.getByTestId('mission-focus-timer')).toHaveText('02:00')

    const resumeResPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === `/api/missions/${String(createdMission.id)}/focus/resume`,
    )
    await reloadedCard.getByTestId('mission-focus-resume').click()
    const resumeRes = await resumeResPromise
    expect(resumeRes.status()).toBe(200)
    await expect(reloadedCard.getByTestId('mission-focus-badge')).toHaveText('Em foco')

    const summaryAfterCompletePromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'GET' && new URL(res.url()).pathname === '/api/progress/summary',
    )
    await reloadedCard.getByTestId('mission-complete').click()
    const summaryAfterComplete = await summaryAfterCompletePromise
    expect(summaryAfterComplete.status()).toBe(200)
    expect(summaryAfterComplete.headers()['cache-control']).toContain('no-store')

    await expect(reloadedCard.getByTestId('mission-focus-badge')).toHaveText('Foco registrado')
    await expect(reloadedCard.getByTestId('mission-focus-timer')).toHaveText('02:00')
    await expect(summaryPanel.getByTestId('study-summary-focus')).toHaveText('2 min')
    await expect(summaryPanel.getByTestId('study-summary-missions')).toHaveText('1')
    await summaryPanel.getByTestId('study-summary-window-30d').click()
    await expect(summaryPanel.getByTestId('study-summary-missions')).toHaveText('1')

    // 4. Mobile 390x844: QG + Drafts + Flashcards (cena & empty art + axe + 0 overflow).
    await page.setViewportSize({ width: 390, height: 844 })
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)

    await page.getByTestId('nav-drafts').click()
    await expect(page.getByTestId('drafts-page')).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)

    await page.getByTestId('nav-flashcards').click()
    await expect(page.getByTestId('flashcards')).toBeVisible()
    const emptyArt = page.locator('img[src="/art/empty/flashcards.webp"]')
    await expect(emptyArt).toHaveCount(1)
    expect(
      await emptyArt.evaluate((img) => {
        const el = img as HTMLImageElement
        return el.complete && el.naturalWidth > 0
      }),
    ).toBe(true)
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)

    expect(requestIds.length).toBeGreaterThan(0)
    for (const id of requestIds) {
      expect(id).toMatch(REQUEST_ID_RE)
    }
    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
  } finally {
    await fetch(`${API_URL}/_e2e/clock`, { method: 'DELETE' }).catch(() => undefined)
    await context.close()
  }
})

test('perfil (PATCH /api/me) e troca de senha revoga segunda sessão mantendo sessão atual autenticada + X-Request-ID', async ({
  browser,
}) => {
  const passwordInitial = `SenhaInicialP2-${EXECUCAO}`
  const passwordNew = `SenhaNovaSeguraP2-${EXECUCAO}`
  const account = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Antes ${EXECUCAO}`,
    password: passwordInitial,
  })

  const contextA = await browser.newContext()
  const contextB = await browser.newContext()
  await dismissDailyChrome(contextA)
  await dismissDailyChrome(contextB)

  try {
    const pageA = await contextA.newPage()
    const pageB = await contextB.newPage()

    // Autenticar duas sessões independentes na mesma conta.
    await loginThroughUI(pageA, { email: account.email, password: passwordInitial })
    await loginThroughUI(pageB, { email: account.email, password: passwordInitial })

    // Confirmar sessão B autenticada antes da troca de senha.
    const meBeforeB = await pageB.evaluate(async () => {
      const res = await fetch('/api/me', { credentials: 'include' })
      return { status: res.status, reqId: res.headers.get('x-request-id') }
    })
    expect(meBeforeB.status).toBe(200)
    expect(meBeforeB.reqId).toMatch(REQUEST_ID_RE)

    // Sessão A navega até Conta e sessões -> atualiza display_name e troca a senha.
    await pageA.getByTestId('nav-sessions').click()
    await expect(pageA.getByTestId('auth-profile-security')).toBeVisible()
    await expect(pageA.getByTestId('password-revocation-warning')).toBeVisible()
    await expectNoAxeViolations(pageA)

    const updatedName = `Depois ${EXECUCAO}`
    await pageA.getByTestId('profile-display-name-input').fill(updatedName)
    await pageA.getByTestId('profile-save-submit').click()
    await expect(pageA.getByTestId('profile-save-status')).toContainText(
      'Nome de exibição atualizado.',
    )

    await pageA.reload()
    await expect(pageA.getByTestId('profile-display-name-input')).toHaveValue(updatedName)

    await pageA.getByTestId('security-current-password').fill(passwordInitial)
    await pageA.getByTestId('security-new-password').fill(passwordNew)
    await pageA.getByTestId('security-password-submit').click()
    await expect(pageA.getByTestId('security-password-status')).toContainText(/encerrada/)

    // Sessão A segue autenticada com novo CSRF; outra ação mutável ou atualização continua funcionando.
    const nameAgain = `Confirmado ${EXECUCAO}`
    await pageA.getByTestId('profile-display-name-input').fill(nameAgain)
    await pageA.getByTestId('profile-save-submit').click()
    await expect(pageA.getByTestId('profile-save-status')).toContainText(
      'Nome de exibição atualizado.',
    )

    // Sessão B foi revogada no servidor e cai ao validar /api/me ou recarregar.
    const meAfterB = await pageB.evaluate(async () => {
      const res = await fetch('/api/me', { credentials: 'include' })
      return res.status
    })
    expect(meAfterB).toBe(401)
    await pageB.reload()
    await expect(pageB.getByTestId('auth-login-form')).toBeVisible()
  } finally {
    await contextA.close()
    await contextB.close()
  }
})
