import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { esperarAnimacoesFinitas } from './animacoes'
import { dismissDailyChrome, loginThroughUI, resetE2ERateLimits, seedFreshAccount } from './auth'

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const

interface AccountExportFile {
  schema_version: number
  account: { email: string; account_id: string }
}

/** Nada sai da tela: nem a página rola de lado, nem algo do painel passa da borda. */
async function expectFitsAndAccessible(page: Page): Promise<void> {
  await esperarAnimacoesFinitas(page)
  const overflowing = await page.evaluate(() => {
    const width = document.documentElement.clientWidth
    const selector =
      '[role="tablist"], [role="tab"], [data-testid="account-data-section"], [data-testid="account-data-section"] *'
    return {
      page: document.documentElement.scrollWidth > width,
      elements: [...document.querySelectorAll(selector)]
        .filter((element) => {
          const box = element.getBoundingClientRect()
          return box.left < 0 || box.right > width
        })
        .map((element) => element.outerHTML.slice(0, 120)),
    }
  })
  expect(overflowing).toEqual({ page: false, elements: [] })
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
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
      for (const target of [button, ...(await page.getByRole('tab').all())]) {
        const box = await target.boundingBox()
        expect(box?.height).toBeGreaterThanOrEqual(44)
        expect(box?.width).toBeGreaterThanOrEqual(44)
      }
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
}
