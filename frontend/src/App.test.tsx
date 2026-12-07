import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { SessionStore } from './features/auth'
import type { Cycle } from './features/missions'
import type { Progress } from './features/progression'
import type { ActionRead, MessageRead } from './features/tutoring'
import { CAMPAIGNS_HEADING_ID, HEADQUARTERS_HEADING_ID } from './pages/headings'
import type { MeRead } from './shared/types/account'
import type { Mission } from './shared/types/mission'
import { controlledStream, sseFrame } from './test/sse'
import { requestsTo, routeFetch, type Route } from './test/fetchRoutes'
import { fakeAudio, memoryStorage, type FakeAudio } from './test/audioDoubles'
import { flushPendingEffects } from './test/flushEffects'
import { renderWithI18n } from './test/i18n'
import { stubViewport } from './test/viewport'

const AUTH_ACCOUNT: MeRead = {
  display_name: 'Estudante',
  locale: 'pt-BR',
  account_id: '11111111-1111-4111-8111-111111111111',
  session_id: '22222222-2222-4222-8222-222222222222',
  email: 'estudante@example.com',
  email_verified: true,
  offline_until: '2035-01-01T00:00:00Z',
}

let appStore: SessionStore

function authRouteFetch(routes: Record<string, Route>) {
  return routeFetch({
    'GET /api/me': () => Response.json(AUTH_ACCOUNT),
    'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-app-test' }),
    ...routes,
  })
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  window.history.replaceState(null, '', '/headquarters')
  appStore = new SessionStore()
})

/**
 * O que o Quartel-General busca na montagem: ciclo, missoes, status,
 * historico da Kairya e progresso; e o que Campanhas
 * busca ao abrir: a trilha da semana (`GET /api/plans/current`). O `plan` e
 * parametrizavel porque um teste precisa de um dia `disponivel` na trilha
 * (o botao "Ir ao Quartel-General"); os demais usam o padrao `null` ("sem
 * plano nesta semana").
 */
function stubPage(plan: unknown = null) {
  stubViewport('desktop')
  return authRouteFetch({
    'GET /api/cycle': () =>
      Response.json({
        today: '2026-09-23',
        mission: null,
        streak: 0,
        days_to_milestone: 7,
        special: null,
        late_daily: null,
      }),
    'GET /api/missions': () => Response.json([]),
    'GET /api/tutoring/status': () => Response.json({ available: true }),
    'GET /api/tutoring/messages': () => Response.json([]),
    'GET /api/plans/current': () => Response.json({ plan, streak: 0, days_to_milestone: 7 }),
    'GET /api/progress': () =>
      Response.json({
        xp_total: 20,
        level: 1,
        level_floor_xp: 0,
        next_level_xp: 100,
        achievements: [],
      }),
    'GET /api/progress/summary': () =>
      Response.json({
        focus_seconds_7d: 0,
        focus_seconds_30d: 0,
        missions_completed_7d: 0,
        missions_completed_30d: 0,
        streak: 0,
        flashcards_due: 0,
        flashcards_reviewed_7d: 0,
        flashcards_retention_rate: null,
      }),
    'GET /api/progress/cosmetics': () =>
      Response.json({
        equipped_title_code: null,
        equipped_emblem_code: null,
        titles: [],
        emblems: [],
        updated_at: null,
      }),
    'GET /api/tutoring/check-in': () =>
      Response.json({
        status: 'clear',
        intensity: 'balanced',
        civil_date: '2026-09-23',
        reason_codes: [],
        pending_daily: false,
        overdue_missions_count: 0,
        upcoming_missions_count: 0,
        due_flashcards_count: 0,
        next_mission_id: null,
        suggested_action: null,
      }),
  })
}

/** Espera os efeitos do Quartel-General assentarem. */
async function settleHeadquarters() {
  await screen.findByTestId('missions-empty')
  await screen.findByTestId('tutor-greeting')
  await screen.findByTestId('cycle-no-plan')
  await screen.findByTestId('progress-level')
  await waitFor(() => expect(screen.getByTestId('tutor-input')).not.toHaveAttribute('readonly'))
}

