import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Progress } from '../features/progression'
import { setSessionContext } from '../shared/api/sessionContext'
import { openLocalDatabase } from '../shared/storage/localDatabase'
import { saveSnapshot } from '../shared/storage/snapshotCache'
import type { SessionScope } from '../shared/types/account'
import type { Mission } from '../shared/types/mission'
import type { MissionCompletion, Reward } from '../shared/types/reward'
import { KairyaBubble } from '../features/kairya'
import { flushPendingEffects } from '../test/flushEffects'
import { requestsTo, routeFetch, type Route } from '../test/fetchRoutes'
import { memoryStorage } from '../test/audioDoubles'
import { renderWithI18n } from '../test/i18n'
import { stubViewport } from '../test/viewport'
import { Headquarters, type HeadquartersHandle } from './Headquarters'
import { HEADQUARTERS_HEADING_ID } from './headings'

/** O progresso que `GET /api/progress` devolve, sem conquista nenhuma por padrao. */
function progressBody(xp: number, level = 1, floor = 0, next = 100): Progress {
  return { xp_total: xp, level, level_floor_xp: floor, next_level_xp: next, achievements: [] }
}

const EMPTY_SUMMARY = {
  focus_seconds_7d: 0,
  focus_seconds_30d: 0,
  missions_completed_7d: 0,
  missions_completed_30d: 0,
  streak: 0,
  flashcards_due: 0,
  flashcards_reviewed_7d: 0,
  flashcards_retention_rate: null,
}

const EMPTY_COSMETICS = {
  equipped_title_code: null,
  equipped_emblem_code: null,
  titles: [],
  emblems: [],
  updated_at: null,
}

const CLEAR_CHECKIN = {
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
}

/**
 * A pagina busca quatro recursos na montagem: ciclo, missoes, progresso e resumo de estudo.
 */
function stubPage(changes: Record<string, Route> = {}) {
  stubViewport('desktop')
  return routeFetch({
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
    'GET /api/progress': () => Response.json(progressBody(20)),
    'GET /api/progress/summary': () => Response.json(EMPTY_SUMMARY),
    'GET /api/progress/cosmetics': () => Response.json(EMPTY_COSMETICS),
    'GET /api/tutoring/check-in': () => Response.json(CLEAR_CHECKIN),
    ...changes,
  })
}

/** Espera os efeitos das features assentarem, para o teste nao terminar no meio de uma atualizacao. */
async function settle() {
  await screen.findByTestId('missions-empty')
  await screen.findByTestId('progress-level')
}

