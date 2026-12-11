import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { esperarAnimacoesFinitas } from './animacoes'
import {
  configureFakeGoogleOAuth,
  createWebRequestContext,
  dismissDailyChrome,
  fetchE2EEmails,
  loginThroughUI,
  loginWithFakeGoogle,
  resetE2ERateLimits,
  resetFakeGoogleOAuth,
  seedFreshAccount,
} from './auth'
import { instanteRelativo, isoUtc } from './datas'
import { WEB_URL } from './servers'

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const

const OWNER_DATA_STORES = [
  'drafts',
  'pending_operations',
  'downloaded_decks',
  'review_events',
  'cached_snapshots',
] as const

interface AccountExportFile {
  schema_version: number
  account: { email: string; account_id: string }
}

type LocalRecords = Record<string, { key: unknown; value: unknown }[]>

/**
 * Nada sai da tela: nem a página rola de lado, nem algo dos painéis, do diálogo
 * ou da página do link passa da borda ou vaza do próprio cartão.
 */
async function expectFitsAndAccessible(page: Page): Promise<void> {
  await esperarAnimacoesFinitas(page)
  const overflowing = await page.evaluate(() => {
    const width = document.documentElement.clientWidth
    const cards = [
      '[data-testid="account-data-section"]',
      '[data-testid="account-deletion-section"]',
      '[data-testid="delete-account-page"] main',
      'dialog[open]',
    ]
    const selector = ['[role="tablist"]', '[role="tab"]', ...cards, ...cards.map((c) => `${c} *`)]
    return {
      page: document.documentElement.scrollWidth > width,
      cards: [...document.querySelectorAll(cards.join(', '))]
        .filter((element) => element.scrollWidth > element.clientWidth)
        .map((element) => element.outerHTML.slice(0, 120)),
      elements: [...document.querySelectorAll(selector.join(', '))]
        .filter((element) => {
          // Só para leitor de tela: recortado em 1px, nada dele aparece.
          if (element.closest('.sr-only') !== null) return false
          const box = element.getBoundingClientRect()
          return box.left < 0 || box.right > width
        })
        .map((element) => element.outerHTML.slice(0, 120)),
    }
  })
  expect(overflowing).toEqual({ page: false, cards: [], elements: [] })
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

/** Todo botão, aba e link de `root` tem pelo menos 44x44. */
async function expectTouchTargets(root: Locator): Promise<void> {
  const targets = await root.locator('button:visible, a[href]:visible').all()
  expect(targets.length).toBeGreaterThan(0)
  for (const target of targets) {
    const box = await target.boundingBox()
    const label = await target.innerText()
    expect(box?.height, label).toBeGreaterThanOrEqual(44)
    expect(box?.width, label).toBeGreaterThanOrEqual(44)
  }
}

/** Tudo o que o IndexedDB do app guarda neste navegador, por store. */
async function readLocalRecords(page: Page): Promise<LocalRecords> {
  return page.evaluate(async () => {
    const settle = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('IndexedDB'))
      })
    const database = await settle(indexedDB.open('kairyaquest-local'))
    try {
      const tx = database.transaction([...database.objectStoreNames], 'readonly')
      const stores = await Promise.all(
        [...database.objectStoreNames].map(async (name) => {
          const store = tx.objectStore(name)
          const [keys, values] = await Promise.all([
            settle(store.getAllKeys()),
            settle<unknown[]>(store.getAll()),
          ])
          return [name, keys.map((key, index) => ({ key, value: values[index] }))] as const
        }),
      )
      return Object.fromEntries(stores)
    } finally {
      database.close()
    }
  })
}

/** Os registros locais de uma conta: pela chave `[conta, …]` ou pelo conteúdo. */
async function readAccountRecords(page: Page, accountId: string): Promise<LocalRecords> {
  const records = await readLocalRecords(page)
  return Object.fromEntries(
    Object.entries(records)
      .map(
        ([name, rows]) =>
          [name, rows.filter((row) => JSON.stringify(row).includes(accountId))] as const,
      )
      .filter(([, rows]) => rows.length > 0),
  )
}

