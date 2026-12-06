import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { esperarAnimacoesFinitas } from './animacoes'
import {
  createWebRequestContext,
  dismissDailyChrome,
  fetchViaApi,
  loginThroughUI,
  seedFreshAccount,
  waitForServiceWorkerReady,
} from './auth'
import { campoDeHorario, instanteRelativo, isoUtc } from './datas'
import { reiniciar } from './falso'

const EXECUCAO = randomUUID().slice(0, 8)

async function expectNoAxeViolations(page: Page): Promise<void> {
  await esperarAnimacoesFinitas(page)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

test.beforeEach(async () => {
  await reiniciar()
})

test('recuperação offline dos 4 tipos de rascunho após fechar/reabrir, perda de resposta pós-commit e axe mobile', async ({
  browser,
  playwright,
}) => {
  const accountA = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Drafts A ${EXECUCAO}`,
  })
  const apiA = await createWebRequestContext(playwright, accountA)

  const missionTitle = `Missao rascunho ${EXECUCAO}`
  const missionRes = await apiA.post('/api/missions', {
    data: {
      instructions: missionTitle,
      completion_criterion: 'Critério completo de rascunho',
      difficulty: 2,
      estimated_minutes: 25,
      deadline: isoUtc(instanteRelativo(2, 18)),
    },
  })
  expect(missionRes.status()).toBe(201)
  const mission = (await missionRes.json()) as { id: number; xp: number }

  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const tabHq = await context.newPage()
    await loginThroughUI(tabHq, accountA)
    await waitForServiceWorkerReady(tabHq)
    const missionCard = tabHq.getByTestId('mission-item').filter({ hasText: missionTitle })
    await expect(missionCard).toBeVisible()

    // Abrir pagina de campanhas e formulario de plano semanal online antes de simular queda de rede.
    const tabPlan = await context.newPage()
    await tabPlan.goto('/campaigns')
    await tabPlan.getByTestId('campaign-trail').getByTestId('week-plan-open').click()
    await expect(tabPlan.getByTestId('week-plan-form')).toBeVisible()

    // Ficar completamente offline e preencher os 4 tipos de rascunho sem envio.
    await context.setOffline(true)

    const chatDraftText = `Rascunho chat P7 ${EXECUCAO}`
    await tabHq.getByTestId('tutor-input').fill(chatDraftText)

    const evidenceText = `Evidencia offline P7 ${EXECUCAO}`
    const evidenceLink = `https://example.org/p7-${EXECUCAO}`
    await missionCard.getByTestId('evidence-toggle').click()
    await missionCard.getByTestId('evidence-text').fill(evidenceText)
    await missionCard.getByTestId('evidence-link').fill(evidenceLink)

    const rescheduleDeadline = campoDeHorario(instanteRelativo(4, 18))
    await missionCard.getByTestId('reschedule-toggle').click()
    await missionCard.getByTestId('reschedule-deadline').fill(rescheduleDeadline)
    await missionCard.getByTestId('reschedule-reason-falta_de_tempo').check()

    const planDayText = `Plano offline P7 ${EXECUCAO}`
    await tabPlan.getByTestId('week-plan-day-0-instructions').fill(planDayText)

    // Garantir que todas as gravacoes em IndexedDB foram confirmadas antes de fechar as abas.
    await tabHq.getByTestId('nav-drafts').click()
    const draftsListTab1 = tabHq.getByRole('list', { name: 'Rascunhos disponíveis' })
    await expect(draftsListTab1).toContainText('Conversa com a Kairya')
    await expect(draftsListTab1).toContainText('Evidência de missão')
    await expect(draftsListTab1).toContainText('Reagendamento')
    await expect(draftsListTab1).toContainText('Plano semanal')

    // Fechar TODAS as abas enquanto ainda offline e reabrir /drafts do zero em viewport mobile.
    await tabHq.close()
    await tabPlan.close()

    const reopened = await context.newPage()
    await reopened.setViewportSize({ width: 390, height: 844 })
    await reopened.goto('/drafts')

    const draftsPage = reopened.getByTestId('drafts-page')
    await expect(draftsPage).toBeVisible()
    const draftsList = reopened.getByRole('list', { name: 'Rascunhos disponíveis' })
    await expect(draftsList).toContainText('Conversa com a Kairya')
    await expect(draftsList).toContainText('Evidência de missão')
    await expect(draftsList).toContainText('Reagendamento')
    await expect(draftsList).toContainText('Plano semanal')

    // O hub de rascunhos nao vaza payloads privados nos titulos nem na URL.
    await expect(draftsPage).not.toContainText(chatDraftText)
    await expect(draftsPage).not.toContainText(evidenceText)
    await expect(draftsPage).not.toContainText(planDayText)
    await expectNoAxeViolations(reopened)

    // Abrir conversa offline a partir de /drafts restaura o texto exato do chat.
    await draftsList
      .getByRole('listitem')
      .filter({ hasText: 'Conversa com a Kairya' })
      .getByRole('button', { name: /^Abrir rascunho:/ })
      .click()
    await expect(reopened.getByTestId('tutor-input')).toHaveValue(chatDraftText)
    await reopened.getByTestId('tutor-sheet-close').click()

    // Voltar a ficar online e confirmar recuperacao dos outros 3 editores via /drafts.
    await context.setOffline(false)

    await reopened.getByTestId('nav-drafts').click()
    await reopened
      .getByRole('list', { name: 'Rascunhos disponíveis' })
      .getByRole('listitem')
      .filter({ hasText: 'Plano semanal' })
      .getByRole('button', { name: /^Abrir rascunho:/ })
      .click()
    await expect(reopened.getByTestId('week-plan-day-0-instructions')).toHaveValue(planDayText)

    await reopened.getByTestId('nav-drafts').click()
    await reopened
      .getByRole('list', { name: 'Rascunhos disponíveis' })
      .getByRole('listitem')
      .filter({ hasText: 'Reagendamento' })
      .getByRole('button', { name: /^Abrir rascunho:/ })
      .click()
    const reopenedCard = reopened.getByTestId('mission-item').filter({ hasText: missionTitle })
    await expect(reopenedCard.getByTestId('reschedule-deadline')).toHaveValue(rescheduleDeadline)
    await expect(reopenedCard.getByTestId('reschedule-reason-falta_de_tempo')).toBeChecked()

    await reopened.getByTestId('nav-drafts').click()
    await reopened
      .getByRole('list', { name: 'Rascunhos disponíveis' })
      .getByRole('listitem')
      .filter({ hasText: 'Evidência de missão' })
      .getByRole('button', { name: /^Abrir rascunho:/ })
      .click()
    await expect(reopenedCard.getByTestId('evidence-text')).toHaveValue(evidenceText)
    await expect(reopenedCard.getByTestId('evidence-link')).toHaveValue(evidenceLink)

    // Perda de resposta apos commit no servidor (evidencia/conclusao da missao):
    // servidor efetiva 200 OK, mas o navegador perde a resposta antes de le-la.
    let droppedOnce = false
    await reopened.route(`**/api/missions/${String(mission.id)}/complete`, async (route) => {
      if (route.request().method() === 'POST' && !droppedOnce) {
        droppedOnce = true
        const serverCommitted = await fetchViaApi(route)
        expect(serverCommitted.status()).toBe(200)
        await route.abort('failed')
        return
      }
      await route.continue()
    })

    await reopenedCard.getByRole('button', { name: `Concluir a missão: ${missionTitle}` }).click()
    await expect(reopenedCard.getByTestId('mission-completion-error')).toBeVisible()
    await expect(reopenedCard.getByTestId('evidence-text')).toHaveValue(evidenceText)

    // Ao remover bloqueio e recarregar/reconciliar, a conclusao ja commitada fecha sem duplicar XP.
    await reopened.unroute(`**/api/missions/${String(mission.id)}/complete`)
    await reopened.reload()
    await expect(reopenedCard.getByTestId('mission-state')).toContainText('Concluída')

    const progress = (await (await apiA.get('/api/progress')).json()) as { xp_total: number }
    expect(progress.xp_total).toBe(mission.xp)
  } finally {
    await context.close()
    await apiA.dispose()
  }
})