describe('Headquarters', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('em ingles, o cabecalho vem do catalogo', async () => {
    stubPage()

    renderWithI18n(<Headquarters />, { locale: 'en' })

    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading).toHaveTextContent(/^Headquarters — your study dashboard$/)
    // Cada texto preso ao seu lugar no cabecalho: trocar duas chaves irmas reprova.
    expect(heading.nextElementSibling).toHaveTextContent(
      /^What's open, with its deadline and reward\.$/,
    )
    await screen.findByTestId('missions-empty')
  })

  it('anuncia a tela no titulo de nivel 1, em portugues', async () => {
    stubPage()

    renderWithI18n(<Headquarters />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Quartel-General/)
    // Espera os efeitos das features assentarem, para o teste nao terminar no
    // meio de uma atualizacao de estado.
    await screen.findByTestId('missions-empty')
    await screen.findByTestId('progress-level')
  })

  it('compoe a feature de missoes, e nao busca dado por conta propria', async () => {
    const fetchMock = stubPage()

    renderWithI18n(<Headquarters />)

    expect(screen.getByTestId('missions')).toBeInTheDocument()
    await screen.findByTestId('missions-empty')
    await screen.findByTestId('cycle-no-plan')
    await screen.findByTestId('progress-level')
    // Uma ida a rede por recurso: a pagina nao chama a API.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(6))
    expect(requestsTo(fetchMock, 'GET /api/cycle')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'GET /api/progress')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'GET /api/progress/summary')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'GET /api/progress/cosmetics')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'GET /api/tutoring/check-in')).toHaveLength(1)
  })

  it('compoe a missao de hoje acima do quadro de avulsas', async () => {
    stubPage()

    renderWithI18n(<Headquarters />)

    await screen.findByTestId('missions-empty')
    await screen.findByTestId('cycle-no-plan')
    await screen.findByTestId('progress-level')
    expect(
      screen.getByTestId('cycle').compareDocumentPosition(screen.getByTestId('missions')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0)
  })

  it('compõe a coluna de ação (ciclo + missões) em 8 colunas e a de status/dojo em 4 colunas', async () => {
    stubPage()

    renderWithI18n(<Headquarters />)

    await screen.findByTestId('missions-empty')
    await screen.findByTestId('cycle-no-plan')
    await screen.findByTestId('progress-level')

    const actionColumn = screen.getByTestId('hq-action-column')
    const statusColumn = screen.getByTestId('hq-status-column')
    expect(actionColumn).toHaveClass('lg:col-span-8', 'flex', 'flex-col', 'gap-6')
    expect(statusColumn).toHaveClass('lg:col-span-4', 'flex', 'flex-col', 'gap-6')
    expect(actionColumn.parentElement).toHaveClass('lg:grid', 'lg:grid-cols-12', 'lg:gap-6')
    expect(actionColumn).toContainElement(screen.getByTestId('cycle'))
    expect(actionColumn).toContainElement(screen.getByTestId('missions'))
    expect(statusColumn).toContainElement(screen.getByTestId('progress'))
    expect(statusColumn).toContainElement(screen.getByTestId('hq-dojo-banner'))
    expect(statusColumn).toContainElement(screen.getByTestId('study-summary'))
    expect(
      actionColumn.compareDocumentPosition(statusColumn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0)
  })

  it('o titulo de nivel 1 e focavel por programa, com o id combinado com o App', async () => {
    stubPage()

    renderWithI18n(<Headquarters />)

    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading).toHaveAttribute('id', HEADQUARTERS_HEADING_ID)
    expect(heading).toHaveAttribute('tabindex', '-1')
    expect(screen.getByTestId('headquarters')).toBeVisible()
    await screen.findByTestId('missions-empty')
    await screen.findByTestId('progress-level')
  })

  it('o cabeçalho da área usa a cena do QG', async () => {
    stubPage()

    renderWithI18n(<Headquarters />)

    const header = screen.getByRole('heading', { level: 1 }).closest('header')
    expect(header).toHaveClass('area-hero', 'area-hero--hq')
    await settle()
  })

  it('o texto do hero fica sobre um Panel surface, não sobre a imagem', async () => {
    stubPage()

    renderWithI18n(<Headquarters />)

    const heading = screen.getByRole('heading', { level: 1 })
    const panel = heading.closest('[data-elevation]')
    expect(panel).toHaveAttribute('data-elevation', 'surface')
    expect(panel).toHaveTextContent('O que está em aberto, com prazo e recompensa.')
    expect(panel).not.toHaveClass('area-hero')
    await settle()
  })

  it('o h1 continua sendo o primeiro heading', async () => {
    stubPage()

    renderWithI18n(<Headquarters />)

    await settle()
    expect(screen.getAllByRole('heading')[0]).toBe(screen.getByRole('heading', { level: 1 }))
  })

  it('em inglês, o título e a nota vêm do catálogo', async () => {
    stubPage()

    renderWithI18n(<Headquarters />, { locale: 'en' })

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Headquarters — your study dashboard',
    )
    expect(screen.getByText("What's open, with its deadline and reward.")).toBeInTheDocument()
    await settle()
  })

  it('oculta, esconde o Quartel-General sem desmontar', async () => {
    stubPage()

    renderWithI18n(<Headquarters hidden />)

    expect(screen.getByTestId('headquarters')).toHaveAttribute('hidden')
    // Montado: as features buscaram os dados mesmo ocultas.
    await screen.findByTestId('missions-empty')
    await screen.findByTestId('cycle-no-plan')
    await screen.findByTestId('progress-level')
  })

  it('encaminha ref (HeadquartersHandle) para atualizar quadro, ciclo e progresso em silêncio', async () => {
    let xp = 20
    const fetchMock = routeFetch({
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
      'GET /api/progress': () => Response.json(progressBody(xp)),
      'GET /api/progress/summary': () => Response.json(EMPTY_SUMMARY),
      'GET /api/progress/cosmetics': () => Response.json(EMPTY_COSMETICS),
      'GET /api/tutoring/check-in': () => Response.json(CLEAR_CHECKIN),
    })
    const ref = createRef<HeadquartersHandle>()
    renderWithI18n(<Headquarters ref={ref} />)
    await settle()

    xp = 80
    act(() => {
      ref.current?.refresh()
    })

    await waitFor(() => {
      expect(screen.getByTestId('progress-total')).toHaveTextContent('80 XP no total')
    })
    expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
    expect(requestsTo(fetchMock, 'GET /api/cycle')).toHaveLength(2)
    expect(requestsTo(fetchMock, 'GET /api/progress')).toHaveLength(2)
  })

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    'só oculto→visível atualiza, sem carga adicional na montagem (oculta: %s, StrictMode: %s)',
    async (initialHidden, strict) => {
      const fetchMock = stubPage()
      const { rerender } = renderWithI18n(<Headquarters hidden={initialHidden} />, { strict })
      await screen.findByTestId('progress-level')
      await screen.findByTestId('cycle-no-plan')
      const initialCalls = strict ? 2 : 1
      expect(requestsTo(fetchMock, 'GET /api/cycle')).toHaveLength(initialCalls)
      expect(requestsTo(fetchMock, 'GET /api/progress')).toHaveLength(initialCalls)
      rerender(<Headquarters hidden={initialHidden} />)
      if (!initialHidden) rerender(<Headquarters hidden />)
      rerender(<Headquarters hidden />)
      expect(requestsTo(fetchMock, 'GET /api/cycle')).toHaveLength(initialCalls)
      expect(requestsTo(fetchMock, 'GET /api/progress')).toHaveLength(initialCalls)
      await act(async () => rerender(<Headquarters hidden={false} />))
      expect(requestsTo(fetchMock, 'GET /api/cycle')).toHaveLength(initialCalls + 1)
      expect(requestsTo(fetchMock, 'GET /api/progress')).toHaveLength(initialCalls + 1)
      await act(async () => rerender(<Headquarters />))
      expect(requestsTo(fetchMock, 'GET /api/cycle')).toHaveLength(initialCalls + 1)
      expect(requestsTo(fetchMock, 'GET /api/progress')).toHaveLength(initialCalls + 1)
    },
  )

  it('concluir uma avulsa atualiza o painel sem passar por carregando', async () => {
    const avulsa: Mission = {
      id: 21,
      instructions: 'Resolver 5 exercicios de recursao',
      completion_criterion: 'Cinco exercicios corrigidos',
      difficulty: 2,
      estimated_minutes: 45,
      mission_type: 'avulsa',
      day: null,
      deadline: '2026-09-24T00:00:00-03:00',
      state: 'pendente',
      availability: 'disponivel',
      started_at: null,
      completed_at: null,
      xp: 80,
      actual_duration_minutes: null,
      verification: null,
      evidence: null,
      evaluation: null,
      reschedules: [],
    }
    const recompensa: Reward = {
      xp_awarded: 80,
      xp_total: 100,
      level_before: 1,
      level_after: 1,
      achievements_unlocked: [],
    }
    const completion: MissionCompletion = {
      ...avulsa,
      state: 'concluida',
      availability: 'concluida',
      completed_at: '2026-09-24T10:00:00Z',
      verification: 'autodeclarada',
      reward: recompensa,
    }
    stubViewport('desktop')
    // O segundo GET /api/progress (o `refresh` pedido pela conclusao) fica
    // PENDENTE ate o teste resolve-lo -- e enquanto ele esta em voo que a
    // guarda contra "carregando" precisa valer. Sem controlar o instante, a
    // asserção logo apos o clique so prova algo se acontecer ANTES do POST
    // assentar (nada mudou ainda), e a de depois do `waitFor` so olha o
    // estado final -- as duas passam mesmo se o painel passar por
    // "carregando" no meio (mutacao medida: `refresh` chamando `reload`).
    let resolveSegundoProgresso!: (response: Response) => void
    const segundoProgresso = new Promise<Response>((resolve) => {
      resolveSegundoProgresso = resolve
    })
    const fetchMock = routeFetch({
      'GET /api/cycle': () =>
        Response.json({
          today: '2026-09-23',
          mission: null,
          streak: 0,
          days_to_milestone: 7,
          special: null,
          late_daily: null,
        }),
      'GET /api/missions': () => Response.json([avulsa]),
      'GET /api/progress': (_init, call) =>
        call === 1 ? Response.json(progressBody(20)) : segundoProgresso,
      'GET /api/progress/summary': () => Response.json(EMPTY_SUMMARY),
      'GET /api/progress/cosmetics': () => Response.json(EMPTY_COSMETICS),
      'GET /api/tutoring/check-in': () => Response.json(CLEAR_CHECKIN),
      'POST /api/missions/21/complete': () => Response.json(completion),
    })

    renderWithI18n(<Headquarters />)
    const list = await screen.findByTestId('missions-list')
    await screen.findByTestId('cycle-no-plan')
    await screen.findByTestId('progress-level')
    expect(screen.getByTestId('progress-total')).toHaveTextContent('20 XP no total')

    fireEvent.click(await within(list).findByTestId('mission-complete'))

    // O segundo GET /api/progress ja foi pedido (o `refresh` que a conclusao
    // disparou), mas ainda esta em voo -- e e justo AQUI, com ele pendente,
    // que a guarda importa: em SILENCIO, sem "carregando", com o valor
    // antigo ainda na tela.
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET /api/progress')).toHaveLength(2)
    })
    expect(screen.queryByTestId('progress-loading')).toBeNull()
    expect(screen.getByTestId('progress-total')).toHaveTextContent('20 XP no total')

    await act(async () => {
      resolveSegundoProgresso(Response.json(progressBody(100)))
      await segundoProgresso
    })

    expect(screen.getByTestId('progress-total')).toHaveTextContent('100 XP no total')
    expect(screen.queryByTestId('progress-loading')).toBeNull()
  })

  it('concluir a diária também atualiza o painel', async () => {
    const diaria: Mission = {
      id: 22,
      instructions: 'Resolver 5 exercicios de recursao',
      completion_criterion: 'Cinco exercicios corrigidos',
      difficulty: 2,
      estimated_minutes: 45,
      mission_type: 'diaria',
      day: '2026-09-23',
      deadline: '2026-09-24T00:00:00-03:00',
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
    }
    const diariaConcluida: Mission = {
      ...diaria,
      state: 'concluida',
      availability: 'concluida',
      completed_at: '2026-09-23T15:00:00Z',
      verification: 'autodeclarada',
    }
    const recompensa: Reward = {
      xp_awarded: 40,
      xp_total: 60,
      level_before: 1,
      level_after: 1,
      achievements_unlocked: [],
    }
    const completion: MissionCompletion = { ...diariaConcluida, reward: recompensa }
    stubViewport('desktop')
    routeFetch({
      'GET /api/cycle': (_init, call) =>
        Response.json(
          call === 1
            ? {
                today: '2026-09-23',
                mission: diaria,
                streak: 0,
                days_to_milestone: 7,
                special: null,
                late_daily: null,
              }
            : {
                today: '2026-09-23',
                mission: diariaConcluida,
                streak: 1,
                days_to_milestone: 6,
                special: null,
                late_daily: null,
              },
        ),
      'GET /api/missions': () => Response.json([]),
      'GET /api/progress': (_init, call) =>
        Response.json(call === 1 ? progressBody(20) : progressBody(60)),
      'GET /api/progress/summary': () => Response.json(EMPTY_SUMMARY),
      'GET /api/progress/cosmetics': () => Response.json(EMPTY_COSMETICS),
      'GET /api/tutoring/check-in': () => Response.json(CLEAR_CHECKIN),
      'POST /api/missions/22/complete': () => Response.json(completion),
    })

    renderWithI18n(<Headquarters />)
    await screen.findByTestId('mission-item')
    await screen.findByTestId('missions-empty')
    await screen.findByTestId('progress-level')
    expect(screen.getByTestId('progress-total')).toHaveTextContent('20 XP no total')

    fireEvent.click(await within(screen.getByTestId('cycle')).findByTestId('mission-complete'))

    await waitFor(() => {
      expect(screen.getByTestId('progress-total')).toHaveTextContent('60 XP no total')
    })
  })
})

