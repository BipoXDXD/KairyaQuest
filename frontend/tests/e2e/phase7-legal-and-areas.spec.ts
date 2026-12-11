import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { esperarAnimacoesFinitas } from './animacoes'
import { dismissDailyChrome, loginThroughUI, seedFreshAccount } from './auth'
import { reiniciar } from './falso'

const EXECUCAO = randomUUID().slice(0, 8)

async function expectCleanLayoutAndAxe(page: Page): Promise<void> {
  await esperarAnimacoesFinitas(page)
  const metrics = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

async function expectLoadedImage(locator: ReturnType<Page['locator']>): Promise<void> {
  await expect(locator).toBeVisible()
  expect(
    await locator.evaluate((node) => {
      const img = node as HTMLImageElement
      return img.complete && img.naturalWidth > 0
    }),
  ).toBe(true)
}

test.beforeEach(async () => {
  await reiniciar()
})

test('páginas legais deslogado e autenticado (/privacy, /terms, /privacidade, /termos): sem PATCH /api/me, preserva sessão e axe limpo em desktop e mobile', async ({
  browser,
}) => {
  const mePatchStatuses: number[] = []
  const anonContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const anonPage = await anonContext.newPage()
  anonPage.on('response', (res) => {
    if (res.request().method() === 'PATCH' && new URL(res.url()).pathname === '/api/me') {
      mePatchStatuses.push(res.status())
    }
  })

  try {
    // 1. Links no rodapé do login -> /privacy e /terms em desktop e mobile
    await anonPage.goto('/account/login')
    const footerNav = anonPage.getByRole('navigation', { name: 'Documentos legais' })
    await expect(footerNav).toBeVisible()

    await footerNav.getByRole('link', { name: 'Política de Privacidade' }).click()
    await expect(anonPage).toHaveURL(/\/privacy$/)
    await expect(anonPage.getByTestId('privacy-page')).toBeVisible()
    await expectCleanLayoutAndAxe(anonPage)

    // Troca de idioma deslogado não dispara PATCH /api/me
    await anonPage.getByRole('button', { name: 'EN, English' }).click()
    await expect(anonPage.getByRole('heading', { name: 'Privacy Policy' })).toBeVisible()
    await expect(anonPage.getByRole('link', { name: 'Back to sign in' })).toBeVisible()
    expect(mePatchStatuses).toEqual([])

    await anonPage.getByRole('link', { name: 'Terms of Use' }).click()
    await expect(anonPage).toHaveURL(/\/terms$/)
    await expect(anonPage.getByTestId('terms-page')).toBeVisible()
    await expect(anonPage.getByRole('heading', { name: 'Terms of Use' })).toBeVisible()
    await expectCleanLayoutAndAxe(anonPage)

    // Mobile 390x844 nas páginas legais e aliases bilíngues
    await anonPage.setViewportSize({ width: 390, height: 844 })
    await anonPage.goto('/privacidade')
    await expect(anonPage).toHaveURL(/\/privacy$/)
    await expect(anonPage.getByTestId('privacy-page')).toBeVisible()
    await expectCleanLayoutAndAxe(anonPage)

    await anonPage.goto('/termos')
    await expect(anonPage).toHaveURL(/\/terms$/)
    await expect(anonPage.getByTestId('terms-page')).toBeVisible()
    await expectCleanLayoutAndAxe(anonPage)

    await anonPage.getByRole('button', { name: 'PT, Português (Brasil)' }).click()
    await expect(anonPage.getByRole('heading', { name: 'Termos de Uso' })).toBeVisible()
    expect(mePatchStatuses).toEqual([])
  } finally {
    await anonContext.close()
  }

  // 2. Fluxo autenticado via rodapé de Conta preserva sessão ao voltar ao app
  const account = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `LegalAuth ${EXECUCAO}`,
  })
  const authContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await dismissDailyChrome(authContext)
  const authPage = await authContext.newPage()

  try {
    await loginThroughUI(authPage, account)
    await authPage.getByTestId('nav-sessions').click()
    await expect(authPage.getByTestId('sessions-page')).toBeVisible()

    const accountFooterNav = authPage.getByRole('navigation', { name: 'Documentos legais' })
    await accountFooterNav.getByRole('link', { name: 'Política de Privacidade' }).click()
    await expect(authPage).toHaveURL(/\/privacy$/)
    await expect(authPage.getByTestId('privacy-page')).toBeVisible()
    await expectCleanLayoutAndAxe(authPage)

    // Volta para o aplicativo autenticado sem exigir novo login
    await authPage.getByRole('link', { name: 'Voltar ao aplicativo' }).click()
    await expect(authPage).toHaveURL(/\/headquarters$/)
    await expect(authPage.getByTestId('headquarters')).toBeVisible()

    // Alias autenticado normaliza URL e preserva sessão
    await authPage.goto('/termos')
    await expect(authPage).toHaveURL(/\/terms$/)
    await expect(authPage.getByTestId('terms-page')).toBeVisible()
    await authPage.getByRole('link', { name: 'Voltar ao aplicativo' }).click()
    await expect(authPage.getByTestId('headquarters')).toBeVisible()
  } finally {
    await authContext.close()
  }
})

