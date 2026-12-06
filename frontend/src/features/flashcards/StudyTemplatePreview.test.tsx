import { fireEvent, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithI18n } from '../../test/i18n'
import { flushPendingEffects } from '../../test/flushEffects'
import type { Locale } from '../../shared/i18n/locale'
import { previewStudyTemplate, type StudyTemplateCandidate } from './studyTemplate'
import type { StudyTemplatePlanningContext, StudyTemplateWeekProposal } from './studyTemplateDates'
import { StudyTemplatePreview } from './StudyTemplatePreview'

const context: StudyTemplatePlanningContext = {
  today: '2026-12-06',
  weeks: [
    { weekStart: '2026-11-30', mode: 'create', preservedDates: [] },
    { weekStart: '2026-12-07', mode: 'replan', preservedDates: ['2026-12-08'] },
  ],
}

function Harness({
  locale = 'pt-BR',
  planning = context,
  startDate = '2026-12-06',
}: {
  locale?: Locale
  planning?: StudyTemplatePlanningContext
  startDate?: string
}) {
  const [selected, setSelected] = useState<StudyTemplateCandidate[]>([])
  const [proposal, setProposal] = useState<StudyTemplateWeekProposal | null>(null)
  return (
    <>
      <StudyTemplatePreview
        preview={previewStudyTemplate(startDate, locale)}
        planning={planning}
        onSelectCandidates={setSelected}
        onProposeWeek={setProposal}
      />
      <output aria-label="Cartões para revisão">{JSON.stringify(selected)}</output>
      <output aria-label="Proposta para confirmação">
        {proposal === null ? 'nenhuma' : JSON.stringify(proposal)}
      </output>
      <output aria-label="XP existente">120</output>
    </>
  )
}

afterEach(() => vi.unstubAllGlobals())