/** Deixa dados reais da conta no aparelho: um rascunho e o retrato do Quartel-General. */
async function writeTutorDraft(page: Page, accountId: string, text: string): Promise<void> {
  const open = page.getByTestId('tutor-sheet-open')
  const input = page.getByTestId('tutor-input')
  await expect(open.or(input).first()).toBeVisible()
  const inSheet = await open.isVisible()
  if (inSheet) await open.click()
  await input.fill(text)
  await expect
    .poll(async () => {
      const records = await readAccountRecords(page, accountId)
      return {
        draft: JSON.stringify(records.drafts ?? []).includes(text),
        snapshot: (records.cached_snapshots ?? []).length > 0,
      }
    })
    .toEqual({ draft: true, snapshot: true })
  if (inSheet) await page.getByTestId('tutor-sheet-close').click()
}

async function openYourData(page: Page): Promise<Locator> {
  await page.getByTestId('nav-sessions').click()
  await page.getByRole('tab', { name: 'Seus dados' }).click()
  const panel = page.getByRole('region', { name: 'Excluir conta' })
  await expect(panel).toBeVisible()
  return panel
}

/** Pede a exclusão pelo painel e pelo diálogo. Para no aviso de pedido recebido. */
async function requestDeletion(page: Page, email: string): Promise<void> {
  const panel = await openYourData(page)
  await panel.getByRole('button', { name: 'Excluir minha conta' }).click()
  const dialog = page.getByRole('dialog', { name: 'Pedir a exclusão da conta?' })
  await expect(dialog).toContainText(email)
  await dialog.getByRole('button', { name: 'Enviar link' }).click()
  await expect(panel.getByRole('status')).toContainText(
    `Pedido recebido. O link chegará em ${email}`,
  )
}

/** O link que chegou na caixa de entrada, lido do corpo do e-mail. */
async function readDeletionLink(email: string): Promise<string> {
  await expect.poll(async () => (await fetchE2EEmails(email)).length).toBe(1)
  const [message] = await fetchE2EEmails(email)
  expect(message.subject).toBe('Confirme a exclusão da sua conta')
  const link = /https:\/\/\S+/.exec(message.body)?.[0] ?? ''
  expect(message.token).toBeTruthy()
  expect(link).toBe(`${WEB_URL}/account/delete#token=${message.token ?? ''}`)
  return link
}

/** Abre o link: a página pede a confirmação e o token já saiu da URL. */
async function openDeletionLink(page: Page, link: string): Promise<Locator> {
  await page.goto(link)
  const card = page.getByRole('region', { name: 'Excluir sua conta' })
  await expect(card.getByRole('button', { name: 'Excluir definitivamente' })).toBeVisible()
  await expect(page).toHaveURL(`${WEB_URL}/account/delete`)
  return card
}

async function confirmDeletion(page: Page, card: Locator): Promise<void> {
  await card.getByRole('button', { name: 'Excluir definitivamente' }).click()
  const title = page.getByRole('heading', { name: 'Sua conta foi excluída' })
  await expect(title).toBeVisible()
  await expect(title).toBeFocused()
}

async function readMe(page: Page): Promise<{ status: number; accountId: string | null }> {
  return page.evaluate(async () => {
    const response = await fetch('/api/me')
    const body = (await response.json()) as { account_id?: string }
    return { status: response.status, accountId: body.account_id ?? null }
  })
}

async function readDeviceMark(page: Page): Promise<string | null> {
  return page.evaluate(() => window.localStorage.getItem('kairyaquest.lastGreeting'))
}

async function hasSessionCookie(context: BrowserContext): Promise<boolean> {
  return (await context.cookies()).some((cookie) => cookie.name === '__Host-kairyaquest-session')
}

/** Sai pela lista de sessões e espera a tela de entrada. */
async function logoutThroughUI(page: Page): Promise<void> {
  await page.getByTestId('nav-sessions').click()
  await page.getByTestId('account-tab-sessions').click()
  await page.getByRole('button', { name: 'Sair deste aparelho' }).click()
  await expect(page.getByTestId('auth-login-form')).toBeVisible()
}