describe('App', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('monta o Quartel-General como tela inicial', async () => {
    stubPage()

    renderWithI18n(<App store={appStore} />)

    expect(await screen.findByTestId('headquarters', {}, { timeout: 4000 })).toBeVisible()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Quartel-General/)
    await settleHeadquarters()
  })

  it('sem opções de áudio, o convite de som não aparece', async () => {
    stubPage()

    renderWithI18n(<App store={appStore} />)

    await screen.findByTestId('headquarters')
    expect(screen.queryByTestId('sound-invite')).toBeNull()
    await settleHeadquarters()
  })

  it('com o convite pendente, o cartão fica acima do Quartel-General', async () => {
    stubPage()

    renderWithI18n(<App store={appStore} />, { audio: { storage: memoryStorage({}) } })

    const invite = await screen.findByTestId('sound-invite')
    const headquarters = screen.getByTestId('headquarters')
    expect(
      invite.compareDocumentPosition(headquarters) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    await settleHeadquarters()
  })

  it('so a raiz do App pinta o fundo e fixa a altura minima; a do Quartel-General so organiza o layout', async () => {
    stubPage()

    const { container } = renderWithI18n(<App store={appStore} />)

    const headquarters = await screen.findByTestId('headquarters')
    const raizDoApp = container.firstElementChild
    const raizDoQuartel = headquarters.parentElement
    expect(raizDoApp).toHaveClass('min-h-screen', 'bg-bg-canvas', 'text-text-primary')
    // Duplicar `min-h-screen` na pagina soma a altura da navegacao no celular:
    // a tela curta ganha uma rolagem sem conteudo (medido: 905px contra 844px).
    for (const classe of ['min-h-screen', 'bg-bg-canvas', 'text-text-primary']) {
      expect(raizDoQuartel).not.toHaveClass(classe)
    }
    await settleHeadquarters()
  })

  it('abre no Quartel-General, marcado como area atual na navegacao', async () => {
    stubPage()

    renderWithI18n(<App store={appStore} />)

    expect(await screen.findByRole('navigation', { name: 'Áreas' })).toBeInTheDocument()
    expect(screen.getByTestId('nav-headquarters')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('nav-campaigns')).not.toHaveAttribute('aria-current')
    expect(screen.queryByTestId('campaigns')).not.toBeInTheDocument()
    await settleHeadquarters()
  })

  it('Campanhas abre pela navegacao: o titulo dela recebe o foco e o Quartel-General fica oculto', async () => {
    stubPage()
    renderWithI18n(<App store={appStore} />)
    await settleHeadquarters()

    fireEvent.click(screen.getByTestId('nav-campaigns'))

    const heading = screen.getByRole('heading', { level: 1, name: 'Campanhas — planos de estudo' })
    expect(heading).toBeVisible()
    expect(heading).toHaveFocus()
    expect(screen.getByTestId('headquarters')).not.toBeVisible()
    expect(screen.getByTestId('nav-campaigns')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('nav-headquarters')).not.toHaveAttribute('aria-current')
    // Aguarda o `GET /api/plans/current` que a trilha fez ao montar: sem
    // isto, a resposta assenta depois do fim do teste e o React avisa
    // "not wrapped in act(...)".
    await screen.findByTestId('trail-no-plan')
  })

  it('voltar ao Quartel-General devolve o foco ao titulo dele e desmonta Campanhas', async () => {
    stubPage()
    renderWithI18n(<App store={appStore} />)
    await settleHeadquarters()

    fireEvent.click(screen.getByTestId('nav-campaigns'))
    await act(async () => {
      fireEvent.click(screen.getByTestId('nav-headquarters'))
    })

    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading).toHaveTextContent(/Quartel-General/)
    expect(heading).toHaveFocus()
    expect(screen.getByTestId('headquarters')).toBeVisible()
    expect(screen.queryByTestId('campaigns')).not.toBeInTheDocument()
    expect(screen.getByTestId('nav-headquarters')).toHaveAttribute('aria-current', 'page')
  })

  it('so um main visivel; o do Quartel-General oculto tem o proprio hidden', async () => {
    stubPage()
    renderWithI18n(<App store={appStore} />)
    await settleHeadquarters()

    fireEvent.click(screen.getByTestId('nav-campaigns'))

    // O HTML proibe mais de um `main` SEM o atributo `hidden` no proprio
    // elemento -- um ancestral oculto nao basta para a regra.
    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(screen.getByTestId('headquarters')).toHaveAttribute('hidden')
    // Aguarda a trilha assentar (mesmo motivo do teste acima: aviso act()).
    await screen.findByTestId('trail-no-plan')
  })

  it('o rascunho da Kairya sobrevive a ida e volta por Campanhas, sem remontar nada', async () => {
    const fetchMock = stubPage()
    renderWithI18n(<App store={appStore} />)
    await settleHeadquarters()
    fireEvent.change(screen.getByTestId('tutor-input'), {
      target: { value: 'Como estudo recursao?' },
    })

    fireEvent.click(screen.getByTestId('nav-campaigns'))
    await act(async () => {
      fireEvent.click(screen.getByTestId('nav-headquarters'))
    })

    // Desmontar o Quartel-General desmontaria o painel: o rascunho sumiria e
    // um stream em andamento seria abortado (decisao K2 do plano do C).
    expect(screen.getByTestId('tutor-input')).toHaveValue('Como estudo recursao?')
    expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'GET /api/tutoring/messages')).toHaveLength(1)
    // O ciclo atualiza em silêncio ao retornar; não é uma remontagem.
    expect(requestsTo(fetchMock, 'GET /api/cycle')).toHaveLength(2)
  })

  it('trocar de área corta a voz da fala, e voltar não fala de novo', async () => {
    stubPage()
    const elements: FakeAudio[] = []
    renderWithI18n(<App store={appStore} />, {
      audio: {
        storage: memoryStorage({
          'kairyaquest.sound': '{"voice":true,"sfx":true}',
          'kairyaquest.soundInvite': '1',
        }),
        createElement: () => {
          const element = fakeAudio()
          elements.push(element)
          return element
        },
      },
      presence: {
        greeting: true,
        clock: () => new Date('2026-11-10T12:00:00Z'),
        storage: memoryStorage(),
        random: () => 0,
      },
    })
    await settleHeadquarters()
    // A bolha sai de um efeito do commit que trouxe o ciclo: descarregue-o em
    // vez de pagar, tarefa a tarefa, a cadeia efeito -> estado -> efeito.
    flushPendingEffects()
    await screen.findByRole('figure', { name: 'Kairya' })
    // A voz sai do efeito da bolha, depois do commit que a mostra: espere-a.
    await waitFor(() => {
      expect(elements[0]?.play).toHaveBeenCalledTimes(1)
    })
    const voice = elements[0]
    const pausesBefore = voice?.pause.mock.calls.length ?? 0

    fireEvent.click(screen.getByTestId('nav-campaigns'))
    expect(voice?.pause).toHaveBeenCalledTimes(pausesBefore + 1)
    await screen.findByTestId('trail-no-plan')
    await act(async () => {
      fireEvent.click(screen.getByTestId('nav-headquarters'))
    })

    expect(voice?.play).toHaveBeenCalledTimes(1)
  })

  it('cada abertura de Campanhas busca a trilha de novo', async () => {
    const fetchMock = stubPage()
    renderWithI18n(<App store={appStore} />)
    await settleHeadquarters()

    // ida
    fireEvent.click(screen.getByTestId('nav-campaigns'))
    await screen.findByTestId('trail-no-plan')
    // volta: Campanhas desmonta (K2), sem pedido novo a trilha
    await act(async () => {
      fireEvent.click(screen.getByTestId('nav-headquarters'))
    })
    // ida de novo: Campanhas remonta e busca a trilha outra vez
    fireEvent.click(screen.getByTestId('nav-campaigns'))
    await screen.findByTestId('trail-no-plan')

    expect(requestsTo(fetchMock, 'GET /api/plans/current')).toHaveLength(2)
  })

  it('o botao "Ir ao Quartel-General" da trilha volta ao Quartel-General, com Campanhas desmontada e o foco no titulo do QG', async () => {
    const planoComHojeDisponivel = {
      week_start: '2026-09-21',
      days: [
        {
          day: '2026-09-24',
          availability: 'disponivel',
          mission: {
            id: 1,
            instructions: 'Revisar recursao',
            completion_criterion: 'Resolver 3 exercicios',
            difficulty: 2,
            estimated_minutes: 30,
            mission_type: 'diaria',
            day: '2026-09-24',
            deadline: '2026-09-25T00:00:00-03:00',
            state: 'pendente',
            availability: 'disponivel',
            started_at: null,
            completed_at: null,
            xp: 40,
            actual_duration_minutes: null,
            verification: null,
            evidence: null,
            evaluation: null,
            reschedules: [],
          },
        },
      ],
      special: { availability: 'bloqueada', progress: 3, mission: null },
    }
    stubPage(planoComHojeDisponivel)
    renderWithI18n(<App store={appStore} />)
    await settleHeadquarters()

    fireEvent.click(screen.getByTestId('nav-campaigns'))
    const botao = await within(await screen.findByTestId('campaigns')).findByTestId(
      'trail-go-headquarters',
    )

    await act(async () => {
      fireEvent.click(botao)
    })

    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading).toHaveTextContent(/Quartel-General/)
    expect(heading).toHaveFocus()
    expect(screen.getByTestId('headquarters')).toBeVisible()
    expect(screen.queryByTestId('campaigns')).not.toBeInTheDocument()
    expect(screen.getByTestId('nav-headquarters')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('nav-campaigns')).not.toHaveAttribute('aria-current')
  })
})

