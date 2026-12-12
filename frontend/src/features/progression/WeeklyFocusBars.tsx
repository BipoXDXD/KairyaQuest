import { useId, type ReactElement } from 'react'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import type { DailyFocus } from './weeklyApi'
import { dayText, durationText, shortWeekday } from './weeklyText'

const PERCENT = 100

/**
 * O foco de cada dia, em barras relativas ao maior dia da semana. O leitor de
 * tela recebe uma frase por dia; o desenho inteiro é `aria-hidden`. O tempo fica
 * escrito sobre a barra: sem eixo nem dica de mouse, é ali que ele se lê.
 */
export function WeeklyFocusBars({
  days,
  lastDay,
}: {
  days: readonly DailyFocus[]
  /** O último dia do período; os seguintes ainda não chegaram. */
  lastDay: string
}): ReactElement {
  const t = useT()
  const { locale } = useLocale()
  const titleId = useId()
  const longest = Math.max(...days.map((day) => day.focus_minutes))

  return (
    <div>
      <h3 id={titleId} className="text-sm text-text-muted">
        {t('progression.week.days.title')}
      </h3>
      <ul aria-labelledby={titleId} className="grid grid-cols-7">
        {days.map((day) => (
          <li key={day.date} className="text-center">
            <span className="sr-only">{dayText(t, locale, day, lastDay)}</span>
            <div aria-hidden="true" className="border-b border-border-strong pt-12">
              <div className="flex h-24 items-end">
                {day.focus_minutes > 0 && (
                  <div
                    data-testid="week-bar"
                    className="relative min-h-1 w-full"
                    style={{ height: `${(day.focus_minutes / longest) * PERCENT}%` }}
                  >
                    <span className="absolute inset-x-0 bottom-full pb-1 text-xs leading-tight text-text-muted">
                      {durationText(t, day.focus_minutes)}
                    </span>
                    <div className="absolute inset-y-0 left-1/2 w-6 -translate-x-1/2 rounded-t-ui bg-action-primary" />
                  </div>
                )}
              </div>
            </div>
            <span
              aria-hidden="true"
              className={`block pt-2 text-sm ${day.date > lastDay ? 'text-text-muted' : 'text-text-primary'}`}
            >
              {shortWeekday(day.date, locale)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