describe('prévia de estudo sem efeitos remotos', () => {
  it('permite foco de teclado no exemplo para rolar código comprido sem rolar a página', () => {
    renderWithI18n(<Harness />)
    const day = screen.getByTestId('study-template-day-1')
    fireEvent.click(within(day).getByText('Variáveis, tipos e operadores', { selector: 'span' }))
    const code = within(day).getByText(/pontos = 4/, { selector: 'code' }).parentElement!
    code.focus()
    expect(code).toHaveFocus()
    expect(code.tabIndex).toBe(0)
  })

  it('abre com sete dias e soluções recolhidas, sem criar planos, cartões ou XP', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', (url: string) => {
      requests.push(url)
      throw new Error('Unexpected HTTP')
    })
    renderWithI18n(<Harness />)
    await flushPendingEffects()
    expect(screen.getByRole('heading', { name: 'Programa de sete dias' })).toBeVisible()
    expect(screen.getByText('7 dias · 735 minutos · 14 candidatos a cartão')).toBeVisible()
    expect(screen.getAllByTestId(/study-template-day-/)).toHaveLength(7)
    expect(screen.getByLabelText('Cartões para revisão')).toHaveTextContent('[]')
    expect(screen.getByLabelText('Proposta para confirmação')).toHaveTextContent('nenhuma')
    expect(screen.getByLabelText('XP existente')).toHaveTextContent('120')
    expect(requests).toEqual([])
    const day = screen.getByTestId('study-template-day-1')
    fireEvent.click(within(day).getByText('Variáveis, tipos e operadores', { selector: 'span' }))
    expect(
      within(day).getByText(
        'Classifique os tipos de pontos, bonus, razao, nome e revisado e preveja a saída. Varie razao para 2, mantendo revisado verdadeiro, e nome para Sol; explique o que muda no valor e no tipo.',
      ),
    ).toBeVisible()
    const solution = within(day).getByText('Ver resposta explicada')
    expect(solution.closest('details')).not.toHaveAttribute('open')
    fireEvent.click(solution)
    expect(within(day).getByText('Saída esperada: 3 2 5.0 Lia! True')).toBeVisible()
    expect(requests).toEqual([])
  })

  it('envia só os selecionados com as edições atuais após ação explícita', () => {
    renderWithI18n(<Harness />)
    const first = screen.getByTestId('study-template-day-1')
    fireEvent.click(within(first).getByText('Variáveis, tipos e operadores', { selector: 'span' }))
    const card = within(first).getByRole('group', { name: 'Cartão 1' })
    fireEvent.change(within(card).getByLabelText('Pergunta'), {
      target: { value: '  Quanto é 11 % 3?  ' },
    })
    fireEvent.change(within(card).getByLabelText('Resposta'), {
      target: { value: '  2, o resto.  ' },
    })
    fireEvent.change(within(card).getByLabelText('Assunto'), {
      target: { value: '  Operadores  ' },
    })
    for (const checkbox of screen.getAllByRole('checkbox', { hidden: true }).slice(1))
      fireEvent.click(checkbox)
    expect(screen.getByLabelText('Cartões para revisão')).toHaveTextContent('[]')
    fireEvent.click(screen.getByRole('button', { name: 'Revisar cartões selecionados' }))
    const result = JSON.parse(
      screen.getByLabelText('Cartões para revisão').textContent!,
    ) as StudyTemplateCandidate[]
    expect(result).toEqual([
      {
        id: 'day1-card1',
        question: 'Quanto é 11 % 3?',
        answer: '2, o resto.',
        subject: 'Operadores',
      },
    ])
    expect(screen.getByLabelText('XP existente')).toHaveTextContent('120')
  })

  it('prepara cada semana separada e mantém concluídos fora do recorte proposto', () => {
    renderWithI18n(<Harness />)
    const buttons = screen.getAllByRole('button', { name: /Preparar proposta da semana de/ })
    expect(buttons).toHaveLength(2)
    fireEvent.click(buttons[1])
    const result = JSON.parse(
      screen.getByLabelText('Proposta para confirmação').textContent!,
    ) as StudyTemplateWeekProposal
    expect(result.weekStart).toBe('2026-12-07')
    expect(result.proposedDays.map((day) => day.date)).toEqual([
      '2026-12-07',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
    ])
    expect(result.preservedDays.map((day) => day.date)).toEqual(['2026-12-08'])
    fireEvent.click(buttons[0])
    expect(screen.getByLabelText('Proposta para confirmação')).toHaveTextContent('2026-11-30')
  })

  it('mostra semana fora da janela sem oferecer confirmação nem perder o roteiro', () => {
    renderWithI18n(<Harness startDate="2027-02-01" planning={{ today: '2026-12-06', weeks: [] }} />)
    expect(screen.getByText(/Esta semana continua apenas na prévia/)).toBeVisible()
    expect(screen.queryByRole('button', { name: /Preparar proposta/ })).not.toBeInTheDocument()
    expect(screen.getAllByTestId(/study-template-day-/)).toHaveLength(7)
  })

  it('mostra todos os dias preservados sem ação de replanejar', () => {
    renderWithI18n(
      <Harness startDate="2026-12-07" planning={{ today: '2026-12-13', weeks: context.weeks }} />,
    )
    expect(
      screen.getByText('Nenhum dia deste roteiro pode ser alterado nesta semana.'),
    ).toBeVisible()
    expect(screen.queryByRole('button', { name: /Preparar proposta/ })).not.toBeInTheDocument()
  })

  it('bloqueia seleção vazia e mantém o rascunho para correção', () => {
    renderWithI18n(<Harness />)
    for (const checkbox of screen.getAllByRole('checkbox', { hidden: true }))
      fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: 'Revisar cartões selecionados' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Selecione pelo menos um cartão')
    expect(screen.getByRole('alert')).toHaveTextContent('Remova caracteres inválidos')
    expect(screen.getByLabelText('Cartões para revisão')).toHaveTextContent('[]')
    fireEvent.click(screen.getAllByRole('checkbox', { hidden: true })[0])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each(['', '   ', 'nul\0value', 'a'.repeat(501)])(
    'recusa pergunta inválida e foca o campo sem apagar a edição: %j',
    (value) => {
      renderWithI18n(<Harness />)
      const day = screen.getByTestId('study-template-day-1')
      fireEvent.click(within(day).getByText('Variáveis, tipos e operadores', { selector: 'span' }))
      const question = within(within(day).getByRole('group', { name: 'Cartão 1' })).getByLabelText(
        'Pergunta',
      )
      fireEvent.change(question, { target: { value } })
      fireEvent.click(screen.getByRole('button', { name: 'Revisar cartões selecionados' }))
      expect(screen.getByRole('alert')).toBeVisible()
      expect(question).toHaveFocus()
      expect(question).toHaveValue(value)
      expect(question).toHaveAttribute('aria-invalid', 'true')
      fireEvent.change(question, { target: { value: 'Agora válida' } })
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    },
  )

  it.each([
    ['Resposta', 'a'.repeat(4001)],
    ['Resposta', ''],
    ['Assunto', 'a'.repeat(121)],
    ['Assunto', ''],
  ])('valida %s e abre o dia recolhido para corrigir o campo', (label, value) => {
    renderWithI18n(<Harness />)
    const day = screen.getByTestId('study-template-day-1')
    const control = within(day).getAllByLabelText(label)[0]
    fireEvent.change(control, { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: 'Revisar cartões selecionados' }))
    expect(day).toHaveAttribute('open')
    expect(control).toHaveFocus()
    expect(control).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Cartões para revisão')).toHaveTextContent('[]')
  })

  it('ignora candidato desmarcado inválido e conserva as edições ao preparar uma semana', () => {
    renderWithI18n(<Harness />)
    const day = screen.getByTestId('study-template-day-1')
    fireEvent.click(within(day).getByText('Variáveis, tipos e operadores', { selector: 'span' }))
    const card = within(day).getByRole('group', { name: 'Cartão 1' })
    fireEvent.change(within(card).getByLabelText('Pergunta'), { target: { value: '' } })
    fireEvent.click(within(card).getByRole('checkbox'))
    fireEvent.click(screen.getAllByRole('button', { name: /Preparar proposta/ })[0])
    expect(within(card).getByLabelText('Pergunta')).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'Revisar cartões selecionados' }))
    expect(JSON.parse(screen.getByLabelText('Cartões para revisão').textContent!)).toHaveLength(13)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('separa instâncias, traduz a prévia e renova candidatos quando muda a data', () => {
    const view = renderWithI18n(<Harness locale="en" />, { locale: 'en' })
    expect(screen.getByRole('heading', { name: 'Seven day program' })).toBeVisible()
    const day = screen.getByTestId('study-template-day-1')
    fireEvent.click(within(day).getByText('Variables, types and operators', { selector: 'span' }))
    const question = within(within(day).getByRole('group', { name: 'Card 1' })).getByLabelText(
      'Question',
    )
    fireEvent.change(question, { target: { value: 'My draft' } })
    view.rerender(<Harness locale="en" startDate="2026-12-07" />)
    fireEvent.click(
      within(screen.getByTestId('study-template-day-1')).getByText(
        'Variables, types and operators',
        {
          selector: 'span',
        },
      ),
    )
    expect(screen.queryByDisplayValue('My draft')).not.toBeInTheDocument()
    expect(
      screen.getByDisplayValue('How do // and % differ for positive integers?'),
    ).toBeInTheDocument()
  })

  it('renderiza datas com ano baixo (0099-12-28) sem remapear para 1999', () => {
    renderWithI18n(<Harness startDate="0099-12-28" />)
    expect(
      within(screen.getByTestId('study-template-day-1')).getByText(/segunda-feira, 28\/12/),
    ).toBeVisible()
  })
})
