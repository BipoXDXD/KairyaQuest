import { AxeBuilder } from '@axe-core/playwright'
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test'
import { createECDH, randomBytes, randomUUID } from 'node:crypto'
import { esperarAnimacoesFinitas } from './animacoes'
import {
  createWebRequestContext,
  dismissDailyChrome,
  loginThroughUI,
  resetE2ERateLimits,
  seedFreshAccount,
} from './auth'
import { API_URL, WEB_URL } from './servers'

/**
 * Lembretes por Web Push de ponta a ponta. A permissão e o `PushManager` são
 * simulados no navegador, e o envio, na API do E2E: nada alcança um serviço de
 * push real. O service worker é o do build.
 */

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'
/** Onde o navegador simulado guarda a permissão e a inscrição: elas sobrevivem à recarga. */
const FAKE_PUSH_KEY = 'e2e.push'

/** O global do service worker, com os avisos que o teste anota. */
interface WorkerScope {
  shown: object[]
  registration: { showNotification: (title: string, options: object) => Promise<void> }
}

interface RemindersPayload {
  reminder_hour: number
  blocked_by: string | null
  show_offer: boolean
  devices: { id: string }[]
}

/** Liga ou desliga o envio de mentira da API do E2E. Ele começa desligado, como sem chaves. */
async function setPushEnabled(enabled: boolean): Promise<void> {
  const response = await fetch(`${API_URL}/_e2e/push`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
  })
  expect(response.ok, await response.text()).toBe(true)
}

/** Quantos testes o servidor enviou até agora. O `Topic` é o que separa teste de lembrete. */
async function countTestPushes(): Promise<number> {
  const response = await fetch(`${API_URL}/_e2e/push`)
  const rawBody = await response.text()
  expect(response.status, rawBody).toBe(200)
  const { topics } = JSON.parse(rawBody) as { topics: string[] }
  return topics.filter((topic) => topic === 'kairya-test').length
}

/**
 * Um navegador com Web Push de mentira. A inscrição usa um ponto P-256 de
 * verdade e um host da lista, porque a API confere os dois. A permissão começa
 * em `permission` e só vira `granted` pelo pedido da tela.
 */
