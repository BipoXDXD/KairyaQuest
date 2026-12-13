import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import type { WeeklyProgress } from '../../src/features/progression/weeklyApi'
import type { MessageRead } from '../../src/features/tutoring/types'
import { esperarAnimacoesFinitas } from './animacoes'
import {
  attachSession,
  createApiWithClockContext,
  loginThroughUI,
  seedFreshAccount,
  waitForServiceWorkerReady,
  type SeededAccount,
} from './auth'
import { diaCivil } from './datas'
import { definirRoteiro, reiniciar, requisicoes } from './falso'
import { CHAVE_DA_SAUDACAO } from './saudacaoJaVista'
import { API_URL } from './servers'

/**
 * A semana no Diario e a conversa que parte dela (Fase 10), ponta a ponta.
 *
 * A API e o navegador ficam parados na mesma sexta-feira, como em
 * `cycle-midnight.spec.ts`: na segunda o servidor abriria na semana passada, e
 * os numeros dependeriam do dia em que o gate roda. Os dados nascem pela API,
 * com o relogio dela em cada dia da historia. Os instantes sao literais de
 * proposito e nao vencem; Sao Paulo esta em UTC-3 em todos eles.
 *
 * Cada tamanho semeia os seus alunos: o teto de turnos e por dia e por aluno, e
 * o aluno que esgota a cota de uso nao atrapalha os outros. A cota global e de
 * todos e o dia e fixo: cada execucao soma 800 mil tokens nela, entao repetir o
 * arquivo varias vezes exige recriar o banco de teste.
 */
const EXECUCAO = randomUUID().slice(0, 8)

const SEXTA = '2025-02-14T17:00:00Z' // 14:00 em Sao Paulo
const SABADO = '2025-02-15T13:00:00Z' // 10:00 em Sao Paulo

const REVISTA = `Derivadas ${EXECUCAO}`
const EVIDENCIA = `Evidencia entregue que nao sai daqui ${EXECUCAO}`
const COMENTARIO = `Faltou justificar o segundo passo ${EXECUCAO}`
const FRASE = 'Com base na minha semana, o que devo estudar agora?'

// O contexto da Kairya omite `quizzes_completed` em `weeks` (usa `recent_quizzes`).
const CONTEXTO_DA_SEMANA = {
  focus_minutes: 100,
  missions_completed: 2,
  flashcards_reviewed: 1,
  retention_percent: 100,
}
const CONTEXTO_DA_PASSADA = {
  focus_minutes: 40,
  missions_completed: 1,
  flashcards_reviewed: 2,
  retention_percent: 50,
}
const TOTAIS_DA_SEMANA = { ...CONTEXTO_DA_SEMANA, quizzes_completed: 0 }
const TOTAIS_DA_PASSADA = { ...CONTEXTO_DA_PASSADA, quizzes_completed: 0 }

interface PedidoAoFalso {
  messages: { role: string; content: string }[]
}

async function moverApi(api: APIRequestContext, instante: string): Promise<void> {
  const resposta = await api.put('/_e2e/clock', { data: { now: instante } })
  expect(resposta.status(), await resposta.text()).toBe(200)
}

/** So o navegador: com a saudacao do dia DELE ja dada, e nao a do dia real. */
async function moverNavegador(page: Page, instante: string): Promise<void> {
  await page.clock.setFixedTime(new Date(instante))
  await page.addInitScript(({ chave, dia }) => window.localStorage.setItem(chave, dia), {
    chave: CHAVE_DA_SAUDACAO,
    dia: diaCivil(new Date(instante)),
  })
}

async function enviar<T>(
  api: APIRequestContext,
  caminho: string,
  data: object,
  esperado: number,
): Promise<T> {
  const resposta = await api.post(caminho, { data })
  expect(resposta.status(), `${caminho}: ${await resposta.text()}`).toBe(esperado)
  return (await resposta.json()) as T
}

async function criarMissao(
  api: APIRequestContext,
  instructions: string,
  deadline: string,
): Promise<number> {
  const missao = await enviar<{ id: number }>(
    api,
    '/api/missions',
    {
      instructions,
      completion_criterion: `Criterio (e2e ${EXECUCAO})`,
      difficulty: 2,
      estimated_minutes: 30,
      deadline,
    },
    201,
  )
  return missao.id
}

