import { test as base } from '@playwright/test'
import {
  attachSession,
  createWebRequestContext,
  seedLegacyAccount,
  type SeededAccount,
} from './auth'
import { diaCivil } from './datas'

/** A chave que a Kairya grava ao saudar (`GREETING_STORAGE_KEY`, em `dailyOpening.ts`). */
export const CHAVE_DA_SAUDACAO = 'kairyaquest.lastGreeting'

/**
 * O `test` dos specs: o mesmo do Playwright, com a saudacao do dia ja dada e
 * sessao real autenticada (exceto no projeto isolado `ui-states`).
 */
export const test = base.extend<{ e2eAccount: SeededAccount | null }>({
  e2eAccount: async ({ browserName }, usar, testInfo) => {
    void browserName
    if (testInfo.project.name === 'ui-states') {
      await usar(null)
      return
    }
    const account = await seedLegacyAccount()
    await usar(account)
  },
  context: async ({ context, e2eAccount }, usar) => {
    await context.addInitScript(
      ({ chave, dia }) => {
        try {
          if (window.localStorage.getItem(chave) === null) {
            window.localStorage.setItem(chave, dia)
          }
        } catch {
          // Sem localStorage nao ha o que pre-gravar: a saudacao aparece e o spec falha com mensagem clara.
        }
      },
      { chave: CHAVE_DA_SAUDACAO, dia: diaCivil(new Date()) },
    )
    if (e2eAccount !== null) {
      await attachSession(context, e2eAccount)
    }
    await usar(context)
  },
  request: async ({ playwright, e2eAccount }, usar) => {
    if (e2eAccount === null) {
      const ctx = await playwright.request.newContext()
      try {
        await usar(ctx)
      } finally {
        await ctx.dispose()
      }
      return
    }
    const ctx = await createWebRequestContext(playwright, e2eAccount)
    try {
      await usar(ctx)
    } finally {
      await ctx.dispose()
    }
  },
})
