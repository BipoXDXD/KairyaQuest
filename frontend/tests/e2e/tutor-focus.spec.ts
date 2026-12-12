import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Locator, type Page } from '@playwright/test'
import { COTA_DA_KAIRYA } from './layoutData'
import { meReadFromSeed } from './auth'
import { test } from './saudacaoJaVista'
import { diaRelativo, instanteRelativo, isoUtc } from './datas'
import { esperarAnimacoesFinitas } from './animacoes'
import type { ActionRead, MessageRead } from '../../src/features/tutoring/types'

// Datas relativas a hoje (pendencia 207): o prazo da missao de fundo e o
// instante, ja passado, das mensagens do historico.
const PRAZO = isoUtc(instanteRelativo(83, 9))
const ONTEM = isoUtc(instanteRelativo(-1, 9))

// Cada requisição é local: nenhum POST destes cenários chega à API/banco.
async function fixtures(
  page: Page,
  available = true,
  history: unknown[] = [],
  locale: 'pt-BR' | 'en' = 'pt-BR',
) {
  const unexpected: string[] = []
  let savedLocale = locale
  const responses: Record<string, unknown> = {
    // O boot do idioma (`ServerLocaleSync`): o mesmo idioma da tela, sem escrita.
    '/api/me': meReadFromSeed({
      display_name: 'Aventureira',
      locale,
      account_id: '11111111-1111-4111-8111-111111111111',
      session_id: '22222222-2222-4222-8222-222222222222',
      email: 'legacy@e2e.local',
    }),
    '/api/missions': [
      {
        id: 901,
        instructions: 'Missão de fundo',
        completion_criterion: 'Resumo',
        difficulty: 1,
        estimated_minutes: 10,
        mission_type: 'avulsa',
        day: null,
        deadline: PRAZO,
        state: 'pendente',
        availability: 'disponivel',
        started_at: null,
        completed_at: null,
        xp: 10,
        actual_duration_minutes: null,
        verification: null,
        evidence: null,
        evaluation: null,
        reschedules: [],
      },
    ],
    '/api/tutoring/status': { available },
    '/api/ai/quota': COTA_DA_KAIRYA,
    '/api/tutoring/messages': history,
    '/api/plans/current': { plan: null, streak: 0, days_to_milestone: 7 },
    '/api/cycle': {
      today: diaRelativo(0),
      mission: null,
      streak: 0,
      days_to_milestone: 7,
      special: null,
      late_daily: null,
    },
    '/api/progress': {
      xp_total: 0,
      level: 1,
      level_floor_xp: 0,
      next_level_xp: 100,
      achievements: [],
    },
    '/api/progress/summary': {
      focus_seconds_7d: 0,
      focus_seconds_30d: 0,
      missions_completed_7d: 0,
      missions_completed_30d: 0,
      streak: 0,
      flashcards_due: 0,
      flashcards_reviewed_7d: 0,
      flashcards_retention_rate: null,
    },
    '/api/progress/analytics': {
      window_days: 30,
      timezone: 'America/Sao_Paulo',
      daily_activity: [],
      due_forecast_7d: [],
      deck_retention: [],
    },
    '/api/progress/cosmetics': {
      equipped_title_code: null,
      equipped_emblem_code: null,
      titles: [],
      emblems: [],
      updated_at: null,
    },
    '/api/tutoring/check-in': {
      status: 'clear',
      intensity: 'balanced',
      civil_date: diaRelativo(0),
      reason_codes: [],
      pending_daily: false,
      overdue_missions_count: 0,
      upcoming_missions_count: 0,
      due_flashcards_count: 0,
      next_mission_id: null,
      suggested_action: null,
    },
  }
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/auth/csrf') {
      await route.continue()
    } else if (request.method() === 'PATCH' && path === '/api/me') {
      const body = request.postDataJSON() as { locale: 'pt-BR' | 'en' }
      expect(body).toEqual({ locale: expect.stringMatching(/^(pt-BR|en)$/) })
      savedLocale = body.locale
      await route.fulfill({
        json: meReadFromSeed({
          display_name: 'Aventureira',
          locale: savedLocale,
          account_id: '11111111-1111-4111-8111-111111111111',
          session_id: '22222222-2222-4222-8222-222222222222',
          email: 'legacy@e2e.local',
        }),
      })
    } else if (request.method() === 'GET' && path === '/api/me') {
      await route.fulfill({
        json: meReadFromSeed({
          display_name: 'Aventureira',
          locale: savedLocale,
          account_id: '11111111-1111-4111-8111-111111111111',
          session_id: '22222222-2222-4222-8222-222222222222',
          email: 'legacy@e2e.local',
        }),
      })
    } else if (request.method() === 'GET' && path in responses) {
      await route.fulfill({ json: responses[path] })
    } else {
      unexpected.push(`${request.method()} ${path}`)
      await route.abort()
    }
  })
  return unexpected
}