describe('Headquarters: a celebracao da Kairya', () => {
  const base: Mission = {
    id: 31,
    instructions: 'Resolver 5 exercicios de recursao',
    completion_criterion: 'Cinco exercicios corrigidos',
    difficulty: 2,
    estimated_minutes: 45,
    mission_type: 'avulsa',
    day: null,
    deadline: '2026-09-24T00:00:00-03:00',
    state: 'pendente',
    availability: 'disponivel',
    started_at: null,
    completed_at: null,
    xp: 80,
    actual_duration_minutes: null,
    verification: null,
    evidence: null,
    evaluation: null,
    reschedules: [],
  }
  const concluida: Mission = {
    ...base,
    state: 'concluida',
    availability: 'concluida',
    completed_at: '2026-09-23T15:00:00Z',
    verification: 'autodeclarada',
  }

  function stubBoard(
    cycleMission: Mission | null,
    missions: Mission[],
    extra: Record<string, Route>,
  ) {
    stubViewport('desktop')
    routeFetch({
      'GET /api/cycle': () =>
        Response.json({
          today: '2026-09-23',
          mission: cycleMission,
          streak: 0,
          days_to_milestone: 7,
          special: null,
          late_daily: null,
        }),
      'GET /api/missions': () => Response.json(missions),
      'GET /api/progress': () => Response.json(progressBody(20)),
      'GET /api/progress/summary': () => Response.json(EMPTY_SUMMARY),
      'GET /api/progress/cosmetics': () => Response.json(EMPTY_COSMETICS),
      'GET /api/tutoring/check-in': () => Response.json(CLEAR_CHECKIN),
      ...extra,
    })
  }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('concluir a diária que sobe de nível e destrava conquista celebra uma bolha só, com a fala do nível', async () => {
    const reward: Reward = {
      xp_awarded: 40,
      xp_total: 140,
      level_before: 1,
      level_after: 2,
      achievements_unlocked: [
        { code: 'streak_7', title: 'Sequência de 7', description: 'Sete dias seguidos' },
      ],
    }
    const diaria: Mission = { ...base, id: 32, mission_type: 'diaria', day: '2026-09-23' }
    const completion: MissionCompletion = {
      ...diaria,
      state: 'concluida',
      availability: 'concluida',
      completed_at: '2026-09-23T15:00:00Z',
      verification: 'autodeclarada',
      reward,
    }
    stubBoard(diaria, [], { 'POST /api/missions/32/complete': () => Response.json(completion) })

    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
    )
    await settle()
    fireEvent.click(await within(screen.getByTestId('cycle')).findByTestId('mission-complete'))

    const bubble = await screen.findByRole('figure', { name: 'Kairya' })
    expect(bubble).toHaveAttribute('data-tone', 'celebrating')
    expect(bubble).toHaveTextContent('Você construiu isso, dia após dia.')
    expect(bubble).toHaveTextContent('Subiu para o nível 2!')
    // O reducer guarda so a celebracao de maior prioridade (D2): a legenda da
    // conquista nao entra na bolha; ela aparece no anuncio da recompensa.
    expect(bubble).not.toHaveTextContent('Conquista:')
    expect(await screen.findByTestId('reward')).toHaveTextContent('Conquista: Uma semana inteira')
  })

  it('concluir uma avulsa sem reward celebra só a missão, sem erro no console', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    stubBoard(null, [base], {
      'POST /api/missions/31/complete': () => Response.json(concluida),
    })

    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
    )
    const list = await screen.findByTestId('missions-list')
    await screen.findByTestId('progress-level')
    fireEvent.click(await within(list).findByTestId('mission-complete'))

    const bubble = await screen.findByRole('figure', { name: 'Kairya' })
    expect(bubble).toHaveTextContent('Feito. Isso é treino de verdade.')
    expect(bubble).not.toHaveTextContent(/Subiu para o nível|Conquista:/)
    expect(erro).not.toHaveBeenCalled()
  })

  it('avaliação que não atende deixa a Kairya preocupada, com a fala dela', async () => {
    const comEvidencia: Mission = {
      ...concluida,
      verification: 'com_evidencia',
      evidence: { text: 'Resolvi os exercicios.', link: null },
    }
    stubBoard(null, [comEvidencia], {
      'POST /api/missions/31/evaluation': () =>
        Response.json({
          evaluation: {
            state: 'concluida',
            verdict: 'nao_atende',
            feedback: 'Faltou o ultimo exercicio.',
            error_code: null,
            model: 'm',
            finished_at: '2026-09-23T12:00:00Z',
          },
          reward: null,
        }),
    })

    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
    )
    await screen.findByTestId('missions-list')
    await screen.findByTestId('progress-level')
    fireEvent.click(await screen.findByRole('button', { name: 'Pedir avaliação da Kairya' }))

    const bubble = await screen.findByRole('figure', { name: 'Kairya' })
    expect(bubble).toHaveAttribute('data-tone', 'concerned')
    expect(bubble).toHaveTextContent('Ainda não atende. Vamos olhar juntos o que falta?')
  })
})

