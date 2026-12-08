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
import { definirRoteiro, reiniciar, requisicoes } from './falso'

const EXECUCAO = randomUUID().slice(0, 8)

async function expectNoAxeViolations(page: Page): Promise<void> {
  await esperarAnimacoesFinitas(page)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

test.beforeEach(async () => {
  await reiniciar()
})

test('fluxo completo de flashcards: manual -> sugestão IA -> offline -> fechar/reabrir -> sync -> replay idempotente + XP/missões invariáveis + axe mobile', async ({
  browser,
  playwright,
}) => {
  const accountA = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Flashcards A ${EXECUCAO}`,
  })
  const apiA = await createWebRequestContext(playwright, accountA)

  // Baseline de progresso e missoes antes de usar flashcards (nao ganha XP nem altera missoes).
  const progressBefore = (await (await apiA.get('/api/progress')).json()) as {
    xp_total: number
    level: number
    achievements: unknown[]
  }
  const missionsBefore = (await (await apiA.get('/api/missions')).json()) as unknown[]

  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const page = await context.newPage()
    await loginThroughUI(page, accountA)

    await page.getByTestId('nav-flashcards').click()
    await expect(page.getByTestId('flashcards-deck-list')).toBeVisible()
    await expect(page.getByText('Nenhum baralho encontrado')).toBeVisible()

    // Criar baralho manualmente.
    const deckTitle = `Grafos E2E ${EXECUCAO}`
    await page.getByRole('button', { name: 'Criar primeiro baralho' }).click()
    const cardEditor = page.getByTestId('flashcards-card-editor')
    await expect(cardEditor).toBeVisible()
    await cardEditor.getByLabel('Título do baralho').fill(deckTitle)
    const createDeckResPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/flashcards/decks',
    )
    await cardEditor.getByRole('button', { name: 'Salvar baralho' }).click()
    const createDeckRes = await createDeckResPromise
    expect(createDeckRes.status()).toBe(201)
    const createdDeck = (await createDeckRes.json()) as { id: number }
    await expect(cardEditor).toContainText('Baralho criado.')

    // Criar cartao manual no baralho.
    await cardEditor.getByRole('button', { name: 'Criar cartão' }).click()
    await cardEditor.getByLabel('Baralho').selectOption(String(createdDeck.id))
    await cardEditor.getByLabel('Assunto').fill('BFS')
    await cardEditor.getByLabel('Pergunta').fill(`Manual Q1 ${EXECUCAO}`)
    await cardEditor.getByLabel('Resposta').fill(`Fila FIFO ${EXECUCAO}`)
    await cardEditor.getByRole('button', { name: 'Salvar cartão' }).click()
    await expect(cardEditor).toContainText('Cartão salvo no baralho.')

    // Gerar sugestoes com IA via falso Groq em loopback, editar, filtrar e salvar.
    await definirRoteiro({
      blocks: [
        {
          tool_name: 'suggest_flashcards',
          tool_input: {
            candidates: [
              {
                question: `IA Q1 original ${EXECUCAO}`,
                answer: `Pilha LIFO ${EXECUCAO}`,
                subject: 'Grafos',
              },
              {
                question: `IA Q2 ${EXECUCAO}`,
                answer: `O(V + E) ${EXECUCAO}`,
                subject: 'Grafos',
              },
              {
                question: `IA Q3 descartar ${EXECUCAO}`,
                answer: 'Nao deve ser salvo',
                subject: 'Grafos',
              },
            ],
          },
        },
      ],
    })

    await page
      .getByRole('navigation', { name: 'Seções de flashcards' })
      .getByRole('button', { name: 'Sugestões com IA' })
      .click()
    const suggestionEditor = page.getByTestId('flashcards-suggestion-editor')
    await expect(suggestionEditor).toBeVisible()
    await suggestionEditor.getByLabel('Assunto').fill('Grafos')
    await suggestionEditor
      .getByLabel('Texto-fonte para gerar cartões')
      .fill('BFS usa fila, DFS usa pilha e ambos percorrem o grafo em O(V + E).')
    await suggestionEditor.getByLabel('Quantidade de candidatos (1 a 10)').selectOption('3')
    await suggestionEditor.getByRole('button', { name: 'Gerar candidatos' }).click()
    await expect(
      suggestionEditor.getByRole('heading', { name: 'Candidatos para revisar' }),
    ).toBeVisible()

    const aiCalls = await requisicoes()
    expect(aiCalls).toHaveLength(1)
    expect(aiCalls[0]?.api_key).toBe('e2e-chave-ficticia')

    const candidate1 = suggestionEditor.getByRole('group', { name: 'Candidato 1' })
    await candidate1.getByLabel('Pergunta').fill(`IA Q1 editada ${EXECUCAO}`)
    await suggestionEditor.getByRole('button', { name: 'Excluir candidato 3' }).click()
    await expect(suggestionEditor.getByRole('group', { name: 'Candidato 3' })).toHaveCount(0)

    await suggestionEditor.getByLabel('Baralho de destino').selectOption(String(createdDeck.id))
    await suggestionEditor.getByRole('button', { name: 'Salvar selecionados no baralho' }).click()
    await expect(suggestionEditor).toContainText('2 cartão(ões) salvo(s) no baralho.')

    // Voltar a Baralhos e baixar para uso offline.
    await page
      .getByRole('navigation', { name: 'Seções de flashcards' })
      .getByRole('button', { name: 'Baralhos' })
      .click()
    const deckList = page.getByTestId('flashcards-deck-list')
    const deckItem = deckList.getByRole('listitem').filter({ hasText: deckTitle })
    await expect(deckItem).toContainText('3 cartão(ões) · 3 para revisar')
    await deckItem.getByRole('button', { name: 'Baixar offline' }).click()
    await expect(deckList).toContainText('Baralho salvo neste aparelho para estudo offline.')
    await expect(deckItem).toContainText('Disponível offline')

    // Auditar mobile 390x844 com 0 violacoes axe enquanto online.
    await page.setViewportSize({ width: 390, height: 844 })
    await expectNoAxeViolations(page)

    // Ficar offline -> fechar pagina -> reabrir /flashcards pelo Service Worker real.
    await context.setOffline(true)
    await page.close()

    const page2 = await context.newPage()
    await page2.setViewportSize({ width: 390, height: 844 })
    await page2.goto('/flashcards')
    const syncPanel = page2.getByTestId('flashcards-sync-status')
    await expect(syncPanel).toContainText('Offline')
    await expect(page2.getByTestId('flashcards-deck-list')).toContainText(deckTitle)

    await page2.getByRole('button', { name: `Estudar: ${deckTitle}` }).click()
    const reviewSession = page2.getByTestId('flashcards-review-session')
    await expect(reviewSession).toBeVisible()
    await expect(reviewSession).toContainText('3 restante(s) nesta sessão')
    await expectNoAxeViolations(page2)

    // Carta 1: revelar e responder Errei (step permanece 0, sai da fila imediata por +10 min).
    await reviewSession.getByRole('button', { name: 'Revelar resposta' }).click()
    await expectNoAxeViolations(page2)
    await reviewSession.getByRole('button', { name: 'Errei' }).click()
    await expect(reviewSession).toContainText('Revisão salva neste aparelho.')
    await expect(reviewSession).toContainText('2 restante(s) nesta sessão')

    // Carta 2: revelar e responder Lembrei (step avanca de 0 para 1).
    await reviewSession.getByRole('button', { name: 'Revelar resposta' }).click()
    await reviewSession.getByRole('button', { name: 'Lembrei' }).click()
    await expect(reviewSession).toContainText('1 restante(s) nesta sessão')
    await expect(syncPanel).toContainText('2 revisões pendentes')

    // Reconectar -> sincronizar -> verificar recibos -> reload -> replay sem novo avanco.
    await context.setOffline(false)
    await expect(syncPanel).toContainText('Online')

    let capturedSyncPayload: unknown = null
    const syncResPromise = page2.waitForResponse((res) => {
      if (
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/flashcards/reviews/sync'
      ) {
        capturedSyncPayload = res.request().postDataJSON()
        return true
      }
      return false
    })
    await syncPanel.getByRole('button', { name: 'Sincronizar revisões' }).click()
    const syncRes = await syncResPromise
    expect(syncRes.status()).toBe(200)
    await expect(syncPanel).toContainText('Nenhuma revisão pendente')
    await expect(syncPanel).toContainText('2 recibo(s) confirmado(s)')

    await page2.reload()
    await expect(page2.getByTestId('flashcards-deck-list')).toContainText(
      '3 cartão(ões) · 1 para revisar',
    )

    // Capturar snapshot apos primeiro sync e reproduzir replay exato sem novo avanco.
    const snapshotAfterFirstSync = (await (
      await apiA.get(`/api/flashcards/decks/${String(createdDeck.id)}`)
    ).json()) as {
      cards: Array<{ id: number; step: number; review_version: number; due_at: string }>
    }
    const replayRes = await apiA.post('/api/flashcards/reviews/sync', {
      data: capturedSyncPayload,
    })
    expect(replayRes.status()).toBe(200)
    const replayBody = (await replayRes.json()) as {
      results: Array<{ status: string }>
    }
    expect(replayBody.results.map((item) => item.status)).toEqual(['applied', 'applied'])

    const snapshotAfterReplay = (await (
      await apiA.get(`/api/flashcards/decks/${String(createdDeck.id)}`)
    ).json()) as {
      cards: Array<{ id: number; step: number; review_version: number; due_at: string }>
    }
    expect(snapshotAfterReplay.cards).toEqual(snapshotAfterFirstSync.cards)

    // XP e missoes permanecem rigorosamente invariaveis apos toda a atividade em flashcards.
    const progressAfter = (await (await apiA.get('/api/progress')).json()) as {
      xp_total: number
      level: number
      achievements: unknown[]
    }
    const missionsAfter = (await (await apiA.get('/api/missions')).json()) as unknown[]
    expect(progressAfter).toEqual(progressBefore)
    expect(missionsAfter).toEqual(missionsBefore)
  } finally {
    await context.close()
    await apiA.dispose()
  }
})

test('isolamento A/B, duas abas, atualização de download preservando fila pendente e conflito/recibo quando outro aparelho avança o servidor', async ({
  browser,
  playwright,
}) => {
  const accountA = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Conta A ${EXECUCAO}`,
  })
  const accountB = await seedFreshAccount({
    locale: 'pt-BR',
    display_name: `Conta B ${EXECUCAO}`,
  })
  const apiA = await createWebRequestContext(playwright, accountA)

  // Semear baralho A com 3 cartoes pelo outro aparelho (API autenticada de A).
  const deckTitleA = `Baralho A ${EXECUCAO}`
  const deckRes = await apiA.post('/api/flashcards/decks', {
    data: { operation_id: randomUUID(), title: deckTitleA, mission_id: null },
  })
  expect(deckRes.status()).toBe(201)
  const deckA = (await deckRes.json()) as { id: number }

  const cardsRes = await apiA.post(`/api/flashcards/decks/${String(deckA.id)}/cards`, {
    data: {
      operation_id: randomUUID(),
      cards: [
        { question: `A Card 1 ${EXECUCAO}`, answer: 'Ans 1', subject: 'Tema A' },
        { question: `A Card 2 ${EXECUCAO}`, answer: 'Ans 2', subject: 'Tema A' },
        { question: `A Card 3 ${EXECUCAO}`, answer: 'Ans 3', subject: 'Tema A' },
      ],
    },
  })
  expect(cardsRes.status()).toBe(201)
  const createdCards = (await cardsRes.json()) as { card_ids: number[] }
  const card2Id = createdCards.card_ids[1]!
  const card3Id = createdCards.card_ids[2]!

  const context = await browser.newContext()
  await dismissDailyChrome(context)

  try {
    const tab1 = await context.newPage()
    await loginThroughUI(tab1, accountA)
    await tab1.getByTestId('nav-flashcards').click()
    const deckItemTab1 = tab1
      .getByTestId('flashcards-deck-list')
      .getByRole('listitem')
      .filter({ hasText: deckTitleA })
    await deckItemTab1.getByRole('button', { name: 'Baixar offline' }).click()
    await expect(deckItemTab1).toContainText('Disponível offline')

    // Segunda aba na mesma conta A enxerga o mesmo baralho disponivel offline.
    const tab2 = await context.newPage()
    await tab2.goto('/flashcards')
    await expect(
      tab2
        .getByTestId('flashcards-deck-list')
        .getByRole('listitem')
        .filter({ hasText: deckTitleA }),
    ).toContainText('Disponível offline')
    await tab2.close()

    // Ficar offline e estudar os 3 cartoes na aba 1 -> 3 revisoes na fila local.
    await context.setOffline(true)
    await deckItemTab1.getByRole('button', { name: `Estudar: ${deckTitleA}` }).click()
    const study = tab1.getByTestId('flashcards-review-session')
    await study.getByRole('button', { name: 'Revelar resposta' }).click()
    await study.getByRole('button', { name: 'Lembrei' }).click()
    await study.getByRole('button', { name: 'Revelar resposta' }).click()
    await study.getByRole('button', { name: 'Lembrei' }).click()
    await study.getByRole('button', { name: 'Revelar resposta' }).click()
    await study.getByRole('button', { name: 'Lembrei' }).click()

    const syncPanel = tab1.getByTestId('flashcards-sync-status')
    await expect(syncPanel).toContainText('3 revisões pendentes')

    // Reconectar: atualizar download offline ANTES de avanco remoto preserva as 3 revisoes pendentes.
    await context.setOffline(false)
    await expect(syncPanel).toContainText('Online')
    await tab1
      .getByRole('navigation', { name: 'Seções de flashcards' })
      .getByRole('button', { name: 'Baralhos' })
      .click()
    await deckItemTab1.getByRole('button', { name: 'Atualizar cópia offline' }).click()
    await expect(tab1.getByTestId('flashcards-deck-list')).toContainText(
      'Baralho salvo neste aparelho para estudo offline.',
    )
    await expect(syncPanel).toContainText('3 revisões pendentes')

    // Outro aparelho avanca Card 3 -> nova atualizacao offline detecta conflito local preservando 2 pendentes.
    const advanceCard3 = await apiA.post('/api/flashcards/reviews/sync', {
      data: {
        events: [
          {
            operation_id: randomUUID(),
            card_id: card3Id,
            expected_content_version: 1,
            expected_review_version: 0,
            result: 'remembered',
            reviewed_at: new Date().toISOString(),
          },
        ],
      },
    })
    expect(advanceCard3.status()).toBe(200)

    await deckItemTab1.getByRole('button', { name: 'Atualizar cópia offline' }).click()
    await expect(syncPanel).toContainText('2 revisões pendentes')
    await expect(syncPanel).toContainText('1 conflito local')
    await expect(syncPanel).toContainText(
      `Cartão #${String(card3Id)} (revisão mais recente no servidor)`,
    )

    // Outro aparelho tambem avanca Card 2 antes do sync -> Card 1 aplica e Card 2 gera recibo de conflito no servidor.
    const otherDeviceSync = await apiA.post('/api/flashcards/reviews/sync', {
      data: {
        events: [
          {
            operation_id: randomUUID(),
            card_id: card2Id,
            expected_content_version: 1,
            expected_review_version: 0,
            result: 'remembered',
            reviewed_at: new Date().toISOString(),
          },
        ],
      },
    })
    expect(otherDeviceSync.status()).toBe(200)

    // Ao clicar sincronizar: Card 1 confirma e Card 2 recebe recibo de conflito; conflito local de Card 3 segue visivel.
    await syncPanel.getByRole('button', { name: 'Sincronizar revisões' }).click()
    await expect(syncPanel).toContainText('Nenhuma revisão pendente')
    await expect(syncPanel).toContainText('2 recibo(s) confirmado(s)')
    await expect(syncPanel).toContainText(
      'Sincronização concluída: 1 confirmada(s), 2 conflito(s), 0 pendente(s).',
    )
    await expect(syncPanel).toContainText('1 conflito local')
    await expect(syncPanel).toContainText(
      `Cartão #${String(card3Id)} (revisão mais recente no servidor)`,
    )

    // Descartar conflito local e verificar persistencia apos reload.
    await syncPanel.getByRole('button', { name: 'Descartar conflito local' }).click()
    await expect(syncPanel).toContainText('Nenhum conflito')
    await tab1.reload()
    await expect(
      tab1
        .getByTestId('flashcards-deck-list')
        .getByRole('listitem')
        .filter({ hasText: deckTitleA }),
    ).toContainText('3 cartão(ões) · 0 para revisar')

    // Sair da Conta A e entrar na Conta B no mesmo navegador: dados de A nao aparecem sob B.
    await tab1.getByTestId('nav-sessions').click()
    await tab1.getByTestId('account-tab-sessions').click()
    const sessionsPage = tab1.getByTestId('auth-session-list')
    await expect(sessionsPage).toBeVisible()
    await sessionsPage.getByRole('button', { name: 'Sair deste aparelho' }).click()
    const confirmLogout = tab1.getByRole('dialog').getByRole('button', { name: 'Confirmar saída' })
    const loginForm = tab1.getByTestId('auth-login-form')
    await expect(confirmLogout.or(loginForm)).toBeVisible()
    if (await confirmLogout.isVisible()) {
      await confirmLogout.click()
    }
    await expect(loginForm).toBeVisible()

    await loginThroughUI(tab1, accountB)
    await tab1.getByTestId('nav-flashcards').click()
    await expect(tab1.getByTestId('flashcards-deck-list')).toContainText(
      'Nenhum baralho encontrado',
    )
    await expect(tab1.getByTestId('flashcards-deck-list')).not.toContainText(deckTitleA)
    await expect(tab1.getByTestId('flashcards-sync-status')).toContainText(
      'Nenhuma revisão pendente',
    )
  } finally {
    await context.close()
    await apiA.dispose()
  }
})
