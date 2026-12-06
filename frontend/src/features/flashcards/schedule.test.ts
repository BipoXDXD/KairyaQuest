import { describe, expect, it } from 'vitest'
import { readSource } from '../../test/readSource'
import { SCHEDULE_VERSION, cardLowerBound, parseUtcInstant, scheduleReview } from './schedule'

interface ScheduleFixture {
  schedule_version: number
  lower_bound: string
  received_at: string
  cases: Array<{
    step: 0 | 1 | 2 | 3 | 4 | 5
    result: 'again' | 'remembered'
    declared_at: string
    expected_step: 0 | 1 | 2 | 3 | 4 | 5
    effective_at: string
    due_at: string
  }>
}

const fixture = JSON.parse(
  readSource('../tests/fixtures/flashcard_schedule_v1.json'),
) as ScheduleFixture

describe('schedule (schedule_version=1)', () => {
  it('mantem paridade integral com todos os vetores de tests/fixtures/flashcard_schedule_v1.json', () => {
    expect(SCHEDULE_VERSION).toBe(fixture.schedule_version)
    expect(fixture.cases.length).toBeGreaterThan(0)

    for (const vector of fixture.cases) {
      const scheduled = scheduleReview({
        step: vector.step,
        lowerBound: fixture.lower_bound,
        result: vector.result,
        declaredAt: vector.declared_at,
        receivedAt: fixture.received_at,
      })

      expect(scheduled).toEqual({
        step: vector.expected_step,
        effective_at: vector.effective_at,
        due_at: vector.due_at,
      })
    }
  })

  it('normaliza instantes com offset de fuso para UTC e preserva fracoes de segundo quando presentes', () => {
    const scheduled = scheduleReview({
      step: 0,
      lowerBound: '2026-12-04T09:00:00-03:00',
      result: 'again',
      declaredAt: '2026-12-04T10:30:00.250-03:00',
      receivedAt: '2026-12-04T15:00:00+00:00',
    })

    expect(scheduled).toEqual({
      step: 0,
      effective_at: '2026-12-04T13:30:00.250Z',
      due_at: '2026-12-04T13:40:00.250Z',
    })
  })

  it('calcula lowerBound como maximo entre created_at e last_reviewed_at', () => {
    expect(
      cardLowerBound({
        created_at: '2026-12-04T10:00:00Z',
        last_reviewed_at: null,
      }),
    ).toBe('2026-12-04T10:00:00Z')

    expect(
      cardLowerBound({
        created_at: '2026-12-04T10:00:00Z',
        last_reviewed_at: '2026-12-04T12:00:00Z',
      }),
    ).toBe('2026-12-04T12:00:00Z')

    expect(
      cardLowerBound({
        created_at: '2026-12-04T15:00:00Z',
        last_reviewed_at: '2026-12-04T12:00:00Z',
      }),
    ).toBe('2026-12-04T15:00:00Z')
  })

  it('recusa etapa fora de 0..5, resultado invalido, instante sem fuso ou recebimento anterior ao historico', () => {
    expect(() => parseUtcInstant('2026-12-04T12:00:00')).toThrow()
    expect(() => parseUtcInstant('2026-02-30T12:00:00Z')).toThrow()

    expect(() =>
      scheduleReview({
        step: -1,
        lowerBound: '2026-12-04T12:00:00Z',
        result: 'remembered',
        declaredAt: '2026-12-04T13:00:00Z',
        receivedAt: '2026-12-04T14:00:00Z',
      }),
    ).toThrow()

    expect(() =>
      scheduleReview({
        step: 6,
        lowerBound: '2026-12-04T12:00:00Z',
        result: 'remembered',
        declaredAt: '2026-12-04T13:00:00Z',
        receivedAt: '2026-12-04T14:00:00Z',
      }),
    ).toThrow()

    expect(() =>
      scheduleReview({
        step: 0,
        lowerBound: '2026-12-04T12:00:00Z',
        result: 'invalid' as 'again',
        declaredAt: '2026-12-04T13:00:00Z',
        receivedAt: '2026-12-04T14:00:00Z',
      }),
    ).toThrow()

    expect(() =>
      scheduleReview({
        step: 0,
        lowerBound: '2026-12-04T14:00:00Z',
        result: 'remembered',
        declaredAt: '2026-12-04T13:00:00Z',
        receivedAt: '2026-12-04T12:00:00Z',
      }),
    ).toThrow()

    expect(() =>
      scheduleReview({
        step: 0,
        lowerBound: '+275760-09-13T00:00:00.000Z',
        result: 'remembered',
        declaredAt: '+275760-09-13T00:00:00.000Z',
        receivedAt: '+275760-09-13T00:00:00.000Z',
      }),
    ).toThrow()
  })
})