test('elevação RPG de estudos em Desktop (1440x900) e Mobile (390x844): HQ 8/4 + lanterna WebM/reduced-motion, abas e emblemas 3D em Conta, Campanhas 2 colunas e AreaHero/empty states', async ({
  browser,
}) => {
  const account = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Fase7RPG ${EXECUCAO}`,
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await dismissDailyChrome(context)
  const page = await context.newPage()

  try {
    await loginThroughUI(page, account)

    // 1. HQ Desktop 1440x900: grid 8/4 com coluna de ação à esquerda e coluna de status à direita
    await expect(page.getByTestId('headquarters')).toBeVisible()
    const actionBox = await page.getByTestId('hq-action-column').boundingBox()
    const statusBox = await page.getByTestId('hq-status-column').boundingBox()
    expect(actionBox).not.toBeNull()
    expect(statusBox).not.toBeNull()
    expect((actionBox?.x ?? 999) < (statusBox?.x ?? 0)).toBe(true)

    const bannerVideo = page
      .getByTestId('hq-dojo-banner')
      .locator('video[poster="/art/focus/lantern-still.webp"]')
    await expect(bannerVideo).toBeVisible()
    await expect(bannerVideo.locator('source[src="/art/focus/lantern-loop.webm"]')).toHaveCount(1)
    await expectCleanLayoutAndAxe(page)

    // prefers-reduced-motion: reduce substitui vídeo por quadro estático WebP
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const reducedImg = page
      .getByTestId('hq-dojo-banner')
      .locator('img[src="/art/focus/lantern-still.webp"]')
    await expectLoadedImage(reducedImg)
    await expect(bannerVideo).toHaveCount(0)
    await page.emulateMedia({ reducedMotion: 'no-preference' })

    // 2. Conta (/account/sessions): tablist acessível por teclado e emblemas 3D PBR
    await page.getByTestId('nav-sessions').click()
    await expect(page.getByTestId('sessions-page')).toBeVisible()
    const tabProfile = page.getByTestId('account-tab-profile')
    const tabCoaching = page.getByTestId('account-tab-coaching')
    const tabCosmetics = page.getByTestId('account-tab-cosmetics')
    const tabSessions = page.getByTestId('account-tab-sessions')
    const tabData = page.getByTestId('account-tab-data')

    await expect(tabProfile).toHaveAttribute('aria-selected', 'true')
    await tabProfile.focus()
    await page.keyboard.press('ArrowRight')
    await expect(tabCoaching).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('coaching-preferences-section')).toBeVisible()

    await page.keyboard.press('ArrowRight')
    await expect(tabCosmetics).toHaveAttribute('aria-selected', 'true')
    const cosmeticsPanel = page.getByTestId('dojo-cosmetics-panel')
    await expect(cosmeticsPanel).toBeVisible()
    await expectLoadedImage(cosmeticsPanel.locator('img[src="/art/emblems/lantern-seed.webp"]'))
    await expectCleanLayoutAndAxe(page)

    await page.keyboard.press('End')
    await expect(tabData).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('account-data-section')).toBeVisible()
    await page.keyboard.press('ArrowLeft')
    await expect(tabSessions).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('auth-session-list')).toBeVisible()
    await page.keyboard.press('Home')
    await expect(tabProfile).toHaveAttribute('aria-selected', 'true')

    // 3. Campanhas Desktop 1440x900: layout 2 colunas (trilha + analytics lado a lado)
    await page.getByTestId('nav-campaigns').click()
    await expect(page.getByTestId('campaigns')).toBeVisible()
    const analyticsPanel = page.getByTestId('study-analytics-panel')
    await expect(analyticsPanel).toBeVisible()
    const trailBox = await page.locator('[data-testid="campaigns"] .lg\\:col-span-7').boundingBox()
    const analyticsBox = await analyticsPanel.boundingBox()
    expect((trailBox?.x ?? 999) < (analyticsBox?.x ?? 0)).toBe(true)
    await expectCleanLayoutAndAxe(page)

    // 4. Matérias, Diário, Rascunhos e Flashcards: AreaHero + ilustrações empty-state + axe
    await page.getByTestId('nav-subjects').click()
    await expect(page.getByTestId('subjects-empty')).toBeVisible()
    await expectLoadedImage(page.getByTestId('subjects-empty').locator('img'))
    await expectCleanLayoutAndAxe(page)

    await page.getByTestId('nav-journal').click()
    await expect(page.getByTestId('journal-empty')).toBeVisible()
    await expectLoadedImage(page.getByTestId('journal-empty').locator('img'))
    await expectCleanLayoutAndAxe(page)

    await page.getByTestId('nav-drafts').click()
    await expect(page.getByTestId('drafts-empty')).toBeVisible()
    await expectLoadedImage(page.getByTestId('drafts-empty').locator('img'))
    await expectCleanLayoutAndAxe(page)

    await page.getByTestId('nav-flashcards').click()
    await expect(page.getByTestId('flashcards')).toBeVisible()
    await expectCleanLayoutAndAxe(page)

    // 5. Mobile 390x844: barra compacta (>= 44px), zero overflow e axe limpo nas áreas principais
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByTestId('nav-headquarters').click()
    await expect(page.getByTestId('headquarters')).toBeVisible()
    await expectCleanLayoutAndAxe(page)

    await page.getByTestId('nav-campaigns').click()
    await expect(page.getByTestId('campaigns')).toBeVisible()
    await expectCleanLayoutAndAxe(page)

    await page.getByTestId('nav-sessions').click()
    await page.getByTestId('account-tab-cosmetics').click()
    await expect(page.getByTestId('dojo-cosmetics-panel')).toBeVisible()
    await expectCleanLayoutAndAxe(page)
  } finally {
    await context.close()
  }
})
