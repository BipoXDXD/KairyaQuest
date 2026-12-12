import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { MAX_MISSION_TEXT_LENGTH } from '../../src/shared/types/mission'
import { esperarAnimacoesFinitas } from './animacoes'
import { attachSession, dismissDailyChrome, seedFreshAccount } from './auth'
import { campoDeHorario, instanteRelativo } from './datas'
import { definirRoteiro, reiniciar, requisicoes } from './falso'

/**
 * As correcoes 10.1 que a pessoa ve: o limite de texto da missao e o 503 da
 * Kairya. A missao nasce na API real; so o 503 e simulado na rota, porque a
 * politica do E2E nao tem limite zero.
 */
const EXECUCAO = randomUUID().slice(0, 8)

/** Uma palavra so, sem espacos: o pior caso para a quebra de linha no cartao. */
function textoCom(tamanho: number): string {
  return `Limites${EXECUCAO}`.padEnd(tamanho, 'a')
}

function enviosPara(page: Page, caminho: string): string[] {
  const envios: string[] = []
  page.on('request', (pedido) => {
    if (pedido.method() === 'POST' && new URL(pedido.url()).pathname === caminho) {
      envios.push(pedido.postData() ?? '')
    }
  })
  return envios
}

async function conferirTela(page: Page): Promise<void> {
  await esperarAnimacoesFinitas(page)
  const { clientWidth, scrollWidth } = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
  // Conjunto PADRAO: sem `withTags` nem `disableRules`.
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

for (const { nome, viewport, folha } of [
  { nome: 'desktop', viewport: { width: 1440, height: 900 }, folha: false },
  { nome: 'mobile 390x844', viewport: { width: 390, height: 844 }, folha: true },
]) {
  test.describe(nome, () => {
    test.use({ viewport })

    test.beforeEach(async ({ context }) => {
      await reiniciar()
      await dismissDailyChrome(context)
      await attachSession(context, await seedFreshAccount({ locale: 'pt-BR' }))
    })

    test('501 caracteres mostram o erro sem requisicao, e 500 criam a missao', async ({ page }) => {
      const envios = enviosPara(page, '/api/missions')
      // Os dois sem espacos: no cartao, `conferirTela` prova que nao ha rolagem lateral.
      const longo = textoCom(MAX_MISSION_TEXT_LENGTH + 1)
      const noLimite = textoCom(MAX_MISSION_TEXT_LENGTH)
      await page.goto('/')
      await page.getByTestId('create-mission-toggle').click()
      const instrucao = page.getByTestId('create-mission-instructions')
      await page.getByTestId('create-mission-criterion').fill(`Resumo entregue ${EXECUCAO}`)
      await page
        .getByTestId('create-mission-deadline')
        .fill(campoDeHorario(instanteRelativo(7, 19, 30)))

      await instrucao.fill(longo)
      await expect(instrucao).toHaveValue(longo)
      await expect(instrucao).toHaveAccessibleDescription(/Passou 1 caractere do limite de 500\.$/)
      await page.getByTestId('create-mission-submit').click()
      await expect(instrucao).toBeFocused()
      await conferirTela(page)
      expect(envios).toEqual([])

      await instrucao.fill(noLimite)
      await expect(instrucao).not.toHaveAttribute('aria-invalid')
      const [criada] = await Promise.all([
        page.waitForResponse(
          (resposta) =>
            resposta.request().method() === 'POST' &&
            new URL(resposta.url()).pathname === '/api/missions',
        ),
        page.getByTestId('create-mission-submit').click(),
      ])
      expect(criada.status()).toBe(201)
      expect(envios).toHaveLength(1)
      await expect(
        page
          .getByTestId('mission-item')
          .filter({ has: page.getByRole('heading', { name: noLimite }) }),
      ).toBeVisible()
      await conferirTela(page)
    })

    test('o 503 da Kairya diz que nao enviou, e repetir manda o mesmo id', async ({ page }) => {
      const envios = enviosPara(page, '/api/tutoring/messages')
      const pergunta = `Como revisar limites? ${EXECUCAO}`
      await definirRoteiro({ blocks: [{ text: ['Comece pelos exemplos.'] }] })
      let recusar = true
      await page.route('**/api/tutoring/messages', (rota) => {
        if (rota.request().method() !== 'POST' || !recusar) return rota.continue()
        recusar = false
        return rota.fulfill({
          status: 503,
          json: { code: 'ai_unavailable', detail: 'A IA esta indisponivel.' },
        })
      })
      await page.goto('/')
      if (folha) await page.getByTestId('tutor-sheet-open').click()
      const campo = page.getByTestId('tutor-input')
      await expect(campo).toBeEnabled()
      await campo.fill(pergunta)
      await page.getByTestId('tutor-send').click()

      const falha = page.getByTestId('tutor-failure')
      await expect(falha).toContainText(
        'A Kairya está indisponível agora. Esta tentativa não foi enviada.',
      )
      await expect(falha).toContainText('Tente de novo em alguns minutos.')
      await expect(campo).toHaveValue(pergunta)
      await conferirTela(page)
      expect(await requisicoes()).toHaveLength(0)

      const repetir = page.getByTestId('tutor-retry')
      await expect(repetir).toHaveText('Tentar de novo')
      await repetir.click()
      await expect(
        page.getByTestId('tutor-message').filter({ hasText: 'Comece pelos exemplos.' }),
      ).toBeVisible()
      await expect(falha).toHaveCount(0)
      await expect(page.getByTestId('tutor-message').filter({ hasText: pergunta })).toHaveCount(1)
      expect(envios).toHaveLength(2)
      expect(JSON.parse(envios[1]!)).toEqual(JSON.parse(envios[0]!))
    })
  })
}