const daily = (id: number, day: string): Mission => ({
  id,
  day,
  instructions: `Diária de ${day}`,
  completion_criterion: 'Entregar resumo',
  difficulty: 2,
  estimated_minutes: 30,
  mission_type: 'diaria',
  deadline: `${day}T23:59:59-03:00`,
  state: 'pendente',
  availability: 'disponivel',
  started_at: null,
  completed_at: null,
  xp: 40,
  actual_duration_minutes: null,
  verification: null,
  evidence: null,
  evaluation: null,
  reschedules: [],
})
const oldCycle: Cycle = {
  today: '2026-10-04',
  mission: daily(700, '2026-10-04'),
  streak: 3,
  days_to_milestone: 4,
  special: null,
  late_daily: null,
}
const newCycle: Cycle = {
  today: '2026-10-05',
  mission: daily(701, '2026-10-05'),
  streak: 0,
  days_to_milestone: 7,
  special: null,
  late_daily: null,
}
const oldPlan = {
  plan: {
    week_start: '2026-09-28',
    days: Array.from({ length: 7 }, (_, index) => ({
      day: index < 3 ? `2026-09-${String(28 + index)}` : `2026-10-0${String(index - 2)}`,
      availability: index === 6 ? 'disponivel' : 'fora_do_plano',
      mission: index === 6 ? oldCycle.mission : null,
    })),
    special: { availability: 'bloqueada', progress: 3, mission: null },
  },
  streak: 3,
  days_to_milestone: 4,
}
const progressAt = (xp: number): Progress => ({
  xp_total: xp,
  level: 1,
  level_floor_xp: 0,
  next_level_xp: 100,
  achievements: [],
})

