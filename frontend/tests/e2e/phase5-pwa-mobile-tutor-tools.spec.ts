import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { esperarAnimacoesFinitas } from './animacoes'
import {
  createWebRequestContext,
  dismissDailyChrome,
  loginThroughUI,
  seedFreshAccount,
} from './auth'
import { definirRoteiro, reiniciar } from './falso'
import { WEB_URL } from './servers'

const EXECUCAO = randomUUID().slice(0, 8)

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

async function expectMinTouchTarget(page: Page, testId: string): Promise<void> {
  const locator = page.getByTestId(testId)
  await expect(locator).toBeVisible()
  const box = await locator.boundingBox()
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
}

test.beforeEach(async () => {
  await reiniciar()
})

test('manifest.webmanifest expõe shortcuts, categories e display_override para instalabilidade PWA', async ({
  playwright,
}) => {
  const web = await playwright.request.newContext({
    baseURL: WEB_URL,
    ignoreHTTPSErrors: true,
  })
  try {
    const response = await web.get('/manifest.webmanifest')
    expect(response.status()).toBe(200)
    const manifest = (await response.json()) as {
      description?: string
      categories?: string[]
      display_override?: string[]
      shortcuts?: Array<{
        name: string
        url: string
        icons?: Array<{ src: string; sizes?: string; type?: string }>
      }>
    }

    expect(manifest.description).toBeTruthy()
    expect(manifest.categories).toEqual(expect.arrayContaining(['education', 'productivity']))
    expect(manifest.display_override).toEqual(expect.arrayContaining(['standalone', 'minimal-ui']))

    const shortcutUrls = (manifest.shortcuts ?? []).map((item) => item.url)
    expect(shortcutUrls).toEqual(
      expect.arrayContaining(['/headquarters', '/flashcards', '/subjects', '/journal']),
    )
    for (const shortcut of manifest.shortcuts ?? []) {
      expect(shortcut.name.trim()).not.toBe('')
      expect(shortcut.icons?.some((icon) => icon.src === '/icons/icon-192.png')).toBe(true)
    }
  } finally {
    await web.dispose()
  }
})

