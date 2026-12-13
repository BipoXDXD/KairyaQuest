import type { MessageKey } from '../../shared/i18n/catalog'
import type { Locale } from '../../shared/i18n/locale'
import { plural } from '../../shared/i18n/plural'
import type { Translate } from '../../shared/i18n/useT'
import { saoPauloCivilDate } from '../../shared/lib/deadline'
import { formatterPerLocale } from '../../shared/lib/formatterPerLocale'
import { formatSnapshotTime } from '../../shared/storage/snapshotCache'
import type { DailyFocus, WeeklyAttention, WeeklyPeriod, WeeklyQuizResults } from './weeklyApi'

export type WeeklyMetric = 'focus' | 'missions' | 'cards' | 'retention'

const MINUTES_PER_HOUR = 60

// Datas civis: montadas e formatadas em UTC, para nenhum fuso trocar o dia.
const dayOfMonth = formatterPerLocale({ timeZone: 'UTC', day: 'numeric', month: 'long' })
const monthName = formatterPerLocale({ timeZone: 'UTC', month: 'long' })
const longWeekday = formatterPerLocale({ timeZone: 'UTC', weekday: 'long' })
const briefWeekday = formatterPerLocale({ timeZone: 'UTC', weekday: 'short' })

const saoPauloTime = formatterPerLocale({
  timeZone: 'America/Sao_Paulo',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function civil(date: string): Date {
  return new Date(`${date}T12:00:00Z`)
}

/** "segunda", e não "segunda-feira": o nome do dia como se fala. */
function weekdayName(date: string, locale: Locale): string {
  return longWeekday(locale).format(civil(date)).replace('-feira', '')
}

/** "seg", sem o ponto da abreviação. */
export function shortWeekday(date: string, locale: Locale): string {
  return briefWeekday(locale).format(civil(date)).replace('.', '')
}

/** Só a hora, se a cópia é de hoje em São Paulo; de outro dia, a data e a hora de lá. */
export function savedCopyText(
  t: Translate,
  locale: Locale,
  savedAt: string,
  now: Date = new Date(),
): string {
  const day = saoPauloCivilDate(savedAt)
  if (day === saoPauloCivilDate(now.toISOString())) {
    return t('shell.offlineSnapshot.badge', { time: formatSnapshotTime(savedAt, locale) })
  }
  return t('progression.week.savedOn', {
    date: dayOfMonth(locale).format(civil(day)),
    time: saoPauloTime(locale).format(new Date(savedAt)),
  })
}

export function durationText(t: Translate, minutes: number): string {
  const hours = Math.floor(minutes / MINUTES_PER_HOUR)
  const rest = minutes % MINUTES_PER_HOUR
  if (hours === 0) return t('progression.week.duration.minutes', { minutes: rest })
  if (rest === 0) return t('progression.week.duration.hours', { hours })
  return t('progression.week.duration.hoursMinutes', { hours, minutes: rest })
}

export function totalText(
  t: Translate,
  locale: Locale,
  metric: WeeklyMetric,
  value: number | null,
): string {
  if (value === null) return t('progression.week.retention.none')
  if (metric === 'focus') return durationText(t, value)
  if (metric === 'retention') return t('progression.week.retention.value', { percent: value })
  return value.toLocaleString(locale)
}

const DECREASE: Readonly<Record<WeeklyMetric, MessageKey>> = {
  focus: 'progression.week.difference.less',
  missions: 'progression.week.difference.fewer',
  cards: 'progression.week.difference.fewer',
  retention: 'progression.week.difference.lower',
}

function amountText(t: Translate, locale: Locale, metric: WeeklyMetric, amount: number): string {
  if (metric !== 'retention') return totalText(t, locale, metric, amount)
  const key = plural(locale, amount, {
    one: 'progression.week.points.one',
    other: 'progression.week.points.other',
  })
  return t(key, { count: amount })
}

/** A diferença sempre em texto: a cor nunca diz se subiu ou caiu. */
export function differenceText(
  t: Translate,
  locale: Locale,
  metric: WeeklyMetric,
  now: number | null,
  before: number | null,
): string {
  if (now === null || before === null) return t('progression.week.difference.noBase')
  if (now === before) return t('progression.week.difference.same')
  const amount = amountText(t, locale, metric, Math.abs(now - before))
  return t(now > before ? 'progression.week.difference.more' : DECREASE[metric], { amount })
}

function periodText(t: Translate, locale: Locale, { start, end }: WeeklyPeriod): string {
  const first = civil(start)
  const last = civil(end)
  if (start === end) return dayOfMonth(locale).format(first)
  if (first.getUTCMonth() === last.getUTCMonth()) {
    return t('progression.week.period.sameMonth', {
      start: first.getUTCDate(),
      end: last.getUTCDate(),
      month: monthName(locale).format(first),
    })
  }
  return t('progression.week.period.range', {
    start: dayOfMonth(locale).format(first),
    end: dayOfMonth(locale).format(last),
  })
}

/** "7 a 11 de dezembro, comparada com segunda a sexta da semana anterior". */
export function comparisonText(
  t: Translate,
  locale: Locale,
  period: WeeklyPeriod,
  comparison: WeeklyPeriod,
): string {
  const shown = periodText(t, locale, period)
  const start = weekdayName(comparison.start, locale)
  if (comparison.start === comparison.end) {
    return t('progression.week.comparedWith.day', { period: shown, day: start })
  }
  const end = weekdayName(comparison.end, locale)
  return t('progression.week.comparedWith.range', { period: shown, start, end })
}

/** O dia por extenso, para o leitor de tela; depois de `lastDay` ele ainda não chegou. */
export function dayText(t: Translate, locale: Locale, day: DailyFocus, lastDay: string): string {
  const name = weekdayName(day.date, locale)
  const weekday = name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)
  const date = dayOfMonth(locale).format(civil(day.date))
  if (day.date > lastDay) return t('progression.week.day.future', { weekday, date })
  if (day.focus_minutes === 0) return t('progression.week.day.none', { weekday, date })
  const duration = durationText(t, day.focus_minutes)
  return t('progression.week.day.focus', { weekday, date, duration })
}

/** "2 simulados: 14 certas, 4 parciais e 2 erradas": contagens, nunca nota nem percentual. */
export function quizText(
  t: Translate,
  locale: Locale,
  count: number,
  { correct, partial, wrong }: WeeklyQuizResults,
): string {
  const counted = (value: number, one: MessageKey, other: MessageKey) =>
    t(plural(locale, value, { zero: other, one, other }), { count: value.toLocaleString(locale) })
  return t('progression.week.quizzes', {
    quizzes: counted(count, 'progression.week.quizzes.one', 'progression.week.quizzes.other'),
    correct: counted(
      correct,
      'progression.week.quizCorrect.one',
      'progression.week.quizCorrect.other',
    ),
    partial: counted(
      partial,
      'progression.week.quizPartial.one',
      'progression.week.quizPartial.other',
    ),
    wrong: counted(wrong, 'progression.week.quizWrong.one', 'progression.week.quizWrong.other'),
  })
}

/** O servidor manda o código e a contagem; a frase é da tela. */
export function attentionText(t: Translate, locale: Locale, item: WeeklyAttention): string {
  switch (item.code) {
    case 'overdue_missions':
      return t(
        plural(locale, item.count, {
          one: 'progression.week.attention.overdueMissions.one',
          other: 'progression.week.attention.overdueMissions.other',
        }),
        { count: item.count.toLocaleString(locale) },
      )
    case 'due_flashcards':
      return t(
        plural(locale, item.count, {
          one: 'progression.week.attention.dueFlashcards.one',
          other: 'progression.week.attention.dueFlashcards.other',
        }),
        { count: item.count.toLocaleString(locale) },
      )
    case 'evaluation_needs_work':
      return t(
        item.verdict === 'parcial'
          ? 'progression.week.attention.evaluation.partial'
          : 'progression.week.attention.evaluation.notMet',
        { title: item.title },
      )
  }
}