async function insideSheet(page: Page) {
  await expect
    .poll(() =>
      page
        .getByRole('dialog', { name: 'Kairya' })
        .evaluate((node) => node.contains(document.activeElement)),
    )
    .toBe(true)
}

for (const available of [true, false]) {
  test(`resize da folha contém teclado com status ${available ? 'disponível' : 'indisponível'}`, async ({
    page,
  }) => {
    const unexpected = await fixtures(page, available)
    await page.setViewportSize({ width: 375, height: 844 })
    await page.goto('/')
    await page.getByTestId('tutor-sheet-open').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId(available ? 'tutor-greeting' : 'tutor-unavailable')).toBeVisible()
    await page.getByTestId('tutor-sheet-close').focus()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.getByTestId('tutor-panel-toggle')).toBeVisible()
    await expect(page.getByTestId(available ? 'tutor-input' : 'tutor-panel-toggle')).toBeFocused()
    await page.setViewportSize({ width: 375, height: 844 })
    await expect(page.getByRole('dialog', { name: 'Kairya' })).toBeVisible()
    await insideSheet(page)
    for (const key of ['Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab']) {
      await page.keyboard.press(key)
      await insideSheet(page)
    }
    // Mesmo foco programático no fundo é recusado pelo navegador.
    const backgroundFocused = await page.getByTestId('nav-campaigns').evaluate((node) => {
      let focused = false
      const onFocus = () => {
        focused = true
      }
      node.addEventListener('focus', onFocus)
      node.focus()
      node.removeEventListener('focus', onFocus)
      return focused
    })
    expect(backgroundFocused).toBe(false)
    await insideSheet(page)
    await expect(page.getByTestId('nav-headquarters')).toHaveAttribute('aria-current', 'page')
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('tutor-sheet-open')).toBeFocused()
    await page.getByTestId('nav-campaigns').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { level: 1, name: /Campanhas/ })).toBeFocused()
    expect(unexpected).toEqual([])
  })
}

test('resize fechado só transfere foco que pertencia à Kairya e respeita recolhimento', async ({
  page,
}) => {
  const unexpected = await fixtures(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('tutor-input')).toBeEnabled()
  await page.getByTestId('tutor-input').fill('Rascunho preservado')
  await page.setViewportSize({ width: 375, height: 844 })
  await expect(page.getByTestId('tutor-sheet-open')).toBeFocused()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByTestId('tutor-input')).toBeFocused()
  await expect(page.getByTestId('tutor-input')).toHaveValue('Rascunho preservado')
  await page.getByTestId('tutor-panel-toggle').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tutor-panel-toggle')).toHaveAttribute('aria-expanded', 'false')
  await page.setViewportSize({ width: 375, height: 844 })
  await expect(page.getByTestId('tutor-sheet-open')).toBeFocused()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByTestId('tutor-panel-toggle')).toBeFocused()
  await expect(page.getByTestId('tutor-panel-toggle')).toHaveAttribute('aria-expanded', 'false')
  await page.getByTestId('nav-campaigns').focus()
  await page.setViewportSize({ width: 375, height: 844 })
  await expect(page.getByTestId('nav-campaigns')).toBeFocused()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByTestId('nav-campaigns')).toBeFocused()
  expect(unexpected).toEqual([])
})