function returnRoutes(
  cycle: () => Response | Promise<Response>,
  progress: () => Response | Promise<Response>,
) {
  stubViewport('desktop')
  return authRouteFetch({
    'GET /api/cycle': (_init, call) => (call === 1 ? Response.json(oldCycle) : cycle()),
    'GET /api/progress': (_init, call) => (call === 1 ? Response.json(progressAt(20)) : progress()),
    'GET /api/progress/summary': () =>
      Response.json({
        focus_seconds_7d: 0,
        focus_seconds_30d: 0,
        missions_completed_7d: 0,
        missions_completed_30d: 0,
        streak: 0,
        flashcards_due: 0,
        flashcards_reviewed_7d: 0,
        flashcards_retention_rate: null,
      }),
    'GET /api/progress/cosmetics': () =>
      Response.json({
        equipped_title_code: null,
        equipped_emblem_code: null,
        titles: [],
        emblems: [],
        updated_at: null,
      }),
    'GET /api/tutoring/check-in': () =>
      Response.json({
        status: 'clear',
        intensity: 'balanced',
        civil_date: '2026-09-23',
        reason_codes: [],
        pending_daily: false,
        overdue_missions_count: 0,
        upcoming_missions_count: 0,
        due_flashcards_count: 0,
        next_mission_id: null,
        suggested_action: null,
      }),
    'GET /api/missions': () => Response.json([]),
    'GET /api/tutoring/status': () => Response.json({ available: true }),
    'GET /api/tutoring/messages': () => Response.json([]),
    'GET /api/plans/current': () => Response.json(oldPlan),
  })
}

async function initialDaily() {
  await screen.findByText('Diária de 2026-10-04')
  await screen.findByTestId('progress-level')
  await screen.findByTestId('tutor-greeting')
  await waitFor(() => expect(screen.getByTestId('tutor-input')).not.toHaveAttribute('readonly'))
}