test.beforeEach(async () => {
  await resetE2ERateLimits()
})

for (const { name, width, height } of VIEWPORTS) {
  test(`Conta → Seus dados baixa o histórico da conta em ${name} (${String(width)}x${String(height)})`, async ({
    browser,
  }) => {
    const account = await seedFreshAccount({ locale: 'pt-BR', display_name: `Dados ${name}` })
    const context = await browser.newContext({
      acceptDownloads: true,
      viewport: { width, height },
    })
    await dismissDailyChrome(context)

    try {
      const page = await context.newPage()
      await loginThroughUI(page, account)
      await page.getByTestId('nav-sessions').click()
      await page.getByRole('tab', { name: 'Seus dados' }).click()
      const section = page.getByRole('region', { name: 'Baixar seus dados' })
      await expect(section).toBeVisible()

      const button = section.getByRole('button', { name: 'Baixar meus dados' })
      await expectTouchTargets(section)
      await expectTouchTargets(page.getByRole('tablist'))
      await expectFitsAndAccessible(page)

      const downloadPromise = page.waitForEvent('download')
      await button.click()
      const download = await downloadPromise
      const filename = download.suggestedFilename()
      expect(filename).toMatch(/^kairyaquest-export-\d{4}-\d{2}-\d{2}\.json$/)
      const file = JSON.parse(await readFile(await download.path(), 'utf-8')) as AccountExportFile
      expect(file.schema_version).toBe(1)
      expect(file.account.email).toBe(account.email)
      expect(file.account.account_id).toBe(account.account_id)

      await expect(section.getByRole('status')).toHaveText(`Arquivo ${filename} pronto.`)
      await expect(button).toBeEnabled()
      await expectFitsAndAccessible(page)
    } finally {
      await context.close()
    }
  })

  test(`excluir a conta pelo link do e-mail apaga a conta e os dados do navegador em ${name} (${String(width)}x${String(height)})`, async ({
    browser,
  }) => {
    // Sem hífen nem ponto, o endereço não tem onde quebrar: é o pior caso em 390 px.
    const email = `estudantecomenderecomuitocomprido${randomUUID().replaceAll('-', '').slice(0, 30)}@e2e.example.org`
    const account = await seedFreshAccount({
      locale: 'pt-BR',
      display_name: `Excluir ${name}`,
      email,
    })
    const context = await browser.newContext({ viewport: { width, height } })
    const otherDevice = await browser.newContext({ viewport: { width, height } })
    await dismissDailyChrome(context)
    await dismissDailyChrome(otherDevice)

    try {
      const page = await context.newPage()
      await loginThroughUI(page, account)
      await writeTutorDraft(page, account.account_id, `Rascunho ${randomUUID()}`)

      // Pedir: painel, diálogo e aviso, sem apagar nada.
      const panel = await openYourData(page)
      await expectTouchTargets(panel)
      await expectFitsAndAccessible(page)
      await panel.getByRole('button', { name: 'Excluir minha conta' }).click()
      const dialog = page.getByRole('dialog', { name: 'Pedir a exclusão da conta?' })
      await expect(dialog).toContainText(email)
      // A janela não encosta nas bordas da tela, nem no celular.
      const box = await dialog.boundingBox()
      expect(box?.x).toBeGreaterThanOrEqual(16)
      await expectTouchTargets(dialog)
      await expectFitsAndAccessible(page)
      await dialog.getByRole('button', { name: 'Cancelar' }).click()
      await expect(dialog).toHaveCount(0)
      expect(await fetchE2EEmails(email)).toEqual([])

      await requestDeletion(page, email)
      await expectFitsAndAccessible(page)

      // Abrir o link também não apaga: a conta ainda entra em outro aparelho.
      const card = await openDeletionLink(page, await readDeletionLink(email))
      await expectTouchTargets(page.getByTestId('delete-account-page').getByRole('main'))
      await expectFitsAndAccessible(page)
      const otherPage = await otherDevice.newPage()
      await loginThroughUI(otherPage, account)
      expect(await readMe(otherPage)).toEqual({ status: 200, accountId: account.account_id })
      expect(await readDeviceMark(page)).not.toBeNull()

      await confirmDeletion(page, card)
      await expectTouchTargets(page.getByTestId('delete-account-page').getByRole('main'))
      await expectFitsAndAccessible(page)

      // Só ficam o contador de sessões e o bloqueio de reabertura da sessão encerrada.
      await expect
        .poll(async () => {
          const records = await readLocalRecords(page)
          return Object.fromEntries(
            Object.entries(records).map(([store, rows]) => [store, rows.map((row) => row.key)]),
          )
        })
        .toEqual({
          ...Object.fromEntries(OWNER_DATA_STORES.map((store) => [store, []])),
          local_session: ['epoch', 'signed_out'],
          pending_revocations: [],
        })
      expect(await readAccountRecords(page, account.account_id)).toEqual({})
      expect(await readDeviceMark(page)).toBeNull()
      expect(await hasSessionCookie(context)).toBe(false)

      // A sessão aberta no outro aparelho caiu, e o login é recusado.
      expect((await readMe(otherPage)).status).toBe(401)
      await page.getByRole('link', { name: 'Ir para a entrada' }).click()
      const form = page.getByTestId('auth-login-form')
      await form.getByLabel('E-mail').fill(account.email)
      await form.getByLabel('Senha').fill(account.password)
      await form.getByRole('button', { name: 'Entrar', exact: true }).click()
      await expect(form.getByRole('alert')).toHaveText('E-mail ou senha inválidos.')
      await expect(page).toHaveURL(/\/account\/login$/)
    } finally {
      await otherDevice.close()
      await context.close()
    }
  })
}