test('corrida multiaba na mesma sessão/época com mesmo client_message_id e settle antigo atrasado preserva unknown sem duplicar', async ({
  browser,
}) => {
  const accountA = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Multiaba A ${EXECUCAO}`,
  })
  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const tab1 = await context.newPage()
    await loginThroughUI(tab1, accountA)

    const chatText = `Pergunta multiaba E2E ${EXECUCAO}`
    let firstClientMessageId = ''
    let releaseFirstTab!: () => void
    const tab1Held = new Promise<void>((resolve) => {
      releaseFirstTab = resolve
    })
    let tab1Intercepted!: () => void
    const sawTab1Post = new Promise<void>((resolve) => {
      tab1Intercepted = resolve
    })

    await tab1.route('**/api/tutoring/messages', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      const payload = route.request().postDataJSON() as {
        client_message_id: string
        content: string
      }
      firstClientMessageId = payload.client_message_id
      expect(payload.content).toBe(chatText)
      tab1Intercepted()
      await tab1Held
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream; charset=utf-8',
        body:
          `event: user_message\ndata: ${JSON.stringify({
            id: 9001,
            role: 'user',
            content: chatText,
            status: 'completa',
            client_message_id: firstClientMessageId,
            reply_to_id: null,
            error_code: null,
            fallback_model: null,
            created_at: new Date().toISOString(),
            actions: [],
          })}\n\n` + `event: error\ndata: ${JSON.stringify({ code: 'provedor_indisponivel' })}\n\n`,
      })
    })

    await tab1.getByTestId('tutor-input').fill(chatText)
    await tab1.getByTestId('tutor-send').click()
    await sawTab1Post

    // Segunda aba na mesma sessao/epoca carrega operacao `unknown` compartilhada e reenvia com o mesmo client_message_id.
    const tab2 = await context.newPage()
    await tab2.goto('/')
    const retryButton = tab2.getByTestId('tutor-retry')
    await expect(retryButton).toBeVisible()

    let releaseSecondTab!: () => void
    const tab2Held = new Promise<void>((resolve) => {
      releaseSecondTab = resolve
    })
    let tab2Intercepted!: () => void
    const sawTab2Post = new Promise<void>((resolve) => {
      tab2Intercepted = resolve
    })
    let secondClientMessageId = ''

    await tab2.route('**/api/tutoring/messages', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      const payload = route.request().postDataJSON() as {
        client_message_id: string
        content: string
      }
      secondClientMessageId = payload.client_message_id
      expect(secondClientMessageId).toBe(firstClientMessageId)
      expect(payload.content).toBe(chatText)
      tab2Intercepted()
      await tab2Held
      const realResponse = await fetchViaApi(route)
      await route.fulfill({ response: realResponse })
    })

    await retryButton.click()
    await sawTab2Post

    // Agora o settle antigo da aba 1 executa tarde; com fencing duravel, NAO apaga o registro ativo da aba 2 em IndexedDB.
    releaseFirstTab()
    await expect(tab1.getByTestId('tutor-failure')).toBeVisible()

    const pendingAfterStaleSettle = await tab2.evaluate(
      async ({ accountId, opId }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('kairyaquest-local', 1)
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => reject(req.error)
        })
        try {
          return await new Promise<unknown>((resolve, reject) => {
            const tx = db.transaction(['pending_operations'], 'readonly')
            const getReq = tx.objectStore('pending_operations').get([accountId, opId])
            getReq.onsuccess = () => resolve(getReq.result ?? null)
            getReq.onerror = () => reject(getReq.error)
          })
        } finally {
          db.close()
        }
      },
      { accountId: accountA.account_id, opId: firstClientMessageId },
    )
    expect(pendingAfterStaleSettle).toMatchObject({
      ownerId: accountA.account_id,
      operationId: firstClientMessageId,
      state: 'unknown',
    })

    // Soltar a aba 2 contra o backend real completa sem duplicar pergunta nem resposta.
    releaseSecondTab()
    const messagesTab2 = tab2.getByTestId('tutor-message')
    await expect(messagesTab2).toHaveCount(2)
    await expect(tab2.getByTestId('tutor-messages')).toContainText(chatText)

    await tab2.reload()
    await expect(tab2.getByTestId('tutor-message')).toHaveCount(2)
    await expect(tab2.getByTestId('tutor-retry')).toHaveCount(0)
  } finally {
    await context.close()
  }
})
