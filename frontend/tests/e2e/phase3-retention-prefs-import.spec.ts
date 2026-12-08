import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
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

test('preferências de cobrança da Kairya (/sessions): intensidade, pausa sem perda e janela silenciosa persistem após reload + axe', async ({
  browser,
}) => {
  const account = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Preferencias ${EXECUCAO}`,
  })
  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    await loginThroughUI(page, account)

    await page.getByTestId('nav-sessions').click()
    await page.getByTestId('account-tab-coaching').click()
    const prefsSection = page.getByTestId('coaching-preferences-section')
    await expect(prefsSection).toBeVisible()
    await expect(prefsSection.getByTestId('coaching-prefs-form')).toBeVisible()
    await expectNoAxeViolations(page)

    await prefsSection.getByTestId('coaching-prefs-intensity-firm').click()
    await expect(prefsSection.getByTestId('coaching-prefs-intensity-firm')).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    await expect(prefsSection.getByTestId('coaching-prefs-pause-reassurance')).toContainText(
      /nunca remove seu XP/i,
    )
    await prefsSection.getByTestId('coaching-prefs-pause-toggle').check()
    await prefsSection.getByTestId('coaching-prefs-quiet-toggle').check()

    await prefsSection.getByTestId('coaching-prefs-quiet-start').selectOption('22')
    await prefsSection.getByTestId('coaching-prefs-quiet-end').selectOption('7')

    const savePromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' && new URL(res.url()).pathname === '/api/me/preferences',
    )
    await prefsSection.getByTestId('coaching-prefs-save').click()
    const saveRes = await savePromise
    expect(saveRes.status()).toBe(200)

    await expect(prefsSection.getByTestId('coaching-prefs-save-status')).toContainText(
      'Preferências da Kairya atualizadas.',
    )
    await expect(page.getByTestId('kairya-bubble-anchor')).toContainText(/Preferências guardadas/)

    await page.reload()
    await page.getByTestId('account-tab-coaching').click()
    const reloadedPrefs = page.getByTestId('coaching-preferences-section')
    await expect(reloadedPrefs.getByTestId('coaching-prefs-form')).toBeVisible()
    await expect(reloadedPrefs.getByTestId('coaching-prefs-intensity-firm')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(reloadedPrefs.getByTestId('coaching-prefs-pause-toggle')).toBeChecked()
    await expect(reloadedPrefs.getByTestId('coaching-prefs-quiet-toggle')).toBeChecked()
    await expect(reloadedPrefs.getByTestId('coaching-prefs-quiet-start')).toHaveValue('22')
    await expect(reloadedPrefs.getByTestId('coaching-prefs-quiet-end')).toHaveValue('7')
    await expectNoAxeViolations(page)
  } finally {
    await context.close()
  }
})

test('flashcards CRUD e import/export seguro (/flashcards): import TSV, export JSON e CSV neutralizado, rename, archive card e archive deck + axe', async ({
  browser,
}) => {
  const account = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Portabilidade ${EXECUCAO}`,
  })
  const context = await browser.newContext({ acceptDownloads: true })
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    await loginThroughUI(page, account)

    await page.getByTestId('nav-flashcards').click()
    const importExportPanel = page.getByTestId('deck-import-export-panel')
    await expect(importExportPanel).toBeVisible()

    const initialTitle = `Baralho TSV ${EXECUCAO}`
    const renamedTitle = `Baralho Renomeado ${EXECUCAO}`
    const tsvPayload = [
      `=SUM(A1:A2)\tSoma neutralizada\tPlanilhas`,
      `Pergunta segura ${EXECUCAO}\tResposta segura ${EXECUCAO}\tRedes`,
    ].join('\n')

    const importForm = importExportPanel.getByTestId('deck-import-form')
    await importForm.getByLabel('Formato').selectOption('tsv')
    await importForm.getByLabel('Título do baralho').fill(initialTitle)
    await importForm.getByLabel('Assunto padrão (opcional)').fill('Geral')
    await importForm.getByTestId('deck-import-payload').fill(tsvPayload)

    const importResPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/flashcards/decks/import',
    )
    await importForm.getByRole('button', { name: 'Importar baralho' }).click()
    const importRes = await importResPromise
    expect(importRes.status()).toBe(201)

    const deckList = page.getByTestId('flashcards-deck-list')
    await expect(deckList).toContainText(initialTitle)
    await expect(page.getByTestId('kairya-bubble-anchor')).toContainText(/Baralho pronto na mesa/)

    // Exportar JSON e verificar esquema limpo (sem user_id/account_id).
    const jsonDownloadPromise = page.waitForEvent('download')
    await importExportPanel.getByTestId('deck-export-json').click()
    const jsonDownload = await jsonDownloadPromise
    const jsonPath = await jsonDownload.path()
    expect(jsonPath).not.toBeNull()
    const exportedJson = JSON.parse(await readFile(jsonPath!, 'utf-8')) as {
      schema_version: number
      title: string
      cards: Array<{ question: string; answer: string; subject: string }>
    }
    expect(exportedJson.schema_version).toBe(1)
    expect(exportedJson.title).toBe(initialTitle)
    expect(exportedJson.cards).toHaveLength(2)
    expect('user_id' in exportedJson).toBe(false)
    expect('account_id' in exportedJson).toBe(false)

    // Exportar CSV e confirmar neutralização anti-formula injection.
    const csvDownloadPromise = page.waitForEvent('download')
    await importExportPanel.getByTestId('deck-export-csv').click()
    const csvDownload = await csvDownloadPromise
    const csvPath = await csvDownload.path()
    expect(csvPath).not.toBeNull()
    const csvContent = await readFile(csvPath!, 'utf-8')
    expect(csvContent).toContain("'=SUM(A1:A2)")

    // Renomear baralho.
    await deckList.getByRole('button', { name: 'Renomear' }).click()
    const renameForm = deckList.getByTestId('deck-rename-form')
    await expect(renameForm).toBeVisible()
    await renameForm.locator('input[type="text"]').fill(renamedTitle)
    const renameResPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' &&
        /^\/api\/flashcards\/decks\/\d+$/.test(new URL(res.url()).pathname),
    )
    await renameForm.getByRole('button', { name: 'Salvar nome' }).click()
    expect((await renameResPromise).status()).toBe(200)
    await expect(deckList).toContainText(renamedTitle)

    // Baixar para editar cartões e arquivar um cartão.
    await deckList.getByRole('button', { name: 'Baixar offline' }).click()
    await expect(deckList.getByText(/Editar cartões/)).toBeVisible()
    await deckList.locator('summary').click()
    await deckList
      .getByRole('button', { name: /^Editar:/ })
      .first()
      .click()

    const cardEditor = page.getByTestId('flashcards-card-editor')
    await expect(cardEditor).toBeVisible()
    await cardEditor.getByTestId('card-archive-button').click()
    const deleteCardPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'DELETE' &&
        /^\/api\/flashcards\/cards\/\d+$/.test(new URL(res.url()).pathname),
    )
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar arquivamento' }).click()
    expect((await deleteCardPromise).status()).toBe(200)

    // Voltar à biblioteca e arquivar o baralho inteiro.
    await page.getByRole('button', { name: 'Baralhos' }).click()
    await expect(deckList).toContainText(renamedTitle)
    await deckList.getByTestId('deck-archive-button').click()
    const deleteDeckPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'DELETE' &&
        /^\/api\/flashcards\/decks\/\d+$/.test(new URL(res.url()).pathname),
    )
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar arquivamento' }).click()
    expect((await deleteDeckPromise).status()).toBe(200)
    await expect(deckList).not.toContainText(renamedTitle)
    await expectNoAxeViolations(page)
  } finally {
    await context.close()
  }
})