test('conta Google: sair e entrar de novo no mesmo navegador, sem reabrir a sessão encerrada', async ({
  browser,
}) => {
  const execution = randomUUID()
  await configureFakeGoogleOAuth({
    enabled: true,
    subject: `e2e-google-${execution}`,
    email: `google-${execution}@example.org`,
    display_name: 'Ana Google',
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    ignoreHTTPSErrors: true,
  })
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    await loginWithFakeGoogle(page)
    const account = await readMe(page)
    expect(account.status).toBe(200)

    await logoutThroughUI(page)
    expect((await readMe(page)).status).toBe(401)
    await loginWithFakeGoogle(page)
    expect(await readMe(page)).toEqual(account)

    // A saída não chega ao servidor: o cookie segue vivo, mas o app não reabre a sessão.
    await page.route('**/api/auth/logout', (route) => route.abort())
    await logoutThroughUI(page)
    expect(await readMe(page)).toEqual(account)
    await page.goto('/headquarters')
    await expect(page).toHaveURL(/\/account\/login$/)
    await expect(page.getByTestId('auth-google-button')).toBeVisible()
    await expect(page.getByTestId('headquarters')).toHaveCount(0)

    await loginWithFakeGoogle(page)
    expect(await readMe(page)).toEqual(account)
    await page.reload()
    await expect(page.getByTestId('headquarters')).toBeVisible()
  } finally {
    await resetFakeGoogleOAuth()
    await context.close()
  }
})