for (const origin of ['natural', 'BODY controlado'] as const) {
  test(`Escape após retry fecha a folha e devolve foco (${origin})`, async ({ page }) => {
    const history: MessageRead[] = []
    const unexpected = await fixtures(page, true, history)
    const posts: { client_message_id: string; content: string }[] = []
    const contentTypes: (string | undefined)[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let retried!: () => void
    const retryStarted = new Promise<void>((resolve) => {
      retried = resolve
    })
    let returned!: () => void
    const retryReturned = new Promise<void>((resolve) => {
      returned = resolve
    })
    await page.route('**/api/tutoring/messages', async (route) => {
      const request = route.request()
      if (request.method() !== 'POST') {
        await route.fallback()
        return
      }
      const body = request.postDataJSON() as (typeof posts)[number]
      posts.push(body)
      contentTypes.push(request.headers()['content-type'])
      const user: MessageRead = {
        id: 9401,
        role: 'user',
        content: body.content,
        status: 'completa',
        client_message_id: body.client_message_id,
        reply_to_id: null,
        error_code: null,
        fallback_model: null,
        created_at: ONTEM,
        actions: [],
      }
      const retry = posts.length > 1
      if (retry) {
        retried()
        await held
      }
      const reply: MessageRead = {
        ...user,
        id: retry ? 9403 : 9402,
        role: 'tutor',
        content: retry ? 'Resposta local após retry' : 'Parcial local',
        status: retry ? 'completa' : 'falhou',
        client_message_id: null,
        reply_to_id: user.id,
        error_code: retry ? null : 'provedor_indisponivel',
      }
      history.splice(0, history.length, user, reply)
      await route.fulfill({
        contentType: 'text/event-stream',
        body:
          `event: user_message\ndata: ${JSON.stringify(user)}\n\n` +
          (retry
            ? `event: done\ndata: ${JSON.stringify(reply)}\n\n`
            : 'event: delta\ndata: {"text":"Parcial local"}\n\n' +
              'event: error\ndata: {"code":"provedor_indisponivel"}\n\n'),
      })
      if (retry) returned()
    })
    try {
      await openLocalPanel(page, 'mobile', 'pt-BR')
      await page.getByTestId('tutor-input').fill('Pergunta local para tentar de novo')
      await page.getByTestId('tutor-send').click()
      await expect(page.getByTestId('tutor-retry')).toBeVisible()
      await page.getByTestId('tutor-retry').click()
      await retryStarted
      await expect(page.getByTestId('tutor-retry')).toHaveCount(0)
      const naturalTarget = await page.evaluate(() => document.activeElement?.tagName ?? 'null')
      test.info().annotations.push({ type: 'retry-focus-origin', description: naturalTarget })
      if (origin === 'BODY controlado') {
        // Regressão determinística separada do blur natural do botão removido.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await expect(page.locator('body')).toBeFocused()
      }

      await page.keyboard.press('Escape')

      await expect(page.getByRole('dialog', { name: 'Kairya' })).toHaveCount(0)
      await expect(page.getByTestId('tutor-sheet-open')).toBeFocused()
      await page.getByTestId('nav-campaigns').focus()
      await expect(page.getByTestId('nav-campaigns')).toBeFocused()
    } finally {
      release()
    }
    await retryReturned
    await expect(page.getByTestId('tutor-live')).toHaveText('Kairya terminou de responder.')
    await expect(page.getByTestId('nav-campaigns')).toBeFocused()
    expect(posts).toEqual([
      {
        client_message_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        content: 'Pergunta local para tentar de novo',
      },
      posts[0],
    ])
    expect(contentTypes).toEqual(['application/json', 'application/json'])
    expect(unexpected).toEqual([])
  })
}

test('Escape respeita a camada nativa antes de fechar a folha', async ({ page }) => {
  const unexpected = await fixtures(page)
  await openLocalPanel(page, 'mobile', 'pt-BR')
  await page.getByTestId('tutor-input').focus()
  await page.evaluate(() => {
    // Prova da fronteira nativa; não adiciona um fluxo de confirmação ao produto.
    const modal = document.createElement('dialog')
    modal.dataset.testid = 'native-modal-probe'
    modal.setAttribute('aria-label', 'Camada nativa de prova')
    const button = document.createElement('button')
    button.textContent = 'Controle da camada nativa'
    modal.append(button)
    modal.addEventListener('close', () => modal.remove(), { once: true })
    document.body.append(modal)
    modal.showModal()
  })
  try {
    await expect(page.getByRole('dialog', { name: 'Camada nativa de prova' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Controle da camada nativa' })).toBeFocused()

    await page.keyboard.press('Escape')

    await expect(page.getByTestId('native-modal-probe')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: 'Kairya' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Kairya' })).toHaveCount(0)
    await expect(page.getByTestId('tutor-sheet-open')).toBeFocused()
    expect(unexpected).toEqual([])
  } finally {
    await page.evaluate(() => {
      document.querySelector<HTMLDialogElement>('[data-testid="native-modal-probe"]')?.close()
      document.querySelector('[data-testid="native-modal-probe"]')?.remove()
    })
  }
})

// Regressões de navegador com POST/GET locais: os quatro fluxos reais de
// persistência continuam em tutoring.spec.ts (a/b) e tracking.spec.ts (3/4).
type Decision = 'confirm' | 'reject'
type LocalAction = Extract<ActionRead, { kind: 'create_mission' | 'reschedule_mission' }>
type Layout = 'desktop' | 'mobile'
type FocusWindow = Window &
  typeof globalThis & {
    proposalFocusEvents: { testId: string | null; text: string }[]
    proposalStatusChanges: Record<string, string[]>
  }

function localAction(kind: LocalAction['kind'], id = 9201): LocalAction {
  const common = { id, state: 'proposta' as const, mission_id: null, error_code: null }
  const instructions = `Compromisso local ${String(id)}`
  return kind === 'create_mission'
    ? {
        ...common,
        kind,
        payload: {
          instructions,
          completion_criterion: 'Resumo conferido',
          difficulty: 1,
          estimated_minutes: 10,
          deadline: PRAZO,
        },
      }
    : {
        ...common,
        kind,
        payload: {
          mission_id: 901,
          instructions,
          previous_deadline: PRAZO,
          new_deadline: isoUtc(instanteRelativo(84, 9)),
          reason: 'falta_de_tempo',
        },
      }
}

function localHistory(actions: LocalAction[]): MessageRead[] {
  return [
    {
      id: 9300,
      role: 'tutor',
      content: 'Propostas locais para decidir',
      status: 'completa',
      client_message_id: null,
      reply_to_id: 9299,
      error_code: null,
      fallback_model: null,
      created_at: ONTEM,
      actions,
    },
  ]
}

function localCard(page: Page, action: ActionRead): Locator {
  return page.locator(`[data-action-id="${String(action.id)}"]`)
}

function outcomeFor(action: LocalAction, decision: Decision, locale: 'pt-BR' | 'en') {
  if (decision === 'reject') {
    return {
      testId: 'proposal-rejected',
      text: locale === 'pt-BR' ? 'Proposta recusada' : 'Proposal declined',
    }
  }
  return action.kind === 'create_mission'
    ? {
        testId: 'proposal-created',
        text: locale === 'pt-BR' ? 'Missão criada' : 'Mission created',
      }
    : {
        testId: 'proposal-rescheduled',
        text: locale === 'pt-BR' ? 'Prazo reagendado' : 'Deadline rescheduled',
      }
}

async function watchOutcomeFocus(page: Page) {
  await page.addInitScript(() => {
    const host = window as FocusWindow
    host.proposalFocusEvents = []
    host.proposalStatusChanges = {}
    document.addEventListener('focusin', (event) => {
      const target = event.target
      if (
        target instanceof HTMLElement &&
        target.matches(
          '[data-testid="proposal-created"], [data-testid="proposal-rescheduled"], [data-testid="proposal-rejected"]',
        )
      ) {
        host.proposalFocusEvents.push({
          testId: target.getAttribute('data-testid'),
          text: target.textContent?.trim() ?? '',
        })
      }
    })
  })
}

async function watchStatus(card: Locator, action: ActionRead) {
  const status = card.getByRole('status')
  await expect(status).toHaveCount(1)
  await expect(status).toBeEmpty()
  await status.evaluate((node, id) => {
    const changes: string[] = []
    ;(window as FocusWindow).proposalStatusChanges[id] = changes
    new MutationObserver(() => {
      const text = node.textContent?.trim() ?? ''
      if (text !== '') changes.push(text)
    }).observe(node, { childList: true, characterData: true, subtree: true })
  }, String(action.id))
}

async function openLocalPanel(page: Page, layout: Layout, locale: 'pt-BR' | 'en') {
  await page.setViewportSize(
    layout === 'desktop' ? { width: 1440, height: 900 } : { width: 375, height: 844 },
  )
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('lang', locale)
  if (layout === 'mobile') {
    await page.getByTestId('tutor-sheet-open').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Kairya' })).toBeVisible()
  }
  await expect(page.getByTestId('tutor-input')).toBeEnabled()
  await expect(page.getByTestId('missions-list').getByTestId('mission-item')).toHaveCount(1)
}

async function holdDecision(page: Page, action: LocalAction, decision: Decision) {
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let captured!: () => void
  const started = new Promise<void>((resolve) => {
    captured = resolve
  })
  const requests: {
    method: string
    path: string
    contentType: string | undefined
    body: unknown
  }[] = []
  const path = `/api/tutoring/actions/${String(action.id)}/${decision}`
  const updated: ActionRead = {
    ...action,
    state: decision === 'confirm' ? 'executada' : 'recusada',
    mission_id: decision === 'confirm' ? 901 : null,
  }
  await page.route(`**${path}`, async (route) => {
    const request = route.request()
    requests.push({
      method: request.method(),
      path: new URL(request.url()).pathname,
      contentType: request.headers()['content-type'],
      body: request.postDataJSON(),
    })
    captured()
    await held
    await route.fulfill({
      json:
        decision === 'confirm'
          ? { action: updated, mission: { id: 901, instructions: action.payload.instructions } }
          : { action: updated },
    })
  })
  return {
    started,
    release,
    assertRequest() {
      expect(requests).toEqual([
        {
          method: 'POST',
          path,
          contentType: 'application/json',
          body:
            decision === 'confirm'
              ? { operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/) }
              : {},
        },
      ])
    },
  }
}

async function beginLocalDecision(page: Page, action: ActionRead, decision: Decision) {
  const card = localCard(page, action)
  await card.getByTestId(`proposal-${decision}`).focus()
  await page.keyboard.press('Enter')
  await expect(card.getByTestId('proposal-confirm')).toBeDisabled()
  await expect(card.getByTestId('proposal-reject')).toBeDisabled()
}

async function noOutcomeFocus(page: Page) {
  expect(await page.evaluate(() => (window as FocusWindow).proposalFocusEvents)).toEqual([])
}

async function localAxe(page: Page) {
  await esperarAnimacoesFinitas(page)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

for (const kind of ['create_mission', 'reschedule_mission'] as const) {
  for (const decision of ['confirm', 'reject'] as const) {
    for (const locale of ['pt-BR', 'en'] as const) {
      for (const layout of ['desktop', 'mobile'] as const) {
        test(`desfecho local ${kind}/${decision} por teclado em ${layout}/${locale}`, async ({
          page,
        }) => {
          const action = localAction(kind)
          const unexpected = await fixtures(page, true, localHistory([action]), locale)
          await watchOutcomeFocus(page)
          const response = await holdDecision(page, action, decision)
          await openLocalPanel(page, layout, locale)
          const card = localCard(page, action)
          const outcome = outcomeFor(action, decision, locale)
          try {
            await beginLocalDecision(page, action, decision)
            await response.started
          } finally {
            response.release()
          }
          const result = card.getByTestId(outcome.testId)
          await expect(result).toHaveText(outcome.text)
          await expect(result).toBeFocused()
          await expect(result).toBeInViewport()
          await expect(result).toHaveAccessibleDescription(action.payload.instructions)
          await expect(result).not.toHaveAttribute('role', 'status')
          await expect(result).not.toHaveAttribute('aria-live', /.+/)
          await expect(card.getByRole('status')).toHaveCount(1)
          await expect(card.getByRole('status')).toBeEmpty()
          await expect(page.getByTestId('tutor-live')).toBeEmpty()
          expect(await page.evaluate(() => (window as FocusWindow).proposalFocusEvents)).toEqual([
            { testId: outcome.testId, text: outcome.text },
          ])
          if (layout === 'mobile') await insideSheet(page)
          await page.keyboard.press('Tab')
          await expect(
            decision === 'confirm'
              ? page.getByTestId('proposal-board-link')
              : page.getByTestId('tutor-shortcuts').getByRole('button').first(),
          ).toBeFocused()
          await page.keyboard.press('Shift+Tab')
          if (layout === 'mobile') {
            await insideSheet(page)
            await page.getByTestId('tutor-sheet-close').focus()
            await page.keyboard.press('Shift+Tab')
            await expect(page.getByTestId('tutor-input')).toBeFocused()
            await page.keyboard.press('Tab')
            await expect(page.getByTestId('tutor-sheet-close')).toBeFocused()
          }
          await localAxe(page)
          if (layout === 'mobile') {
            await page.keyboard.press('Escape')
            await expect(page.getByTestId('tutor-sheet-open')).toBeFocused()
            await page.keyboard.press('Enter')
            await expect(page.getByTestId('tutor-input')).toBeFocused()
            await expect(result).not.toBeFocused()
            await expect(card.getByRole('status')).toBeEmpty()
          }
          response.assertRequest()
          expect(unexpected).toEqual([])
        })

        test(`foco movido durante ${kind}/${decision} preserva rascunho em ${layout}/${locale}`, async ({
          page,
        }) => {
          const action = localAction(kind)
          const neighbor = localAction(kind, 9202)
          const unexpected = await fixtures(page, true, localHistory([action, neighbor]), locale)
          await watchOutcomeFocus(page)
          const response = await holdDecision(page, action, decision)
          await openLocalPanel(page, layout, locale)
          const card = localCard(page, action)
          const other = localCard(page, neighbor)
          await watchStatus(card, action)
          await watchStatus(other, neighbor)
          const input = page.getByTestId('tutor-input')
          try {
            await beginLocalDecision(page, action, decision)
            await response.started
            await input.focus()
            await page.keyboard.type('Rascunho preservado')
            await expect(input).toHaveValue('Rascunho preservado')
          } finally {
            response.release()
          }
          const outcome = outcomeFor(action, decision, locale)
          const result = card.getByTestId(outcome.testId)
          const announcement = `${outcome.text}: ${action.payload.instructions}`
          await expect(result).toHaveText(outcome.text)
          await expect(input).toBeFocused()
          await expect(input).toHaveValue('Rascunho preservado')
          await expect(result).not.toBeFocused()
          await expect(card.getByRole('status')).toHaveText(announcement)
          await expect(other.getByRole('status')).toBeEmpty()
          await expect(other).toHaveAttribute('data-state', 'proposta')
          await expect(page.getByTestId('tutor-live')).toBeEmpty()
          if (layout === 'mobile') {
            await insideSheet(page)
            await expect(
              page
                .getByRole('dialog', { name: 'Kairya' })
                .locator(`[data-action-id="${String(action.id)}"]`)
                .getByRole('status'),
            ).toHaveText(announcement)
          }
          // Editar o rascunho provoca novo render, sem republicar o desfecho.
          await page.keyboard.type(' e reeditado')
          await expect(input).toHaveValue('Rascunho preservado e reeditado')
          if (layout === 'desktop') {
            const nextLocale = locale === 'pt-BR' ? 'en' : 'pt-BR'
            await page
              .getByRole('button', {
                name: nextLocale === 'en' ? 'EN, English' : 'PT, Português (Brasil)',
              })
              .click()
            await expect(page.locator('html')).toHaveAttribute('lang', nextLocale)
            await expect(result).toHaveText(outcomeFor(action, decision, nextLocale).text)
            await expect(card.getByRole('status')).toHaveText(announcement)
            await expect(result).not.toBeFocused()
          }
          expect(await page.evaluate(() => (window as FocusWindow).proposalStatusChanges)).toEqual({
            [String(action.id)]: [announcement],
            [String(neighbor.id)]: [],
          })
          await noOutcomeFocus(page)
          if (layout === 'mobile') {
            await page.keyboard.press('Escape')
            await expect(page.getByTestId('tutor-sheet-open')).toBeFocused()
            await page.keyboard.press('Enter')
            await expect(input).toBeFocused()
            await expect(input).toHaveValue('Rascunho preservado e reeditado')
            await expect(card.getByRole('status')).toBeEmpty()
            await expect(result).not.toBeFocused()
            await noOutcomeFocus(page)
          }
          response.assertRequest()
          expect(unexpected).toEqual([])
        })
      }

      test(`histórico ${kind}/${decision} não produz foco nem anúncio em ${locale}`, async ({
        page,
      }) => {
        const initial = localAction(kind)
        const action: ActionRead = {
          ...initial,
          state: decision === 'confirm' ? 'executada' : 'recusada',
          mission_id: decision === 'confirm' ? 901 : null,
        }
        const unexpected = await fixtures(page, true, localHistory([action]), locale)
        await watchOutcomeFocus(page)
        await openLocalPanel(page, 'desktop', locale)
        const card = localCard(page, action)
        const result = card.getByTestId(outcomeFor(action, decision, locale).testId)
        await expect(result).toHaveText(outcomeFor(action, decision, locale).text)
        await expect(result).not.toBeFocused()
        await expect(card.getByRole('status')).toBeEmpty()
        await page.getByTestId('tutor-input').focus()
        const nextLocale = locale === 'pt-BR' ? 'en' : 'pt-BR'
        await page
          .getByRole('button', {
            name: nextLocale === 'en' ? 'EN, English' : 'PT, Português (Brasil)',
          })
          .click()
        await expect(result).toHaveText(outcomeFor(action, decision, nextLocale).text)
        await expect(result).not.toBeFocused()
        await expect(card.getByRole('status')).toBeEmpty()
        await noOutcomeFocus(page)
        // GET e remontagem: nenhuma tentativa local é criada por ler o histórico.
        await page.reload()
        await expect(page.getByTestId('tutor-input')).toBeEnabled()
        await expect(result).toHaveText(outcomeFor(action, decision, nextLocale).text)
        await expect(result).not.toBeFocused()
        await expect(card.getByRole('status')).toBeEmpty()
        await expect(card.getByTestId('proposal-confirm')).toHaveCount(0)
        await expect(card.getByTestId('proposal-reject')).toHaveCount(0)
        await noOutcomeFocus(page)
        expect(unexpected).toEqual([])
      })
    }
  }

  for (const interruption of ['collapse', 'close-sheet', 'hide-page', 'viewport'] as const) {
    test(`${kind} concluída com ${interruption} durante POST não toma foco nem reaparece`, async ({
      page,
    }) => {
      const action = localAction(kind)
      const unexpected = await fixtures(page, true, localHistory([action]))
      await watchOutcomeFocus(page)
      const response = await holdDecision(page, action, 'confirm')
      const layout = interruption === 'close-sheet' ? 'mobile' : 'desktop'
      await openLocalPanel(page, layout, 'pt-BR')
      const card = localCard(page, action)
      let owner: Locator
      try {
        await beginLocalDecision(page, action, 'confirm')
        await response.started
        if (interruption === 'collapse') {
          owner = page.getByTestId('tutor-panel-toggle')
          await owner.focus()
          await page.keyboard.press('Enter')
          await expect(owner).toHaveAttribute('aria-expanded', 'false')
        } else if (interruption === 'close-sheet') {
          // Escape parte de um controle habilitado da folha; o caminho
          // imediato a partir do botão de decisão desabilitado fica fora deste caso.
          const close = page.getByTestId('tutor-sheet-close')
          await expect(close).toBeEnabled()
          await close.focus()
          await expect(close).toBeFocused()
          await insideSheet(page)
          await page.keyboard.press('Escape')
          await expect(page.getByRole('dialog', { name: 'Kairya' })).toHaveCount(0)
          owner = page.getByTestId('tutor-sheet-open')
          await expect(owner).toBeFocused()
        } else if (interruption === 'hide-page') {
          await page.getByTestId('nav-campaigns').focus()
          await page.keyboard.press('Enter')
          owner = page.getByRole('heading', { level: 1, name: /Campanhas/ })
          await expect(owner).toBeFocused()
        } else {
          // Navegar para um controle externo antes da troca remove a posse
          // do foco; a nova folha permanece fechada quando o POST termina.
          owner = page.getByTestId('nav-campaigns')
          await owner.focus()
          await page.setViewportSize({ width: 375, height: 844 })
          await expect(page.getByTestId('tutor-sheet-open')).toBeVisible()
        }
        const applied = page.waitForResponse(
          (result) =>
            new URL(result.url()).pathname === `/api/tutoring/actions/${String(action.id)}/confirm`,
        )
        const refreshed = page.waitForResponse(
          (result) =>
            result.request().method() === 'GET' &&
            new URL(result.url()).pathname === '/api/missions',
        )
        response.release()
        expect((await applied).status()).toBe(200)
        // Para confirmação, o callback só pede o quadro depois de atualizar
        // a conversa; aguardar o GET subsequente evita uma ausência vacuosa.
        expect((await refreshed).status()).toBe(200)
        await expect(owner).toBeFocused()
        await noOutcomeFocus(page)
        if (interruption === 'hide-page') {
          const outcome = outcomeFor(action, 'confirm', 'pt-BR')
          await expect(card).toHaveAttribute('data-state', 'executada')
          await expect(card.getByRole('status')).toHaveText(
            `${outcome.text}: ${action.payload.instructions}`,
          )
          await page.getByTestId('nav-headquarters').focus()
          await page.keyboard.press('Enter')
        } else if (interruption === 'collapse') {
          await owner.focus()
          await page.keyboard.press('Enter')
        } else {
          await page.getByTestId('tutor-sheet-open').focus()
          await page.keyboard.press('Enter')
          await insideSheet(page)
        }
        const result = card.getByTestId(outcomeFor(action, 'confirm', 'pt-BR').testId)
        await expect(result).toHaveText(outcomeFor(action, 'confirm', 'pt-BR').text)
        await expect(result).not.toBeFocused()
        if (interruption !== 'hide-page') {
          await expect(card.getByRole('status')).toBeEmpty()
        }
        await noOutcomeFocus(page)
        response.assertRequest()
        expect(unexpected).toEqual([])
      } finally {
        response.release()
      }
    })
  }
}

type StreamHarness = {
  posts: number
  aborted: boolean
  emit: (event: string, data: unknown) => void
  finish: () => void
  request: { client_message_id: string; content: string }
}
type StreamWindow = Window & typeof globalThis & { focusStream: StreamHarness }

test('SSE local em voo e rascunho sobrevivem aos dois breakpoints sem aborto ou reenvio', async ({
  page,
}) => {
  const unexpected = await fixtures(page)
  await page.addInitScript(() => {
    const host = window as StreamWindow
    const originalFetch = window.fetch
    host.focusStream = { posts: 0, aborted: false } as StreamHarness
    window.fetch = (url, init) => {
      if (init?.method === 'POST' && String(url).endsWith('/tutoring/messages')) {
        const state = host.focusStream
        state.posts++
        state.request = JSON.parse(init.body as string)
        init.signal?.addEventListener('abort', () => {
          state.aborted = true
        })
        const encoder = new TextEncoder()
        const stream = new ReadableStream({
          start(controller) {
            state.emit = (event, data) =>
              controller.enqueue(
                encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
              )
            state.finish = () => controller.close()
          },
        })
        return Promise.resolve(
          new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }),
        )
      }
      return originalFetch(url, init)
    }
  })
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto('/')
  await page.getByTestId('tutor-sheet-open').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tutor-input')).toBeEnabled()
  await page.getByTestId('tutor-input').fill('Pergunta local')
  await page.getByTestId('tutor-send').focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => (window as StreamWindow).focusStream.posts)).toBe(1)
  // O instante entra como argumento: o corpo do `evaluate` roda no navegador,
  // onde as constantes deste modulo nao existem.
  await page.evaluate((createdAt) => {
    const state = (window as StreamWindow).focusStream
    state.emit('user_message', {
      id: 801,
      role: 'user',
      content: state.request.content,
      status: 'completa',
      client_message_id: state.request.client_message_id,
      reply_to_id: null,
      error_code: null,
      fallback_model: null,
      created_at: createdAt,
      actions: [],
    })
    state.emit('delta', { text: 'Prefixo local' })
  }, ONTEM)
  await expect(page.getByTestId('tutor-partial')).toHaveText(/Prefixo local/)
  // O campo continua editável durante SSE; só o envio está desabilitado.
  await page.getByTestId('tutor-input').fill('Rascunho seguinte')
  await expect(page.getByTestId('tutor-input')).toHaveValue('Rascunho seguinte')
  await expect(page.getByTestId('tutor-send')).toBeDisabled()
  await page.getByTestId('tutor-sheet-close').focus()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByTestId('tutor-input')).toBeFocused()
  await page.getByTestId('tutor-panel-toggle').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tutor-panel-toggle')).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Enter')
  await page.getByTestId('nav-campaigns').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: /Campanhas/ })).toBeFocused()
  await expect(page.getByTestId('tutor-input')).toHaveValue('Rascunho seguinte')
  await expect(page.getByTestId('tutor-partial')).toHaveText(/Prefixo local/)
  await page.setViewportSize({ width: 375, height: 844 })
  await expect(page.getByTestId('tutor-sheet')).toHaveCount(1)
  await expect(page.getByRole('dialog', { name: 'Kairya' })).toBeVisible()
  await expect(page.getByTestId('tutor-input')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('tutor-sheet-open')).toBeFocused()
  await page.getByTestId('nav-headquarters').focus()
  await page.keyboard.press('Enter')
  await page.getByTestId('tutor-sheet-open').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Kairya' })).toBeVisible()
  await expect(page.getByTestId('tutor-input')).toBeFocused()
  await expect(page.getByTestId('tutor-input')).toHaveValue('Rascunho seguinte')
  await expect(page.getByTestId('tutor-partial')).toHaveText(/Prefixo local/)
  await page.keyboard.press('Shift+Tab')
  await insideSheet(page)
  await page.keyboard.press('Tab')
  await insideSheet(page)
  await page.evaluate((createdAt) => {
    const state = (window as StreamWindow).focusStream
    const user = {
      id: 801,
      role: 'user',
      content: state.request.content,
      status: 'completa',
      client_message_id: state.request.client_message_id,
      reply_to_id: null,
      error_code: null,
      fallback_model: null,
      created_at: createdAt,
      actions: [],
    }
    state.emit('done', {
      ...user,
      id: 802,
      role: 'tutor',
      content: 'Resposta local completa',
      client_message_id: null,
      reply_to_id: 801,
    })
    state.finish()
  }, ONTEM)
  await expect(page.getByTestId('tutor-live')).toHaveText('Kairya terminou de responder.')
  await expect(page.getByText('Resposta local completa')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('tutor-sheet-open')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Resposta local completa')).toBeVisible()
  expect(
    await page.evaluate(() => ({
      posts: (window as StreamWindow).focusStream.posts,
      aborted: (window as StreamWindow).focusStream.aborted,
    })),
  ).toEqual({ posts: 1, aborted: false })
  expect(unexpected).toEqual([])
})