/** Inicia em `inicio` e conclui em `fim`: o foco da missao e o intervalo. */
async function estudar(
  api: APIRequestContext,
  instructions: string,
  { inicio, fim, evidencia }: { inicio: string; fim: string; evidencia?: string },
): Promise<number> {
  await moverApi(api, inicio)
  const id = await criarMissao(api, instructions, '2025-02-20T12:00:00Z')
  await enviar(api, `/api/missions/${String(id)}/start`, { operation_id: randomUUID() }, 200)
  await moverApi(api, fim)
  await enviar(
    api,
    `/api/missions/${String(id)}/complete`,
    {
      operation_id: randomUUID(),
      ...(evidencia === undefined ? {} : { evidence: { text: evidencia } }),
    },
    200,
  )
  return id
}

async function revisar(
  api: APIRequestContext,
  instante: string,
  cartoes: { id: number; revisao: number; result: 'remembered' | 'again' }[],
): Promise<void> {
  await moverApi(api, instante)
  const lote = await enviar<{ results: { status: string }[] }>(
    api,
    '/api/flashcards/reviews/sync',
    {
      events: cartoes.map(({ id, revisao, result }) => ({
        operation_id: randomUUID(),
        card_id: id,
        expected_content_version: 1,
        expected_review_version: revisao,
        result,
        reviewed_at: instante,
      })),
    },
    200,
  )
  expect(lote.results.map(({ status }) => status)).toEqual(cartoes.map(() => 'applied'))
}

/**
 * Duas semanas de estudo. Na passada: 40 min de foco, uma missao, dois cartoes e
 * metade lembrada. Nesta: 1 h 40 min, duas missoes e um cartao lembrado. Em
 * aberto na sexta: uma missao vencida, dois cartoes e uma avaliacao parcial.
 * Devolve o id da missao avaliada.
 */
async function semearDuasSemanas(api: APIRequestContext): Promise<number> {
  await estudar(api, `Limites ${EXECUCAO}`, {
    inicio: '2025-02-04T13:00:00Z',
    fim: '2025-02-04T13:40:00Z',
  })
  const baralho = await enviar<{ id: number }>(
    api,
    '/api/flashcards/decks',
    { operation_id: randomUUID(), title: `Calculo ${EXECUCAO}` },
    201,
  )
  const { card_ids: cartoes } = await enviar<{ card_ids: number[] }>(
    api,
    `/api/flashcards/decks/${String(baralho.id)}/cards`,
    {
      operation_id: randomUUID(),
      cards: ['um', 'dois', 'tres'].map((numero) => ({
        question: `Pergunta ${numero}`,
        answer: `Resposta ${numero}`,
        subject: 'Calculo',
      })),
    },
    201,
  )
  await revisar(api, '2025-02-04T14:00:00Z', [
    { id: cartoes[0]!, revisao: 0, result: 'remembered' },
    { id: cartoes[1]!, revisao: 0, result: 'again' },
  ])

  const avaliada = await estudar(api, REVISTA, {
    inicio: '2025-02-10T13:00:00Z',
    fim: '2025-02-10T14:10:00Z',
    evidencia: EVIDENCIA,
  })
  await definirRoteiro({
    blocks: [
      {
        tool_name: 'record_evaluation',
        tool_input: { verdict: 'parcial', feedback: COMENTARIO },
      },
    ],
  })
  await enviar(api, `/api/missions/${String(avaliada)}/evaluation`, {}, 200)
  await criarMissao(api, `Entrega vencida ${EXECUCAO}`, '2025-02-12T21:00:00Z')
  await estudar(api, `Integrais ${EXECUCAO}`, {
    inicio: '2025-02-12T17:00:00Z',
    fim: '2025-02-12T17:30:00Z',
  })
  // Lembrado de novo: so volta no sabado, e nao conta entre os vencidos.
  await revisar(api, '2025-02-12T18:00:00Z', [
    { id: cartoes[0]!, revisao: 1, result: 'remembered' },
  ])
  return avaliada
}

