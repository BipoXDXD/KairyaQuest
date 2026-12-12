import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mission } from '../../shared/types/mission'
import { routeFetch } from '../../test/fetchRoutes'
import { createMission, pauseMissionFocus, resumeMissionFocus } from './api'

const mission: Mission = {
  id: 7,
  instructions: 'Ler o capítulo 3',
  completion_criterion: 'Resumo entregue',
  difficulty: 3,
  estimated_minutes: 45,
  mission_type: 'avulsa',
  day: null,
  deadline: '2026-09-20T13:00:00Z',
  state: 'concluida',
  availability: 'concluida',
  started_at: '2026-09-18T14:00:00Z',
  completed_at: '2026-09-18T15:00:00Z',
  xp: 100,
  actual_duration_minutes: 60,
  verification: 'com_evidencia',
  evidence: { text: 'Resumo', link: null },
  evaluation: {
    state: 'concluida',
    verdict: 'atende',
    feedback: 'Bom',
    error_code: null,
    model: 'modelo',
    finished_at: '2026-09-18T15:01:00Z',
  },
  reschedules: [
    {
      previous_deadline: '2026-09-19T13:00:00Z',
      new_deadline: '2026-09-20T13:00:00Z',
      reason: 'dificuldade',
      origin: 'kairya',
      rescheduled_at: '2026-09-18T13:00:00Z',
    },
  ],
  focus: { state: 'completed', accumulated_seconds: 3600, active_started_at: null },
}
const body = {
  instructions: 'Ler o capítulo 3',
  completion_criterion: 'Resumo entregue',
  difficulty: 3,
  estimated_minutes: 45,
  deadline: '2026-09-20T13:00:00Z',
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe.each([
  ['createMission', 'POST /api/missions', () => createMission(body, 'chave')],
  ['pauseMissionFocus', 'POST /api/missions/7/focus/pause', () => pauseMissionFocus(7, 'op')],
  ['resumeMissionFocus', 'POST /api/missions/7/focus/resume', () => resumeMissionFocus(7, 'op')],
] as const)('%s', (_name, route, call) => {
  it('devolve a missão inteira e descarta campo novo', async () => {
    routeFetch({ [route]: () => Response.json({ ...mission, novidade: 1 }) })
    expect(await call()).toEqual(mission)
  })

  it('aceita a missão de um backend anterior ao foco', async () => {
    routeFetch({ [route]: () => Response.json({ ...mission, focus: undefined }) })
    expect((await call()).focus).toBeUndefined()
  })

  it.each([
    ['sem um campo obrigatório', { ...mission, reschedules: undefined }],
    ['com estado desconhecido', { ...mission, state: 'sumida' }],
    ['com o foco quebrado', { ...mission, focus: { state: 'running' } }],
  ])('%s vira erro de formato', async (_case, response) => {
    routeFetch({ [route]: () => Response.json(response) })
    await expect(call()).rejects.toMatchObject({ kind: 'format' })
  })
})
