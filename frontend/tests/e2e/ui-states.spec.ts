import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Page, type Route } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locale } from '../../src/shared/i18n/locale'
import { test } from './saudacaoJaVista'
import {
  ENGLISH_CASE_IDS,
  GALLERY_CASE_IDS,
  type GalleryCaseId,
} from '../../src/test/gallery/caseIds'
import {
  AVALIACAO_FALHOU,
  AVALIADA,
  CONCLUSAO_COM_RECOMPENSA,
  EM_ANDAMENTO,
  PAGINA_CHEIA,
  PENDENTE,
} from './missoesGaleria'
import { REPO_ROOT } from './servers'

/**
 * axe sem violacoes e alvos de toque de 44px em cada estado dos componentes de
 * `shared/ui/`, montados um por pagina na galeria (`ui-gallery.html`). Roda no
 * projeto `ui-states`, com servidor proprio (ver `playwright.config.ts`).
 */

// Estados que so existem depois de uma interacao: o spec a faz e afirma o
// estado antes do axe (decisao N3: a API dos componentes nao ganha prop so
// para a galeria).
const SETUP: Partial<Record<GalleryCaseId, (page: Page, locale: Locale) => Promise<void>>> = {
  'confirm-dialog-confirming': async (page) => {
    // O onConfirm do caso nunca resolve.
    const confirm = page.getByRole('dialog').locator('[data-variant="danger-confirm"]')
    await confirm.click()
    await expect(confirm).toHaveAttribute('aria-busy', 'true')
  },
  'language-switcher-save-failed': async (page) => {
    // O setLocale do caso rejeita; a falha aparece na StatusLine danger e o
    // idioma anterior continua marcado.
    await page.getByRole('button', { name: 'EN, English' }).click()
    const status = page.getByRole('status')
    await expect(status).toHaveAttribute('data-tone', 'danger')
    // O nome do idioma na falha é o endônimo, com o `lang` do próprio idioma.
    await expect(status).toContainText('English')
    await expect(status.locator('[lang="en"]')).toHaveText('English')
    await expect(status).toBeVisible()
    await expect(page.getByRole('button', { name: 'PT, Português (Brasil)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  },
  'week-plan-form-error': async (page) => {
    // Envio com tudo em branco: nada sai, o resumo diz quantos faltam e o
    // primeiro campo ruim recebe o foco.
    await page.getByTestId('week-plan-submit').click()
    await expect(page.getByTestId('week-plan-status')).toHaveAttribute('data-tone', 'danger')
    await expect(page.getByTestId('week-plan-day-0-instructions')).toBeFocused()
    await expect(page.getByTestId('week-plan-day-0-instructions')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
  },
  'week-plan-form-sending': async (page) => {
    // O POST nunca responde: o botao fica ocupado.
    await page.route('**/api/plans', () => new Promise<void>(() => undefined))
    await preencherPlano(page)
    await page.getByTestId('week-plan-submit').click()
    await expect(page.getByTestId('week-plan-submit')).toHaveAttribute('aria-busy', 'true')
  },
  'week-plan-form-failure': async (page) => {
    // 503: o texto de falha aparece na StatusLine danger e o botao volta a servir.
    await page.route('**/api/plans', (route) => route.fulfill({ status: 503, body: '' }))
    await preencherPlano(page)
    await page.getByTestId('week-plan-submit').click()
    await expect(page.getByTestId('week-plan-status')).toHaveAttribute('data-tone', 'danger')
    await expect(page.getByTestId('week-plan-status')).toBeVisible()
    await expect(page.getByTestId('week-plan-submit')).not.toHaveAttribute('aria-busy', 'true')
  },
  'week-plan-copy-monday': async (page) => {
    // Copiar a segunda preenche os dias vazios e o aviso neutro confirma, no idioma da variante.
    await page.getByTestId('week-plan-day-0-instructions').fill('Resolver listas')
    await page.getByTestId('week-plan-copy-monday').click()
    await expect(page.getByTestId('week-plan-day-1-instructions')).toHaveValue('Resolver listas')
    const status = page.getByTestId('week-plan-status')
    await expect(status).toHaveAttribute('data-tone', 'neutral')
    const emIngles = new URL(page.url()).searchParams.get('lang') === 'en'
    await expect(status).toHaveText(
      emIngles ? 'Monday copied to the empty days.' : 'Segunda copiada para os dias vazios.',
    )
  },
  'reschedule-proposal-confirming': async (page) => {
    // O POST nunca responde: Confirmar e Recusar ficam travados no meio da decisao.
    // O fetch desiste sozinho no MUTATION_TIMEOUT_MS (20 s), bem depois do axe.
    await page.route('**/api/tutoring/actions/31/confirm', () => new Promise<void>(() => undefined))
    await page.getByTestId('proposal-confirm').click()
    await expect(page.getByTestId('proposal-confirm')).toBeDisabled()
    await expect(page.getByTestId('proposal-confirm')).toHaveAccessibleName(
      nomeNaProposta('Confirmando…'),
    )
    await expect(page.getByTestId('proposal-reject')).toBeDisabled()
    await expect(page.getByTestId('proposal-reject')).toHaveAccessibleName(
      nomeNaProposta('Recusar'),
    )
  },
  'reschedule-proposal-confirm-failed': async (page) => {
    // 503: o aviso de falha aparece, o Confirmar vira "Tentar de novo" e a
    // segunda tentativa reusa a mesma chave de operacao.
    const ids: string[] = []
    await page.route('**/api/tutoring/actions/31/confirm', (route) => {
      ids.push((route.request().postDataJSON() as { operation_id: string }).operation_id)
      return route.fulfill({ status: 503, body: '' })
    })
    await page.getByTestId('proposal-confirm').click()
    await expect(page.getByTestId('proposal-failure')).toBeVisible()
    await expect(page.getByTestId('proposal-confirm')).toHaveAccessibleName(
      nomeNaProposta('Tentar de novo'),
    )
    await page.getByTestId('proposal-confirm').click()
    await expect.poll(() => ids.length).toBe(2)
    expect(ids[1]).toBe(ids[0])
    await expect(page.getByTestId('proposal-failure')).toBeVisible()
    await expect(page.getByTestId('proposal-confirm')).toBeEnabled()
    await expect(page.getByTestId('proposal-reject')).toHaveAccessibleName(
      nomeNaProposta('Recusar'),
    )
  },
  'reschedule-proposal-rejecting': async (page) => {
    // O POST da recusa nunca responde: os dois botoes travam e o Recusar diz
    // "Recusando…". O fetch desiste no MUTATION_TIMEOUT_MS (20 s), depois do axe.
    await page.route('**/api/tutoring/actions/31/reject', () => new Promise<void>(() => undefined))
    await page.getByTestId('proposal-reject').click()
    await expect(page.getByTestId('proposal-reject')).toBeDisabled()
    await expect(page.getByTestId('proposal-reject')).toHaveAccessibleName(
      nomeNaProposta('Recusando…'),
    )
    await expect(page.getByTestId('proposal-confirm')).toBeDisabled()
    await expect(page.getByTestId('proposal-confirm')).toHaveAccessibleName(
      nomeNaProposta('Confirmar'),
    )
  },
  'reschedule-proposal-reject-failed': async (page) => {
    // 503 com corpo vazio e falha que se repete: o aviso aparece, o Recusar
    // vira "Tentar de novo" e o Confirmar volta ao normal.
    await page.route('**/api/tutoring/actions/31/reject', (route) =>
      route.fulfill({ status: 503, body: '' }),
    )
    await page.getByTestId('proposal-reject').click()
    await expect(page.getByTestId('proposal-failure')).toContainText(
      'Não foi possível recusar a proposta',
    )
    await expect(page.getByTestId('proposal-reject')).toHaveAccessibleName(
      nomeNaProposta('Tentar de novo'),
    )
    await expect(page.getByTestId('proposal-reject')).toBeEnabled()
    await expect(page.getByTestId('proposal-confirm')).toHaveAccessibleName(
      nomeNaProposta('Confirmar'),
    )
  },
  'mission-board': async (page, locale) => {
    const emIngles = locale === 'en'
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    // Um cartão por estado: pendente, em andamento, avaliada e avaliação que falhou.
    await expect(page.getByTestId('mission-item')).toHaveCount(QUADRO.length)
    const concluidas = QUADRO.filter((m) => m.state === 'concluida')
    await expect(page.getByTestId('evaluation-panel')).toHaveCount(concluidas.length)
    // A contagem sozinha passaria com a falha desenhada como aprovada.
    await expect(cartao(page, AVALIADA.instructions).getByTestId('evaluation-verdict')).toHaveText(
      emIngles ? 'Criterion met' : 'Critério atendido',
    )
    await expect(
      cartao(page, AVALIACAO_FALHOU.instructions).getByTestId('evaluation-error'),
    ).toContainText(
      emIngles
        ? "Kairya couldn't evaluate this right now."
        : 'A Kairya não conseguiu avaliar agora.',
    )
    // Iniciar só na pendente; Concluir em todas as que não estão concluídas.
    await expect(page.getByTestId('mission-start')).toHaveCount(
      QUADRO.filter((m) => m.state === 'pendente').length,
    )
    await expect(page.getByTestId('mission-complete')).toHaveCount(
      QUADRO.length - concluidas.length,
    )
    if (emIngles) {
      await expect(
        page.getByRole('heading', { name: 'Other missions — tasks with a deadline', exact: true }),
      ).toBeVisible()
      await expect(
        page.getByRole('button', {
          name: `Start (mission: ${PENDENTE.instructions})`,
          exact: true,
        }),
      ).toBeVisible()
      await expect(
        page.getByRole('button', {
          name: `Complete (mission: ${EM_ANDAMENTO.instructions})`,
          exact: true,
        }),
      ).toBeVisible()
    }
  },
  'mission-starting': async (page) => {
    // O POST nunca responde; o fetch desiste no MUTATION_TIMEOUT_MS (20 s), depois do axe.
    await page.route(
      `**/api/missions/${PENDENTE.id}/start`,
      () => new Promise<void>(() => undefined),
    )
    const iniciar = page.getByTestId('mission-start')
    await iniciar.click()
    await expect(iniciar).toBeDisabled()
    await expect(iniciar).toHaveAccessibleName(nomeNoCartao('Iniciando…', PENDENTE.instructions))
    await expect(
      cartao(page, PENDENTE.instructions).getByTestId('mission-start-status'),
    ).toHaveText('Iniciando a missão…')
  },
  'mission-start-failed': async (page) => {
    // 503 com corpo vazio: o aviso aparece e o Iniciar vira "Tentar de novo".
    await page.route(`**/api/missions/${PENDENTE.id}/start`, (route) =>
      route.fulfill({ status: 503, body: '' }),
    )
    const item = cartao(page, PENDENTE.instructions)
    await item.getByTestId('mission-start').click()
    await expect(item.getByTestId('mission-start-error')).toContainText(
      'Não foi possível confirmar o início.',
    )
    await expect(item.getByTestId('mission-start')).toHaveAccessibleName(
      nomeNoCartao('Tentar de novo', PENDENTE.instructions),
    )
    await expect(item.getByTestId('mission-start')).toBeEnabled()
  },
  'mission-completing': async (page) => {
    // O POST nunca responde; o fetch desiste no MUTATION_TIMEOUT_MS (20 s), depois do axe.
    await page.route(
      `**/api/missions/${EM_ANDAMENTO.id}/complete`,
      () => new Promise<void>(() => undefined),
    )
    const item = cartao(page, EM_ANDAMENTO.instructions)
    const concluir = item.getByTestId('mission-complete')
    await concluir.click()
    await expect(concluir).toBeDisabled()
    await expect(concluir).toHaveAccessibleName(
      nomeNoCartao('Concluindo…', EM_ANDAMENTO.instructions),
    )
    await expect(item.getByTestId('mission-completion-text')).toHaveText('Concluindo a missão…')
  },
  'mission-completion-failed': async (page) => {
    // 503 com corpo vazio: o aviso aparece e o Concluir vira "Tentar de novo".
    await page.route(`**/api/missions/${EM_ANDAMENTO.id}/complete`, (route) =>
      route.fulfill({ status: 503, body: '' }),
    )
    const item = cartao(page, EM_ANDAMENTO.instructions)
    await item.getByTestId('mission-complete').click()
    await expect(item.getByTestId('mission-completion-error')).toContainText(
      'Não foi possível confirmar a conclusão.',
    )
    await expect(item.getByTestId('mission-complete')).toHaveAccessibleName(
      nomeNoCartao('Tentar de novo', EM_ANDAMENTO.instructions),
    )
    await expect(item.getByTestId('mission-complete')).toBeEnabled()
  },
  'mission-completed-reward': async (page) => {
    // 200 com recompensa: o anúncio do XP aparece na região viva do cartão.
    await page.route(`**/api/missions/${EM_ANDAMENTO.id}/complete`, (route) =>
      route.fulfill({ json: CONCLUSAO_COM_RECOMPENSA }),
    )
    const item = cartao(page, EM_ANDAMENTO.instructions)
    await item.getByTestId('mission-complete').click()
    await expect(item.getByTestId('mission-completion-text')).toHaveText('Missão concluída.')
    await expect(item.getByTestId('reward-xp')).toHaveText('+80 XP')
    await expect(item.getByTestId('reward-level-up')).toHaveText('Subiu para o nível 2!')
    // A entrada anima a opacidade por 400 ms: no meio dela o axe lê o texto
    // misturado ao fundo. O contraste que importa é o do quadro final.
    await item
      .getByTestId('reward')
      .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  },
  'mission-load-more': async (page) => {
    await afirmarPrimeiraPagina(page)
    const botao = page.getByTestId('missions-load-more')
    await expect(botao).toBeVisible()
    await expect(botao).toBeEnabled()
    await expect(botao).not.toHaveAttribute('aria-busy', 'true')
    await expect(botao).toHaveAccessibleName('Carregar mais missões')
  },
  'mission-loading-more': async (page) => {
    await pedirProximaPagina(page)
    await afirmarCarregandoMais(page)
  },
  'mission-load-more-failed': async (page) => {
    await pedirProximaPagina(page)
    const erro = page.getByTestId('missions-load-more-error')
    await expect(erro).toBeVisible()
    await expect(erro).toHaveAttribute('role', 'alert')
    await expect(erro).toContainText(
      'Falha ao carregar mais missões. As que já estão no quadro continuam aqui.',
    )
    await expect(erro).toContainText('O servidor não conseguiu atender o pedido.')
    const tentar = erro.getByTestId('missions-load-more-retry')
    await expect(tentar).toHaveAccessibleName('Tentar novamente')
    await expect(tentar).toBeEnabled()
    await afirmarPrimeiraPagina(page)
  },
  'week-summary-loaded': async (page, locale) => {
    await expect(page.getByTestId('week-totals')).toBeVisible()
    await expect(page.getByTestId('week-bar')).toHaveCount(5)
    await expect(
      page.getByRole('button', { name: locale === 'en' ? 'This week' : 'Esta semana' }),
    ).toHaveAttribute('aria-pressed', 'true')
    // Quatro números em linha no desktop e 2x2 no celular, sem nada vazar.
    await expect.poll(() => linhasDosTotais(page)).toBe(1)
    const desktop = page.viewportSize()!
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => linhasDosTotais(page)).toBe(2)
    expect(
      await page
        .getByTestId('week-summary')
        .locator('*')
        .evaluateAll((elementos) =>
          elementos
            .filter((el) => !el.matches('.sr-only') && el.scrollWidth > el.clientWidth + 1)
            .filter((el) => getComputedStyle(el).display !== 'inline')
            .map((el) => el.outerHTML.slice(0, 120)),
        ),
    ).toEqual([])
    // Com um titulo longo ao lado, o botao fica inteiro e em uma linha so.
    const botoes = page.getByTestId('week-summary').getByRole('listitem').getByRole('button')
    await expect(botoes).toHaveCount(3)
    expect(
      await botoes.evaluateAll((elementos) =>
        elementos.map((el) => el.getBoundingClientRect().height),
      ),
    ).toEqual([44, 44, 44])
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    await expect(page.getByTestId('week-summary')).toContainText(
      locale === 'en' ? '1,200 cards to review' : '1.200 cartões para revisar',
    )
    await page.setViewportSize(desktop)
  },
  'week-summary-error': async (page) => {
    await expect(page.getByRole('alert')).toContainText(
      'O servidor não conseguiu atender o pedido.',
    )
  },
  'week-summary-blank': async (page) => {
    await expect(
      page.getByText('Sua semana ainda está em branco. Comece pelo que está aberto.'),
    ).toBeVisible()
    await expect(page.getByTestId('week-totals')).toHaveCount(0)
  },
  'week-summary-blank-new': async (page) => {
    await expect(
      page.getByText('Sua semana ainda está em branco. Planeje o primeiro passo com a Kairya.'),
    ).toBeVisible()
  },
  'week-summary-blank-previous': async (page) => {
    await page.getByRole('button', { name: 'Semana passada' }).click()
    await expect(
      page.getByText('Semana passada sem registros. Que tal um passo pequeno hoje?'),
    ).toBeVisible()
  },
  'week-summary-offline': async (page, locale) => {
    await expect(page.getByTestId('week-totals')).toBeVisible()
    await page.unroute(ehSemana)
    await page.route(ehSemana, (route) => route.abort())
    // A copia e gravada depois do desenho: volta-se para a aba ate ela existir.
    await expect(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(page.getByTestId('week-offline-badge')).toBeVisible({ timeout: 500 })
    }).toPass()
    await expect(
      page.getByRole('button', {
        name: locale === 'en' ? 'Plan with Kairya' : 'Planejar com a Kairya',
      }),
    ).toHaveAttribute('aria-disabled', 'true')
  },
  'evidence-form-link-error': async (page) => {
    // O erro do link so aparece depois que o campo perde o foco.
    await page.getByTestId('evidence-link').focus()
    await page.getByTestId('evidence-text').focus()
    await expect(page.getByTestId('evidence-link-error')).toBeVisible()
  },
  // Os casos de lembretes simulam o navegador e a API sozinhos. A seção abre em
  // "carregando", e o axe precisa esperar o estado final de cada um.
  'reminders-loading': async (page) => {
    await expect(page.getByTestId('reminders-loading')).toBeAttached()
  },
  'reminders-off': (page) => lembretesProntos(page, 'reminders-enable'),
  'reminders-active': (page) => lembretesProntos(page, 'reminders-active'),
  'reminders-paused': (page) => lembretesProntos(page, 'reminders-blocked', 'em pausa'),
  'reminders-quiet-hours': (page) =>
    lembretesProntos(page, 'reminders-blocked', 'janela silenciosa'),
  'reminders-ios-install': (page) => lembretesProntos(page, 'reminders-ios-steps'),
  'reminders-denied': (page) => lembretesProntos(page, 'reminders-denied'),
  'reminders-denied-ios': (page) => lembretesProntos(page, 'reminders-denied', 'Ajustes'),
  'reminders-unsupported': (page) => lembretesProntos(page, 'reminders-unsupported'),
  'reminders-load-failed': (page) =>
    lembretesProntos(page, 'reminders-load-error', 'Não foi possível carregar'),
  'reminders-offline': (page) => lembretesProntos(page, 'reminders-load-error', 'Sem conexão'),
  'reminders-enable-failed': async (page) => {
    // O servidor do caso recusa a ativação com 500: o aviso aparece e o botão volta a servir.
    await page.getByTestId('reminders-enable').click()
    const status = page.getByTestId('reminders-status')
    await expect(status).toHaveAttribute('data-tone', 'danger')
    await expect(status).toContainText('Não foi possível ativar agora.')
    await expect(page.getByTestId('reminders-enable')).toBeEnabled()
    await expect(page.getByTestId('reminders-enable')).not.toHaveAttribute('aria-busy', 'true')
  },
  // O aviso nasce invisível, e só o texto visível tem contraste a medir.
  'ai-queue-next': async (page) => {
    await expect(page.getByText('Você é o próximo.')).toBeVisible()
  },
  'ai-queue-ahead': async (page, locale) => {
    await expect(
      page.getByText(locale === 'en' ? '2 people ahead of you.' : '2 pessoas na sua frente.'),
    ).toBeVisible()
  },
  'error-boundary-render': async (page) => {
    await expect(page.getByRole('button', { name: 'Recarregar área' })).toBeVisible()
  },
  'error-boundary-load': async (page, locale) => {
    await expect(
      page.getByRole('button', { name: locale === 'en' ? 'Reload page' : 'Recarregar página' }),
    ).toBeVisible()
  },
  'quiz-loading': (page) => expect(simulado(page).getByRole('status').last()).toBeAttached(),
  'quiz-load-failed': (page) => expect(simulado(page).getByRole('alert')).toBeVisible(),
  'quiz-setup': (page) => expect(simulado(page).getByRole('radio')).toHaveCount(3),
  'quiz-setup-few-cards': (page) =>
    expect(simulado(page).getByRole('heading', { level: 3 })).toBeVisible(),
  'quiz-setup-no-deck': (page) =>
    expect(simulado(page).getByRole('heading', { level: 3 })).toBeVisible(),
  'quiz-setup-no-subject': (page) =>
    expect(simulado(page).getByRole('heading', { level: 3 })).toBeVisible(),
  'quiz-open': (page) => expect(acaoPrincipal(page)).toBeVisible(),
  'quiz-offline': async (page) => {
    await page.getByTestId('quiz-go-offline').click()
    await expect(acaoPrincipal(page)).toHaveAttribute('aria-disabled', 'true')
  },
  'quiz-answering': async (page) => {
    await abrirSimulado(page)
    await expect(page.getByRole('timer')).toBeVisible()
  },
  'quiz-answering-retrying': async (page) => {
    await abrirSimulado(page)
    await page.getByRole('textbox').fill('Junta as linhas que têm par')
    await acaoPrincipal(page).click()
    await expect(simulado(page).getByRole('status').filter({ hasText: /\S/ })).toBeVisible()
  },
  'quiz-time-up': async (page) => {
    await abrirSimulado(page)
    await expect(simulado(page).getByRole('group')).toHaveCount(5)
    await expect(simulado(page).getByRole('status').first()).toHaveText(/\S/)
  },
  'quiz-grading': abrirSimulado,
  'quiz-grading-missing': async (page) => {
    await abrirSimulado(page)
    await acaoPrincipal(page).click()
    await expect(simulado(page).getByRole('alert')).toBeVisible()
    await expect(simulado(page).getByRole('group').nth(2).getByRole('radio').first()).toBeFocused()
  },
  'quiz-grading-long-text': async (page) => {
    await abrirSimulado(page)
    await expect(simulado(page).locator('b')).toHaveCount(0)
    await page.setViewportSize({ width: 390, height: 844 })
    const sobra = () =>
      page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(await sobra()).toBeLessThanOrEqual(0)
  },
  'quiz-result': async (page) => {
    await abrirSimulado(page)
    await simulado(page).locator('[aria-expanded]').click()
    await expect(simulado(page).getByRole('listitem')).toHaveCount(8)
  },
  'quiz-result-requeued': async (page) => {
    await abrirSimulado(page)
    await acaoPrincipal(page).click()
    await expect(simulado(page).locator('p[tabindex="-1"]')).toBeFocused()
  },
  'quiz-result-device-failed': async (page, locale) => {
    await abrirSimulado(page)
    await acaoPrincipal(page).click()
    const alert = simulado(page).getByRole('alert')
    await expect(alert).toBeVisible()
    await expect(alert).toContainText(
      locale === 'en'
        ? "The cards are back in today's review, but this device couldn't update."
        : 'Os cartões já voltaram para hoje, mas este aparelho não conseguiu se atualizar.',
    )
    await expect(
      simulado(page).getByRole('button', {
        name: locale === 'en' ? 'Update this device' : 'Atualizar este aparelho',
      }),
    ).toBeVisible()
  },
  'quiz-result-expired': abrirSimulado,
}

const simulado = (page: Page) => page.getByTestId('quiz-panel')
const acaoPrincipal = (page: Page) => simulado(page).locator('[data-variant="primary"]')

/** "Continuar" abre o simulado do caso, e o título da etapa recebe o foco. */
async function abrirSimulado(page: Page): Promise<void> {
  await acaoPrincipal(page).click()
  await expect(simulado(page).locator('h2')).toBeFocused()
}

async function lembretesProntos(page: Page, testId: string, texto = ''): Promise<void> {
  const alvo = page.getByTestId(testId)
  await expect(alvo).toBeVisible()
  await expect(alvo).toContainText(texto)
  await expect(page.getByTestId('reminders-loading')).toHaveCount(0)
}

const QUADRO = [PENDENTE, EM_ANDAMENTO, AVALIADA, AVALIACAO_FALHOU]

/** O quadro busca as missoes na montagem: a rota precisa existir antes do goto. */
async function servirQuadro(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === '/api/missions',
    (route) => route.fulfill({ json: QUADRO }),
  )
}

async function servirPaginaCheia(page: Page, falharProxima = false): Promise<void> {
  await page.route(
    (url) => url.pathname === '/api/missions',
    (route) => {
      if (!new URL(route.request().url()).searchParams.has('after_id')) {
        return route.fulfill({ json: PAGINA_CHEIA })
      }
      if (falharProxima) {
        return route.fulfill({ status: 503, body: '' })
      }
      // A página seguinte fica em voo durante a auditoria. O GET tem 20 s de prazo.
      return new Promise<void>(() => undefined)
    },
  )
}

/** Em quantas linhas os quatro números da semana se arrumam. */
function linhasDosTotais(page: Page): Promise<number> {
  return page
    .getByTestId('week-totals')
    .locator('> div')
    .evaluateAll((totais) => new Set(totais.map((el) => el.getBoundingClientRect().top)).size)
}

const ehSemana = (url: URL) => url.pathname === '/api/progress/weekly'

// A mesma resposta que o servidor e a tela conferem nos testes de contrato.
const SEMANA = JSON.parse(
  readFileSync(join(REPO_ROOT, 'tests/fixtures/weekly_progress.json'), 'utf8'),
) as { daily_focus: { date: string }[]; attention: { code: string }[] }

// O pior caso da lista de atencao: milhar e titulo no limite de 80 caracteres.
const SEMANA_CHEIA = {
  ...SEMANA,
  attention: [
    { code: 'overdue_missions', count: 1200 },
    { code: 'due_flashcards', count: 1200 },
    {
      code: 'evaluation_needs_work',
      mission_id: 41,
      title: 'Revisar derivadas parciais '.repeat(3).slice(0, 80),
      verdict: 'parcial',
    },
  ],
}

const SEMANA_EM_BRANCO = {
  ...SEMANA,
  totals: {
    focus_minutes: 0,
    missions_completed: 0,
    flashcards_reviewed: 0,
    retention_percent: null,
    quizzes_completed: 0,
  },
  daily_focus: SEMANA.daily_focus.map(({ date }) => ({ date, focus_minutes: 0 })),
}

/** O painel busca a semana na montagem: a rota precisa existir antes do goto. */
function servirSemana(responder: (route: Route) => Promise<void>) {
  return async (page: Page) => {
    await page.route(ehSemana, responder)
  }
}

// Rotas que precisam estar de pe antes de a pagina abrir.
const ROTAS: Partial<Record<GalleryCaseId, (page: Page) => Promise<void>>> = {
  'mission-board': servirQuadro,
  'mission-starting': servirQuadro,
  'mission-start-failed': servirQuadro,
  'mission-completing': servirQuadro,
  'mission-completion-failed': servirQuadro,
  'mission-completed-reward': servirQuadro,
  'mission-load-more': servirPaginaCheia,
  'mission-loading-more': servirPaginaCheia,
  'mission-load-more-failed': (page) => servirPaginaCheia(page, true),
  'week-summary-loaded': servirSemana((route) => route.fulfill({ json: SEMANA_CHEIA })),
  'week-summary-loading': servirSemana(() => new Promise<void>(() => undefined)),
  'week-summary-error': servirSemana((route) => route.fulfill({ status: 503, body: '' })),
  'week-summary-blank': servirSemana((route) => route.fulfill({ json: SEMANA_EM_BRANCO })),
  'week-summary-blank-new': servirSemana((route) =>
    route.fulfill({ json: { ...SEMANA_EM_BRANCO, attention: [] } }),
  ),
  'week-summary-blank-previous': servirSemana((route) =>
    route.fulfill({
      json: new URL(route.request().url()).search.includes('previous')
        ? { ...SEMANA_EM_BRANCO, week: 'previous' }
        : SEMANA_EM_BRANCO,
    }),
  ),
  'week-summary-offline': servirSemana((route) => route.fulfill({ json: SEMANA })),
}

async function afirmarPrimeiraPagina(page: Page): Promise<void> {
  const cartoes = page.getByTestId('mission-item')
  await expect
    .poll(() =>
      cartoes.evaluateAll((itens) => itens.map((item) => item.getAttribute('data-mission-id'))),
    )
    .toEqual(PAGINA_CHEIA.map((missao) => String(missao.id)))
}

async function pedirProximaPagina(page: Page): Promise<void> {
  await afirmarPrimeiraPagina(page)
  const [pedido] = await Promise.all([
    page.waitForRequest((request) => {
      const url = new URL(request.url())
      return request.method() === 'GET' && url.pathname === '/api/missions' && url.search !== ''
    }),
    page.getByTestId('missions-load-more').click(),
  ])
  const ultima = PAGINA_CHEIA[PAGINA_CHEIA.length - 1]
  expect(Object.fromEntries(new URL(pedido.url()).searchParams)).toEqual({
    limit: String(PAGINA_CHEIA.length),
    after_deadline: ultima.deadline,
    after_id: String(ultima.id),
  })
}

async function afirmarCarregandoMais(page: Page): Promise<void> {
  const botao = page.getByTestId('missions-load-more')
  await expect(botao).toBeVisible()
  await expect(botao).toBeDisabled()
  await expect(botao).toHaveAttribute('aria-busy', 'true')
  await expect(botao).toHaveAccessibleName('Carregando mais missões…')
  await afirmarPrimeiraPagina(page)
}

/** O nome acessivel de Iniciar/Concluir num cartao do quadro. */
function nomeNoCartao(rotulo: string, instrucoes: string): string {
  return `${rotulo} a missão: ${instrucoes}`
}

/**
 * O nome acessivel de Confirmar/Recusar no cartao da galeria: o rotulo visivel
 * mais o alvo `sr-only`, separados pelo espaco que fica fora do `span`.
 */
function nomeNaProposta(rotulo: string): string {
  return `${rotulo} o reagendamento: Resumir o capítulo 3`
}

/** O cartao do quadro que traz estas instrucoes. */
function cartao(page: Page, instrucoes: string) {
  return page.getByTestId('mission-item').filter({ hasText: instrucoes })
}

/** Segunda e prova preenchidas, e a segunda copiada para o resto: o formulario fica valido. */
async function preencherPlano(page: Page): Promise<void> {
  await page.getByTestId('week-plan-day-0-instructions').fill('Resolver listas')
  await page.getByTestId('week-plan-day-0-criterion').fill('Cinco corrigidos')
  await page.getByTestId('week-plan-copy-monday').click()
  await page.getByTestId('week-plan-trial-instructions').fill('Prova simulada')
  await page.getByTestId('week-plan-trial-criterion').fill('Nota 7')
}

const ALVO_MINIMO_PX = 44

const VARIANTES = [
  ...GALLERY_CASE_IDS.map((id) => ({
    id,
    locale: 'pt-BR' as const,
    query: `case=${id}`,
    nome: id,
  })),
  ...ENGLISH_CASE_IDS.map((id) => ({
    id,
    locale: 'en' as const,
    query: `case=${id}&lang=en`,
    nome: `${id} (en)`,
  })),
]

for (const { id, locale, query, nome } of VARIANTES) {
  test(`axe sem violações e alvos de 44px: ${nome}`, async ({ page }) => {
    await ROTAS[id]?.(page)
    await page.goto(`/ui-gallery.html?${query}`)
    const root = page.locator(`[data-gallery-case="${id}"]`)
    // Nao deixa o axe rodar sobre uma pagina vazia. A guarda olha o conteudo, e
    // nao a secao: um <dialog> modal vai para a top layer e deixa a secao com
    // tamanho zero, que o Playwright considera oculta.
    await expect(root.locator('*').filter({ visible: true }).first()).toBeVisible()
    await SETUP[id]?.(page, locale)
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
    for (const b of await page.getByRole('button').all()) {
      const box = await b.boundingBox()
      expect(box !== null && box.width >= ALVO_MINIMO_PX && box.height >= ALVO_MINIMO_PX).toBe(true)
    }
    if (id === 'mission-loading-more') {
      await afirmarCarregandoMais(page)
    }
  })
}