test('conta Google, sem senha: o mesmo link exclui, e entrar de novo no mesmo navegador cria outra conta, vazia', async ({
  browser,
}) => {
  const execution = randomUUID()
  const email = `google-${execution}@example.org`
  await configureFakeGoogleOAuth({
    enabled: true,
    subject: `e2e-google-${execution}`,
    email,
    display_name: 'Ana Google',
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    ignoreHTTPSErrors: true,
  })
  await dismissDailyChrome(context)
  const missionTitle = `Missão Google ${execution}`
  const readMissions = (page: Page) =>
    page.evaluate(async () => {
      const response = await fetch('/api/missions')
      return { status: response.status, body: await response.text() }
    })

  try {
    const page = await context.newPage()
    await loginWithFakeGoogle(page)
    const first = await readMe(page)
    expect(first.status).toBe(200)
    const created = await page.evaluate(
      async ({ instructions, deadline }) => {
        const me = (await (await fetch('/api/me')).json()) as { session_id: string }
        const session = { 'X-Session-ID': me.session_id }
        const csrf = (await (await fetch('/api/auth/csrf', { headers: session })).json()) as {
          csrf_token: string
        }
        const response = await fetch('/api/missions', {
          method: 'POST',
          headers: {
            ...session,
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrf.csrf_token,
          },
          body: JSON.stringify({
            instructions,
            completion_criterion: 'Critério da missão Google',
            difficulty: 2,
            estimated_minutes: 25,
            deadline,
          }),
        })
        return response.status
      },
      { instructions: missionTitle, deadline: isoUtc(instanteRelativo(2, 18)) },
    )
    expect(created).toBe(201)
    expect((await readMissions(page)).body).toContain(missionTitle)

    await requestDeletion(page, email)
    const card = await openDeletionLink(page, await readDeletionLink(email))
    expect((await readMe(page)).status).toBe(200)
    await confirmDeletion(page, card)
    await expect.poll(() => readAccountRecords(page, first.accountId ?? 'sem conta')).toEqual({})
    expect((await readMe(page)).status).toBe(401)

    await loginWithFakeGoogle(page)
    const second = await readMe(page)
    expect(second.status).toBe(200)
    expect(second.accountId).not.toBe(first.accountId)
    const missions = await readMissions(page)
    expect(missions.status).toBe(200)
    expect(missions.body).not.toContain(missionTitle)
  } finally {
    await resetFakeGoogleOAuth()
    await context.close()
  }
})

test('com outra conta aberta no navegador, o link apaga só a conta dele', async ({
  browser,
  playwright,
}) => {
  const deleted = await seedFreshAccount({ locale: 'pt-BR', display_name: 'Conta do link' })
  const active = await seedFreshAccount({ locale: 'pt-BR', display_name: 'Conta ativa' })
  const deletedApi = await createWebRequestContext(playwright, deleted)
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    await loginThroughUI(page, deleted)
    await writeTutorDraft(page, deleted.account_id, `Rascunho do link ${randomUUID()}`)
    await requestDeletion(page, deleted.email)
    const link = await readDeletionLink(deleted.email)

    // A sessão vence sem saída: os dados locais ficam, bloqueados, e outra conta entra.
    await context.clearCookies()
    await page.goto('/account/login')
    await expect
      .poll(async () => (await readLocalRecords(page)).local_session.map((row) => row.key))
      .not.toContain('active')
    await loginThroughUI(page, active)
    const activeDraft = `Rascunho da conta ativa ${randomUUID()}`
    await writeTutorDraft(page, active.account_id, activeDraft)

    const card = await openDeletionLink(page, link)
    const before = await readAccountRecords(page, active.account_id)
    expect(Object.keys(before)).toEqual(
      expect.arrayContaining(['drafts', 'cached_snapshots', 'local_session']),
    )
    expect(Object.keys(await readAccountRecords(page, deleted.account_id))).toContain('drafts')
    expect((await deletedApi.get('/api/me')).status()).toBe(200)

    await confirmDeletion(page, card)
    await expect.poll(() => readAccountRecords(page, deleted.account_id)).toEqual({})
    expect((await deletedApi.get('/api/me')).status()).toBe(401)

    // Nada da conta ativa mudou: banco local, marcas do aparelho, sessão e rascunho.
    expect(await readAccountRecords(page, active.account_id)).toEqual(before)
    expect(await readDeviceMark(page)).not.toBeNull()
    expect(await readMe(page)).toEqual({ status: 200, accountId: active.account_id })
    await page.getByRole('link', { name: 'Ir para a entrada' }).click()
    await expect(page.getByTestId('headquarters')).toBeVisible()
    await expect(page.getByTestId('tutor-input')).toHaveValue(activeDraft)
    await page.reload()
    await expect(page.getByTestId('tutor-input')).toHaveValue(activeDraft)
  } finally {
    await context.close()
    await deletedApi.dispose()
  }
})