test('mobile 390x844: leitura offline por snapshot em QG, Matérias e Diário com zero rolagem horizontal, alvos >= 44px e axe limpo', async ({
  browser,
  playwright,
}) => {
  const account = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Offline Mobile ${EXECUCAO}`,
  })
  const api = await createWebRequestContext(playwright, account)
  const deadlineIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()

  const pendingTitle = `Missão Snapshot ${EXECUCAO}`
  const completedTitle = `Missão Diário ${EXECUCAO}`
  const subjectTitle = `Matéria Snapshot ${EXECUCAO}`

  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const pendingRes = await api.post('/api/missions', {
      data: {
        instructions: pendingTitle,
        completion_criterion: 'Critério offline',
        difficulty: 2,
        estimated_minutes: 25,
        deadline: deadlineIso,
      },
    })
    expect(pendingRes.status()).toBe(201)

    const doneRes = await api.post('/api/missions', {
      data: {
        instructions: completedTitle,
        completion_criterion: 'Critério diário',
        difficulty: 1,
        estimated_minutes: 15,
        deadline: deadlineIso,
      },
    })
    expect(doneRes.status()).toBe(201)
    const doneMission = (await doneRes.json()) as { id: number }

    const completeRes = await api.post(`/api/missions/${String(doneMission.id)}/complete`, {
      data: { operation_id: randomUUID() },
    })
    expect(completeRes.status()).toBe(200)

    const subjectRes = await api.post('/api/subjects', {
      data: { title: subjectTitle },
    })
    expect(subjectRes.status()).toBe(201)

    const page = await context.newPage()
    await page.setViewportSize({ width: 390, height: 844 })
    await loginThroughUI(page, account)

    // Popula snapshots online nas 3 áreas antes de ficar offline.
    await expect(page.getByTestId('headquarters')).toBeVisible()
    await expect(page.getByTestId('headquarters')).toContainText(pendingTitle)

    await page.getByTestId('nav-subjects').click()
    await expect(page.getByTestId('subjects-page')).toBeVisible()
    await expect(page.getByTestId('subjects-page')).toContainText(subjectTitle)

    await page.getByTestId('nav-journal').click()
    await expect(page.getByTestId('journal-page')).toBeVisible()
    await expect(page.getByTestId('journal-timeline')).toContainText(completedTitle)

    // Modo offline: leitura por snapshot em QG, Matérias e Diário.
    await context.setOffline(true)

    await page.goto('/headquarters')
    await expect(page.getByTestId('headquarters')).toBeVisible()
    await expect(page.getByTestId('headquarters')).toContainText(pendingTitle)
    await expect(page.getByTestId('offline-snapshot-badge').first()).toBeVisible()
    await expectMinTouchTarget(page, 'offline-sync-retry')
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)

    await page.goto('/subjects')
    await expect(page.getByTestId('subjects-page')).toBeVisible()
    await expect(page.getByTestId('subjects-page')).toContainText(subjectTitle)
    await expect(
      page.getByTestId('subjects-page').getByTestId('offline-snapshot-badge'),
    ).toBeVisible()
    await expectMinTouchTarget(page, 'offline-sync-retry')
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)

    await page.goto('/journal')
    await expect(page.getByTestId('journal-page')).toBeVisible()
    await expect(page.getByTestId('journal-timeline')).toContainText(completedTitle)
    await expect(
      page.getByTestId('journal-page').getByTestId('offline-snapshot-badge'),
    ).toBeVisible()
    await expectMinTouchTarget(page, 'offline-sync-retry')
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)

    // Volta ao QG offline: clicar em sincronizar sem rede preserva o snapshot.
    await page.getByTestId('nav-headquarters').click()
    await expect(
      page.getByTestId('headquarters-offline-view').getByTestId('offline-snapshot-badge'),
    ).toBeVisible()
    await page.getByTestId('offline-sync-retry').click()
    await expect(
      page.getByTestId('headquarters-offline-view').getByTestId('offline-snapshot-badge'),
    ).toBeVisible()

    // Reconecta: o shell recupera a sessão online e remove o modo snapshot offline.
    await context.setOffline(false)
    await expect(page.getByTestId('offline-snapshot-badge')).toHaveCount(0)
    await expect(page.getByTestId('missions-list')).toContainText(pendingTitle)
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('desktop e mobile 390x844: atalho Divida esta missão, split_mission, submit_activity e request_reward_evaluation acessíveis sem violações axe', async ({
  browser,
  playwright,
}) => {
  const account = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Kairya Tools ${EXECUCAO}`,
  })
  const api = await createWebRequestContext(playwright, account)
  const deadline1 = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString()
  const deadline2 = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString()

  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const splitTargetRes = await api.post('/api/missions', {
      data: {
        instructions: `Estudar grafos completo ${EXECUCAO}`,
        completion_criterion: 'Resolver lista completa',
        difficulty: 3,
        estimated_minutes: 60,
        deadline: deadline2,
      },
    })
    expect(splitTargetRes.status()).toBe(201)
    const splitTarget = (await splitTargetRes.json()) as { id: number; instructions: string }

    const submitTargetRes = await api.post('/api/missions', {
      data: {
        instructions: `Resumir TCP e UDP ${EXECUCAO}`,
        completion_criterion: 'Resumo em tópicos entregue',
        difficulty: 2,
        estimated_minutes: 30,
        deadline: deadline1,
      },
    })
    expect(submitTargetRes.status()).toBe(201)
    const submitTarget = (await submitTargetRes.json()) as { id: number; instructions: string }

    const page = await context.newPage()
    await page.setViewportSize({ width: 1440, height: 900 })
    await loginThroughUI(page, account)
    await expect(page.getByTestId('tutor-panel')).toBeVisible()
    await expect(page.getByTestId('tutor-input')).toBeEnabled()

    // 1. Atalho "Divida esta missão" -> split_mission no desktop
    const shortcuts = page.getByTestId('tutor-shortcuts')
    await shortcuts.getByRole('button', { name: 'Divida esta missão' }).click()
    await expect(page.getByTestId('tutor-input')).toHaveValue('Divida esta missão')

    const part1Instructions = `Revisar listas de adjacência ${EXECUCAO}`
    const part2Instructions = `Resolver 2 exercícios de BFS ${EXECUCAO}`
    await definirRoteiro({
      blocks: [
        { text: ['Dividi a missão em duas etapas menores.'] },
        {
          tool_name: 'split_mission',
          tool_input: {
            mission_id: splitTarget.id,
            parts: [
              {
                instructions: part1Instructions,
                completion_criterion: 'Anotar exemplos',
                difficulty: 2,
                estimated_minutes: 25,
                deadline: deadline1,
              },
              {
                instructions: part2Instructions,
                completion_criterion: 'Conferir respostas',
                difficulty: 2,
                estimated_minutes: 25,
                deadline: deadline2,
              },
            ],
          },
        },
      ],
    })
    await page.getByTestId('tutor-send').click()

    const splitCard = page.getByTestId('tutor-split-proposal').last()
    await expect(splitCard).toBeVisible()
    await expect(splitCard.getByTestId('split-mission-part')).toHaveCount(2)
    await expectNoAxeViolations(page)

    const confirmSplit = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        /^\/api\/tutoring\/actions\/\d+\/confirm$/.test(new URL(res.url()).pathname),
    )
    await splitCard.getByTestId('proposal-confirm').click()
    expect((await confirmSplit).status()).toBe(200)
    await expect(splitCard.getByTestId('proposal-split-done')).toBeVisible()
    await expect(page.getByTestId('headquarters')).toContainText(part1Instructions)
    await expect(page.getByTestId('headquarters')).toContainText(part2Instructions)
    await expectNoAxeViolations(page)

    // 2. submit_activity no desktop
    await definirRoteiro({
      blocks: [
        { text: ['Posso registrar sua atividade agora.'] },
        {
          tool_name: 'submit_activity',
          tool_input: {
            mission_id: submitTarget.id,
            evidence_text: `Resumo completo sobre TCP/UDP e janelas deslizantes ${EXECUCAO}.`,
          },
        },
      ],
    })
    await page.getByTestId('tutor-input').fill(`Envie minha atividade ${EXECUCAO}`)
    await page.getByTestId('tutor-send').click()

    const submitCard = page.getByTestId('tutor-submit-proposal').last()
    await expect(submitCard).toBeVisible()
    await expect(submitCard.getByTestId('submit-activity-evidence')).toContainText(
      `Resumo completo sobre TCP/UDP e janelas deslizantes ${EXECUCAO}.`,
    )
    await expectNoAxeViolations(page)

    const confirmSubmit = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        /^\/api\/tutoring\/actions\/\d+\/confirm$/.test(new URL(res.url()).pathname),
    )
    await submitCard.getByTestId('proposal-confirm').click()
    expect((await confirmSubmit).status()).toBe(200)
    await expect(submitCard.getByTestId('proposal-activity-submitted')).toBeVisible()
    await expectNoAxeViolations(page)

    // 3. request_reward_evaluation no mobile 390x844 (folha modal + axe + alvos >= 44px + veredito/bônus)
    await page.setViewportSize({ width: 390, height: 844 })
    await expectMinTouchTarget(page, 'tutor-sheet-open')
    await page.getByTestId('tutor-sheet-open').click()
    await expect(page.getByTestId('tutor-sheet')).toBeVisible()

    await definirRoteiro({
      blocks: [
        { text: ['Quer que eu avalie essa entrega agora?'] },
        {
          tool_name: 'request_reward_evaluation',
          tool_input: { mission_id: submitTarget.id },
        },
      ],
    })
    await page.getByTestId('tutor-input').fill(`Avalie minha entrega ${EXECUCAO}`)
    await page.getByTestId('tutor-send').click()

    const evalCard = page.getByTestId('tutor-evaluation-proposal').last()
    await expect(evalCard).toBeVisible()
    const confirmEvalBtn = evalCard.getByTestId('proposal-confirm')
    const rejectEvalBtn = evalCard.getByTestId('proposal-reject')
    expect((await confirmEvalBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
    expect((await rejectEvalBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)

    // O avaliador chamado no /confirm também consome o ServidorGroqFalso.
    await definirRoteiro({
      blocks: [
        {
          tool_name: 'record_evaluation',
          tool_input: {
            verdict: 'atende',
            feedback: `Excelente síntese de TCP e UDP ${EXECUCAO}.`,
          },
        },
      ],
    })
    const confirmEval = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        /^\/api\/tutoring\/actions\/\d+\/confirm$/.test(new URL(res.url()).pathname),
    )
    await confirmEvalBtn.click()
    expect((await confirmEval).status()).toBe(200)
    await expect(evalCard.getByTestId('proposal-evaluation-done')).toBeVisible()
    await expect(evalCard.getByTestId('proposal-evaluation-verdict')).toHaveText(
      'Critério atendido',
    )
    await expect(evalCard.getByTestId('proposal-evaluation-bonus-xp')).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)
  } finally {
    await api.dispose()
    await context.close()
  }
})
