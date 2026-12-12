import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { readSource } from '../../test/readSource'
import { renderWithI18n } from '../../test/i18n'
import { parseWeeklyProgress } from './weeklyApi'
import { WeeklyFocusBars } from './WeeklyFocusBars'

const { daily_focus: days, period } = parseWeeklyProgress(
  JSON.parse(readSource('../tests/fixtures/weekly_progress.json')),
)

function items() {
  return within(screen.getByRole('list', { name: 'Foco por dia' })).getAllByRole('listitem')
}

describe('WeeklyFocusBars', () => {
  it('diz cada dia por extenso, com o desenho escondido do leitor de tela', () => {
    renderWithI18n(<WeeklyFocusBars days={days} lastDay={period.end} />)

    expect(items().map((item) => item.querySelector('.sr-only')?.textContent)).toEqual([
      'Segunda, 7 de dezembro: 1 h 10 min',
      'Terça, 8 de dezembro: 15 min',
      'Quarta, 9 de dezembro: 40 min',
      'Quinta, 10 de dezembro: 5 min',
      'Sexta, 11 de dezembro: 1 h 10 min',
      'Sábado, 12 de dezembro: ainda não chegou',
      'Domingo, 13 de dezembro: ainda não chegou',
    ])
    for (const item of items()) {
      expect(
        [...item.children].filter((child) => !child.matches('.sr-only, [aria-hidden]')),
      ).toEqual([])
    }
  })

  it('a altura é relativa ao maior dia, e o tempo fica escrito sobre a barra', () => {
    renderWithI18n(<WeeklyFocusBars days={days} lastDay={period.end} />)

    const heights = items().map(
      (item) => within(item).queryByTestId('week-bar')?.style.height ?? null,
    )
    expect(heights[0]).toBe('100%')
    expect(heights[4]).toBe('100%')
    expect(Number.parseFloat(heights[2]!)).toBeCloseTo((40 / 70) * 100)
    // Dia sem foco e dia que ainda não chegou não têm barra nem número.
    expect(heights.slice(5)).toEqual([null, null])
    expect(within(items()[1]!).getByText('15 min')).toBeVisible()
    expect(within(items()[5]!).queryByText(/min/)).toBeNull()
  })

  it('o dia que ainda não chegou tem o rótulo mais apagado; o de hoje, não', () => {
    renderWithI18n(<WeeklyFocusBars days={days} lastDay={period.end} />)
    expect(screen.getByText('sex')).toHaveClass('text-text-primary')
    expect(screen.getByText('sáb')).toHaveClass('text-text-muted')
  })

  it('sem foco em dia nenhum, não divide por zero', () => {
    renderWithI18n(
      <WeeklyFocusBars
        days={days.map(({ date }) => ({ date, focus_minutes: 0 }))}
        lastDay={period.end}
      />,
      { locale: 'en' },
    )
    expect(screen.queryByTestId('week-bar')).toBeNull()
    expect(screen.getByText('Monday, December 7: no focus')).toBeInTheDocument()
  })
})