test('fechar, backdrop e link do quadro liberam o teclado do fundo', async ({ page }) => {
  const unexpected = await fixtures(page, true, [
    {
      id: 9300,
      role: 'tutor',
      content: 'Missão criada localmente',
      status: 'completa',
      client_message_id: null,
      reply_to_id: 9299,
      error_code: null,
      fallback_model: null,
      created_at: ONTEM,
      actions: [
        {
          id: 9200,
          kind: 'create_mission',
          state: 'executada',
          payload: {
            instructions: 'Estudar',
            completion_criterion: 'Resumo',
            difficulty: 1,
            estimated_minutes: 10,
            deadline: PRAZO,
          },
          mission_id: 901,
          error_code: null,
        },
      ],
    },
  ])
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto('/')
  for (const close of ['button', 'backdrop', 'board']) {
    await page.getByTestId('tutor-sheet-open').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tutor-input')).toBeEnabled()
    if (close === 'backdrop') {
      await page
        .locator('div[aria-hidden="true"].fixed.inset-0')
        .click({ position: { x: 5, y: 5 } })
    } else {
      await page
        .getByTestId(close === 'board' ? 'proposal-board-link' : 'tutor-sheet-close')
        .focus()
      await page.keyboard.press('Enter')
    }
    await expect(page.getByRole('dialog', { name: 'Kairya' })).toHaveCount(0)
    if (close === 'board') {
      await expect(page).toHaveURL(/#missions-heading$/)
      // O quadro atual tem controles E/F antes de Concluir: a folha
      // fechada deve liberar toda a sequência, sem pular nem conter o foco.
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('create-mission-toggle')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('evidence-toggle')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('mission-start')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('mission-complete')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('reschedule-toggle')).toBeFocused()
    } else {
      await expect(page.getByTestId('tutor-sheet-open')).toBeFocused()
    }
    await page.getByTestId('nav-campaigns').focus()
    await expect(page.getByTestId('nav-campaigns')).toBeFocused()
  }
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: /Campanhas/ })).toBeFocused()
  expect(unexpected).toEqual([])
})

