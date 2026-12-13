import { describe, expect, it } from 'vitest'
import { translate } from '../../shared/i18n/catalog'
import type { Locale } from '../../shared/i18n/locale'
import type { Translate } from '../../shared/i18n/useT'
import type { WeeklyQuizResults } from './weeklyApi'
import {
  attentionText,
  comparisonText,
  dayText,
  differenceText,
  quizText,
  savedCopyText,
  shortWeekday,
  totalText,
  type WeeklyMetric,
} from './weeklyText'

const translator =
  (locale: Locale): Translate =>
  (key, vars) =>
    translate(locale, key, vars)

function renderDifference(
  metric: WeeklyMetric,
  now: number | null,
  before: number | null,
  locale: Locale = 'pt-BR',
): string {
  return differenceText(translator(locale), locale, metric, now, before)
}

describe('savedCopyText', () => {
  // 00:05 de 6 de dezembro em São Paulo; 12:05 em Tóquio, o fuso dos testes.
  const savedAt = '2026-12-06T03:05:00.000Z'

  it.each<[string, string, Locale, string]>([
    ['no mesmo dia', '2026-12-07T02:59:00Z', 'pt-BR', 'Modo offline · salvo às 12:05'],
    ['no mesmo dia', '2026-12-07T02:59:00Z', 'en', 'Offline mode · saved at 12:05'],
    [
      'depois da virada de São Paulo',
      '2026-12-07T03:00:00Z',
      'pt-BR',
      'Modo offline · salvo em 6 de dezembro, às 00:05',
    ],
    [
      'depois da virada de São Paulo',
      '2026-12-07T03:00:00Z',
      'en',
      'Offline mode · saved on December 6 at 00:05',
    ],
  ])('%s (%s, %s)', (_case, now, locale, text) => {
    expect(savedCopyText(translator(locale), locale, savedAt, new Date(now))).toBe(text)
  })

  it('o dia é o de São Paulo, e não o do aparelho', () => {
    // 5 de dezembro às 23:30 em São Paulo; em Tóquio já é dia 6.
    const lateNight = '2026-12-06T02:30:00.000Z'
    expect(
      savedCopyText(translator('pt-BR'), 'pt-BR', lateNight, new Date('2026-12-06T03:05:00Z')),
    ).toBe('Modo offline · salvo em 5 de dezembro, às 23:30')
  })
})

describe('differenceText', () => {
  it.each<[WeeklyMetric, number | null, number | null, string]>([
    ['focus', 200, 160, '+40 min'],
    ['focus', 160, 200, '40 min a menos'],
    ['focus', 200, 70, '+2 h 10 min'],
    ['missions', 5, 5, 'igual'],
    ['missions', 7, 5, '+2'],
    ['cards', 48, 60, '12 a menos'],
    ['cards', 2060, 60, '+2.000'],
    ['retention', 82, 75, '+7 pontos'],
    ['retention', 75, 76, '1 ponto a menos'],
    ['retention', 0, 0, 'igual'],
    ['retention', 82, null, 'sem base para comparar'],
    ['retention', null, 82, 'sem base para comparar'],
  ])('%s: %s contra %s é "%s"', (metric, now, before, text) => {
    expect(renderDifference(metric, now, before)).toBe(text)
  })

  it.each<[WeeklyMetric, number | null, number | null, string]>([
    ['focus', 160, 200, '40 min less'],
    ['missions', 5, 5, 'no change'],
    ['cards', 48, 60, '12 fewer'],
    ['cards', 2060, 60, '+2,000'],
    ['retention', 76, 75, '+1 point'],
    ['retention', 75, 82, '7 points lower'],
    ['retention', 82, null, 'nothing to compare with'],
  ])('em inglês, %s: %s contra %s é "%s"', (metric, now, before, text) => {
    expect(renderDifference(metric, now, before, 'en')).toBe(text)
  })
})

describe('totalText', () => {
  it.each<[WeeklyMetric, number | null, string]>([
    ['focus', 0, '0 min'],
    ['focus', 59, '59 min'],
    ['focus', 60, '1 h'],
    ['focus', 200, '3 h 20 min'],
    ['missions', 5, '5'],
    ['cards', 1234, '1.234'],
    ['retention', 82, '82%'],
    ['retention', 0, '0%'],
    ['retention', null, 'sem revisões'],
  ])('%s: %s vira "%s"', (metric, value, text) => {
    expect(totalText(translator('pt-BR'), 'pt-BR', metric, value)).toBe(text)
  })
})

describe('comparisonText', () => {
  it.each<[Locale, string, string, string, string, string]>([
    [
      'pt-BR',
      '2026-12-07',
      '2026-12-11',
      '2026-11-30',
      '2026-12-04',
      '7 a 11 de dezembro, comparada com segunda a sexta da semana anterior',
    ],
    [
      'pt-BR',
      '2026-11-30',
      '2026-12-06',
      '2026-11-23',
      '2026-11-29',
      '30 de novembro a 6 de dezembro, comparada com segunda a domingo da semana anterior',
    ],
    [
      'pt-BR',
      '2026-12-07',
      '2026-12-07',
      '2026-11-30',
      '2026-11-30',
      '7 de dezembro, comparada com a segunda da semana anterior',
    ],
    [
      'en',
      '2026-12-07',
      '2026-12-11',
      '2026-11-30',
      '2026-12-04',
      'December 7 to 11, compared with Monday to Friday of the week before',
    ],
    [
      'en',
      '2026-11-30',
      '2026-12-06',
      '2026-11-23',
      '2026-11-29',
      'November 30 to December 6, compared with Monday to Sunday of the week before',
    ],
    [
      'en',
      '2026-12-07',
      '2026-12-07',
      '2026-11-30',
      '2026-11-30',
      'December 7, compared with Monday of the week before',
    ],
  ])('%s, %s a %s', (locale, start, end, previousStart, previousEnd, text) => {
    expect(
      comparisonText(
        translator(locale),
        locale,
        { start, end },
        { start: previousStart, end: previousEnd },
      ),
    ).toBe(text)
  })
})