async function lerSemana(
  api: APIRequestContext,
  semana: 'current' | 'previous',
): Promise<WeeklyProgress> {
  const resposta = await api.get(`/api/progress/weekly?week=${semana}`)
  expect(resposta.status(), await resposta.text()).toBe(200)
  return (await resposta.json()) as WeeklyProgress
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

function enviosDaConversa(page: Page): string[] {
  const envios: string[] = []
  page.on('request', (pedido) => {
    if (pedido.method() === 'POST' && new URL(pedido.url()).pathname === '/api/tutoring/messages') {
      envios.push(pedido.postData() ?? '')
    }
  })
  return envios
}

const painel = (page: Page) => page.getByTestId('week-summary')
const planejar = (page: Page) =>
  painel(page).getByRole('button', { name: 'Planejar com a Kairya', exact: true })

/** As quatro colunas como a pessoa as le: nome, valor e diferenca. */
const numerosNaTela = (page: Page) =>
  painel(page)
    .getByTestId('week-totals')
    .locator(':scope > div')
    .evaluateAll((colunas) =>
      colunas.map((coluna) => [...coluna.children].map((linha) => linha.textContent)),
    )

test.use({ timezoneId: 'America/Sao_Paulo' })

// O relogio volta a ser o real mesmo se um teste reprovar no meio: os outros
// arquivos do E2E rodam contra a mesma API.
test.afterAll(async () => {
  const resposta = await fetch(`${API_URL}/_e2e/clock`, { method: 'DELETE' })
  expect(resposta.status).toBe(204)
})

for (const { nome, viewport, folha, horaDoLimite } of [
  { nome: 'desktop', viewport: { width: 1440, height: 900 }, folha: false, horaDoLimite: '18' },
  {
    nome: 'mobile 390x844',
    viewport: { width: 390, height: 844 },
    folha: true,
    horaDoLimite: '19',
  },
]) {
  test.describe(nome, () => {
    test.use({ viewport })

    let aluna: SeededAccount
    let api: APIRequestContext
    const abertas: APIRequestContext[] = [] // vazia se o preparo falhar antes
    let missaoAvaliada: number

    test.beforeAll(async ({ playwright }) => {
      await reiniciar()
      aluna = await seedFreshAccount({ locale: 'pt-BR', display_name: `Fase10 ${EXECUCAO}` })
      api = await createApiWithClockContext(playwright, aluna)
      abertas.push(api)
      missaoAvaliada = await semearDuasSemanas(api)
    })

    test.beforeEach(async ({ page }) => {
      await reiniciar()
      await moverApi(api, SEXTA)
      await moverNavegador(page, SEXTA)
    })

    test.afterAll(async () => {
      await Promise.all(abertas.map((aberta) => aberta.dispose()))
    })

    async function abrirDiario(page: Page): Promise<void> {
      await attachSession(page.context(), aluna)
      await page.goto('/journal')
      await expect(painel(page).getByTestId('week-totals')).toBeVisible()
    }

    test('mostra os numeros da API, troca de semana e leva a cada pendencia', async ({ page }) => {
      const semana = await lerSemana(api, 'current')
      expect(semana).toMatchObject({
        period: { start: '2025-02-10', end: '2025-02-14' },
        totals: TOTAIS_DA_SEMANA,
        comparison: TOTAIS_DA_PASSADA,
        attention: [
          { code: 'overdue_missions', count: 1 },
          { code: 'due_flashcards', count: 2 },
          {
            code: 'evaluation_needs_work',
            mission_id: missaoAvaliada,
            title: REVISTA,
            verdict: 'parcial',
          },
        ],
      })

      await abrirDiario(page)
      await expect(page.getByRole('button', { name: 'Esta semana' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await expect(painel(page)).toContainText(
        '10 a 14 de fevereiro, comparada com segunda a sexta da semana anterior',
      )
      expect(await numerosNaTela(page)).toEqual([
        ['Foco', '1 h 40 min', '+1 h'],
        ['Missões', '2', '+1'],
        ['Cartões', '1', '1 a menos'],
        ['Retenção', '100%', '+50 pontos'],
      ])
      const dias = painel(page).getByRole('list', { name: 'Foco por dia' })
      await expect(dias).toContainText('Segunda, 10 de fevereiro: 1 h 10 min')
      await expect(dias).toContainText('Quarta, 12 de fevereiro: 30 min')
      await expect(dias).toContainText('Sábado, 15 de fevereiro: ainda não chegou')
      const atencao = painel(page)
        .getByRole('list', { name: 'O que merece atenção' })
        .getByRole('listitem')
      await expect(atencao).toHaveCount(3)
      await expect(atencao.nth(0)).toContainText('1 missão atrasada')
      await expect(atencao.nth(1)).toContainText('2 cartões para revisar')
      await expect(atencao.nth(2)).toContainText(`“${REVISTA}” recebeu avaliação parcial`)
      await conferirTela(page)

      expect((await lerSemana(api, 'previous')).totals).toEqual(TOTAIS_DA_PASSADA)
      const passada = page.getByRole('button', { name: 'Semana passada' })
      await passada.click()
      await expect(passada).toHaveAttribute('aria-pressed', 'true')
      await expect(painel(page)).toContainText(
        '3 a 9 de fevereiro, comparada com segunda a domingo da semana anterior',
      )
      expect(await numerosNaTela(page)).toEqual([
        ['Foco', '40 min', '+40 min'],
        ['Missões', '1', '+1'],
        ['Cartões', '2', '+2'],
        ['Retenção', '50%', 'sem base para comparar'],
      ])
      await conferirTela(page)

      await atencao.getByRole('button', { name: 'Ver missões' }).click()
      await expect(page).toHaveURL(/\/headquarters$/)
      await expect(page.locator('#headquarters-title')).toBeFocused()

      await page.getByTestId('nav-journal').click()
      await atencao.getByRole('button', { name: 'Revisar' }).click()
      await expect(page).toHaveURL(/\/flashcards$/)
      await expect(page.locator('#flashcards-title')).toBeFocused()

      await page.getByTestId('nav-journal').click()
      await atencao.getByRole('button', { name: 'Abrir missão' }).click()
      await expect(page).toHaveURL(/\/headquarters$/)
      const instrucoes = page
        .locator(`[data-mission-id="${String(missaoAvaliada)}"]`)
        .getByTestId('mission-instructions')
      await expect(instrucoes).toHaveText(REVISTA)
      await expect(instrucoes).toBeFocused()
    })

    test('planejar com a Kairya oferece a frase, respeita o rascunho e leva a evolucao', async ({
      page,
    }) => {
      const envios = enviosDaConversa(page)
      const resposta = `Comece pelas derivadas (e2e ${EXECUCAO}).`
      await definirRoteiro({ blocks: [{ text: [resposta] }] })
      await abrirDiario(page)

      await planejar(page).click()
      const campo = page.getByTestId('tutor-input')
      await expect(campo).toHaveValue(FRASE)
      await expect(campo).toBeFocused()
      await conferirTela(page)
      expect(envios).toEqual([])
      expect(await requisicoes()).toEqual([])

      await page.getByTestId('tutor-send').click()
      await expect(page.getByTestId('tutor-message').filter({ hasText: resposta })).toBeVisible()
      expect(envios).toHaveLength(1)

      const recebidas = await requisicoes()
      expect(recebidas).toHaveLength(1)
      const { messages } = recebidas[0]!.body as PedidoAoFalso
      expect(messages[0]).toMatchObject({
        role: 'system',
        content: expect.stringContaining('Você é a Kairya, tutora de estudos do KairyaQuest.'),
      })
      expect(messages[0]!.content).not.toContain(REVISTA)
      // A chamada de `study_context` (messages[1]) e o resultado dela.
      expect(messages[2]).toMatchObject({
        role: 'tool',
        content: expect.stringMatching(/^## Contexto desta conversa\n/),
      })
      // O contexto e o cabecalho fixo, uma linha de JSON e o rodape fixo.
      const contexto = JSON.parse(messages[2]!.content.split('\n').at(-2)!) as {
        evolution: unknown
      }
      expect(contexto.evolution).toMatchObject({
        weeks: {
          current: CONTEXTO_DA_SEMANA,
          previous_same_span: CONTEXTO_DA_PASSADA,
          previous: CONTEXTO_DA_PASSADA,
        },
        flashcards: { due_now: 2 },
        feedback: [{ title: REVISTA, verdict: 'parcial', text: COMENTARIO }],
      })
      expect(messages.at(-1)).toMatchObject({
        role: 'user',
        content: expect.stringContaining(FRASE),
      })
      expect(JSON.stringify(recebidas)).not.toContain(EVIDENCIA)

      const rascunho = `Meu rascunho (e2e ${EXECUCAO})`
      await campo.fill(rascunho)
      if (folha) {
        await page.getByTestId('tutor-sheet-close').click()
        await expect(page.getByTestId('tutor-sheet')).toBeHidden()
      }
      await planejar(page).click()
      await expect(campo).toBeFocused()
      await expect(campo).toHaveValue(rascunho)
      expect(envios).toHaveLength(1)
    })

    test('aluno novo: um convite, sem quadro de zeros', async ({ page }) => {
      await attachSession(page.context(), await seedFreshAccount({ locale: 'pt-BR' }))
      await page.goto('/journal')
      await expect(
        painel(page).getByText(
          'Sua semana ainda está em branco. Planeje o primeiro passo com a Kairya.',
        ),
      ).toBeVisible()
      await expect(painel(page).getByTestId('week-totals')).toHaveCount(0)
      await expect(painel(page).getByTestId('week-bar')).toHaveCount(0)
      await expect(painel(page).getByText('O que merece atenção')).toHaveCount(0)
      await expect(planejar(page)).toBeEnabled()
      await conferirTela(page)
    })

    test('sem internet: a ultima copia, com aviso, e a conversa desativada', async ({
      page,
      context,
    }) => {
      // So o login de verdade grava no aparelho o que reabre a conta sem internet.
      await loginThroughUI(page, aluna)
      await page.goto('/journal')
      await expect(painel(page).getByTestId('week-totals')).toBeVisible()
      const numeros = await numerosNaTela(page)
      const aviso = painel(page).getByTestId('week-offline-badge')
      await expect(aviso).toHaveCount(0)
      await waitForServiceWorkerReady(page)

      await context.setOffline(true)
      // Sair e voltar monta o painel de novo: ele tenta a API e cai na copia.
      await page.getByTestId('nav-headquarters').click()
      await page.getByTestId('nav-journal').click()
      await expect(aviso).toHaveText('Modo offline · salvo às 14:00')
      expect(await numerosNaTela(page)).toEqual(numeros)
      await expect(planejar(page)).toHaveAttribute('aria-disabled', 'true')
      await expect(planejar(page)).toHaveAccessibleDescription(
        'A Kairya precisa de internet para planejar com você.',
      )
      await conferirTela(page)

      await planejar(page).focus()
      await page.keyboard.press('Enter')
      if (folha) {
        await expect(page.getByTestId('tutor-sheet')).toBeHidden()
      } else {
        await expect(page.getByTestId('tutor-input')).toHaveValue('')
      }

      // No dia seguinte, so a hora enganaria: o aviso diz tambem a data.
      await moverNavegador(page, SABADO)
      await page.reload()
      await expect(aviso).toHaveText('Modo offline · salvo em 14 de fevereiro, às 14:00')
      expect(await numerosNaTela(page)).toEqual(numeros)
      await conferirTela(page)
    })

    test('com a rota da semana em 500, a linha do tempo continua', async ({ page }) => {
      await page.route(
        (url) => url.pathname === '/api/progress/weekly',
        (rota) => rota.fulfill({ status: 500 }),
      )
      await attachSession(page.context(), aluna)
      await page.goto('/journal')
      const alerta = painel(page).getByRole('alert')
      await expect(alerta).toContainText('O servidor não conseguiu atender o pedido.')
      await expect(page.getByTestId('journal-timeline')).toContainText(REVISTA)
      await conferirTela(page)

      await page.unrouteAll()
      await alerta.getByRole('button', { name: 'Tentar de novo' }).click()
      await expect(painel(page).getByTestId('week-totals')).toBeVisible()
    })

    test('cota de uso esgotada: a conversa diz quando volta', async ({ page, playwright }) => {
      const conta = await seedFreshAccount({ locale: 'pt-BR' })
      const apiDaConta = await createApiWithClockContext(playwright, conta)
      try {
        // O consumo informado pelo falso conta nas cotas: quatro turnos de 100 mil
        // gastam os 400 mil por dia do aluno (`ia_e2e`, em `e2e_app.py`). Gastam
        // tambem o minuto de todos, e por isso o minuto muda a cada execucao:
        // repetir o arquivo sem recriar o banco nao encontra o minuto cheio.
        const minuto = String(Number.parseInt(EXECUCAO.slice(0, 2), 16) % 60).padStart(2, '0')
        const instante = `2025-02-14T${horaDoLimite}:${minuto}:00Z`
        await moverApi(apiDaConta, instante)
        await moverNavegador(page, instante)
        await definirRoteiro({
          blocks: [{ text: ['Anotado.'] }],
          usage: { prompt_tokens: 99_000, completion_tokens: 1_000 },
        })
        const turnos = [1, 2, 3, 4]
        for (const numero of turnos) {
          const turno = await apiDaConta.post('/api/tutoring/messages', {
            data: { client_message_id: randomUUID(), content: `Turno ${String(numero)}` },
          })
          expect(turno.status(), await turno.text()).toBe(200)
          expect(await turno.text()).toContain('event: done')
        }

        await attachSession(page.context(), conta)
        await page.goto('/journal')
        await planejar(page).click()
        await expect(page.getByTestId('tutor-input')).toHaveValue(FRASE)
        const [recusa] = await Promise.all([
          page.waitForResponse(
            (resposta) =>
              resposta.request().method() === 'POST' &&
              new URL(resposta.url()).pathname === '/api/tutoring/messages',
          ),
          page.getByTestId('tutor-send').click(),
        ])
        expect(recusa.status()).toBe(429)
        expect(await recusa.json()).toMatchObject({ code: 'ai_limit_exceeded' })

        const falha = page.getByTestId('tutor-failure')
        await expect(falha).toContainText('A Kairya atingiu o limite de uso por hoje.')
        await expect(falha).toContainText(
          'Tente de novo a partir da meia-noite, no horário de Brasília.',
        )
        // Repetir antes da meia-noite daria a mesma recusa; o texto fica guardado.
        await expect(page.getByTestId('tutor-input')).toHaveValue(FRASE)
        await expect(page.getByTestId('tutor-input')).toBeDisabled()
        await expect(page.getByTestId('tutor-send')).toBeDisabled()
        await expect(page.getByTestId('tutor-retry')).toHaveCount(0)
        await conferirTela(page)

        // Recusado antes de gravar e antes de chamar o modelo.
        expect(await requisicoes()).toHaveLength(turnos.length)
        const mensagens = (await (
          await apiDaConta.get('/api/tutoring/messages')
        ).json()) as MessageRead[]
        expect(mensagens.filter(({ content }) => content === FRASE)).toEqual([])

        // Passada a meia-noite de Sao Paulo, voltar para a aba libera o envio.
        await page.clock.setFixedTime(new Date('2025-02-15T03:01:00Z'))
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await expect(page.getByTestId('tutor-limit-renewed')).toContainText(
          'O limite de uso do dia foi renovado.',
        )
        await expect(falha).toHaveCount(0)
        await expect(page.getByTestId('tutor-input')).toHaveValue(FRASE)
        await expect(page.getByTestId('tutor-input')).toBeEnabled()
        await expect(page.getByTestId('tutor-send')).toBeEnabled()
        await expect(page.getByTestId('tutor-retry')).toHaveText('Enviar pergunta')
        // Dia novo: a Kairya sauda de novo quando o ciclo chega. Sem esperar por
        // ela, o axe mediria o balao no meio da animacao de entrada.
        await expect(page.getByTestId('kairya-announcement')).toContainText('Boa noite.')
        await conferirTela(page)
      } finally {
        await apiDaConta.dispose()
      }
    })
  })
}
