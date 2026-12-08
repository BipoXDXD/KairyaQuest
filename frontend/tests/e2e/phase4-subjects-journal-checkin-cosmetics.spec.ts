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
import { reiniciar } from './falso'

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

test.beforeEach(async () => {
  await reiniciar()
})

test('matérias DAG + bloqueio/ciclo/vínculo/arquivo, diário, check-in proativo e cosméticos do dojo (desktop + mobile 390x844 + axe)', async ({
  browser,
  playwright,
}) => {
  const account = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Fase4 ${EXECUCAO}`,
  })
  const api = await createWebRequestContext(playwright, account)

  // Semeia uma missão (pendente dentro da janela de 24h do check-in e outra concluída para gerar entrada no Diário e desbloquear conquista first_steps) e um baralho
  const deadlineIso = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString()
  const missionPendingRes = await api.post('/api/missions', {
    data: {
      instructions: `Missao pendente F4 ${EXECUCAO}`,
      completion_criterion: 'Critério F4',
      difficulty: 2,
      estimated_minutes: 25,
      deadline: deadlineIso,
    },
  })
  expect(missionPendingRes.status()).toBe(201)
  const missionPending = (await missionPendingRes.json()) as { id: number }

  const missionDoneRes = await api.post('/api/missions', {
    data: {
      instructions: `Missao concluida F4 ${EXECUCAO}`,
      completion_criterion: 'Critério concluído',
      difficulty: 1,
      estimated_minutes: 15,
      deadline: deadlineIso,
    },
  })
  expect(missionDoneRes.status()).toBe(201)
  const missionDone = (await missionDoneRes.json()) as { id: number }

  const completeRes = await api.post(`/api/missions/${String(missionDone.id)}/complete`, {
    data: { operation_id: randomUUID() },
  })
  expect(completeRes.status()).toBe(200)

  const deckRes = await api.post('/api/flashcards/decks', {
    data: { operation_id: randomUUID(), title: `Baralho F4 ${EXECUCAO}` },
  })
  expect(deckRes.status()).toBe(201)
  const deck = (await deckRes.json()) as { id: number }

  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    await loginThroughUI(page, account)

    // 1. Check-in proativo ativo no QG com missão pendente -> dispensar hoje e confirmar persistência após reload
    const checkinBanner = page.getByTestId('kairya-checkin-banner')
    await expect(checkinBanner).toBeVisible()
    await expectNoAxeViolations(page)

    const dismissPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/tutoring/check-in/dismiss',
    )
    await page.getByTestId('kairya-checkin-dismiss').click()
    expect((await dismissPromise).status()).toBe(200)
    await expect(checkinBanner).toBeHidden()

    await page.reload()
    await expect(page.getByTestId('headquarters')).toBeVisible()
    await expect(page.getByTestId('kairya-checkin-banner')).toBeHidden()

    // 2. Cosméticos em /account/sessions: equipar título e emblema desbloqueados e verificar selo no QG
    await page.getByTestId('nav-sessions').click()
    await page.getByTestId('account-tab-cosmetics').click()
    const cosmeticsPanel = page.getByTestId('dojo-cosmetics-panel')
    await expect(cosmeticsPanel).toBeVisible()
    await expect(cosmeticsPanel.getByTestId('cosmetic-action-title_scholar')).toBeDisabled()

    const equipTitlePromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' &&
        new URL(res.url()).pathname === '/api/progress/cosmetics',
    )
    await cosmeticsPanel.getByTestId('cosmetic-action-title_keeper').click()
    expect((await equipTitlePromise).status()).toBe(200)

    const equipEmblemPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' &&
        new URL(res.url()).pathname === '/api/progress/cosmetics',
    )
    await cosmeticsPanel.getByTestId('cosmetic-action-emblem_first_flame').click()
    expect((await equipEmblemPromise).status()).toBe(200)
    await expect(cosmeticsPanel.getByTestId('cosmetics-save-status')).toBeVisible()

    // Pausar lembretes e validar check-in suprimido na API
    await page.getByTestId('account-tab-coaching').click()
    await page.getByTestId('coaching-prefs-pause-toggle').check()
    const savePrefsPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' && new URL(res.url()).pathname === '/api/me/preferences',
    )
    await page.getByTestId('coaching-prefs-save').click()
    expect((await savePrefsPromise).status()).toBe(200)

    const suppressedRes = await page.evaluate(async () => {
      const res = await fetch('/api/tutoring/check-in', { cache: 'no-store' })
      return (await res.json()) as { status: string }
    })
    expect(suppressedRes.status).toBe('suppressed_paused')

    // Voltar para QG e confirmar badge de cosmético equipado
    await page.getByTestId('nav-headquarters').click()
    await expect(page.getByTestId('equipped-cosmetic-badge')).toBeVisible()

    // 3. Matérias (/subjects): criar A e B, definir A -> B, bloquear B, tentar ciclo B -> A, dominar A -> B, vincular missão e baralho, arquivar A
    await page.getByTestId('nav-subjects').click()
    await expect(page.getByTestId('subjects-page')).toBeVisible()
    await expect(page.getByTestId('subjects-empty')).toBeVisible()
    await expectNoAxeViolations(page)

    const titleA = `Algebra Linear ${EXECUCAO}`
    const titleB = `Calculo Vetorial ${EXECUCAO}`

    await page.getByTestId('subjects-empty-cta').click()
    await page.getByTestId('subject-title-input').fill(titleA)
    const createAPromise = page.waitForResponse(
      (res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/subjects',
    )
    await page.getByTestId('subject-form-submit').click()
    const subA = (await (await createAPromise).json()) as { id: number }

    await page.getByTestId('subjects-new-button').click()
    await page.getByTestId('subject-title-input').fill(titleB)
    const createBPromise = page.waitForResponse(
      (res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/subjects',
    )
    await page.getByTestId('subject-form-submit').click()
    const subB = (await (await createBPromise).json()) as { id: number }

    // Definir A como pré-requisito de B
    await page.getByTestId(`subject-toggle-prereqs-${String(subB.id)}`).click()
    await page.getByTestId(`subject-prereq-checkbox-${String(subB.id)}-${String(subA.id)}`).check()
    const putPrereqsB = page.waitForResponse(
      (res) =>
        res.request().method() === 'PUT' &&
        new URL(res.url()).pathname === `/api/subjects/${String(subB.id)}/prerequisites`,
    )
    await page.getByTestId(`subject-save-prereqs-${String(subB.id)}`).click()
    expect((await putPrereqsB).status()).toBe(200)

    await expect(page.getByTestId(`subject-lock-badge-${String(subB.id)}`)).toHaveText('Bloqueada')
    await expect(page.getByTestId(`subject-blocked-note-${String(subB.id)}`)).toContainText(titleA)
    await expect(page.getByTestId(`subject-mastery-${String(subB.id)}-mastered`)).toBeDisabled()

    // Tentar criar ciclo A -> B e validar recusa 409 com alerta
    await page.getByTestId(`subject-toggle-prereqs-${String(subA.id)}`).click()
    await page.getByTestId(`subject-prereq-checkbox-${String(subA.id)}-${String(subB.id)}`).check()
    const putCycleA = page.waitForResponse(
      (res) =>
        res.request().method() === 'PUT' &&
        new URL(res.url()).pathname === `/api/subjects/${String(subA.id)}/prerequisites`,
    )
    await page.getByTestId(`subject-save-prereqs-${String(subA.id)}`).click()
    expect((await putCycleA).status()).toBe(409)
    await expect(page.getByTestId('subjects-mutation-error')).toBeVisible()

    // Dominar A -> desbloqueia B -> dominar B
    await page.getByTestId(`subject-mastery-${String(subA.id)}-mastered`).click()
    await expect(page.getByTestId(`subject-lock-badge-${String(subB.id)}`)).toHaveText(
      'Desbloqueada',
    )
    await page.getByTestId(`subject-mastery-${String(subB.id)}-mastered`).click()
    await expect(page.getByTestId(`subject-mastery-badge-${String(subB.id)}`)).toHaveText(
      'Dominada',
    )

    // Vincular missão e baralho em B
    await page.getByTestId(`subject-toggle-links-${String(subB.id)}`).click()
    await page
      .getByTestId(`subject-mission-select-${String(subB.id)}`)
      .selectOption(String(missionPending.id))
    await page.getByTestId(`subject-add-mission-${String(subB.id)}`).click()
    await page.getByTestId(`subject-deck-select-${String(subB.id)}`).selectOption(String(deck.id))
    await page.getByTestId(`subject-add-deck-${String(subB.id)}`).click()
    await expect(page.getByTestId(`subject-links-panel-${String(subB.id)}`)).toContainText(
      `Missao pendente F4 ${EXECUCAO}`,
    )
    await expect(page.getByTestId(`subject-links-panel-${String(subB.id)}`)).toContainText(
      `Baralho F4 ${EXECUCAO}`,
    )

    // Arquivar A
    await page.getByTestId(`subject-archive-${String(subA.id)}`).click()
    await page.getByRole('button', { name: 'Arquivar matéria' }).click()
    await expect(page.getByTestId(`subject-card-${String(subA.id)}`)).toBeHidden()
    await expectNoAxeViolations(page)

    // 4. Diário (/journal): conferir eventos reais (missão concluída + conquista) e filtros
    await page.getByTestId('nav-journal').click()
    await expect(page.getByTestId('journal-page')).toBeVisible()
    await expect(page.getByTestId('journal-timeline')).toBeVisible()
    await expect(page.getByTestId('journal-entry').first()).toBeVisible()

    await page.getByTestId('journal-filter-kind-mission').click()
    await expect(page.getByTestId('journal-timeline')).toContainText(
      `Missao concluida F4 ${EXECUCAO}`,
    )
    await page.getByTestId('journal-filter-kind-achievement').click()
    await expect(page.getByTestId('journal-timeline')).toBeVisible()
    await page.getByTestId('journal-window-7d').click()
    await page.getByTestId('journal-filter-kind-all').click()
    await expectNoAxeViolations(page)

    // 5. Mobile 390x844: todas as 7 áreas acessíveis >= 44px, zero rolagem horizontal e axe limpo
    await page.setViewportSize({ width: 390, height: 844 })
    for (const navId of [
      'nav-headquarters',
      'nav-campaigns',
      'nav-subjects',
      'nav-flashcards',
      'nav-journal',
      'nav-drafts',
      'nav-sessions',
    ]) {
      const link = page.getByTestId(navId)
      await expect(link).toBeVisible()
      const box = await link.boundingBox()
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
    }
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)

    await page.getByTestId('nav-subjects').click()
    await expect(page.getByTestId('subjects-page')).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)
  } finally {
    await api.dispose()
    await context.close()
  }
})
