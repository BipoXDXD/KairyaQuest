import type { Locale } from '../../shared/i18n/locale'
import { plural } from '../../shared/i18n/plural'
import type { Translate } from '../../shared/i18n/useT'
import type { QuizCounts, QuizMark } from './types'

export const MARKS: readonly QuizMark[] = ['correct', 'partial', 'wrong']

export const MARK_LABEL = {
  correct: 'quiz.mark.correct',
  partial: 'quiz.mark.partial',
  wrong: 'quiz.mark.wrong',
} as const satisfies Record<QuizMark, string>

const COUNT_TEXT = {
  correct: {
    zero: 'quiz.counts.correct.other',
    one: 'quiz.counts.correct.one',
    other: 'quiz.counts.correct.other',
  },
  partial: {
    zero: 'quiz.counts.partial.other',
    one: 'quiz.counts.partial.one',
    other: 'quiz.counts.partial.other',
  },
  wrong: {
    zero: 'quiz.counts.wrong.other',
    one: 'quiz.counts.wrong.one',
    other: 'quiz.counts.wrong.other',
  },
} as const

/** "6 certas", "2 parciais", "2 erradas", nesta ordem. */
export function countTexts(counts: QuizCounts, t: Translate, locale: Locale): string[] {
  return MARKS.map((mark) =>
    t(plural(locale, counts[mark], COUNT_TEXT[mark]), { count: counts[mark] }),
  )
}

export function isBlank(response: string | null): boolean {
  return response === null || response.trim() === ''
}