async function fakePushBrowser(
  context: BrowserContext,
  permission: NotificationPermission = 'default',
): Promise<void> {
  await context.addInitScript(
    ({ storageKey, initialPermission, p256dh, auth }) => {
      // `about:blank` não é contexto seguro e não tem estas APIs.
      if (!('PushManager' in window) || !('Notification' in window)) return
      interface FakeState {
        permission: NotificationPermission
        endpoint: string | null
        serverKey: number[]
      }
      const read = (): FakeState =>
        JSON.parse(
          window.localStorage.getItem(storageKey) ??
            JSON.stringify({ permission: initialPermission, endpoint: null, serverKey: [] }),
        ) as FakeState
      const change = (changes: Partial<FakeState>) =>
        window.localStorage.setItem(storageKey, JSON.stringify({ ...read(), ...changes }))
      const current = () => {
        const { endpoint, serverKey } = read()
        if (endpoint === null) return null
        return {
          endpoint,
          options: { applicationServerKey: Uint8Array.from(serverKey).buffer },
          toJSON: () => ({ endpoint, keys: { p256dh, auth } }),
          unsubscribe: async () => {
            change({ endpoint: null })
            return true
          },
        }
      }
      Object.defineProperties(window.PushManager.prototype, {
        getSubscription: { value: async () => current() },
        subscribe: {
          value: async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
            if (read().permission !== 'granted')
              throw new DOMException('permissão não concedida', 'NotAllowedError')
            change({
              endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${window.crypto.randomUUID()}`,
              serverKey: [...applicationServerKey],
            })
            return current()
          },
        },
      })
      Object.defineProperties(window.Notification, {
        permission: { get: () => read().permission },
        requestPermission: {
          value: async () => {
            if (read().permission === 'default') change({ permission: 'granted' })
            return read().permission
          },
        },
      })
    },
    {
      storageKey: FAKE_PUSH_KEY,
      initialPermission: permission,
      p256dh: createECDH('prime256v1').generateKeys('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  )
}

async function readPermission(page: Page): Promise<NotificationPermission> {
  return page.evaluate(() => window.Notification.permission)
}

/** Se este navegador ainda tem uma inscrição viva. */
async function isSubscribed(page: Page): Promise<boolean> {
  return page.evaluate((storageKey) => {
    const state = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null') as {
      endpoint: string | null
    } | null
    return state !== null && state.endpoint !== null
  }, FAKE_PUSH_KEY)
}

async function readReminders(api: APIRequestContext): Promise<RemindersPayload> {
  const response = await api.get('/api/me/reminders')
  expect(response.status()).toBe(200)
  return (await response.json()) as RemindersPayload
}

/** Nada sai da tela nem vaza do cartão, e o axe não acha violações. */
async function expectFitsAndAccessible(page: Page, root: Locator): Promise<void> {
  await esperarAnimacoesFinitas(page)
  const overflowing = await root.evaluate((card) => {
    const width = document.documentElement.clientWidth
    return {
      page: document.documentElement.scrollWidth > width,
      card: card.scrollWidth > card.clientWidth,
      elements: [card, ...card.querySelectorAll('*')]
        .filter((element) => {
          // Só para leitor de tela: recortado em 1px, nada dele aparece.
          if (element.closest('.sr-only') !== null) return false
          const box = element.getBoundingClientRect()
          return box.left < 0 || box.right > width
        })
        .map((element) => element.outerHTML.slice(0, 120)),
    }
  })
  expect(overflowing).toEqual({ page: false, card: false, elements: [] })
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

/** Todo botão e seletor de `root` tem pelo menos 44x44. */
async function expectTouchTargets(root: Locator): Promise<void> {
  const targets = await root.locator('button:visible, select:visible').all()
  expect(targets.length).toBeGreaterThan(0)
  for (const target of targets) {
    const box = await target.boundingBox()
    const label = await target.evaluate((element) => element.outerHTML.slice(0, 120))
    expect(box?.height, label).toBeGreaterThanOrEqual(44)
    expect(box?.width, label).toBeGreaterThanOrEqual(44)
  }
}

/** Abre Conta → Preferências e espera a seção sair de "carregando". */
async function openReminders(page: Page): Promise<Locator> {
  await page.getByTestId('nav-sessions').click()
  await page.getByTestId('account-tab-coaching').click()
  return loadedReminders(page)
}

async function loadedReminders(page: Page): Promise<Locator> {
  const section = page.getByTestId('reminders-section')
  await expect(section).toBeVisible()
  await expect(section.getByTestId('reminders-loading')).toHaveCount(0)
  return section
}

async function activate(section: Locator): Promise<void> {
  await section.getByTestId('reminders-enable').click()
  await expect(section.getByTestId('reminders-active')).toHaveText('Ativo neste aparelho.')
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
  await setPushEnabled(true)
})

// Com o envio ligado, as outras specs veriam a oferta e a seção.
test.afterEach(() => setPushEnabled(false))

for (const { name, width, height } of VIEWPORTS) {
  const size = `${name} (${String(width)}x${String(height)})`

  test(`da oferta no check-in até desligar: ativar, horário, pausa e teste em ${size}`, async ({
    browser,
    playwright,
  }) => {
    const account = await seedFreshAccount({ locale: 'pt-BR', display_name: `Lembrete ${name}` })
    const api = await createWebRequestContext(playwright, account)
    const context = await browser.newContext({ viewport: { width, height } })
    await dismissDailyChrome(context)
    await fakePushBrowser(context)

    try {
      // Uma missão que vence logo deixa o check-in ativo, e a oferta mora nele.
      const mission = await api.post('/api/missions', {
        data: {
          instructions: `Missão do lembrete ${randomUUID()}`,
          completion_criterion: 'Critério do lembrete',
          difficulty: 2,
          estimated_minutes: 25,
          deadline: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(),
        },
      })
      expect(mission.status()).toBe(201)

      const page = await context.newPage()
      await loginThroughUI(page, account)
      const banner = page.getByTestId('kairya-checkin-banner')
      const offer = banner.getByTestId('reminder-offer')
      await expect(offer).toContainText('Quer que eu avise com o app fechado?')
      await expectTouchTargets(offer)
      await expectFitsAndAccessible(page, banner)

      // "Configurar" leva direto à aba, sem pedir permissão.
      await offer.getByRole('button', { name: 'Configurar' }).click()
      const section = await loadedReminders(page)
      await expect(page.getByTestId('account-tab-coaching')).toHaveAttribute(
        'aria-selected',
        'true',
      )
      await expect(section.getByTestId('reminders-enable')).toBeVisible()
      expect(await readPermission(page)).toBe('default')
      expect(await isSubscribed(page)).toBe(false)
      await expectTouchTargets(section)
      await expectFitsAndAccessible(page, section)

      await activate(section)
      await expect(section.getByTestId('reminders-active')).toBeFocused()
      await expect(section.getByTestId('reminders-active')).toHaveText('Ativo neste aparelho.')
      expect(await readPermission(page)).toBe('granted')
      expect(await isSubscribed(page)).toBe(true)
      expect((await readReminders(api)).devices).toHaveLength(1)
      await expectTouchTargets(section)
      await expectFitsAndAccessible(page, section)

      const status = section.getByTestId('reminders-status')
      const hour = section.getByLabel('Hora do aviso (horário de Brasília)')
      // Em tela larga, a lista e o seletor não se espalham: "Desligar" fica perto do nome.
      for (const block of [hour, section.getByRole('list', { name: 'Aparelhos' })])
        expect((await block.boundingBox())?.width).toBeLessThanOrEqual(448)
      await hour.selectOption('20')
      // O fim da frase depende da hora em que o teste roda.
      await expect(section.getByTestId('reminders-hour-status')).toHaveText(
        /^Horário salvo: 20:00\.( Começa amanhã\.)?$/,
      )
      await expect(status).toBeEmpty()
      expect((await readReminders(api)).reminder_hour).toBe(20)

      // A pausa salva no formulário de baixo avisa aqui, sem recarregar.
      const pause = page.getByTestId('coaching-prefs-pause-toggle')
      await pause.check()
      await page.getByTestId('coaching-prefs-save').click()
      await expect(section.getByTestId('reminders-blocked')).toContainText('em pausa')
      await expect(section.getByTestId('reminders-active')).toHaveText(
        'Ativo neste aparelho, em pausa.',
      )
      await expect(status).toHaveText('Nada será enviado: os lembretes estão em pausa.')
      await expectFitsAndAccessible(page, section)
      await pause.uncheck()
      await page.getByTestId('coaching-prefs-save').click()
      await expect(section.getByTestId('reminders-blocked')).toHaveCount(0)

      const sentBefore = await countTestPushes()
      await section.getByRole('button', { name: 'Enviar um teste' }).click()
      await expect(status).toHaveText('Teste enviado. Ele chega em instantes.')
      expect(await countTestPushes()).toBe(sentBefore + 1)

      await section.getByRole('button', { name: /^Desligar .+ \(este\)$/ }).click()
      await expect(status).toHaveText('Lembretes desligados neste aparelho.')
      await expect(section.getByTestId('reminders-enable')).toBeVisible()
      expect(await isSubscribed(page)).toBe(false)
      expect((await readReminders(api)).devices).toEqual([])

      // Respondida uma vez, a oferta não volta, mesmo com os lembretes desligados.
      // A oferta só aparece depois desta resposta: sem esperar, a ausência não provaria nada.
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          new URL(response.url()).pathname === '/api/me/reminders',
      )
      await page.goto('/headquarters')
      await expect(banner).toBeVisible()
      const answer = (await (await answered).json()) as RemindersPayload
      expect(answer.show_offer).toBe(false)
      await expect(offer).toHaveCount(0)
    } finally {
      await context.close()
      await api.dispose()
    }
  })

  test(`recarregar mantém ativo, e desligado em outro aparelho não religa sozinho em ${size}`, async ({
    browser,
    playwright,
  }) => {
    const account = await seedFreshAccount({ locale: 'pt-BR', display_name: `Aparelhos ${name}` })
    const api = await createWebRequestContext(playwright, account)
    const context = await browser.newContext({ viewport: { width, height } })
    const otherDevice = await browser.newContext({ viewport: { width, height } })
    for (const device of [context, otherDevice]) {
      await dismissDailyChrome(device)
      await fakePushBrowser(device)
    }

    try {
      const page = await context.newPage()
      await loginThroughUI(page, account)
      await activate(await openReminders(page))
      const [device] = (await readReminders(api)).devices

      await page.reload()
      await expect((await openReminders(page)).getByTestId('reminders-active')).toBeVisible()
      expect((await readReminders(api)).devices.map(({ id }) => id)).toEqual([device.id])

      const otherPage = await otherDevice.newPage()
      await loginThroughUI(otherPage, account)
      const otherSection = await openReminders(otherPage)
      // Só o outro aparelho recebe: aqui a lista aparece junto do convite, sem "(este)".
      await expect(otherSection.getByTestId('reminders-enable')).toBeVisible()
      const turnOff = otherSection.getByRole('button', { name: /^Desligar .+, aberto hoje$/ })
      await expectFitsAndAccessible(otherPage, otherSection)
      await turnOff.click()
      await expect(otherSection.getByTestId('reminders-status')).toContainText(
        /^Lembretes desligados em .+ Só dá para religar pelo próprio aparelho\.$/,
      )
      expect((await readReminders(api)).devices).toEqual([])

      await page.reload()
      const section = await openReminders(page)
      await expect(section.getByTestId('reminders-enable')).toBeVisible()
      await expect(section.getByTestId('reminders-active')).toHaveCount(0)
      expect((await readReminders(api)).devices).toEqual([])
    } finally {
      await otherDevice.close()
      await context.close()
      await api.dispose()
    }
  })

  test(`sair e entrar com outra conta cancela a inscrição em ${size}`, async ({
    browser,
    playwright,
  }) => {
    const first = await seedFreshAccount({ locale: 'pt-BR', display_name: `Primeira ${name}` })
    const second = await seedFreshAccount({ locale: 'pt-BR', display_name: `Segunda ${name}` })
    const firstApi = await createWebRequestContext(playwright, first)
    const secondApi = await createWebRequestContext(playwright, second)
    const context = await browser.newContext({ viewport: { width, height } })
    await dismissDailyChrome(context)
    await fakePushBrowser(context)

    try {
      const page = await context.newPage()
      await loginThroughUI(page, first)
      await activate(await openReminders(page))
      await logoutThroughUI(page)
      // A sessão encerrada leva o aparelho junto no servidor.
      expect((await readReminders(firstApi)).devices).toEqual([])
      // No navegador a inscrição continua: quem a cancela é a entrada da outra conta.
      expect(await isSubscribed(page)).toBe(true)

      await loginThroughUI(page, second)
      await expect.poll(() => isSubscribed(page)).toBe(false)
      const section = await openReminders(page)
      await expect(section.getByTestId('reminders-enable')).toBeVisible()
      expect((await readReminders(secondApi)).devices).toEqual([])

      // A saída não chega ao servidor: quem cancela é o navegador, antes da tela de entrada.
      await activate(section)
      expect(await isSubscribed(page)).toBe(true)
      await page.route('**/api/auth/logout', (route) => route.abort())
      await logoutThroughUI(page)
      expect(await isSubscribed(page)).toBe(false)
    } finally {
      await context.close()
      await firstApi.dispose()
      await secondApi.dispose()
    }
  })

  test(`iPhone fora da Tela de Início e permissão negada explicam o que fazer em ${size}`, async ({
    browser,
  }) => {
    const account = await seedFreshAccount({ locale: 'pt-BR', display_name: `Suporte ${name}` })
    const cases = [
      { testId: 'reminders-ios-steps', text: 'Adicionar à Tela de Início', userAgent: IPHONE },
      { testId: 'reminders-denied', text: 'bloqueados para este site', permission: 'denied' },
    ] as const

    for (const { testId, text, ...setup } of cases) {
      const context = await browser.newContext({
        viewport: { width, height },
        ...('userAgent' in setup ? { userAgent: setup.userAgent } : {}),
      })
      await dismissDailyChrome(context)
      await fakePushBrowser(context, 'permission' in setup ? setup.permission : 'default')
      try {
        const page = await context.newPage()
        await loginThroughUI(page, account)
        const section = await openReminders(page)
        await expect(section.getByTestId(testId)).toContainText(text)
        await expect(section.getByTestId('reminders-enable')).toHaveCount(0)
        await expectFitsAndAccessible(page, section)
      } finally {
        await context.close()
      }
    }
  })
}

test('o service worker do build ativa e mostra o aviso recebido', async ({ browser }) => {
  const account = await seedFreshAccount({ locale: 'pt-BR', display_name: 'Worker do build' })
  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    const cdp = await context.newCDPSession(page)
    const registrationId = new Promise<string>((resolve) => {
      cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
        const own = registrations.find(({ scopeURL }) => scopeURL === `${WEB_URL}/`)
        if (own !== undefined) resolve(own.registrationId)
      })
    })
    await cdp.send('ServiceWorker.enable')
    await loginThroughUI(page, account)

    // Um `import` que falhasse derrubaria o registro, e `ready` nunca chegaria.
    const worker = await page.evaluate(async () => {
      const { active } = await navigator.serviceWorker.ready
      if (active === null) throw new Error('service worker sem versão ativa')
      if (active.state === 'activating')
        await new Promise((resolve) =>
          active.addEventListener('statechange', resolve, { once: true }),
        )
      return { state: active.state, path: new URL(active.scriptURL).pathname }
    })
    expect(worker).toEqual({ state: 'activated', path: '/sw.js' })

    // O Chromium sem tela nega as notificações: aqui elas são anotadas, e não mostradas.
    const serviceWorker = context
      .serviceWorkers()
      .find((candidate) => candidate.url() === `${WEB_URL}/sw.js`)
    if (serviceWorker === undefined) throw new Error('service worker do build não encontrado')
    await serviceWorker.evaluate(() => {
      const scope = globalThis as unknown as WorkerScope
      scope.shown = []
      scope.registration.showNotification = async (title, options) => {
        scope.shown.push({ title, ...options })
      }
    })
    // O push entra pelo próprio Chromium, sem serviço de fora.
    await cdp.send('ServiceWorker.deliverPushMessage', {
      origin: WEB_URL,
      registrationId: await registrationId,
      data: JSON.stringify({ body: '3 cartões para revisar hoje.', target: 'flashcards' }),
    })
    await expect
      .poll(() => serviceWorker.evaluate(() => (globalThis as unknown as WorkerScope).shown))
      .toEqual([
        {
          title: 'Kairya',
          body: '3 cartões para revisar hoje.',
          icon: '/icons/icon-192.png',
          tag: 'kairya-reminder',
          renotify: true,
          data: { target: 'flashcards' },
        },
      ])
  } finally {
    await context.close()
  }
})
