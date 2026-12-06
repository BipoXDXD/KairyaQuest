import { AxeBuilder } from '@axe-core/playwright'
import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { esperarAnimacoesFinitas } from './animacoes'
import { caixasSeSobrepoem } from './caixas'
import { diaCivil } from './datas'
import { definirRoteiro, reiniciar } from './falso'
import { createApiWithClockContext, seedLegacyAccount } from './auth'
import { CHAVE_DA_SAUDACAO, test } from './saudacaoJaVista'

/**
 * Integracao ponta a ponta entre Kairya, Campanhas e Quartel-General:
 * API real, PostgreSQL real, `ServidorGroqFalso` e `axe-core`.
 *
 * Cada cenario usa sua propria semana de 2025 (julho, agosto, setembro e
 * outubro — livres nos demais specs), fixando o relogio da API (`/_e2e/clock`)
 * e o do navegador antes de abrir a pagina.
 */
const EXECUCAO = randomUUID().slice(0, 8)

let api: APIRequestContext

function entradaDoPlano(semana: string, prefixo: string) {
  return {
    week_start: semana,
    days: Array.from({ length: 7 }, (_, i) => ({
      instructions: `${prefixo} dia ${String(i + 1)} (e2e ${EXECUCAO})`,
      completion_criterion: `Criterio ${String(i + 1)} (e2e ${EXECUCAO})`,
      difficulty: 2,
      estimated_minutes: 30,
    })),
    bonus: {
      instructions: `${prefixo} prova (e2e ${EXECUCAO})`,
      completion_criterion: `Criterio da prova (e2e ${EXECUCAO})`,
      estimated_minutes: 45,
    },
  }
}

async function fixarRelogio(page: Page, instante: string): Promise<void> {
  const resposta = await api.put('/_e2e/clock', { data: { now: instante } })
  expect(resposta.status(), await resposta.text()).toBe(200)
  await page.clock.setFixedTime(new Date(instante))
  await page.addInitScript(
    ({ chave, dia }) => {
      try {
        window.localStorage.setItem(chave, dia)
      } catch {
        // Sem localStorage nao ha o que gravar.
      }
    },
    { chave: CHAVE_DA_SAUDACAO, dia: diaCivil(new Date(instante)) },
  )
}