describe('App: retorno ao Quartel-General', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  it('retornar na mesma aba consulta o servidor e preserva ciclo e progresso enquanto os pedidos estão em voo', async () => {
    let finishCycle!: (response: Response) => void
    let finishProgress!: (response: Response) => void
    const cycle = new Promise<Response>((resolve) => {
      finishCycle = resolve
    })
    const progress = new Promise<Response>((resolve) => {
      finishProgress = resolve
    })
    const fetchMock = returnRoutes(
      () => cycle,
      () => progress,
    )
    renderWithI18n(<App store={appStore} />)
    await initialDaily()
    const input = screen.getByTestId('tutor-input')
    const card = screen.getByTestId('cycle').querySelector('[data-mission-id="700"]')
    fireEvent.change(input, { target: { value: 'Quero continuar meu estudo.' } })
    fireEvent.click(screen.getByTestId('nav-campaigns'))
    await screen.findAllByTestId('trail-day')
    // Nenhum evento de foco ou visibilitychange é emitido: só navegação no app.
    fireEvent.click(screen.getByTestId('nav-headquarters'))
    expect(requestsTo(fetchMock, 'GET /api/cycle')).toHaveLength(2)
    expect(requestsTo(fetchMock, 'GET /api/progress')).toHaveLength(2)
    expect(screen.queryByTestId('cycle-loading')).toBeNull()
    expect(screen.queryByTestId('progress-loading')).toBeNull()
    expect(screen.getByTestId('cycle').querySelector('[data-mission-id="700"]')).toBe(card)
    expect(screen.getByTestId('progress-total')).toHaveTextContent('20 XP no total')
    await act(async () => {
      finishCycle(Response.json(newCycle))
      finishProgress(Response.json(progressAt(60)))
    })
    expect(screen.getByTestId('cycle-today')).toHaveTextContent('05/10')
    expect(screen.getByTestId('cycle-streak')).toHaveTextContent('0 dias seguidos')
    expect(screen.getByText('Diária de 2026-10-05')).toBeVisible()
    expect(screen.queryByText('Diária de 2026-10-04')).toBeNull()
    expect(screen.getByTestId('progress-total')).toHaveTextContent('60 XP no total')
    expect(screen.getByTestId('tutor-input')).toBe(input)
    expect(input).toHaveValue('Quero continuar meu estudo.')
    expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'GET /api/tutoring/status')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'GET /api/tutoring/messages')).toHaveLength(1)
  })

  it('falha na atualização ao retornar preserva os dados e os retries existentes recuperam os dois recursos', async () => {
    let cycleCalls = 0
    let progressCalls = 0
    returnRoutes(
      () => (++cycleCalls === 1 ? Response.json({}, { status: 503 }) : Response.json(newCycle)),
      () =>
        ++progressCalls === 1 ? Response.json({}, { status: 503 }) : Response.json(progressAt(60)),
    )
    renderWithI18n(<App store={appStore} />)
    await initialDaily()
    fireEvent.click(screen.getByTestId('nav-campaigns'))
    await screen.findAllByTestId('trail-day')
    fireEvent.click(screen.getByTestId('nav-headquarters'))
    expect(await screen.findByTestId('cycle-stale')).toHaveTextContent(
      'Não foi possível atualizar a sequência.',
    )
    expect(await screen.findByTestId('progress-stale')).toHaveTextContent(
      'Não foi possível atualizar o progresso.',
    )
    expect(screen.getByText('Diária de 2026-10-04')).toBeVisible()
    expect(screen.getByTestId('progress-total')).toHaveTextContent('20 XP no total')
    fireEvent.click(screen.getByTestId('cycle-refresh'))
    fireEvent.click(screen.getByTestId('progress-refresh'))
    await screen.findByText('Diária de 2026-10-05')
    await waitFor(() =>
      expect(screen.getByTestId('progress-total')).toHaveTextContent('60 XP no total'),
    )
    expect(screen.queryByTestId('cycle-stale')).toBeNull()
    expect(screen.queryByTestId('progress-stale')).toBeNull()
  })

  it('o stream em voo sobrevive à navegação e termina na conversa original', async () => {
    const stream = controlledStream()
    const fetchMock = returnRoutes(
      () => Response.json(newCycle),
      () => Response.json(progressAt(60)),
    )
    // Mantém as rotas GET reais do componente e controla só o envio em stream.
    const fetchGet = globalThis.fetch
    const fetchStub = vi.fn((url: string, init?: RequestInit) =>
      init?.method === 'POST' ? Promise.resolve(stream.response) : fetchGet(url, init),
    )
    vi.stubGlobal('fetch', fetchStub)
    renderWithI18n(<App store={appStore} />)
    await initialDaily()
    fireEvent.change(screen.getByTestId('tutor-input'), { target: { value: 'Uma pista' } })
    fireEvent.click(screen.getByTestId('tutor-send'))
    await waitFor(() =>
      expect(fetchStub).toHaveBeenCalledWith(
        expect.stringContaining('/tutoring/messages'),
        expect.objectContaining({ method: 'POST' }),
      ),
    )
    const postCall = fetchStub.mock.calls.find(([, init]) => init?.method === 'POST')!
    const sentBody = JSON.parse(String(postCall[1]!.body)) as { client_message_id: string }
    const question = {
      id: 800,
      role: 'user',
      content: 'Uma pista',
      status: 'completa',
      client_message_id: sentBody.client_message_id,
      reply_to_id: null,
      error_code: null,
      fallback_model: null,
      created_at: '2026-10-04T23:59:00-03:00',
      actions: [],
    }
    await act(async () => {
      stream.push(sseFrame('user_message', question))
      stream.push(sseFrame('delta', { text: 'Prefixo' }))
    })
    expect(await screen.findByTestId('tutor-partial')).toHaveTextContent('Prefixo')
    fireEvent.click(screen.getByTestId('nav-campaigns'))
    await screen.findAllByTestId('trail-day')
    await act(async () => {
      stream.push(
        sseFrame('done', {
          ...question,
          id: 801,
          role: 'tutor',
          content: 'Resposta completa',
          client_message_id: null,
          reply_to_id: 800,
        }),
      )
      stream.close()
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('nav-headquarters'))
    })
    expect(await screen.findByText('Resposta completa')).toBeVisible()
    expect(screen.getByTestId('tutor-live')).toHaveTextContent('Kairya terminou de responder.')
    expect(requestsTo(fetchMock, 'GET /api/tutoring/messages')).toHaveLength(1)
    expect(screen.getByText('Diária de 2026-10-05')).toBeVisible()
  })
})

