import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { esperarAnimacoesFinitas } from './animacoes'
import {
  createApiWithClockContext,
  createWebRequestContext,
  dismissDailyChrome,
  fetchE2EEmails,
  loginThroughUI,
  resetE2ERateLimits,
  seedFreshAccount,
  waitForServiceWorkerReady,
} from './auth'
import { definirRoteiro, reiniciar, requisicoes } from './falso'
import { API_URL, WEB_URL } from './servers'

const EXECUCAO = randomUUID().slice(0, 8)

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const

interface SeededQuizMaterial {
  subjectId: number
  subjectTitle: string
  deckId: number
  deckTitle: string
  cards: { id: number; question: string; answer: string }[]
}

interface ExportedQuizFile {
  quizzes: Array<{
    id: number
    subject_id: number
    subject_title: string
    state: string
    question_count: number
    correct_count: number | null
    partial_count: number | null
    wrong_count: number | null
    items: Array<{
      position: number
      question: string
      answer: string | null
      response: string | null
      mark: string | null
    }>
  }>
}

async function expectFitsAndAccessible(page: Page): Promise<void> {
  await esperarAnimacoesFinitas(page)
  const metrics = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

async function seedSubjectWithCards(
  api: APIRequestContext,
  suffix: string,
  count = 12,
  markAllRemembered = false,
): Promise<SeededQuizMaterial> {
  const subjectTitle = `Banco de dados ${suffix}`
  const subjectRes = await api.post('/api/subjects', {
    data: { title: subjectTitle, description: `Matéria E2E ${suffix}` },
  })
  expect(subjectRes.status(), await subjectRes.text()).toBe(201)
  const subject = (await subjectRes.json()) as { id: number }

  const deckTitle = `Baralho SQL ${suffix}`
  const deckRes = await api.post('/api/flashcards/decks', {
    data: { operation_id: randomUUID(), title: deckTitle, mission_id: null },
  })
  expect(deckRes.status(), await deckRes.text()).toBe(201)
  const deck = (await deckRes.json()) as { id: number }

  const rawCards = Array.from({ length: count }, (_, index) => {
    const number = index + 1
    return {
      question: `Pergunta SQL ${String(number)} (${suffix})`,
      answer: `Gabarito secreto ${String(number)} (${suffix})`,
      subject: 'SQL',
    }
  })
  const cardsRes = await api.post(`/api/flashcards/decks/${String(deck.id)}/cards`, {
    data: { operation_id: randomUUID(), cards: rawCards },
  })
  expect(cardsRes.status(), await cardsRes.text()).toBe(201)
  const created = (await cardsRes.json()) as { card_ids: number[] }
  expect(created.card_ids).toHaveLength(count)

  const linkRes = await api.post(`/api/subjects/${String(subject.id)}/links`, {
    data: { deck_id: deck.id },
  })
  expect(linkRes.status(), await linkRes.text()).toBe(201)

  if (markAllRemembered) {
    const reviewedAt = new Date().toISOString()
    const syncRes = await api.post('/api/flashcards/reviews/sync', {
      data: {
        events: created.card_ids.map((cardId) => ({
          operation_id: randomUUID(),
          card_id: cardId,
          expected_content_version: 1,
          expected_review_version: 0,
          result: 'remembered',
          reviewed_at: reviewedAt,
        })),
      },
    })
    expect(syncRes.status(), await syncRes.text()).toBe(200)
  }

  return {
    subjectId: subject.id,
    subjectTitle,
    deckId: deck.id,
    deckTitle,
    cards: created.card_ids.map((id, index) => ({
      id,
      question: rawCards[index]!.question,
      answer: rawCards[index]!.answer,
    })),
  }
}

function attachAnsweringLeakGuard(page: Page): {
  assertClean: () => Promise<void>
} {
  const checks: Promise<void>[] = []
  page.on('response', (response) => {
    const url = new URL(response.url())
    const isQuizPayload =
      (response.request().method() === 'POST' && url.pathname === '/api/quizzes') ||
      (response.request().method() === 'GET' && /^\/api\/quizzes\/\d+$/.test(url.pathname))
    if (!isQuizPayload || !response.ok()) return

    checks.push(
      response.json().then((payload: unknown) => {
        if (
          typeof payload === 'object' &&
          payload !== null &&
          'state' in payload &&
          'items' in payload &&
          payload.state === 'answering'
        ) {
          const { items } = payload
          expect(Array.isArray(items)).toBe(true)
          for (const item of items as unknown[]) {
            const keys = Object.keys(item as Record<string, unknown>).sort()
            expect(keys).toEqual(['position', 'question', 'response'])
            expect(item).not.toHaveProperty('answer')
            expect(item).not.toHaveProperty('card_id')
          }
        }
      }),
    )
  })
  return {
    assertClean: async () => {
      expect(checks.length).toBeGreaterThanOrEqual(2)
      await Promise.all(checks)
    },
  }
}

async function openQuizTab(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Seções de flashcards' })
    .getByRole('button', { name: 'Simulado', exact: true })
    .click()
  await expect(page.getByTestId('quiz-panel')).toBeVisible()
}

async function tabUntilFocused(page: Page, target: Locator, maxSteps = 80): Promise<void> {
  for (let step = 0; step < maxSteps; step += 1) {
    const focused = await target
      .evaluate((element) => element === document.activeElement)
      .catch(() => false)
    if (focused) return
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}

async function resetServerClock(): Promise<void> {
  const response = await fetch(`${API_URL}/_e2e/clock`, { method: 'DELETE' })
  expect(response.status, await response.text()).toBe(204)
}

test.beforeEach(async () => {
  await reiniciar()
  await resetE2ERateLimits()
})

test.afterAll(async () => {
  await resetServerClock()
})

for (const { name, width, height } of VIEWPORTS) {
  test.describe(`${name} (${String(width)}x${String(height)})`, () => {
    test('fluxo completo do simulado: atalho da matéria, 10 perguntas, reload, gabarito oculto, +20 XP, trazer errados para Estudar, Diário e Kairya', async ({
      browser,
      playwright,
    }) => {
      const suffix = `${name}-${EXECUCAO}`
      const account = await seedFreshAccount({
        locale: 'pt-BR',
        display_name: `Simulado ${suffix}`,
      })
      const api = await createWebRequestContext(playwright, account)
      const material = await seedSubjectWithCards(api, suffix, 12, true)
      const context = await browser.newContext({ viewport: { width, height } })
      await dismissDailyChrome(context)

      try {
        const page = await context.newPage()
        const leakGuard = attachAnsweringLeakGuard(page)
        await loginThroughUI(page, account)

        // Baixar baralho offline antes para confirmar 0 para revisar e depois validar retorno em Estudar.
        await page.getByTestId('nav-flashcards').click()
        const deckItem = page
          .getByTestId('flashcards-deck-list')
          .getByRole('listitem')
          .filter({ hasText: material.deckTitle })
        await expect(deckItem).toContainText('12 cartão(ões) · 0 para revisar')
        await deckItem.getByRole('button', { name: 'Baixar offline' }).click()
        await expect(deckItem).toContainText('Disponível offline')

        // Atalho na matéria ("Fazer simulado").
        await page.getByTestId('nav-subjects').click()
        await expect(page.getByTestId('subjects-page')).toBeVisible()
        const startShortcut = page.getByTestId(`subject-start-quiz-${String(material.subjectId)}`)
        await expect(startShortcut).toHaveAccessibleName(
          `Fazer simulado de ${material.subjectTitle}`,
        )
        await startShortcut.click()

        const quizPanel = page.getByTestId('quiz-panel')
        await expect(quizPanel).toBeVisible()
        await expect(quizPanel.getByLabel('Matéria')).toHaveValue(String(material.subjectId))
        await expect(quizPanel).toContainText('12 cartões')
        await expectFitsAndAccessible(page)

        // Começar simulado de 10 perguntas (sem tempo).
        await quizPanel.getByRole('button', { name: 'Começar simulado' }).click()
        await expect(quizPanel.getByRole('heading', { name: 'Pergunta 1 de 10' })).toBeVisible()
        await expectFitsAndAccessible(page)

        const resp1 = `Minha resposta 1 ${suffix}`
        const resp2 = `Minha resposta 2 ${suffix}`
        await quizPanel.getByLabel('Sua resposta (opcional)').fill(resp1)
        await expect(quizPanel).toContainText('Salvo')
        await quizPanel.getByRole('button', { name: 'Próxima' }).click()
        await expect(quizPanel.getByRole('heading', { name: 'Pergunta 2 de 10' })).toBeVisible()
        await quizPanel.getByLabel('Sua resposta (opcional)').fill(resp2)
        await expect(quizPanel).toContainText('Salvo')

        // Recarregar a página no meio e retomar o simulado aberto.
        await page.reload()
        await openQuizTab(page)
        await expect(
          quizPanel.getByRole('heading', { name: 'Você tem um simulado aberto' }),
        ).toBeVisible()
        await expect(quizPanel).toContainText(`${material.subjectTitle}, 10 perguntas.`)
        await expectFitsAndAccessible(page)

        await quizPanel.getByRole('button', { name: 'Continuar' }).click()
        await expect(quizPanel.getByRole('heading', { name: 'Pergunta 3 de 10' })).toBeVisible()
        await quizPanel.getByRole('button', { name: 'Anterior' }).click()
        await expect(quizPanel.getByLabel('Sua resposta (opcional)')).toHaveValue(resp2)
        await quizPanel.getByRole('button', { name: 'Anterior' }).click()
        await expect(quizPanel.getByLabel('Sua resposta (opcional)')).toHaveValue(resp1)
        await leakGuard.assertClean()

        // Terminar e confirmar no diálogo porque faltam 8 em branco.
        await quizPanel.getByRole('button', { name: 'Terminar e corrigir' }).click()
        const confirmDialog = page.getByRole('dialog', { name: 'Terminar agora?' })
        await expect(confirmDialog).toContainText('8 perguntas estão em branco.')
        await expectFitsAndAccessible(page)
        await confirmDialog.getByRole('button', { name: 'Terminar e corrigir' }).click()

        // Corrigir: 7 certas, 2 parciais e 1 errada (via "Marcar as que faltam como erradas").
        await expect(
          quizPanel.getByRole('heading', { name: 'Corrigir: 0 de 10 marcadas' }),
        ).toBeVisible()
        await expectFitsAndAccessible(page)

        for (let pos = 1; pos <= 7; pos += 1) {
          await quizPanel
            .getByRole('group', { name: `Como você foi na pergunta ${String(pos)}?` })
            .getByRole('radio', { name: 'Certo' })
            .check()
        }
        for (let pos = 8; pos <= 9; pos += 1) {
          await quizPanel
            .getByRole('group', { name: `Como você foi na pergunta ${String(pos)}?` })
            .getByRole('radio', { name: 'Parcial' })
            .check()
        }
        await expect(
          quizPanel.getByRole('heading', { name: 'Corrigir: 9 de 10 marcadas' }),
        ).toBeVisible()

        // Guardar a pergunta exata do item 10 (que será marcado como errado) para confirmar em Estudar.
        const item10Heading = await quizPanel.locator('ol > li').nth(9).locator('h3').textContent()
        const wrongQuestionText = (item10Heading ?? '').replace(/^10\.\s*/, '')
        expect(wrongQuestionText).toContain(`(${suffix})`)

        await quizPanel.getByRole('button', { name: 'Marcar as que faltam como erradas' }).click()
        await expect(
          quizPanel.getByRole('heading', { name: 'Corrigir: 10 de 10 marcadas' }),
        ).toBeVisible()
        await expect(quizPanel).toContainText('Salvo')

        // Concluir e verificar +20 XP.
        await quizPanel.getByRole('button', { name: 'Concluir simulado' }).click()
        await expect(quizPanel.getByRole('heading', { name: 'Simulado concluído' })).toBeVisible()
        await expect(quizPanel).toContainText('7 certas')
        await expect(quizPanel).toContainText('2 parciais')
        await expect(quizPanel).toContainText('1 errada')
        await expect(quizPanel).toContainText('+20 XP')
        await expectFitsAndAccessible(page)

        // Trazer o cartão errado para hoje e confirmar em Estudar.
        await quizPanel.getByRole('button', { name: 'Trazer 1 errado para hoje' }).click()
        await expect(quizPanel).toContainText('Pronto: 1 na revisão de hoje.')
        await expectFitsAndAccessible(page)

        await page
          .getByRole('navigation', { name: 'Seções de flashcards' })
          .getByRole('button', { name: 'Baralhos', exact: true })
          .click()
        await expect(deckItem).toContainText('12 cartão(ões) · 1 para revisar')
        await deckItem.getByRole('button', { name: `Estudar: ${material.deckTitle}` }).click()

        const reviewSession = page.getByTestId('flashcards-review-session')
        await expect(reviewSession).toBeVisible()
        await expect(reviewSession).toContainText('1 restante(s) nesta sessão')
        await expect(reviewSession).toContainText(wrongQuestionText)

        // Diário mostra a linha de simulados e Kairya recebe recent_quizzes sem perguntas/gabaritos.
        await page.getByTestId('nav-journal').click()
        const weekSummary = page.getByTestId('week-summary')
        // Às segundas-feiras o Diário abre em "Semana passada" (weekly.py); garante "Esta semana".
        const thisWeekButton = weekSummary.getByRole('button', { name: 'Esta semana' })
        await thisWeekButton.click()
        await expect(thisWeekButton).toHaveAttribute('aria-pressed', 'true')
        await expect(weekSummary).toContainText('1 simulado: 7 certas, 2 parciais e 1 errada')
        await expectFitsAndAccessible(page)

        const reply = `Vamos revisar ${material.subjectTitle} (${suffix}).`
        await definirRoteiro({ blocks: [{ text: [reply] }] })
        await weekSummary
          .getByRole('button', { name: 'Planejar com a Kairya', exact: true })
          .click()
        await page.getByTestId('tutor-send').click()
        await expect(page.getByTestId('tutor-message').filter({ hasText: reply })).toBeVisible()

        const aiRequests = await requisicoes()
        expect(aiRequests).toHaveLength(1)
        const { messages } = aiRequests[0]!.body as {
          messages: Array<{ role: string; content: string }>
        }
        const toolMessage = messages.find((msg) => msg.role === 'tool')
        expect(toolMessage).toBeDefined()
        const contextPayload = JSON.parse(toolMessage!.content.split('\n').at(-2)!) as {
          evolution: {
            recent_quizzes: Array<{
              subject: string
              completed_at: string
              correct: number
              partial: number
              wrong: number
            }>
          }
        }
        expect(contextPayload.evolution.recent_quizzes).toHaveLength(1)
        expect(contextPayload.evolution.recent_quizzes[0]).toMatchObject({
          subject: material.subjectTitle,
          correct: 7,
          partial: 2,
          wrong: 1,
        })
        const rawRequests = JSON.stringify(aiRequests)
        expect(rawRequests).not.toContain('Pergunta SQL')
        expect(rawRequests).not.toContain('Gabarito secreto')
        expect(rawRequests).not.toContain(resp1)
        expect(rawRequests).not.toContain(resp2)
      } finally {
        await context.close()
        await api.dispose()
      }
    })

    test('simulado com tempo: avançar relógio via /_e2e/clock além do fim e recarregar cai na correção com texto salvo', async ({
      browser,
      playwright,
    }) => {
      const suffix = `tempo-${name}-${EXECUCAO}`
      const account = await seedFreshAccount({
        locale: 'pt-BR',
        display_name: `Tempo ${suffix}`,
      })
      const api = await createApiWithClockContext(playwright, account)
      const material = await seedSubjectWithCards(api, suffix, 10, false)
      const context = await browser.newContext({ viewport: { width, height } })
      await dismissDailyChrome(context)

      try {
        const page = await context.newPage()
        await loginThroughUI(page, account)
        await page.getByTestId('nav-flashcards').click()
        await openQuizTab(page)

        const quizPanel = page.getByTestId('quiz-panel')
        await quizPanel.getByLabel('Matéria').selectOption(String(material.subjectId))
        await quizPanel.getByLabel(/Com tempo:/).check()

        const createPromise = page.waitForResponse(
          (res) =>
            res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/quizzes',
        )
        await quizPanel.getByRole('button', { name: 'Começar simulado' }).click()
        const createRes = await createPromise
        expect(createRes.status()).toBe(201)
        const createdQuiz = (await createRes.json()) as { deadline_at: string }
        expect(createdQuiz.deadline_at).toBeTruthy()

        await expect(quizPanel.getByRole('timer', { name: 'Tempo restante' })).toBeVisible()
        const savedText = `Texto salvo antes do fim ${suffix}`
        await quizPanel.getByLabel('Sua resposta (opcional)').fill(savedText)
        await expect(quizPanel).toContainText('Salvo')
        await expectFitsAndAccessible(page)

        // Avançar o relógio da API 60 s além do deadline_at (acima da tolerância de 10 s).
        const afterDeadline = new Date(Date.parse(createdQuiz.deadline_at) + 60_000).toISOString()
        const clockRes = await api.put('/_e2e/clock', { data: { now: afterDeadline } })
        expect(clockRes.status(), await clockRes.text()).toBe(200)

        await page.reload()
        await openQuizTab(page)
        await expect(
          quizPanel.getByRole('heading', { name: 'Você tem um simulado aberto' }),
        ).toBeVisible()
        await expect(quizPanel).toContainText('Falta corrigir.')
        await quizPanel.getByRole('button', { name: 'Continuar' }).click()

        await expect(
          quizPanel.getByRole('heading', { name: 'Corrigir: 0 de 10 marcadas' }),
        ).toBeVisible()
        await expect(quizPanel).toContainText(savedText)
        await expectFitsAndAccessible(page)
      } finally {
        await resetServerClock()
        await context.close()
        await api.dispose()
      }
    })

    test('fluxo principal do simulado usando apenas o teclado', async ({ browser, playwright }) => {
      const suffix = `teclado-${name}-${EXECUCAO}`
      const account = await seedFreshAccount({
        locale: 'pt-BR',
        display_name: `Teclado ${suffix}`,
      })
      const api = await createWebRequestContext(playwright, account)
      const material = await seedSubjectWithCards(api, suffix, 10, false)
      const context = await browser.newContext({ viewport: { width, height } })
      await dismissDailyChrome(context)

      try {
        const page = await context.newPage()
        await loginThroughUI(page, account)
        await page.getByTestId('nav-subjects').click()
        await expect(page.getByTestId('subjects-page')).toBeVisible()

        // Abrir simulado da matéria via teclado.
        const startShortcut = page.getByTestId(`subject-start-quiz-${String(material.subjectId)}`)
        await tabUntilFocused(page, startShortcut)
        await page.keyboard.press('Enter')

        const quizPanel = page.getByTestId('quiz-panel')
        const startButton = quizPanel.getByRole('button', { name: 'Começar simulado' })
        await expect(startButton).toBeVisible()
        await tabUntilFocused(page, startButton)
        await page.keyboard.press('Enter')

        // Responder primeira pergunta apenas com teclado.
        await expect(quizPanel.getByRole('heading', { name: 'Pergunta 1 de 10' })).toBeVisible()
        const responseField = quizPanel.getByLabel('Sua resposta (opcional)')
        await tabUntilFocused(page, responseField)
        await page.keyboard.type(`Resposta teclado ${suffix}`)
        await expect(quizPanel).toContainText('Salvo')

        const finishButton = quizPanel.getByRole('button', { name: 'Terminar e corrigir' })
        await tabUntilFocused(page, finishButton)
        await page.keyboard.press('Enter')

        const dialogConfirm = page
          .getByRole('dialog', { name: 'Terminar agora?' })
          .getByRole('button', { name: 'Terminar e corrigir' })
        await expect(dialogConfirm).toBeVisible()
        await tabUntilFocused(page, dialogConfirm)
        await page.keyboard.press('Enter')

        // Marcar usando os atalhos de teclado 1 (Certo), 2 (Parcial), 3 (Errado).
        await expect(
          quizPanel.getByRole('heading', { name: 'Corrigir: 0 de 10 marcadas' }),
        ).toBeVisible()
        const firstRadio = quizPanel
          .getByRole('group', { name: 'Como você foi na pergunta 1?' })
          .getByRole('radio', { name: 'Certo' })
        await tabUntilFocused(page, firstRadio)
        await page.keyboard.press('1')
        await expect(
          quizPanel.getByRole('heading', { name: 'Corrigir: 1 de 10 marcadas' }),
        ).toBeVisible()

        const secondRadio = quizPanel
          .getByRole('group', { name: 'Como você foi na pergunta 2?' })
          .getByRole('radio', { name: 'Certo' })
        await tabUntilFocused(page, secondRadio)
        await page.keyboard.press('2')
        await expect(
          quizPanel.getByRole('heading', { name: 'Corrigir: 2 de 10 marcadas' }),
        ).toBeVisible()

        const thirdRadio = quizPanel
          .getByRole('group', { name: 'Como você foi na pergunta 3?' })
          .getByRole('radio', { name: 'Certo' })
        await tabUntilFocused(page, thirdRadio)
        await page.keyboard.press('3')
        await expect(
          quizPanel.getByRole('heading', { name: 'Corrigir: 3 de 10 marcadas' }),
        ).toBeVisible()

        const markRestButton = quizPanel.getByRole('button', {
          name: 'Marcar as que faltam como erradas',
        })
        await tabUntilFocused(page, markRestButton)
        await page.keyboard.press('Enter')

        const completeButton = quizPanel.getByRole('button', { name: 'Concluir simulado' })
        await expect(completeButton).toBeFocused()
        await page.keyboard.press('Enter')

        await expect(quizPanel.getByRole('heading', { name: 'Simulado concluído' })).toBeVisible()
        await expect(quizPanel).toContainText('1 certa')
        await expect(quizPanel).toContainText('1 parcial')
        await expect(quizPanel).toContainText('8 erradas')
        await expect(quizPanel).toContainText('+20 XP')

        const requeueButton = quizPanel.getByRole('button', { name: 'Trazer 8 errados para hoje' })
        await tabUntilFocused(page, requeueButton)
        await page.keyboard.press('Enter')
        await expect(quizPanel).toContainText('Pronto: 8 na revisão de hoje.')
      } finally {
        await context.close()
        await api.dispose()
      }
    })

    test('sem internet: motivo na tela e botão desativado com aria-disabled', async ({
      browser,
      playwright,
    }) => {
      const suffix = `offline-${name}-${EXECUCAO}`
      const account = await seedFreshAccount({
        locale: 'pt-BR',
        display_name: `Offline ${suffix}`,
      })
      const api = await createWebRequestContext(playwright, account)
      await seedSubjectWithCards(api, suffix, 10, false)
      const context = await browser.newContext({ viewport: { width, height } })
      await dismissDailyChrome(context)

      try {
        const page = await context.newPage()
        await loginThroughUI(page, account)
        await page.getByTestId('nav-flashcards').click()
        await openQuizTab(page)
        await waitForServiceWorkerReady(page)

        await context.setOffline(true)
        const quizPanel = page.getByTestId('quiz-panel')
        await expect(quizPanel).toContainText('O simulado precisa de internet.')
        const startButton = quizPanel.getByRole('button', { name: 'Começar simulado' })
        await expect(startButton).toHaveAttribute('aria-disabled', 'true')
        await expect(startButton).toHaveAccessibleDescription('O simulado precisa de internet.')
        await startButton.focus()
        await expect(startButton).toBeFocused()
        await expectFitsAndAccessible(page)
      } finally {
        await context.close()
        await api.dispose()
      }
    })

    test('exportação de dados inclui o simulado e exclusão de conta funciona com simulado gravado', async ({
      browser,
      playwright,
    }) => {
      const suffix = `priv-${name}-${EXECUCAO}`
      const account = await seedFreshAccount({
        locale: 'pt-BR',
        display_name: `Privacidade ${suffix}`,
      })
      const api = await createWebRequestContext(playwright, account)
      const material = await seedSubjectWithCards(api, suffix, 5, false)

      // Criar, responder 1 pergunta, entregar, marcar e concluir um simulado via UI/API.
      const createRes = await api.post('/api/quizzes', {
        data: {
          operation_id: randomUUID(),
          subject_id: material.subjectId,
          question_count: 10,
          timed: false,
        },
      })
      expect(createRes.status(), await createRes.text()).toBe(201)
      const quiz = (await createRes.json()) as { id: number }

      const savedResponse = `Resposta exportada ${suffix}`
      const saveRes = await api.put(`/api/quizzes/${String(quiz.id)}/responses/1`, {
        data: { response: savedResponse },
      })
      expect(saveRes.status(), await saveRes.text()).toBe(200)

      const closeRes = await api.post(`/api/quizzes/${String(quiz.id)}/close`, { data: {} })
      expect(closeRes.status(), await closeRes.text()).toBe(200)

      const markRes = await api.put(`/api/quizzes/${String(quiz.id)}/marks`, {
        data: {
          marks: [1, 2, 3, 4, 5].map((position) => ({
            position,
            mark: position <= 3 ? 'correct' : 'wrong',
          })),
        },
      })
      expect(markRes.status(), await markRes.text()).toBe(200)

      const completeRes = await api.post(`/api/quizzes/${String(quiz.id)}/complete`, { data: {} })
      expect(completeRes.status(), await completeRes.text()).toBe(200)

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

        // Exportação contém o simulado e os itens.
        const exportSection = page.getByRole('region', { name: 'Baixar seus dados' })
        const downloadPromise = page.waitForEvent('download')
        await exportSection.getByRole('button', { name: 'Baixar meus dados' }).click()
        const download = await downloadPromise
        const exported = JSON.parse(
          await readFile(await download.path(), 'utf-8'),
        ) as ExportedQuizFile
        expect(exported.quizzes).toHaveLength(1)
        expect(exported.quizzes[0]).toMatchObject({
          id: quiz.id,
          subject_id: material.subjectId,
          subject_title: material.subjectTitle,
          state: 'completed',
          question_count: 5,
          correct_count: 3,
          partial_count: 0,
          wrong_count: 2,
        })
        expect(exported.quizzes[0]!.items).toHaveLength(5)
        expect(exported.quizzes[0]!.items[0]!.response).toBe(savedResponse)

        // Exclusão da conta funciona com o simulado gravado.
        const deleteSection = page.getByRole('region', { name: 'Excluir conta' })
        await deleteSection.getByRole('button', { name: 'Excluir minha conta' }).click()
        const dialog = page.getByRole('dialog', { name: 'Pedir a exclusão da conta?' })
        await dialog.getByRole('button', { name: 'Enviar link' }).click()
        await expect(deleteSection.getByRole('status')).toContainText(
          `Pedido recebido. O link chegará em ${account.email}`,
        )

        await expect.poll(async () => (await fetchE2EEmails(account.email)).length).toBe(1)
        const [emailMessage] = await fetchE2EEmails(account.email)
        const link = `${WEB_URL}/account/delete#token=${emailMessage!.token ?? ''}`
        await page.goto(link)
        const confirmCard = page.getByRole('region', { name: 'Excluir sua conta' })
        await confirmCard.getByRole('button', { name: 'Excluir definitivamente' }).click()
        await expect(page.getByRole('heading', { name: 'Sua conta foi excluída' })).toBeVisible()
        await expectFitsAndAccessible(page)
      } finally {
        await context.close()
        await api.dispose()
      }
    })
  })
}