async function semViolacoes(page: Page): Promise<void> {
  await esperarAnimacoesFinitas(page)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

test.describe.configure({ mode: 'serial' })
test.use({ timezoneId: 'America/Sao_Paulo' })

test.beforeAll(async ({ playwright }) => {
  api = await createApiWithClockContext(playwright, await seedLegacyAccount())
})

test.beforeEach(async () => {
  await reiniciar()
})

test.afterAll(async () => {
  const relogio = await api.delete('/_e2e/clock')
  expect(relogio.status()).toBe(204)
  await api.dispose()
})

test('em Campanhas, atalhos rapidos, propose_plan com 7 details e confirmacao sincronizam trilha, QG e bolha', async ({
  page,
}) => {
  const semana = '2025-07-07'
  const plano = entradaDoPlano(semana, 'Campanha inicial')
  await fixarRelogio(page, '2025-07-09T15:00:00Z')
  await page.goto('/')
  await expect(page.getByTestId('cycle-no-plan')).toBeVisible()

  await page.getByTestId('nav-campaigns').click()
  await expect(page.getByTestId('campaigns')).toBeVisible()
  await expect(page.getByTestId('trail-no-plan')).toBeVisible()
  await expect(page.getByTestId('tutor-panel')).toBeVisible()

  const shortcuts = page.getByTestId('tutor-shortcuts')
  const campo = page.getByLabel('Sua mensagem para a Kairya')
  await shortcuts.getByRole('button', { name: 'Não entendi' }).click()
  await expect(campo).toHaveValue('Não entendi')
  await shortcuts.getByRole('button', { name: 'Replaneje minha semana' }).click()
  await expect(campo).toHaveValue('Replaneje minha semana')
  await campo.fill(`Quero foco em algoritmos (e2e ${EXECUCAO}).`)
  await shortcuts.getByRole('button', { name: 'Replaneje minha semana' }).click()
  await expect(campo).toHaveValue(
    `Quero foco em algoritmos (e2e ${EXECUCAO}).\nReplaneje minha semana`,
  )

  await definirRoteiro({
    blocks: [
      { text: ['Organizei sua semana de estudos.'] },
      { tool_name: 'propose_plan', tool_input: plano },
    ],
  })
  await page.getByRole('button', { name: 'Enviar', exact: true }).click()

  const card = page.getByTestId('tutor-plan-proposal').last()
  await expect(card).toBeVisible()
  await expect(card.getByTestId('plan-proposal-mode')).toHaveText('Novo plano')
  await expect(card.getByTestId('plan-proposal-special')).toContainText(plano.bonus.instructions)
  const dias = card.getByTestId('plan-proposal-day')
  await expect(dias).toHaveCount(7)
  for (let i = 0; i < 7; i += 1) {
    await expect(dias.nth(i)).not.toHaveAttribute('open', '')
  }

  await dias.nth(2).locator('summary').click()
  await expect(dias.nth(2)).toHaveAttribute('open', '')
  await expect(dias.nth(2)).toContainText(plano.days[2]!.completion_criterion)
  await semViolacoes(page)

  await card.getByTestId('proposal-confirm').click()
  await expect(card.getByTestId('proposal-plan-confirmed')).toHaveText('Plano criado')
  await expect(page.getByTestId('trail-day')).toHaveCount(7)
  const bolha = page.getByTestId('kairya-bubble-anchor').getByRole('figure')
  await expect(bolha).toContainText(
    /Plano feito\. Agora é um dia de cada vez\.|Semana montada\. Começa pelo treino de hoje\./,
  )
  const falaCriada = await bolha.textContent()

  await page.getByTestId('nav-headquarters').click()
  await expect(page.getByTestId('cycle').getByTestId('mission-instructions')).toHaveText(
    plano.days[2]!.instructions,
  )
  await expect(bolha).toHaveText(falaCriada!)
})

test('replanejamento parcial preserva dia concluido e XP e atualiza dias futuros', async ({
  page,
}) => {
  const semana = '2025-08-04'
  const inicial = entradaDoPlano(semana, 'Original')
  const replanejado = entradaDoPlano(semana, 'Ajustado')

  // Segunda-feira da semana: cria o plano e conclui a diaria do dia 0.
  let res = await api.put('/_e2e/clock', { data: { now: '2025-08-04T15:00:00Z' } })
  expect(res.status()).toBe(200)
  res = await api.post('/api/plans', { data: inicial })
  expect(res.status()).toBe(201)
  const cicloSeg = (await (await api.get('/api/cycle')).json()) as {
    mission: { id: number }
  }
  res = await api.post(`/api/missions/${String(cicloSeg.mission.id)}/start`, {
    data: { operation_id: randomUUID() },
  })
  expect(res.status()).toBe(200)
  res = await api.post(`/api/missions/${String(cicloSeg.mission.id)}/complete`, {
    data: { operation_id: randomUUID() },
  })
  expect(res.status()).toBe(200)
  const progressoAntes = (await (await api.get('/api/progress')).json()) as { xp_total: number }

  // Quarta-feira da mesma semana: dias 0..2 nao sao editaveis; dias 3..6 sao.
  await fixarRelogio(page, '2025-08-06T15:00:00Z')
  await page.goto('/')
  await page.getByTestId('nav-campaigns').click()
  await expect(page.getByTestId('trail-day').nth(0)).toHaveAttribute('data-state', 'lit')

  await definirRoteiro({
    blocks: [
      { text: ['Mantive o que já passou e ajustei o resto da semana.'] },
      { tool_name: 'propose_plan', tool_input: replanejado },
    ],
  })
  await page.getByLabel('Sua mensagem para a Kairya').fill(`Replanejar semana (e2e ${EXECUCAO})`)
  await page.getByRole('button', { name: 'Enviar', exact: true }).click()

  const card = page.getByTestId('tutor-plan-proposal').last()
  await expect(card).toBeVisible()
  await expect(card.getByTestId('plan-proposal-mode')).toHaveText('Replanejamento parcial')
  await expect(card.getByTestId('plan-proposal-day').nth(0)).toContainText('Preservado')

  await card.getByTestId('proposal-confirm').click()
  await expect(card.getByTestId('proposal-plan-confirmed')).toHaveText('Plano criado')

  await expect(page.getByTestId('trail-day').nth(0)).toHaveAttribute('data-state', 'lit')
  const planoDepois = (await (await api.get('/api/plans/current')).json()) as {
    plan: { days: { mission: { instructions: string; state: string } | null }[] }
  }
  expect(planoDepois.plan.days[0]?.mission?.state).toBe('concluida')
  expect(planoDepois.plan.days[0]?.mission?.instructions).toBe(inicial.days[0]?.instructions)
  // Dias futuros vem com `mission: null` em `/api/plans/current` enquanto bloqueados:
  // avanca o relogio para sexta (dia 4) e confirma via `/api/cycle` o novo treino.
  res = await api.put('/_e2e/clock', { data: { now: '2025-08-08T15:00:00Z' } })
  expect(res.status()).toBe(200)
  const cicloSex = (await (await api.get('/api/cycle')).json()) as {
    mission: { instructions: string } | null
  }
  expect(cicloSex.mission?.instructions).toBe(replanejado.days[4]?.instructions)
  const progressoDepois = (await (await api.get('/api/progress')).json()) as { xp_total: number }
  expect(progressoDepois.xp_total).toBe(progressoAntes.xp_total)
})

test('links cruzados: confirmar propose_plan no QG leva a Campanhas e create_mission em Campanhas leva ao QG', async ({
  page,
}) => {
  const semana = '2025-09-01'
  const plano = entradaDoPlano(semana, 'Cruzado')
  const missaoAvulsa = {
    instructions: `Avulsa em Campanhas (e2e ${EXECUCAO})`,
    completion_criterion: `Criterio avulsa (e2e ${EXECUCAO})`,
    difficulty: 1,
    estimated_minutes: 20,
    deadline: '2025-09-10T23:59:00-03:00',
  }
  await fixarRelogio(page, '2025-09-03T15:00:00Z')
  await page.goto('/')

  await definirRoteiro({
    blocks: [
      { text: ['Aqui está o plano da semana.'] },
      { tool_name: 'propose_plan', tool_input: plano },
    ],
  })
  await page.getByLabel('Sua mensagem para a Kairya').fill(`Plano novo (e2e ${EXECUCAO})`)
  await page.getByRole('button', { name: 'Enviar', exact: true }).click()

  const planCard = page.getByTestId('tutor-plan-proposal').last()
  await expect(planCard).toBeVisible()
  await planCard.getByTestId('proposal-confirm').click()
  await expect(planCard.getByTestId('proposal-campaigns-link')).toBeVisible()

  await planCard.getByTestId('proposal-campaigns-link').click()
  await expect(page.getByTestId('campaigns')).toBeVisible()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Campanhas — planos de estudo' }),
  ).toBeFocused()
  await expect(page.getByTestId('trail-day')).toHaveCount(7)

  await definirRoteiro({
    blocks: [{ text: ['Posso criar essa missão avulsa também.'] }, { tool_input: missaoAvulsa }],
  })
  await page.getByLabel('Sua mensagem para a Kairya').fill(`Missão extra (e2e ${EXECUCAO})`)
  await page.getByRole('button', { name: 'Enviar', exact: true }).click()

  const missionCard = page
    .getByTestId('tutor-proposal')
    .filter({ hasText: missaoAvulsa.instructions })
  await expect(missionCard).toBeVisible()
  await missionCard.getByTestId('proposal-confirm').click()
  await expect(missionCard.getByTestId('proposal-board-link')).toBeVisible()

  await missionCard.getByTestId('proposal-board-link').click()
  await expect(page.getByTestId('headquarters')).toBeVisible()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Quartel-General — seu painel de estudos' }),
  ).toBeFocused()
  await expect(
    page.getByTestId('missions-list').getByText(missaoAvulsa.instructions, { exact: true }),
  ).toBeVisible()
})

test.describe('celular 390x844 em Campanhas', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('folha da Kairya e 5 atalhos de >= 44px sem overflow horizontal e sem violacoes axe', async ({
    page,
  }) => {
    await fixarRelogio(page, '2025-10-08T15:00:00Z')
    await page.goto('/')
    await page.getByTestId('nav-campaigns').click()
    await expect(page.getByTestId('campaigns')).toBeVisible()
    await expect(page.getByTestId('tutor-sheet-open')).toBeVisible()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true)

    await page.getByTestId('tutor-sheet-open').click()
    const sheet = page.getByRole('dialog', { name: 'Kairya' })
    await expect(sheet).toBeVisible()

    const botoes = await sheet.getByTestId('tutor-shortcuts').getByRole('button').all()
    expect(botoes).toHaveLength(5)
    for (const botao of botoes) {
      const box = await botao.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.height).toBeGreaterThanOrEqual(44)
    }

    const caixaSheet = await sheet.boundingBox()
    const caixaCampo = await sheet.getByLabel('Sua mensagem para a Kairya').boundingBox()
    expect(caixasSeSobrepoem(caixaSheet, caixaCampo)).toBe(true)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true)
    await semViolacoes(page)
  })
})