test('folha aberta continua operante em Campanhas e preserva rascunho ao voltar ao QG', async ({
  page,
}) => {
  const unexpected = await fixtures(page)
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto('/')
  await page.getByTestId('tutor-sheet-open').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tutor-input')).toBeEnabled()
  await page.getByTestId('tutor-input').fill('Rascunho entre áreas')
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByTestId('tutor-panel-toggle')).toBeVisible()
  await page.getByTestId('nav-campaigns').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: /Campanhas/ })).toBeFocused()
  await page.setViewportSize({ width: 375, height: 844 })
  await expect(page.getByTestId('tutor-sheet')).toHaveCount(1)
  await expect(page.getByRole('dialog', { name: 'Kairya' })).toBeVisible()
  await insideSheet(page)
  await expect(page.getByTestId('tutor-input')).toHaveValue('Rascunho entre áreas')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('tutor-sheet-open')).toBeFocused()
  await page.getByTestId('nav-headquarters').focus()
  await expect(page.getByTestId('nav-headquarters')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: /Quartel-General/ })).toBeFocused()
  await page.getByTestId('tutor-sheet-open').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tutor-input')).toHaveValue('Rascunho entre áreas')
  await page.keyboard.press('Escape')
  await page.getByTestId('nav-campaigns').focus()
  await expect(page.getByTestId('nav-campaigns')).toBeFocused()
  expect(unexpected).toEqual([])
})