describe('dayText e shortWeekday', () => {
  it.each<[Locale, string, number, string]>([
    ['pt-BR', '2026-12-07', 70, 'Segunda, 7 de dezembro: 1 h 10 min'],
    ['pt-BR', '2026-12-08', 0, 'Terça, 8 de dezembro: sem foco'],
    ['pt-BR', '2026-12-12', 0, 'Sábado, 12 de dezembro: ainda não chegou'],
    ['en', '2026-12-07', 70, 'Monday, December 7: 1 h 10 min'],
    ['en', '2026-12-08', 0, 'Tuesday, December 8: no focus'],
    ['en', '2026-12-12', 0, 'Saturday, December 12: not here yet'],
  ])('%s, %s com %s min: "%s"', (locale, date, focus_minutes, text) => {
    const day = { date, focus_minutes }
    expect(dayText(translator(locale), locale, day, '2026-12-11')).toBe(text)
  })

  it.each<[Locale, string]>([
    ['pt-BR', 'seg ter qua qui sex sáb dom'],
    ['en', 'Mon Tue Wed Thu Fri Sat Sun'],
  ])('os rótulos curtos em %s são "%s"', (locale, text) => {
    const dates = [7, 8, 9, 10, 11, 12, 13].map((day) => `2026-12-${String(day).padStart(2, '0')}`)
    expect(dates.map((date) => shortWeekday(date, locale)).join(' ')).toBe(text)
  })
})

describe('attentionText', () => {
  it.each<[Locale, Parameters<typeof attentionText>[2], string]>([
    ['pt-BR', { code: 'overdue_missions', count: 1 }, '1 missão atrasada'],
    ['pt-BR', { code: 'overdue_missions', count: 2 }, '2 missões atrasadas'],
    ['pt-BR', { code: 'due_flashcards', count: 1 }, '1 cartão para revisar'],
    ['pt-BR', { code: 'due_flashcards', count: 12 }, '12 cartões para revisar'],
    [
      'pt-BR',
      { code: 'evaluation_needs_work', mission_id: 41, title: 'Derivadas', verdict: 'parcial' },
      '“Derivadas” recebeu avaliação parcial',
    ],
    [
      'pt-BR',
      { code: 'evaluation_needs_work', mission_id: 41, title: 'Derivadas', verdict: 'nao_atende' },
      '“Derivadas” não atendeu ao critério',
    ],
    ['pt-BR', { code: 'overdue_missions', count: 1200 }, '1.200 missões atrasadas'],
    ['pt-BR', { code: 'due_flashcards', count: 12345 }, '12.345 cartões para revisar'],
    ['en', { code: 'overdue_missions', count: 1200 }, '1,200 overdue missions'],
    ['en', { code: 'due_flashcards', count: 12345 }, '12,345 cards to review'],
    ['en', { code: 'overdue_missions', count: 1 }, '1 overdue mission'],
    ['en', { code: 'overdue_missions', count: 2 }, '2 overdue missions'],
    ['en', { code: 'due_flashcards', count: 1 }, '1 card to review'],
    ['en', { code: 'due_flashcards', count: 12 }, '12 cards to review'],
    [
      'en',
      { code: 'evaluation_needs_work', mission_id: 41, title: 'Derivatives', verdict: 'parcial' },
      '“Derivatives” received a partial evaluation',
    ],
  ])('%s: %o vira "%s"', (locale, item, text) => {
    expect(attentionText(translator(locale), locale, item)).toBe(text)
  })
})

describe('quizText', () => {
  it.each<[Locale, number, WeeklyQuizResults, string]>([
    [
      'pt-BR',
      2,
      { correct: 14, partial: 4, wrong: 2 },
      '2 simulados: 14 certas, 4 parciais e 2 erradas',
    ],
    [
      'pt-BR',
      1,
      { correct: 1, partial: 1, wrong: 3 },
      '1 simulado: 1 certa, 1 parcial e 3 erradas',
    ],
    [
      'pt-BR',
      1,
      { correct: 4, partial: 0, wrong: 1 },
      '1 simulado: 4 certas, 0 parciais e 1 errada',
    ],
    [
      'pt-BR',
      60,
      { correct: 1200, partial: 0, wrong: 0 },
      '60 simulados: 1.200 certas, 0 parciais e 0 erradas',
    ],
    [
      'pt-BR',
      1,
      { correct: 0, partial: 0, wrong: 5 },
      '1 simulado: 0 certas, 0 parciais e 5 erradas',
    ],
    [
      'en',
      2,
      { correct: 14, partial: 4, wrong: 2 },
      '2 practice tests: 14 correct, 4 partial and 2 wrong',
    ],
    [
      'en',
      1,
      { correct: 1, partial: 1, wrong: 3 },
      '1 practice test: 1 correct, 1 partial and 3 wrong',
    ],
  ])('%s, %i', (locale, count, results, text) => {
    expect(quizText(translator(locale), locale, count, results)).toBe(text)
  })
})
