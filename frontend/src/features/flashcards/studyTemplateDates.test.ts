import { describe, expect, it } from 'vitest'
import { studyTemplateDates, studyTemplateWeeks } from './studyTemplateDates'
import { previewStudyTemplate } from './studyTemplate'

describe('datas civis do programa', () => {
  it('mantém domingo e os seis dias seguintes em duas semanas absolutas', () => {
    expect(studyTemplateDates('2026-12-06')).toEqual([
      '2026-12-06',
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
    ])
    expect(studyTemplateDates('2028-02-27')).toContain('2028-02-29')
    expect(studyTemplateDates('0099-12-28').at(-1)).toBe('0100-01-03')
    expect(studyTemplateDates('2026-12-28').at(-1)).toBe('2027-01-03')
  })

  it.each([
    '',
    '2026-2-03',
    '2026-02-29',
    '2026-04-31',
    '0000-01-01',
    '2026-13-01',
    '2026-00-01',
    '2026-01-00',
    '2026-12-06T00:00:00Z',
    '9999-12-26',
  ])('recusa data inválida ou programa fora do calendário: %s', (date) => {
    expect(() => studyTemplateDates(date)).toThrow(RangeError)
  })

  it('agrupa sem fabricar os dias que faltam em cada WeeklyPlan', () => {
    const data = previewStudyTemplate('2026-12-06')
    const before = structuredClone(data)
    const weeks = studyTemplateWeeks(data, {
      today: '2026-12-06',
      weeks: [
        { weekStart: '2026-11-30', mode: 'create', preservedDates: [] },
        { weekStart: '2026-12-07', mode: 'create', preservedDates: [] },
      ],
    })
    expect(weeks.map((week) => [week.weekStart, week.days.map((day) => day.date)])).toEqual([
      ['2026-11-30', ['2026-12-06']],
      [
        '2026-12-07',
        ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'],
      ],
    ])
    expect(weeks[0].proposedDays.map((day) => day.date)).toEqual(['2026-12-06'])
    expect(weeks[0].mode).toBe('create')
    expect(weeks[0].status).toBe('available')
    expect(data).toEqual(before)
  })

  it('preserva passado, hoje e concluídos ao replanejar, sem alterar a origem', () => {
    const data = previewStudyTemplate('2026-12-07')
    const context = {
      today: '2026-12-08',
      weeks: [{ weekStart: '2026-12-07', mode: 'replan' as const, preservedDates: ['2026-12-10'] }],
    }
    const before = structuredClone(context)
    const [week] = studyTemplateWeeks(data, context)
    expect(week.preservedDays.map((day) => day.date)).toEqual([
      '2026-12-07',
      '2026-12-08',
      '2026-12-10',
    ])
    expect(week.proposedDays.map((day) => day.date)).toEqual([
      '2026-12-09',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
    ])
    expect(context).toEqual(before)
  })

  it('na criação nova aceita hoje, mas nunca propõe dias passados ou protegidos', () => {
    const [week] = studyTemplateWeeks(previewStudyTemplate('2026-12-07'), {
      today: '2026-12-08',
      weeks: [{ weekStart: '2026-12-07', mode: 'create', preservedDates: ['2026-12-10'] }],
    })
    expect(week.proposedDays.map((day) => day.date)).toEqual([
      '2026-12-08',
      '2026-12-09',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
    ])
    expect(week.preservedDays.map((day) => day.date)).toEqual(['2026-12-07', '2026-12-10'])
  })

  it('mantém semanas distantes no preview e não as torna proposta aplicável', () => {
    const [week] = studyTemplateWeeks(previewStudyTemplate('2027-02-01'), {
      today: '2026-12-06',
      weeks: [],
    })
    expect(week.status).toBe('outside_window')
    expect(week.mode).toBeNull()
    expect(week.days).toHaveLength(7)
    expect(week.proposedDays).toEqual([])
  })

  it('não aceita uma semana distante mesmo se o chamador a oferecer como alvo', () => {
    const [week] = studyTemplateWeeks(previewStudyTemplate('2027-02-01'), {
      today: '2026-12-06',
      weeks: [{ weekStart: '2027-02-01', mode: 'create', preservedDates: [] }],
    })
    expect(week.status).toBe('outside_window')
    expect(week.proposedDays).toEqual([])
  })

  it('não oferece replanejamento sem nenhum dia editável', () => {
    const [week] = studyTemplateWeeks(previewStudyTemplate('2026-12-07'), {
      today: '2026-12-13',
      weeks: [{ weekStart: '2026-12-07', mode: 'replan', preservedDates: [] }],
    })
    expect(week.status).toBe('preserved')
    expect(week.proposedDays).toEqual([])
    expect(week.preservedDays).toHaveLength(7)
  })

  it('recusa contexto com datas inválidas e semanas que não começam na segunda', () => {
    const data = previewStudyTemplate('2026-12-07')
    expect(() => studyTemplateWeeks(data, { today: 'inválido', weeks: [] })).toThrow(RangeError)
    expect(() =>
      studyTemplateWeeks(data, {
        today: '2026-12-06',
        weeks: [{ weekStart: '2026-12-08', mode: 'create', preservedDates: [] }],
      }),
    ).toThrow(RangeError)
    expect(() =>
      studyTemplateWeeks(data, {
        today: '2026-12-06',
        weeks: [{ weekStart: '2026-12-07', mode: 'replan', preservedDates: ['erro'] }],
      }),
    ).toThrow(RangeError)
  })
})