test('analytics SM-2 (/campaigns): heatmap 30d/90d, previsão 7d e retenção por baralho + axe', async ({
  browser,
  playwright,
}) => {
  const account = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Analytics ${EXECUCAO}`,
  })
  const api = await createWebRequestContext(playwright, account)
  const deckTitle = `Retencao ${EXECUCAO}`
  const importRes = await api.post('/api/flashcards/decks/import', {
    data: {
      operation_id: randomUUID(),
      format: 'json',
      payload: JSON.stringify({
        schema_version: 1,
        title: deckTitle,
        cards: [
          {
            question: `Q1 ${EXECUCAO}`,
            answer: 'A1',
            subject: 'Algoritmos',
          },
        ],
      }),
    },
  })
  expect(importRes.status()).toBe(201)

  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    await loginThroughUI(page, account)

    await page.getByTestId('nav-campaigns').click()
    const analyticsPanel = page.getByTestId('study-analytics-panel')
    await expect(analyticsPanel).toBeVisible()
    await expect(analyticsPanel.getByTestId('study-analytics-heatmap')).toBeVisible()
    await expect(analyticsPanel.getByTestId('study-analytics-heatmap-cell')).toHaveCount(30)
    await expect(analyticsPanel.getByTestId('study-analytics-forecast')).toBeVisible()
    await expect(analyticsPanel.getByTestId('study-analytics-forecast-day')).toHaveCount(7)
    await expect(analyticsPanel.getByTestId('study-analytics-deck-retention')).toContainText(
      deckTitle,
    )
    await expectNoAxeViolations(page)

    const analytics90Promise = page.waitForResponse(
      (res) =>
        res.request().method() === 'GET' &&
        new URL(res.url()).pathname === '/api/progress/analytics' &&
        new URL(res.url()).searchParams.get('days') === '90',
    )
    await analyticsPanel.getByTestId('study-analytics-window-90d').click()
    expect((await analytics90Promise).status()).toBe(200)
    await expect(analyticsPanel.getByTestId('study-analytics-heatmap-cell')).toHaveCount(90)
    await expectNoAxeViolations(page)
  } finally {
    await context.close()
  }
})

test('mobile 390x844 sem overflow horizontal e com 0 violações axe em Campanhas (Analytics), Flashcards (Import/Export) e Conta (Preferências)', async ({
  browser,
  playwright,
}) => {
  const account = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Mobile P3 ${EXECUCAO}`,
  })
  const api = await createWebRequestContext(playwright, account)
  const importRes = await api.post('/api/flashcards/decks/import', {
    data: {
      operation_id: randomUUID(),
      format: 'json',
      payload: JSON.stringify({
        schema_version: 1,
        title: `Deck Mobile ${EXECUCAO}`,
        cards: [{ question: 'Pergunta mobile', answer: 'Resposta mobile', subject: 'Mobile' }],
      }),
    },
  })
  expect(importRes.status()).toBe(201)

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    await loginThroughUI(page, account)

    await page.getByTestId('nav-campaigns').click()
    await expect(page.getByTestId('study-analytics-panel')).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)

    await page.getByTestId('nav-flashcards').click()
    await expect(page.getByTestId('deck-import-export-panel')).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)

    await page.getByTestId('nav-sessions').click()
    await page.getByTestId('account-tab-coaching').click()
    await expect(page.getByTestId('coaching-preferences-section')).toBeVisible()
    await expect(page.getByTestId('coaching-prefs-form')).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await expectNoAxeViolations(page)
  } finally {
    await context.close()
  }
})