describe('App: Kairya elevada na raiz e sincronia entre áreas', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const createProposal: ActionRead = {
    id: 5,
    kind: 'create_mission',
    state: 'proposta',
    payload: {
      instructions: 'Estudar grafos por 40 minutos',
      completion_criterion: 'Resumo de uma pagina',
      difficulty: 2,
      estimated_minutes: 40,
      deadline: '2027-02-15T21:00:00-03:00',
    },
    mission_id: null,
    error_code: null,
  }

  const planProposal: ActionRead = {
    id: 77,
    kind: 'propose_plan',
    state: 'proposta',
    payload: {
      week_start: '2026-09-21',
      days: Array.from({ length: 7 }, (_, i) => ({
        instructions: `Treino dia ${String(i + 1)}`,
        completion_criterion: 'Feito',
        difficulty: 2,
        estimated_minutes: 30,
      })),
      bonus: {
        instructions: 'Simulado final',
        completion_criterion: 'Corrigido',
        estimated_minutes: 45,
      },
      mode: 'create',
      preserved_days: [],
      special_preserved: false,
    },
    mission_id: null,
    plan_id: null,
    error_code: null,
  }

  const tutorHistory = (actions: ActionRead[]): MessageRead[] => [
    {
      id: 1,
      role: 'user',
      content: 'Me ajuda',
      status: 'completa',
      client_message_id: 'c1',
      reply_to_id: null,
      error_code: null,
      fallback_model: null,
      created_at: '2026-09-22T12:00:00Z',
      actions: [],
    },
    {
      id: 2,
      role: 'tutor',
      content: 'Aqui está minha proposta.',
      status: 'completa',
      client_message_id: null,
      reply_to_id: 1,
      error_code: null,
      fallback_model: null,
      created_at: '2026-09-22T12:00:01Z',
      actions,
    },
  ]

  const pendente: Mission = {
    id: 7,
    instructions: 'Ler o capitulo 3 de algoritmos',
    completion_criterion: 'Resumo de uma pagina entregue',
    difficulty: 3,
    estimated_minutes: 45,
    mission_type: 'avulsa',
    day: null,
    deadline: '2026-09-20T13:00:00Z',
    state: 'pendente',
    availability: 'disponivel',
    started_at: null,
    completed_at: null,
    xp: 100,
    actual_duration_minutes: null,
    verification: null,
    evidence: null,
    evaluation: null,
    reschedules: [],
  }

  it('mantém main, tutor-panel, bolha e anúncio únicos e visíveis entre QG e Campanhas', async () => {
    stubPage()
    renderWithI18n(<App store={appStore} />)
    await settleHeadquarters()

    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(screen.getAllByTestId('tutor-panel')).toHaveLength(1)
    expect(screen.getAllByTestId('kairya-bubble-anchor')).toHaveLength(1)
    expect(screen.getAllByTestId('kairya-announcement')).toHaveLength(1)
    expect(screen.getByTestId('tutor-panel')).toBeVisible()

    fireEvent.change(screen.getByTestId('tutor-input'), {
      target: { value: 'Rascunho em Campanhas' },
    })
    fireEvent.click(screen.getByTestId('nav-campaigns'))
    await screen.findByTestId('trail-no-plan')

    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(screen.getAllByTestId('tutor-panel')).toHaveLength(1)
    expect(screen.getAllByTestId('kairya-bubble-anchor')).toHaveLength(1)
    expect(screen.getAllByTestId('kairya-announcement')).toHaveLength(1)
    expect(screen.getByTestId('tutor-panel')).toBeVisible()
    expect(screen.getByTestId('tutor-input')).toHaveValue('Rascunho em Campanhas')
    expect(screen.getByTestId('tutor-input')).toBeEnabled()
  })

  it('Q1 confirmar uma proposta da Kairya recarrega o quadro', async () => {
    stubViewport('desktop')
    const confirmed: Route = () =>
      Response.json({
        action: { ...createProposal, state: 'executada', mission_id: 40 },
        mission: { id: 40, instructions: createProposal.payload.instructions },
      })
    const fetchMock = authRouteFetch({
      'GET /api/cycle': () =>
        Response.json({
          today: '2026-09-23',
          mission: null,
          streak: 0,
          days_to_milestone: 7,
          special: null,
          late_daily: null,
        }),
      'GET /api/missions': () => Response.json([]),
      'GET /api/progress': () => Response.json(progressAt(20)),
      'GET /api/progress/summary': () =>
        Response.json({
          focus_seconds_7d: 0,
          focus_seconds_30d: 0,
          missions_completed_7d: 0,
          missions_completed_30d: 0,
          streak: 0,
          flashcards_due: 0,
          flashcards_reviewed_7d: 0,
          flashcards_retention_rate: null,
        }),
      'GET /api/progress/cosmetics': () =>
        Response.json({
          equipped_title_code: null,
          equipped_emblem_code: null,
          titles: [],
          emblems: [],
          updated_at: null,
        }),
      'GET /api/tutoring/check-in': () =>
        Response.json({
          status: 'clear',
          intensity: 'balanced',
          civil_date: '2026-09-23',
          reason_codes: [],
          pending_daily: false,
          overdue_missions_count: 0,
          upcoming_missions_count: 0,
          due_flashcards_count: 0,
          next_mission_id: null,
          suggested_action: null,
        }),
      'GET /api/tutoring/status': () => Response.json({ available: true }),
      'GET /api/tutoring/messages': () => Response.json(tutorHistory([createProposal])),
      'POST /api/tutoring/actions/5/confirm': confirmed,
    })

    renderWithI18n(<App store={appStore} />)
    await screen.findByTestId('missions-empty')

    fireEvent.click(await screen.findByTestId('proposal-confirm'))

    await screen.findByTestId('proposal-created')
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
    })
    expect(requestsTo(fetchMock, 'GET /api/plans/current')).toHaveLength(0)
  })

  it('Q2 com uma conclusão em voo, a recarga pedida pela Kairya espera', async () => {
    stubViewport('desktop')
    let resolver!: (response: Response) => void
    const post = new Promise<Response>((resolve) => {
      resolver = resolve
    })
    const fetchMock = authRouteFetch({
      'GET /api/cycle': () =>
        Response.json({
          today: '2026-09-23',
          mission: null,
          streak: 0,
          days_to_milestone: 7,
          special: null,
          late_daily: null,
        }),
      'GET /api/missions': () => Response.json([pendente]),
      'GET /api/progress': () => Response.json(progressAt(20)),
      'GET /api/progress/summary': () =>
        Response.json({
          focus_seconds_7d: 0,
          focus_seconds_30d: 0,
          missions_completed_7d: 0,
          missions_completed_30d: 0,
          streak: 0,
          flashcards_due: 0,
          flashcards_reviewed_7d: 0,
          flashcards_retention_rate: null,
        }),
      'GET /api/progress/cosmetics': () =>
        Response.json({
          equipped_title_code: null,
          equipped_emblem_code: null,
          titles: [],
          emblems: [],
          updated_at: null,
        }),
      'GET /api/tutoring/check-in': () =>
        Response.json({
          status: 'clear',
          intensity: 'balanced',
          civil_date: '2026-09-23',
          reason_codes: [],
          pending_daily: false,
          overdue_missions_count: 0,
          upcoming_missions_count: 0,
          due_flashcards_count: 0,
          next_mission_id: null,
          suggested_action: null,
        }),
      'GET /api/tutoring/status': () => Response.json({ available: true }),
      'GET /api/tutoring/messages': () => Response.json(tutorHistory([createProposal])),
      'POST /api/tutoring/actions/5/confirm': () =>
        Response.json({
          action: { ...createProposal, state: 'executada', mission_id: 40 },
          mission: { id: 40, instructions: createProposal.payload.instructions },
        }),
      'POST /api/missions/7/complete': () => post,
    })

    renderWithI18n(<App store={appStore} />)
    await screen.findByTestId('missions-list')
    await waitFor(() => expect(screen.queryByTestId('missions-draft-loading')).toBeNull())
    fireEvent.click(await screen.findByTestId('mission-complete'))
    await waitFor(() =>
      expect(requestsTo(fetchMock, 'POST /api/missions/7/complete')).toHaveLength(1),
    )
    fireEvent.click(await screen.findByTestId('proposal-confirm'))

    await screen.findByTestId('proposal-created')
    expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(1)
    expect(screen.getByTestId('missions-reload-status')).toHaveTextContent(
      'Aguardando o pedido em andamento para atualizar o quadro.',
    )

    await act(async () => {
      resolver(Response.json({ ...pendente, state: 'concluida', verification: 'autodeclarada' }))
      await post
    })

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
    })
    await waitFor(() => {
      expect(screen.getByTestId('missions-reload-status')).toBeEmptyDOMElement()
    })
  })

  it('confirmar propose_plan no QG atualiza ciclo/quadro/progresso, fala weekPlanCreated e link leva a Campanhas com foco', async () => {
    stubViewport('desktop')
    let hasPlan = false
    const fetchMock = authRouteFetch({
      'GET /api/cycle': () => Response.json(hasPlan ? newCycle : { ...newCycle, mission: null }),
      'GET /api/missions': () => Response.json([]),
      'GET /api/progress': () => Response.json(progressAt(20)),
      'GET /api/progress/summary': () =>
        Response.json({
          focus_seconds_7d: 0,
          focus_seconds_30d: 0,
          missions_completed_7d: 0,
          missions_completed_30d: 0,
          streak: 0,
          flashcards_due: 0,
          flashcards_reviewed_7d: 0,
          flashcards_retention_rate: null,
        }),
      'GET /api/progress/cosmetics': () =>
        Response.json({
          equipped_title_code: null,
          equipped_emblem_code: null,
          titles: [],
          emblems: [],
          updated_at: null,
        }),
      'GET /api/tutoring/check-in': () =>
        Response.json({
          status: 'clear',
          intensity: 'balanced',
          civil_date: '2026-09-23',
          reason_codes: [],
          pending_daily: false,
          overdue_missions_count: 0,
          upcoming_missions_count: 0,
          due_flashcards_count: 0,
          next_mission_id: null,
          suggested_action: null,
        }),
      'GET /api/tutoring/status': () => Response.json({ available: true }),
      'GET /api/tutoring/messages': () => Response.json(tutorHistory([planProposal])),
      'GET /api/plans/current': () => Response.json(oldPlan),
      'POST /api/tutoring/actions/77/confirm': () => {
        hasPlan = true
        return Response.json({
          action: { ...planProposal, state: 'executada', plan_id: 9 },
          mission: null,
          plan: { week_start: '2026-09-21' },
        })
      },
    })

    renderWithI18n(<App store={appStore} />)
    await screen.findByTestId('cycle-no-plan')

    fireEvent.click(await screen.findByTestId('proposal-confirm'))

    expect(await screen.findByText('Diária de 2026-10-05')).toBeVisible()
    expect(await screen.findByRole('figure', { name: 'Kairya' })).toHaveTextContent(
      'Plano feito. Agora é um dia de cada vez.',
    )
    expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
    expect(requestsTo(fetchMock, 'GET /api/progress')).toHaveLength(2)

    fireEvent.click(screen.getByTestId('proposal-campaigns-link'))
    expect(screen.getByRole('heading', { level: 1, name: 'Campanhas — planos de estudo' })).toBe(
      document.getElementById(CAMPAIGNS_HEADING_ID),
    )
    expect(document.getElementById(CAMPAIGNS_HEADING_ID)).toHaveFocus()
    await screen.findAllByTestId('trail-day')
  })

  it('confirmar propose_plan em Campanhas atualiza a trilha e confirmar create_mission leva ao QG', async () => {
    stubViewport('desktop')
    let planCreated = false
    const fetchMock = authRouteFetch({
      'GET /api/cycle': () => Response.json({ ...newCycle, mission: null }),
      'GET /api/missions': () => Response.json([]),
      'GET /api/progress': () => Response.json(progressAt(20)),
      'GET /api/progress/summary': () =>
        Response.json({
          focus_seconds_7d: 0,
          focus_seconds_30d: 0,
          missions_completed_7d: 0,
          missions_completed_30d: 0,
          streak: 0,
          flashcards_due: 0,
          flashcards_reviewed_7d: 0,
          flashcards_retention_rate: null,
        }),
      'GET /api/progress/cosmetics': () =>
        Response.json({
          equipped_title_code: null,
          equipped_emblem_code: null,
          titles: [],
          emblems: [],
          updated_at: null,
        }),
      'GET /api/tutoring/check-in': () =>
        Response.json({
          status: 'clear',
          intensity: 'balanced',
          civil_date: '2026-09-23',
          reason_codes: [],
          pending_daily: false,
          overdue_missions_count: 0,
          upcoming_missions_count: 0,
          due_flashcards_count: 0,
          next_mission_id: null,
          suggested_action: null,
        }),
      'GET /api/tutoring/status': () => Response.json({ available: true }),
      'GET /api/tutoring/messages': () =>
        Response.json(tutorHistory([planProposal, createProposal])),
      'GET /api/plans/current': () =>
        Response.json(planCreated ? oldPlan : { plan: null, streak: 0, days_to_milestone: 7 }),
      'POST /api/tutoring/actions/77/confirm': () => {
        planCreated = true
        return Response.json({
          action: { ...planProposal, state: 'executada', plan_id: 9 },
          mission: null,
          plan: { week_start: '2026-09-21' },
        })
      },
      'POST /api/tutoring/actions/5/confirm': () =>
        Response.json({
          action: { ...createProposal, state: 'executada', mission_id: 40 },
          mission: { id: 40, instructions: createProposal.payload.instructions },
        }),
    })

    renderWithI18n(<App store={appStore} />)
    await screen.findByTestId('missions-empty')

    fireEvent.click(screen.getByTestId('nav-campaigns'))
    await screen.findByTestId('trail-no-plan')

    const planCard = screen.getByTestId('tutor-plan-proposal')
    fireEvent.click(within(planCard).getByTestId('proposal-confirm'))
    await screen.findAllByTestId('trail-day')
    expect(requestsTo(fetchMock, 'GET /api/plans/current')).toHaveLength(2)

    const missionCard = screen.getByTestId('tutor-proposal')
    fireEvent.click(within(missionCard).getByTestId('proposal-confirm'))
    await screen.findByTestId('proposal-created')

    fireEvent.click(screen.getByTestId('proposal-board-link'))
    expect(document.getElementById(HEADQUARTERS_HEADING_ID)).toHaveFocus()
    expect(screen.getByTestId('headquarters')).toBeVisible()
  })
})
