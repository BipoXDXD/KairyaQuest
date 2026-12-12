import { describe, expect, it } from 'vitest'
import {
  readCheckIn,
  readConfirm,
  readDelta,
  readHistory,
  readReject,
  readStatus,
  readStreamMessage,
} from './responses'

const invalid = expect.objectContaining({ kind: 'format' }) as Error

const action = (kind: string, payload: unknown) => ({
  id: 9,
  kind,
  state: 'proposta',
  payload,
  mission_id: null,
  plan_id: null,
  error_code: null,
})
const message = (actions: unknown[] = []) => ({
  id: 1,
  role: 'tutor',
  content: 'Oi',
  status: 'completa',
  client_message_id: null,
  reply_to_id: 2,
  error_code: null,
  fallback_model: null,
  created_at: '2026-12-12T12:00:00Z',
  actions,
})
const mission = {
  instructions: 'Ler',
  completion_criterion: 'Ler tudo',
  difficulty: 2,
  estimated_minutes: 30,
  deadline: '2026-12-13T12:00:00Z',
}
const day = { instructions: 'a', completion_criterion: 'b', difficulty: 1, estimated_minutes: 5 }
const bonus = { instructions: 'a', completion_criterion: 'b', estimated_minutes: 5 }
const PAYLOADS: [string, Record<string, unknown>][] = [
  ['create_mission', mission],
  [
    'reschedule_mission',
    {
      mission_id: 1,
      new_deadline: mission.deadline,
      previous_deadline: mission.deadline,
      reason: 'dificuldade',
      instructions: 'Ler',
    },
  ],
  [
    'propose_plan',
    {
      week_start: '2026-12-14',
      days: [day],
      bonus,
      mode: 'create',
      preserved_days: ['2026-12-14'],
      special_preserved: false,
    },
  ],
  ['split_mission', { mission_id: 1, mission_instructions: 'Ler', parts: [mission] }],
  ['submit_activity', { mission_id: 1, mission_instructions: 'Ler', evidence_text: 'feito' }],
  ['request_reward_evaluation', { mission_id: 1, mission_instructions: 'Ler' }],
]

describe('respostas da tutoria', () => {
  it.each(PAYLOADS)('lê a proposta %s inteira e aceita campo a mais', (kind, payload) => {
    const value = message([action(kind, payload)])
    expect(readStreamMessage({ ...value, novo: 1 })).toEqual(value)
    expect(readHistory([value])).toEqual([value])
  })

  it.each(PAYLOADS)('no stream, a proposta %s malformada reprova', (kind, payload) => {
    const first = Object.keys(payload)[0]!
    const broken = message([action(kind, { ...payload, [first]: {} })])
    expect(() => readStreamMessage(broken)).toThrowError(invalid)
  })

  it('no histórico, uma proposta malformada não tranca a conversa', () => {
    const [read] = readHistory([message([action('create_mission', {})])])
    expect(read!.actions).toEqual([
      expect.objectContaining({ id: 9, kind: 'unreadable', state: 'proposta' }),
    ])
  })

  it('uma ferramenta que esta versão não conhece passa adiante', () => {
    const value = message([action('tool_do_futuro', { x: 1 })])
    expect(readStreamMessage(value)).toEqual(value)
  })

  it.each([
    null,
    {},
    { ...message(), content: undefined },
    { ...message(), status: 'nova' },
    { ...message(), created_at: 'ontem' },
    { ...message(), actions: null },
  ])('mensagem inválida %# reprova', (value) => {
    expect(() => readStreamMessage(value)).toThrowError(invalid)
    expect(() => readHistory([value])).toThrowError(invalid)
  })

  it('o pedaço de texto exige `text`', () => {
    expect(readDelta({ text: 'a' })).toBe('a')
    expect(() => readDelta({})).toThrowError(invalid)
    expect(() => readDelta(null)).toThrowError(invalid)
  })

  it('a decisão de uma proposta exige a ação, e confere o que a tela mostra', () => {
    const done = { ...action('create_mission', mission), state: 'executada' }
    expect(readReject({ action: done })).toEqual({ action: done })
    expect(() => readReject({})).toThrowError(invalid)
    const evaluation = {
      state: 'concluida',
      verdict: 'atende',
      feedback: 'Boa',
      error_code: null,
      model: 'm',
      finished_at: null,
    }
    const reward = {
      xp_awarded: 5,
      xp_total: 10,
      level_before: 1,
      level_after: 2,
      achievements_unlocked: [],
    }
    expect(readConfirm({ action: done, evaluation, reward })).toEqual({
      action: done,
      evaluation,
      reward,
    })
    expect(readConfirm({ action: done, evaluation: null, reward: null })).toEqual({
      action: done,
      evaluation: null,
      reward: null,
    })
    expect(() => readConfirm({ action: done, reward: { xp_awarded: '5' } })).toThrowError(invalid)
    expect(() => readConfirm(null)).toThrowError(invalid)
  })

  it('estado da Kairya e retomada', () => {
    expect(readStatus({ available: true })).toEqual({ available: true })
    expect(() => readStatus({ available: 'sim' })).toThrowError(invalid)
    const checkIn = {
      status: 'active',
      intensity: 'gentle',
      civil_date: '2026-12-12',
      reason_codes: ['pending_daily'],
      pending_daily: true,
      overdue_missions_count: 0,
      upcoming_missions_count: 0,
      due_flashcards_count: 0,
      next_mission_id: null,
      suggested_action: 'start_daily',
    }
    expect(readCheckIn(checkIn)).toEqual(checkIn)
    expect(() => readCheckIn({ ...checkIn, reason_codes: ['outro'] })).toThrowError(invalid)
    expect(() => readCheckIn({ ...checkIn, next_mission_id: 1.5 })).toThrowError(invalid)
  })
})
