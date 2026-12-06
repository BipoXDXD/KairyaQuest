import { act, fireEvent, screen, within } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActivityProvider } from '../../shared/activity/useActivity'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import type { Mission } from '../../shared/types/mission'
import { KairyaBubble } from '../kairya'
import { fakeAudio, memoryStorage, type FakeAudio } from '../../test/audioDoubles'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { MissionCard } from './MissionCard'
import { MissionList } from './MissionList'
import { useCompletionRegistry } from './useCompletionRegistry'

const emFoco: Mission = {
  id: 31,
  instructions: 'Praticar leitura em voz alta',
  completion_criterion: 'Ler 2 textos sem pausas longas',
  difficulty: 2,
  estimated_minutes: 30,
  mission_type: 'avulsa',
  day: null,
  deadline: '2030-01-05T18:00:00Z',
  state: 'em_andamento',
  availability: 'disponivel',
  started_at: '2026-10-01T12:00:00Z',
  completed_at: null,
  xp: 40,
  actual_duration_minutes: null,
  verification: null,
  evidence: null,
  evaluation: null,
  reschedules: [],
  focus: {
    state: 'running',
    accumulated_seconds: 65,
    active_started_at: '2026-10-01T12:05:00Z',
  },
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('MissionCard -- timer de foco ao vivo e pausa/retomada', () => {
  it('exibe cronômetro ao vivo, pausa e retoma mantendo acessibilidade', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T12:05:10Z'))

    const pausedMission: Mission = {
      ...emFoco,
      focus: { state: 'paused', accumulated_seconds: 75, active_started_at: null },
    }
    const resumedMission: Mission = {
      ...emFoco,
      focus: {
        state: 'running',
        accumulated_seconds: 75,
        active_started_at: '2026-10-01T12:05:10Z',
      },
    }

    const fetchMock = routeFetch({
      'GET /api/missions': () => Response.json([emFoco]),
      'POST /api/missions/31/focus/pause': () => Response.json(pausedMission),
      'POST /api/missions/31/focus/resume': () => Response.json(resumedMission),
    })

    const elements: FakeAudio[] = []
    const view = renderWithI18n(
      <>
        <KairyaBubble />
        <MissionList />
      </>,
      {
        audio: {
          storage: memoryStorage({
            'kairyaquest.soundInvite': '1',
            'kairyaquest.sound': JSON.stringify({ voice: true, sfx: true }),
          }),
          createElement: () => {
            const el = fakeAudio()
            elements.push(el)
            return el
          },
        },
      },
    )
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByTestId('mission-focus-timer')).toHaveTextContent('01:15')
    expect(screen.getByTestId('mission-focus-badge')).toHaveTextContent('Em foco')

    // Avança 2 segundos no relógio
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(screen.getByTestId('mission-focus-timer')).toHaveTextContent('01:17')

    // Pausa o foco
    await act(async () => {
      fireEvent.click(screen.getByTestId('mission-focus-pause'))
      await Promise.resolve()
    })
    expect(screen.getByTestId('mission-focus-badge')).toHaveTextContent('Em pausa')
    expect(screen.getByTestId('mission-focus-status')).toHaveTextContent('Cronômetro pausado.')
    expect(screen.getByTestId('mission-focus-resume')).toBeVisible()
    expect(jsonBody(requestsTo(fetchMock, 'POST /api/missions/31/focus/pause')[0])).toEqual({
      operation_id: expect.any(String),
    })
    expect(elements.some((el) => el.src.endsWith('/audio/sfx/focus_chime.mp3'))).toBe(true)
    expect(elements.some((el) => el.src.endsWith('/audio/pt-BR/focus_paused_1.mp3'))).toBe(true)

    // Retoma o foco
    await act(async () => {
      fireEvent.click(screen.getByTestId('mission-focus-resume'))
      await Promise.resolve()
    })
    expect(screen.getByTestId('mission-focus-badge')).toHaveTextContent('Em foco')
    expect(screen.getByTestId('mission-focus-status')).toHaveTextContent('Cronômetro retomado.')
    expect(elements.some((el) => el.src.endsWith('/audio/pt-BR/focus_resumed_1.mp3'))).toBe(true)

    vi.useRealTimers()
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('mostra erro de retry em falha de rede e botão de atualizar em conflito 409', async () => {
    let pauseBehavior: 'pending' | 'network' | 'conflict' = 'pending'
    let resolvePause!: (res: Response) => void
    const pausedMission: Mission = {
      ...emFoco,
      focus: { state: 'paused', accumulated_seconds: 65, active_started_at: null },
    }
    let getCalls = 0
    routeFetch({
      'GET /api/missions': () => {
        getCalls++
        return Response.json([getCalls === 1 ? emFoco : pausedMission])
      },
      'POST /api/missions/31/focus/pause': () => {
        if (pauseBehavior === 'pending') {
          return new Promise<Response>((resolve) => {
            resolvePause = resolve
          })
        }
        if (pauseBehavior === 'network') return Promise.reject(new TypeError('offline'))
        return Response.json({ code: 'transicao_ilegal', detail: 'stale' }, { status: 409 })
      },
    })

    renderWithI18n(<MissionList />)
    const pauseBtn = await screen.findByTestId('mission-focus-pause')

    fireEvent.click(pauseBtn)
    expect(screen.getByTestId('mission-focus-pause')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('mission-focus-pause')).toHaveTextContent(/Pausando/)

    await act(async () => {
      resolvePause(Response.json({ detail: 'err' }, { status: 500 }))
    })
    expect(await screen.findByTestId('mission-focus-error')).toHaveTextContent(
      /Não foi possível confirmar/,
    )
    expect(screen.getByTestId('mission-focus-pause')).toHaveTextContent(/Tentar de novo/)

    // Conflito 409 mostra botão de recarga do foco
    pauseBehavior = 'conflict'
    await act(async () => {
      fireEvent.click(screen.getByTestId('mission-focus-pause'))
    })
    const reloadBtn = await screen.findByTestId('mission-focus-reload')
    expect(screen.getByTestId('mission-focus-error')).toHaveTextContent(/mudou no servidor/)

    await act(async () => {
      fireEvent.click(reloadBtn)
    })
    expect(await screen.findByTestId('mission-focus-badge')).toHaveTextContent('Em pausa')
  })

  it('mostra foco registrado em missão concluída com segundos acumulados e ignora clique se ActivityPort recusar', async () => {
    const concluidaComFoco: Mission = {
      ...emFoco,
      id: 32,
      state: 'concluida',
      availability: 'concluida',
      completed_at: '2026-10-01T13:00:00Z',
      focus: { state: 'completed', accumulated_seconds: 300, active_started_at: null },
    }
    const concluidaSemFoco: Mission = {
      ...concluidaComFoco,
      id: 33,
      focus: { state: 'completed', accumulated_seconds: 0, active_started_at: null },
    }
    const idleMission: Mission = {
      ...emFoco,
      id: 34,
      state: 'pendente',
      started_at: null,
      focus: { state: 'idle', accumulated_seconds: 0, active_started_at: null },
    }
    const pausedInFlightTest: Mission = {
      ...emFoco,
      id: 35,
      focus: { state: 'paused', accumulated_seconds: 90, active_started_at: null },
    }
    const runningInFlightTest: Mission = {
      ...emFoco,
      id: 36,
    }

    const fetchMock = routeFetch({
      'GET /api/missions': () =>
        Response.json([
          concluidaComFoco,
          concluidaSemFoco,
          idleMission,
          pausedInFlightTest,
          runningInFlightTest,
        ]),
    })

    const snap: ActivitySnapshot = { revision: 0, busy: false, frozen: false }
    const busyPort: ActivityPort = {
      getSnapshot: () => snap,
      subscribe: () => () => undefined,
      tryStart: () => null,
      tryFreeze: () => null,
    }

    renderWithI18n(
      <ActivityProvider value={busyPort}>
        <MissionList />
      </ActivityProvider>,
    )

    const items = await screen.findAllByTestId('mission-item')
    expect(within(items[0]).getByTestId('mission-focus-badge')).toHaveTextContent('Foco registrado')
    expect(within(items[0]).getByTestId('mission-focus-timer')).toHaveTextContent('05:00')
    expect(within(items[1]).queryByTestId('mission-focus')).toBeNull()
    expect(within(items[2]).queryByTestId('mission-focus')).toBeNull()

    // tryStart() retorna null -> não envia POST (resume e pause)
    fireEvent.click(within(items[3]).getByTestId('mission-focus-resume'))
    expect(requestsTo(fetchMock, 'POST /api/missions/35/focus/resume')).toHaveLength(0)
    fireEvent.click(within(items[4]).getByTestId('mission-focus-pause'))
    expect(requestsTo(fetchMock, 'POST /api/missions/36/focus/pause')).toHaveLength(0)
  })

  it('aborta trava focusFlight se useFocusTimer recusar início por registry expirado', () => {
    let activeFlights = 0
    const snap: ActivitySnapshot = { revision: 0, busy: false, frozen: false }
    const trackingPort: ActivityPort = {
      getSnapshot: () => snap,
      subscribe: () => () => undefined,
      tryStart: () => {
        activeFlights += 1
        return () => {
          activeFlights -= 1
        }
      },
      tryFreeze: () => null,
    }
    const pausedMission: Mission = {
      ...emFoco,
      id: 37,
      focus: { state: 'paused', accumulated_seconds: 90, active_started_at: null },
    }
    function Harness({ mission }: { mission: Mission }) {
      const { registry } = useCompletionRegistry(() => undefined)
      const staleRegistry = { ...registry, isCurrent: () => false }
      return (
        <MissionCard
          mission={mission}
          registry={staleRegistry}
          onReload={() => undefined}
          reloadWaiting={false}
        />
      )
    }

    const r1 = renderWithI18n(
      <ActivityProvider value={trackingPort}>
        <Harness mission={emFoco} />
      </ActivityProvider>,
    )
    fireEvent.click(screen.getByTestId('mission-focus-pause'))
    expect(activeFlights).toBe(0)
    r1.unmount()

    renderWithI18n(
      <ActivityProvider value={trackingPort}>
        <Harness mission={pausedMission} />
      </ActivityProvider>,
    )
    fireEvent.click(screen.getByTestId('mission-focus-resume'))
    expect(activeFlights).toBe(0)
  })
})