describe('Headquarters: saudação do dia', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const MORNING = () => new Date('2026-11-10T12:00:00Z')
  const NEXT_DAY = () => new Date('2026-11-11T12:00:00Z')

  /** Ciclo sem plano, com a sequência pedida por leitura (a última se repete). */
  function stubCycle(streaks: readonly number[]) {
    stubViewport('desktop')
    return routeFetch({
      'GET /api/cycle': (_init, call) =>
        Response.json({
          today: '2026-11-10',
          mission: null,
          streak: streaks[Math.min(call, streaks.length) - 1],
          days_to_milestone: 7,
          special: null,
          late_daily: null,
        }),
      'GET /api/missions': () => Response.json([]),
      'GET /api/progress': () => Response.json(progressBody(20)),
      'GET /api/progress/summary': () => Response.json(EMPTY_SUMMARY),
      'GET /api/progress/cosmetics': () => Response.json(EMPTY_COSMETICS),
      'GET /api/tutoring/check-in': () => Response.json(CLEAR_CHECKIN),
    })
  }

  /**
   * A bolha da saudação sai de um efeito, depois do commit que traz o ciclo.
   * Espera o ciclo (o dado observável), descarrega os efeitos desse commit e só
   * então espera a bolha: a cadeia efeito -> estado -> efeito não paga, uma a
   * uma, as tarefas do Scheduler, e o teste não depende da velocidade dele.
   */
  async function findGreeting() {
    await screen.findByTestId('cycle-today')
    flushPendingEffects()
    return screen.findByRole('figure', { name: 'Kairya' })
  }

  function presence(clock: () => Date, storage: Storage | null) {
    return { presence: { greeting: true, clock, storage, random: () => 0 } }
  }

  it('saúda de manhã, anuncia a fala e grava o dia', async () => {
    stubCycle([3])
    const storage = memoryStorage()

    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
      presence(MORNING, storage),
    )

    const bubble = await findGreeting()
    expect(bubble).toHaveTextContent('Bom dia. Qual é o primeiro passo de hoje?')
    expect(screen.getByTestId('kairya-announcement')).toHaveTextContent(
      'Bom dia. Qual é o primeiro passo de hoje?',
    )
    expect(storage.getItem('kairyaquest.lastGreeting')).toBe('2026-11-10')
    await settle()
  })

  it.each([
    { hour: '15:00Z', text: 'Boa tarde. Bom te ver. O que cabe agora?' },
    { hour: '21:00Z', text: 'Boa noite. Bom te ver. Qual é o passo de hoje?' },
  ])('a saudação segue o período pelo relógio ($hour)', async ({ hour, text }) => {
    stubCycle([3])

    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
      presence(() => new Date(`2026-11-10T${hour}`), memoryStorage()),
    )

    expect(await findGreeting()).toHaveTextContent(text)
    await settle()
  })

  it('uma vez por dia: remontar no mesmo dia não saúda, e no dia seguinte saúda', async () => {
    stubCycle([3])
    const storage = memoryStorage()
    const first = renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
      presence(MORNING, storage),
    )
    await findGreeting()
    await settle()
    first.unmount()

    const same = renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
      presence(MORNING, storage),
    )
    await settle()
    // Ausência: só vale depois de o ciclo ter chegado (o `settle` não o espera) e
    // de os efeitos desse commit terem rodado.
    await screen.findByTestId('cycle-today')
    flushPendingEffects()
    expect(screen.queryByRole('figure', { name: 'Kairya' })).toBeNull()
    same.unmount()

    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
      presence(NEXT_DAY, storage),
    )
    expect(await findGreeting()).toHaveTextContent('Bom dia.')
    await settle()
  })

  it('concluir a diária e reler o ciclo não saúdam de novo e lembram a sequência', async () => {
    const diaria: Mission = {
      id: 22,
      instructions: 'Resolver 5 exercicios de recursao',
      completion_criterion: 'Cinco exercicios corrigidos',
      difficulty: 2,
      estimated_minutes: 45,
      mission_type: 'diaria',
      day: '2026-11-10',
      deadline: '2026-11-11T00:00:00-03:00',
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
    }
    const concluida: Mission = {
      ...diaria,
      state: 'concluida',
      availability: 'concluida',
      completed_at: '2026-11-10T15:00:00Z',
      verification: 'autodeclarada',
    }
    const reward: Reward = {
      xp_awarded: 40,
      xp_total: 60,
      level_before: 1,
      level_after: 1,
      achievements_unlocked: [],
    }
    stubViewport('desktop')
    routeFetch({
      'GET /api/cycle': (_init, call) =>
        Response.json({
          today: '2026-11-10',
          mission: call === 1 ? diaria : concluida,
          streak: call === 1 ? 3 : 4,
          days_to_milestone: 4,
          special: null,
          late_daily: null,
        }),
      'GET /api/missions': () => Response.json([]),
      'GET /api/progress': () => Response.json(progressBody(20)),
      'GET /api/progress/summary': () => Response.json(EMPTY_SUMMARY),
      'GET /api/progress/cosmetics': () => Response.json(EMPTY_COSMETICS),
      'GET /api/tutoring/check-in': () => Response.json(CLEAR_CHECKIN),
      'POST /api/missions/22/complete': () => Response.json({ ...concluida, reward }),
    })
    const storage = memoryStorage()
    const setItem = vi.spyOn(storage, 'setItem')

    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
      presence(MORNING, storage),
    )
    await findGreeting()
    fireEvent.click(await within(screen.getByTestId('cycle')).findByTestId('mission-complete'))

    await waitFor(() => {
      expect(storage.getItem('kairyaquest.lastStreak')).toBe('4')
    })
    const greetingWrites = setItem.mock.calls.filter(([key]) => key === 'kairyaquest.lastGreeting')
    expect(greetingWrites).toHaveLength(1)
  })

  it('sequência zerada depois de uma sequência: fala de retorno, preocupada', async () => {
    stubCycle([0])
    const storage = memoryStorage({
      'kairyaquest.lastStreak': '3',
      'kairyaquest.lastGreeting': '2026-11-09',
    })

    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
      presence(MORNING, storage),
    )

    const bubble = await findGreeting()
    expect(bubble).toHaveTextContent(
      'A sequência zerou. O que você aprendeu, não. Vamos de novo hoje?',
    )
    expect(bubble).toHaveAttribute('data-tone', 'concerned')
    await settle()
  })

  it('storage que lança: saúda uma vez e não quebra', async () => {
    stubCycle([3])
    const storage = memoryStorage()
    vi.spyOn(storage, 'getItem').mockImplementation(() => {
      throw new DOMException('bloqueado', 'SecurityError')
    })
    vi.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new DOMException('cota', 'QuotaExceededError')
    })

    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
      presence(MORNING, storage),
    )

    expect(await findGreeting()).toHaveTextContent('Bom dia.')
    await settle()
  })

  it('storage nulo: saúda e não lança', async () => {
    stubCycle([3])

    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
      presence(MORNING, null),
    )

    expect(await findGreeting()).toHaveTextContent('Bom dia.')
    await settle()
  })

  it('valor inválido na chave da saudação conta como sem registro', async () => {
    stubCycle([3])
    const storage = memoryStorage({ 'kairyaquest.lastGreeting': 'lixo' })

    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters />
      </>,
      presence(MORNING, storage),
    )

    expect(await findGreeting()).toHaveTextContent('Bom dia.')
    expect(storage.getItem('kairyaquest.lastGreeting')).toBe('2026-11-10')
    await settle()
  })

  it('renderiza o banner dojo com lantern-still.webp sob movimento reduzido e glow apenas sob motion-safe', async () => {
    stubPage()
    renderWithI18n(<Headquarters />)
    await settle()

    const banner = screen.getByTestId('hq-dojo-banner')
    const img = within(banner).getByRole('img', {
      name: 'Lanterna de foco 3D do dojo iluminada em âmbar',
    })
    expect(img).toHaveAttribute('src', '/art/focus/lantern-still.webp')
    expect(within(banner).getByTestId('hq-dojo-lantern-frame')).toHaveClass(
      'motion-safe:shadow-glow-lantern',
    )
  })

  it('renderiza <video> com lantern-loop.webm no banner dojo quando movimento reduzido está desligado', async () => {
    stubPage()
    vi.stubGlobal('matchMedia', (query: string) => ({
      media: query,
      matches: query === '(min-width: 1024px)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    renderWithI18n(<Headquarters />)
    await settle()

    const banner = screen.getByTestId('hq-dojo-banner')
    const video = banner.querySelector('video')
    expect(video).not.toBeNull()
    expect(video).toHaveAttribute('poster', '/art/focus/lantern-still.webp')
    expect(video).toHaveAttribute('aria-label', 'Lanterna de foco 3D do dojo iluminada em âmbar')
    expect(video?.querySelector('source')).toHaveAttribute('src', '/art/focus/lantern-loop.webm')
  })

  it('foca a missao prioritaria quando acionada pelo banner de check-in e exibe selo equipado', async () => {
    const missao: Mission = {
      id: 41,
      instructions: 'Revisar grafos direcionados',
      completion_criterion: 'Resumo escrito',
      difficulty: 2,
      estimated_minutes: 30,
      mission_type: 'avulsa',
      day: null,
      deadline: '2026-09-24T00:00:00-03:00',
      state: 'pendente',
      availability: 'disponivel',
      started_at: null,
      completed_at: null,
      xp: 50,
      actual_duration_minutes: null,
      verification: null,
      evidence: null,
      evaluation: null,
      reschedules: [],
    }
    routeFetch({
      'GET /api/cycle': () =>
        Response.json({
          today: '2026-09-23',
          mission: null,
          streak: 0,
          days_to_milestone: 7,
          special: null,
          late_daily: null,
        }),
      'GET /api/missions': () => Response.json([missao]),
      'GET /api/progress': () => Response.json(progressBody(20)),
      'GET /api/progress/summary': () => Response.json(EMPTY_SUMMARY),
      'GET /api/progress/cosmetics': () =>
        Response.json({
          equipped_title_code: 'title_initiate',
          equipped_emblem_code: 'emblem_lantern_seed',
          titles: [],
          emblems: [],
          updated_at: null,
        }),
      'GET /api/tutoring/check-in': () =>
        Response.json({
          status: 'active',
          intensity: 'balanced',
          civil_date: '2026-09-23',
          reason_codes: ['upcoming_missions'],
          pending_daily: false,
          overdue_missions_count: 0,
          upcoming_missions_count: 1,
          due_flashcards_count: 0,
          next_mission_id: 41,
          suggested_action: 'resume_mission',
        }),
    })

    renderWithI18n(<Headquarters />)
    expect(await screen.findByTestId('equipped-cosmetic-badge')).toBeVisible()
    const banner = await screen.findByTestId('kairya-checkin-banner')
    const cardHeading = await screen.findByRole('heading', { name: 'Revisar grafos direcionados' })
    cardHeading.tabIndex = -1
    fireEvent.click(within(banner).getByTestId('kairya-checkin-open-mission'))
    expect(cardHeading).toHaveFocus()
  })

  it('a oferta de lembrete entra no banner e leva às preferências', async () => {
    const scope = {
      accountId: '11111111-1111-4111-8111-111111111111',
      sessionId: '22222222-2222-4222-8222-222222222222',
      epoch: 1,
      offlineUntil: '2035-01-01T00:00:00Z',
    }
    setSessionContext({ scope, csrfToken: 'csrf' })
    let checkIn = 'clear'
    const reminders = {
      available: true,
      public_key: 'BA',
      reminder_hour: 19,
      blocked_by: null,
      show_offer: true,
      devices: [],
    }
    const fetcher = stubPage({
      'GET /api/tutoring/check-in': () =>
        Response.json({ ...CLEAR_CHECKIN, status: checkIn, pending_daily: true }),
      'GET /api/me/reminders': () => Response.json(reminders),
      'PATCH /api/me/reminders': () => Response.json({ ...reminders, show_offer: false }),
    })
    const onConfigureReminders = vi.fn()
    const ref = createRef<HeadquartersHandle>()
    renderWithI18n(
      <Headquarters ref={ref} scope={scope} onConfigureReminders={onConfigureReminders} />,
    )
    await waitFor(() => expect(requestsTo(fetcher, 'GET /api/tutoring/check-in')).toHaveLength(1))
    await act(async () => undefined)
    expect(requestsTo(fetcher, 'GET /api/me/reminders')).toHaveLength(0)

    checkIn = 'active'
    act(() => ref.current?.refresh())
    const banner = await screen.findByTestId('kairya-checkin-banner')
    fireEvent.click(await within(banner).findByRole('button', { name: 'Configurar' }))
    expect(onConfigureReminders).toHaveBeenCalledOnce()
    setSessionContext({ scope: null, csrfToken: null })
  })

  // O leitor do check-in recusa 1.5 antes de a faixa existir: ver `responses.test.ts`.
  it.each([0, -1])(
    'ignora missionId fora da faixa inteira positiva (%s) sem focar cartao',
    async (badMissionId) => {
      const missao: Mission = {
        id: 41,
        instructions: 'Revisar grafos direcionados',
        completion_criterion: 'Resumo escrito',
        difficulty: 2,
        estimated_minutes: 30,
        mission_type: 'avulsa',
        day: null,
        deadline: '2026-09-24T00:00:00-03:00',
        state: 'pendente',
        availability: 'disponivel',
        started_at: null,
        completed_at: null,
        xp: 50,
        actual_duration_minutes: null,
        verification: null,
        evidence: null,
        evaluation: null,
        reschedules: [],
      }
      routeFetch({
        'GET /api/cycle': () =>
          Response.json({
            today: '2026-09-23',
            mission: null,
            streak: 0,
            days_to_milestone: 7,
            special: null,
            late_daily: null,
          }),
        'GET /api/missions': () => Response.json([missao]),
        'GET /api/progress': () => Response.json(progressBody(20)),
        'GET /api/progress/summary': () => Response.json(EMPTY_SUMMARY),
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
            status: 'active',
            intensity: 'balanced',
            civil_date: '2026-09-23',
            reason_codes: ['upcoming_missions'],
            pending_daily: false,
            overdue_missions_count: 0,
            upcoming_missions_count: 1,
            due_flashcards_count: 0,
            next_mission_id: badMissionId,
            suggested_action: 'resume_mission',
          }),
      })

      renderWithI18n(<Headquarters />)
      const banner = await screen.findByTestId('kairya-checkin-banner')
      const cardHeading = await screen.findByRole('heading', {
        name: 'Revisar grafos direcionados',
      })
      cardHeading.tabIndex = -1
      fireEvent.click(within(banner).getByTestId('kairya-checkin-open-mission'))
      expect(cardHeading).not.toHaveFocus()
    },
  )
})

