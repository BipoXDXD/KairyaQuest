import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { esperarAnimacoesFinitas } from './animacoes'
import { attachSession, dismissDailyChrome, seedFreshAccount } from './auth'
import { diaRelativo, instanteRelativo } from './datas'
import { definirRoteiro, reiniciar, requisicoes } from './falso'
import { CHAVE_DA_SAUDACAO } from './saudacaoJaVista'
import { API_URL } from './servers'

/**
 * A Fase 11 de ponta a ponta: a fila e a cota da Kairya, a opiniao e a tela que
 * nao carregou. Cada cenario usa uma conta nova. A guarda, a fila e a cota sao as
 * de producao; o cenario so muda o que elas leem (`integration/ia_do_e2e.py`).
 */
const EXECUCAO = randomUUID().slice(0, 8)
const COTA = 6
const RESPOSTA = 'Comece pelos exemplos.'

async function controlar(rota: string, corpo: unknown): Promise<void> {
  const resposta = await fetch(`${API_URL}${rota}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(corpo),
  })
  expect(resposta.status, await resposta.text()).toBe(200)
}

const minutoCheio = (full: boolean) => controlar('/_e2e/ai-minute', { full })
const relogioDaApi = (instante: Date) => controlar('/_e2e/clock', { now: instante.toISOString() })

async function entrarCom(context: BrowserContext): Promise<void> {
  await dismissDailyChrome(context)
  await attachSession(context, await seedFreshAccount({ locale: 'pt-BR' }))
}

async function abrirKairya(page: Page, folha: boolean): Promise<Locator> {
  await page.goto('/')
  if (folha) await page.getByTestId('tutor-sheet-open').click()
  const campo = page.getByTestId('tutor-input')
  await expect(campo).toBeEnabled()
  return campo
}

async function perguntar(page: Page, pergunta: string): Promise<void> {
  await page.getByTestId('tutor-input').fill(pergunta)
  await page.getByTestId('tutor-send').click()
}

const cota = (page: Page) => page.locator('form').getByTestId('ai-quota')

/** axe, sem rolagem lateral, e os botoes e campos de `alvo` com 44 px ou mais. */
async function conferirTela(page: Page, alvo: Locator): Promise<void> {
  await esperarAnimacoesFinitas(page)
  const { clientWidth, scrollWidth } = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
  const controles = await alvo.locator('button:visible, textarea:visible').all()
  expect(controles.length).toBeGreaterThan(0)
  for (const controle of controles) {
    const caixa = await controle.boundingBox()
    const html = await controle.evaluate((el) => el.outerHTML.slice(0, 120))
    expect(caixa?.height, html).toBeGreaterThanOrEqual(44)
    expect(caixa?.width, html).toBeGreaterThanOrEqual(44)
  }
  // Conjunto PADRAO: sem `withTags` nem `disableRules`.
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

for (const { nome, viewport, folha } of [
  { nome: 'desktop 1440x900', viewport: { width: 1440, height: 900 }, folha: false },
  { nome: 'celular 390x844', viewport: { width: 390, height: 844 }, folha: true },
]) {
  test.describe(nome, () => {
    test.use({ viewport })

    test.beforeEach(async () => {
      await reiniciar()
      await controlar('/_e2e/ai-quota', { user_daily_requests: COTA })
      await definirRoteiro({ blocks: [{ text: [RESPOSTA] }] })
    })

    // Os outros arquivos rodam com a cota de 100 e o relogio real.
    test.afterEach(async () => {
      const resposta = await fetch(`${API_URL}/_e2e/clock`, { method: 'DELETE' })
      expect(resposta.status).toBe(204)
      await reiniciar()
    })

    test('minuto cheio: espera a vez, recebe a resposta e gasta um pedido', async ({
      context,
      page,
    }) => {
      await entrarCom(context)
      await abrirKairya(page, folha)
      await expect(cota(page)).toContainText('Restam 6 de 6 pedidos à Kairya hoje')
      await minutoCheio(true)
      const pergunta = `Como revisar limites? ${EXECUCAO}`
      await perguntar(page, pergunta)

      const fila = page.getByTestId('ai-queue')
      await expect(fila.getByRole('status')).toContainText('Você é o próximo.')
      await conferirTela(page, fila)
      expect(await requisicoes()).toHaveLength(0)

      await minutoCheio(false)
      await expect(page.getByTestId('tutor-message').filter({ hasText: RESPOSTA })).toBeVisible()
      await expect(fila).toHaveCount(0)
      await expect(page.getByTestId('tutor-message').filter({ hasText: pergunta })).toHaveCount(1)
      await expect(cota(page)).toContainText('Restam 5 de 6 pedidos à Kairya hoje')
      expect(await requisicoes()).toHaveLength(1)
      await conferirTela(
        page,
        page.locator('form').filter({ has: page.getByTestId('tutor-input') }),
      )
    })

    test('na fila, Cancelar guarda a pergunta, e ela pode ser enviada depois', async ({
      context,
      page,
    }) => {
      await entrarCom(context)
      const campo = await abrirKairya(page, folha)
      await minutoCheio(true)
      const pergunta = `O que é derivada? ${EXECUCAO}`
      await perguntar(page, pergunta)
      const fila = page.getByTestId('ai-queue')
      await expect(fila.getByRole('status')).toContainText('Você é o próximo.')

      await fila.getByRole('button', { name: 'Cancelar' }).click()
      await expect(fila).toHaveCount(0)
      const aviso = page.getByTestId('tutor-failure')
      await expect(aviso).toContainText('Você saiu da fila.')
      await expect(aviso).toContainText('Sua pergunta ficou guardada.')
      await expect(campo).toHaveValue(pergunta)
      await expect(cota(page)).toContainText('Restam 6 de 6')
      await conferirTela(page, aviso)

      await minutoCheio(false)
      await page.getByTestId('tutor-retry').click()
      await expect(page.getByTestId('tutor-message').filter({ hasText: RESPOSTA })).toBeVisible()
      expect(await requisicoes()).toHaveLength(1)
    })

    test('fechar a página na fila libera o lugar para outra conta', async ({ browser }) => {
      await minutoCheio(true)
      const primeira = await browser.newContext({ viewport })
      const segunda = await browser.newContext({ viewport })
      try {
        await entrarCom(primeira)
        await entrarCom(segunda)
        const daFrente = await primeira.newPage()
        await abrirKairya(daFrente, folha)
        await perguntar(daFrente, `Primeira da fila ${EXECUCAO}`)
        await expect(daFrente.getByTestId('ai-queue').getByRole('status')).toContainText(
          'Você é o próximo.',
        )

        const deTras = await segunda.newPage()
        await abrirKairya(deTras, folha)
        await perguntar(deTras, `Segunda da fila ${EXECUCAO}`)
        const fila = deTras.getByTestId('ai-queue')
        await expect(fila.getByRole('status')).toContainText('1 pessoa na sua frente.')
        await conferirTela(deTras, fila)

        await daFrente.close()
        await expect(fila.getByRole('status')).toContainText('Você é o próximo.')
        await minutoCheio(false)
        await expect(
          deTras.getByTestId('tutor-message').filter({ hasText: RESPOSTA }),
        ).toBeVisible()
        // A pergunta de quem fechou a pagina nunca chegou ao provedor.
        expect(await requisicoes()).toHaveLength(1)
      } finally {
        await primeira.close()
        await segunda.close()
      }
    })

    test('seis pedidos acabam com a cota, e ela volta à meia-noite sem recarregar', async ({
      context,
      page,
    }) => {
      // Amanha as 23:58 em Sao Paulo: o relogio do cenario nunca fica atras do real.
      const antes = instanteRelativo(1, 23, 58)
      await relogioDaApi(antes)
      await context.addInitScript(({ chave, dia }) => window.localStorage.setItem(chave, dia), {
        chave: CHAVE_DA_SAUDACAO,
        dia: diaRelativo(1),
      })
      await entrarCom(context)
      await page.clock.install({ time: antes })
      const campo = await abrirKairya(page, folha)
      for (const resta of ['Restam 5', 'Restam 4', 'Restam 3', 'Restam 2', 'Resta 1']) {
        await perguntar(page, `Pergunta ${resta} ${EXECUCAO}`)
        await expect(cota(page)).toContainText(`${resta} de 6 pedidos à Kairya hoje`)
      }
      await perguntar(page, `Última pergunta ${EXECUCAO}`)
      await expect(cota(page)).toHaveText(
        'Seus 6 pedidos de hoje acabaram. Voltam à meia-noite de Brasília.',
      )
      await expect(page.getByTestId('tutor-message').filter({ hasText: RESPOSTA })).toHaveCount(6)
      await campo.fill(`Pergunta de amanhã ${EXECUCAO}`)
      await expect(page.getByTestId('tutor-send')).toBeDisabled()
      await conferirTela(
        page,
        page.locator('form').filter({ has: page.getByTestId('tutor-input') }),
      )

      let cargas = 0
      page.on('load', () => (cargas += 1))
      await relogioDaApi(instanteRelativo(2, 0, 1))
      await page.clock.fastForward('03:00')
      await expect(cota(page)).toContainText('Restam 6 de 6 pedidos à Kairya hoje')
      await expect(page.getByTestId('tutor-send')).toBeEnabled()
      await expect(campo).toHaveValue(`Pergunta de amanhã ${EXECUCAO}`)
      expect(cargas).toBe(0)
    })

    test('a opinião enviada de Flashcards sai na exportação da conta', async ({
      context,
      page,
    }) => {
      await entrarCom(context)
      await page.goto('/')
      await page.getByTestId('nav-flashcards').click()
      await expect(page.getByTestId('flashcards')).toBeVisible()
      await conferirTela(page, page.getByTestId('side-nav'))
      await page.getByTestId('nav-feedback').click()
      const dialogo = page.getByRole('dialog', { name: 'Enviar opinião' })
      await expect(dialogo).toContainText('Vão junto: a tela Flashcards e o número da sua conta.')
      const opiniao = `Gostei dos cartões, faltou busca. ${EXECUCAO}`
      await dialogo.getByLabel('O que você achou, ou o que faltou?').fill(opiniao)
      await conferirTela(page, dialogo)
      await dialogo.getByTestId('feedback-send').click()
      await expect(dialogo.getByTestId('feedback-status')).toHaveText(
        'Opinião enviada. Obrigada por ajudar a melhorar o app.',
      )
      await conferirTela(page, dialogo)
      await dialogo.getByRole('button', { name: 'Fechar' }).click()

      await page.getByTestId('nav-sessions').click()
      await page.getByRole('tab', { name: 'Seus dados' }).click()
      const [arquivo] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Baixar meus dados' }).click(),
      ])
      const exportado = JSON.parse(await readFile(await arquivo.path(), 'utf-8')) as {
        feedback: { body: string; screen: string }[]
      }
      expect(exportado.feedback).toEqual([
        expect.objectContaining({ body: opiniao, screen: 'flashcards' }),
      ])
    })

    test.describe('tela que não carregou', () => {
      // Com o Service Worker, o arquivo sairia do cache dele e nunca daria 404.
      test.use({ serviceWorkers: 'block' })

      test('o arquivo da tela dá 404, e Recarregar resolve', async ({ context, page }) => {
        await entrarCom(context)
        const arquivo = /\/assets\/Flashcards-[^/]+\.js$/
        let recusados = 0
        await page.route(arquivo, (rota) => {
          recusados += 1
          return rota.fulfill({ status: 404, body: '' })
        })
        await page.goto('/')
        await page.getByTestId('nav-flashcards').click()
        const falha = page.getByTestId('app-error-boundary')
        await expect(falha).toContainText(
          'Esta área não carregou. Recarregue a página para baixar a versão atual.',
        )
        expect(recusados).toBeGreaterThan(0)
        await expect(page.getByTestId('side-nav')).toBeVisible()
        await conferirTela(page, falha)

        await page.unroute(arquivo)
        await falha.getByRole('button', { name: 'Recarregar página' }).click()
        await expect(page.getByTestId('flashcards')).toBeVisible()
        await expect(falha).toHaveCount(0)
      })
    })
  })
}
