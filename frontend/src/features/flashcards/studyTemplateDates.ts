import type { StudyTemplateDay, StudyTemplatePreviewData } from './studyTemplate'

/** O chamador obtém estas semanas e proteções da leitura autoritativa do ciclo. */
export interface StudyTemplatePlanningContext {
  today: string
  weeks: readonly {
    weekStart: string
    mode: 'create' | 'replan'
    preservedDates: readonly string[]
  }[]
}

/** Recorte para confirmação por semana; nunca é um PlanCreate parcial. */
export interface StudyTemplateWeekProposal {
  weekStart: string
  mode: 'create' | 'replan' | null
  status: 'available' | 'outside_window' | 'preserved'
  days: StudyTemplateDay[]
  proposedDays: StudyTemplateDay[]
  preservedDays: StudyTemplateDay[]
}

/** Date é usado somente como calendário UTC, nunca como instante local. */
function civilDate(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
    throw new RangeError('Expected a civil date in YYYY-MM-DD format')
  }
  const date = new Date(0)
  date.setUTCFullYear(
    Number(value.slice(0, 4)),
    Number(value.slice(5, 7)) - 1,
    Number(value.slice(8)),
  )
  date.setUTCHours(12)
  if (date.toISOString().slice(0, 10) !== value) {
    throw new RangeError('Invalid civil date')
  }
  return date
}

function shiftedDate(value: string, days: number): string {
  const date = civilDate(value)
  date.setUTCDate(date.getUTCDate() + days)
  const result = date.toISOString().slice(0, 10)
  civilDate(result)
  return result
}

export function studyTemplateDates(startDate: string): string[] {
  return Array.from({ length: 7 }, (_, offset) => shiftedDate(startDate, offset))
}

/**
 * Sem HTTP, mutação ou corpo de WeeklyPlan: o chamador compõe a proposta
 * completa existente e pede confirmação. A confirmação do servidor revalida
 * janela e proteções; este recorte nunca concede permissão de escrita.
 */
export function studyTemplateWeeks(
  preview: StudyTemplatePreviewData,
  context: StudyTemplatePlanningContext,
): StudyTemplateWeekProposal[] {
  const today = civilDate(context.today)
  const currentMonday = civilDate(
    shiftedDate(context.today, -((today.getUTCDay() + 6) % 7)),
  ).getTime()
  for (const week of context.weeks) {
    if (civilDate(week.weekStart).getUTCDay() !== 1) {
      throw new RangeError('A study week must start on Monday')
    }
    week.preservedDates.forEach(civilDate)
  }
  const groups = new Map<string, StudyTemplateDay[]>()
  for (const day of preview.days) {
    const weekday = civilDate(day.date).getUTCDay()
    const weekStart = shiftedDate(day.date, -((weekday + 6) % 7))
    const days = groups.get(weekStart) ?? []
    days.push(day)
    groups.set(weekStart, days)
  }
  return Array.from(groups, ([weekStart, days]) => {
    const target = context.weeks.find((week) => week.weekStart === weekStart)
    const weekOffset = civilDate(weekStart).getTime() - currentMonday
    if (target === undefined || (weekOffset !== 0 && weekOffset !== 7 * 24 * 60 * 60 * 1000)) {
      return {
        weekStart,
        mode: null,
        status: 'outside_window',
        days,
        proposedDays: [],
        preservedDays: [],
      }
    }
    const preservedDays = days.filter(
      (day) =>
        day.date < context.today ||
        (day.date === context.today && target.mode === 'replan') ||
        target.preservedDates.includes(day.date),
    )
    const proposedDays = days.filter((day) => !preservedDays.includes(day))
    return {
      weekStart,
      mode: target.mode,
      status: proposedDays.length === 0 ? 'preserved' : 'available',
      days,
      proposedDays,
      preservedDays,
    }
  })
}