describe('Headquarters: leitura offline por snapshot', () => {
  const scopeHq: SessionScope = {
    accountId: '33333333-3333-4333-8333-333333333333',
    sessionId: '44444444-4444-4444-8444-444444444444',
    epoch: 1,
    offlineUntil: '2035-01-01T00:00:00Z',
  }

  afterEach(() => {
    setSessionContext({ scope: null, csrfToken: null })
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('salva snapshot online com scope, exibe snapshot em modo leitura quando offline ou erro de rede e recupera ao reconectar', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const db = await openLocalDatabase()
    await db.activateSession(scopeHq)
    setSessionContext({ scope: scopeHq, csrfToken: 'csrf-hq-off' })

    const avulsa: Mission = {
      id: 77,
      instructions: 'Revisar árvores AVL',
      completion_criterion: 'Dois exercícios resolvidos',
      difficulty: 3,
      estimated_minutes: 40,
      mission_type: 'avulsa',
      day: null,
      deadline: '2026-09-25T00:00:00-03:00',
      state: 'concluida',
      availability: 'concluida',
      started_at: null,
      completed_at: '2026-09-23T12:00:00Z',
      xp: 90,
      actual_duration_minutes: null,
      verification: null,
      evidence: null,
      evaluation: null,
      reschedules: [],
    }
    const diaria: Mission = {
      ...avulsa,
      id: 78,
      instructions: 'Treino diário de grafos',
      mission_type: 'diaria',
      day: '2026-09-23',
      state: 'pendente',
      availability: 'disponivel',
      completed_at: null,
    }
    const pendente: Mission = {
      ...avulsa,
      id: 79,
      instructions: 'Ler capítulo de heap',
      state: 'pendente',
      availability: 'disponivel',
      completed_at: null,
    }

    let failNetwork = false
    routeFetch({
      'GET /api/cycle': () =>
        failNetwork
          ? Promise.reject(new TypeError('offline'))
          : Response.json({
              today: '2026-09-23',
              mission: diaria,
              streak: 3,
              days_to_milestone: 4,
              special: null,
              late_daily: null,
            }),
      'GET /api/missions': () =>
        failNetwork ? Promise.reject(new TypeError('offline')) : Response.json([avulsa, pendente]),
      'GET /api/progress': () =>
        failNetwork ? Promise.reject(new TypeError('offline')) : Response.json(progressBody(60)),
      'GET /api/progress/summary': () =>
        failNetwork ? Promise.reject(new TypeError('offline')) : Response.json(EMPTY_SUMMARY),
      'GET /api/progress/cosmetics': () =>
        failNetwork ? Promise.reject(new TypeError('offline')) : Response.json(EMPTY_COSMETICS),
      'GET /api/tutoring/check-in': () =>
        failNetwork ? Promise.reject(new TypeError('offline')) : Response.json(CLEAR_CHECKIN),
    })

    const ref = createRef<HeadquartersHandle>()
    const first = renderWithI18n(<Headquarters ref={ref} scope={scopeHq} />)
    await screen.findByText('Revisar árvores AVL')
    await screen.findByTestId('progress-level')
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15))
    })
    first.unmount()

    // Erro de transporte cai no snapshot salvo
    failNetwork = true
    const offlineView = renderWithI18n(<Headquarters ref={ref} scope={scopeHq} />)
    const badge = await screen.findByTestId('offline-snapshot-badge')
    expect(badge).toHaveAttribute('role', 'status')
    expect(badge.textContent).toMatch(/Modo offline · salvo às \d{2}:\d{2}/)
    expect(screen.getByTestId('headquarters-offline-view')).toBeVisible()
    expect(screen.getByText('Treino diário de grafos')).toBeVisible()
    expect(screen.getByText('Revisar árvores AVL')).toBeVisible()
    expect(screen.getByText('Ler capítulo de heap')).toBeVisible()
    expect((await axe.run(offlineView.container)).violations).toEqual([])

    // Enquanto ainda offline, refresh() preserva o snapshot sem desmontar
    const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => {
      ref.current?.refresh()
    })
    expect(screen.getByTestId('offline-snapshot-badge')).toBeVisible()
    onlineSpy.mockRestore()

    // Reconecta e recupera via refresh()
    failNetwork = false
    act(() => {
      ref.current?.refresh()
    })
    await waitFor(() => expect(screen.queryByTestId('offline-snapshot-badge')).toBeNull())
    offlineView.unmount()

    // Snapshot com lista vazia e cycle.mission === null + navigator.onLine === false
    await saveSnapshot(
      scopeHq,
      'headquarters',
      {
        missions: [],
        cycle: {
          today: '2026-09-23',
          mission: null,
          streak: 0,
          days_to_milestone: 7,
          special: null,
          late_daily: null,
        },
        progress: progressBody(0),
        summary: EMPTY_SUMMARY,
        cosmetics: EMPTY_COSMETICS,
      },
      '2026-12-07T12:00:00.000Z',
    )
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const navOffline = renderWithI18n(<Headquarters scope={scopeHq} />)
    expect(await screen.findByTestId('offline-snapshot-badge')).toBeVisible()
    expect(screen.getByText('Nenhuma missão registrada neste estado salvo.')).toBeVisible()
    expect(screen.getByText('Sem missão diária registrada para este dia.')).toBeVisible()
    navOffline.unmount()

    // navigator.onLine === false com erro HTTP (sem try/catch) e sem snapshot salvo
    await db.clearOwnerAndQueueRevocation(scopeHq, null)
    await db.activateSession({ ...scopeHq, epoch: 2 })
    const scopeHq2 = { ...scopeHq, epoch: 2 }
    setSessionContext({ scope: scopeHq2, csrfToken: 'csrf-hq-off' })
    const noSnapOffline = renderWithI18n(<Headquarters scope={scopeHq2} />)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15))
    })
    expect(screen.queryByTestId('offline-snapshot-badge')).toBeNull()
    noSnapOffline.unmount()

    // Erro HTTP 500 online nao usa snapshot; snapshot invalido e ignorado
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    routeFetch({
      'GET /api/cycle': () => new Response(null, { status: 500 }),
      'GET /api/missions': () => new Response(null, { status: 500 }),
      'GET /api/progress': () => new Response(null, { status: 500 }),
      'GET /api/progress/summary': () => new Response(null, { status: 500 }),
      'GET /api/progress/cosmetics': () => new Response(null, { status: 500 }),
      'GET /api/tutoring/check-in': () => new Response(null, { status: 500 }),
    })
    const httpErrView = renderWithI18n(<Headquarters scope={scopeHq2} />)
    await screen.findByTestId('missions-error')
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15))
    })
    expect(screen.queryByTestId('offline-snapshot-badge')).toBeNull()
    httpErrView.unmount()

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    for (const invalid of [
      'invalido',
      { missions: 'not-array' },
      { missions: [null] },
      { missions: [], cycle: 'bad' },
      { missions: [], cycle: { today: '2026-09-23', mission: 'bad' } },
      { missions: [], cycle: { today: '2026-09-23', mission: null }, progress: 'bad' },
      {
        missions: [],
        cycle: { today: '2026-09-23', mission: null },
        progress: progressBody(10),
        summary: 'bad',
      },
      {
        missions: [],
        cycle: { today: '2026-09-23', mission: null },
        progress: progressBody(10),
        summary: EMPTY_SUMMARY,
        cosmetics: 'bad',
      },
    ]) {
      await saveSnapshot(scopeHq2, 'headquarters', invalid, '2026-12-07T12:00:00.000Z')
      const badView = renderWithI18n(<Headquarters scope={scopeHq2} />)
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30))
      })
      expect(screen.queryByTestId('offline-snapshot-badge')).toBeNull()
      badView.unmount()
    }

    // Desmontagem antes de syncSnapshot concluir (offline antes/durante IDB e catch abortado)
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const abortOffline = renderWithI18n(<Headquarters scope={scopeHq2} />)
    abortOffline.unmount()
    const abortOfflineDuringIdb = renderWithI18n(<Headquarters scope={scopeHq2} />)
    await Promise.resolve()
    abortOfflineDuringIdb.unmount()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    const rejectSlowCycles: Array<(err: Error) => void> = []
    routeFetch({
      'GET /api/cycle': () =>
        new Promise<Response>((_res, rej) => {
          rejectSlowCycles.push(rej)
        }),
      'GET /api/missions': () => Response.json([]),
      'GET /api/progress': () => Response.json(progressBody(10)),
      'GET /api/progress/summary': () => Response.json(EMPTY_SUMMARY),
      'GET /api/progress/cosmetics': () => Response.json(EMPTY_COSMETICS),
      'GET /api/tutoring/check-in': () => Response.json(CLEAR_CHECKIN),
    })
    const abortCatch = renderWithI18n(<Headquarters scope={scopeHq2} />)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    abortCatch.unmount()
    for (const rej of rejectSlowCycles) {
      rej(new DOMException('Aborted', 'AbortError'))
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })

    // Desmontagem apos erro de transporte enquanto loadSnapshot ainda le o IndexedDB
    await saveSnapshot(
      scopeHq2,
      'headquarters',
      {
        missions: [],
        cycle: {
          today: '2026-09-23',
          mission: null,
          streak: 0,
          days_to_milestone: 7,
          special: null,
          late_daily: null,
        },
        progress: progressBody(0),
        summary: EMPTY_SUMMARY,
        cosmetics: EMPTY_COSMETICS,
      },
      '2026-12-07T12:00:00.000Z',
    )
    routeFetch({
      'GET /api/cycle': () => Promise.reject(new TypeError('offline')),
      'GET /api/missions': () => Promise.reject(new TypeError('offline')),
      'GET /api/progress': () => Promise.reject(new TypeError('offline')),
      'GET /api/progress/summary': () => Promise.reject(new TypeError('offline')),
      'GET /api/progress/cosmetics': () => Promise.reject(new TypeError('offline')),
      'GET /api/tutoring/check-in': () => Promise.reject(new TypeError('offline')),
    })
    const abortDuringFallbackIdb = renderWithI18n(<Headquarters scope={scopeHq2} />)
    await screen.findByTestId('missions-error')
    abortDuringFallbackIdb.unmount()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })

    // Erro 500 com navigator.onLine=false cai no snapshot (linha isTransportError !navigator.onLine)
    await saveSnapshot(
      scopeHq2,
      'headquarters',
      {
        missions: [],
        cycle: {
          today: '2026-09-23',
          mission: null,
          streak: 0,
          days_to_milestone: 7,
          special: null,
          late_daily: null,
        },
        progress: progressBody(0),
        summary: EMPTY_SUMMARY,
        cosmetics: EMPTY_COSMETICS,
      },
      '2026-12-07T12:00:00.000Z',
    )
    let onLineCall = 0
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => {
      onLineCall += 1
      return onLineCall === 1
    })
    routeFetch({
      'GET /api/cycle': () => new Response(null, { status: 500 }),
      'GET /api/missions': () => new Response(null, { status: 500 }),
      'GET /api/progress': () => new Response(null, { status: 500 }),
      'GET /api/progress/summary': () => new Response(null, { status: 500 }),
      'GET /api/progress/cosmetics': () => new Response(null, { status: 500 }),
      'GET /api/tutoring/check-in': () => new Response(null, { status: 500 }),
    })
    const transitionOffline = renderWithI18n(<Headquarters scope={scopeHq2} />)
    expect(await screen.findByTestId('offline-snapshot-badge')).toBeVisible()

    // Ocultar e voltar ao QG já online limpa o snapshot offline e retoma os componentes ao vivo.
    vi.restoreAllMocks()
    routeFetch({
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
      'GET /api/progress': () => Response.json(progressBody(0)),
      'GET /api/progress/summary': () => Response.json(EMPTY_SUMMARY),
      'GET /api/progress/cosmetics': () => Response.json(EMPTY_COSMETICS),
      'GET /api/tutoring/check-in': () => Response.json(CLEAR_CHECKIN),
    })
    transitionOffline.rerender(<Headquarters hidden={true} scope={scopeHq2} />)
    transitionOffline.rerender(<Headquarters hidden={false} scope={scopeHq2} />)
    await waitFor(() => expect(screen.queryByTestId('offline-snapshot-badge')).toBeNull())

    // Quando oculto, erros de transporte em /missions vindos de outra área não ativam fallback do QG.
    transitionOffline.rerender(<Headquarters hidden={true} scope={scopeHq2} />)
    routeFetch({
      'GET /api/missions': () => Promise.reject(new TypeError('offline')),
    })
    const { requestJson } = await import('../shared/api/client')
    await expect(requestJson('/missions')).rejects.toBeDefined()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(screen.queryByTestId('offline-snapshot-badge')).toBeNull()
    transitionOffline.unmount()
    db.close()
  })
})
