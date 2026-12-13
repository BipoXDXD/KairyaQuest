import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { renderWithI18n } from '../../test/i18n'
import { SubjectTree, type SubjectRead } from './index'

function makeSubject(overrides: Partial<SubjectRead> = {}): SubjectRead {
  return {
    id: 1,
    title: 'Base',
    description: '',
    mastery_state: 'not_started',
    prerequisites: [],
    blocked_by: [],
    is_unlocked: true,
    depth: 0,
    linked_missions_count: 0,
    linked_decks_count: 0,
    links: [],
    created_at: '2026-12-07T10:00:00Z',
    updated_at: '2026-12-07T10:00:00Z',
    ...overrides,
  }
}

describe('features/subjects/SubjectTree', () => {
  it('renderiza matéria única sem candidatas a pré-requisitos e confirma arquivamento', async () => {
    const solo = makeSubject({ id: 1, title: 'Única', mastery_state: 'mastered' })
    const onArchive = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const onEdit = vi.fn()

    renderWithI18n(
      <SubjectTree
        subjects={[solo]}
        missions={[]}
        decks={[]}
        disabled={false}
        onEdit={onEdit}
        onArchive={onArchive}
        onSetMastery={vi.fn()}
        onSetPrerequisites={vi.fn()}
        onAddLink={vi.fn()}
        onRemoveLink={vi.fn()}
      />,
    )

    expect(screen.getByText('1 matéria')).toBeVisible()
    fireEvent.click(screen.getByTestId('subject-toggle-prereqs-1'))
    expect(
      screen.getByText('Cadastre outras matérias para poder definir pré-requisitos.'),
    ).toBeVisible()
    fireEvent.click(screen.getByTestId('subject-toggle-prereqs-1'))
    expect(screen.queryByTestId('subject-prereqs-panel-1')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('subject-edit-1'))
    expect(onEdit).toHaveBeenCalledWith(solo)

    // Sem onStartQuiz, clicar no atalho não falha
    fireEvent.click(screen.getByRole('button', { name: 'Fazer simulado de Única' }))

    // Abre diálogo de arquivamento e cancela
    fireEvent.click(screen.getByTestId('subject-archive-1'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // Reabre, primeira confirmação falha (mantém aberto), segunda fecha
    fireEvent.click(screen.getByTestId('subject-archive-1'))
    fireEvent.click(screen.getByRole('button', { name: 'Arquivar matéria' }))
    await waitFor(() => expect(onArchive).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Arquivar matéria' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('agrupa por níveis, exibe bloqueio textual e salva pré-requisitos e vínculos', async () => {
    const s1 = makeSubject({
      id: 1,
      title: 'Cálculo I',
      description: 'Base',
      mastery_state: 'studying',
    })
    const s2 = makeSubject({ id: 2, title: 'Física I', depth: 0 })
    const s3 = makeSubject({
      id: 3,
      title: 'Cálculo II',
      depth: 1,
      prerequisites: [1, 999],
      blocked_by: [{ id: 1, title: 'Cálculo I' }],
      is_unlocked: false,
    })

    const onSetMastery = vi.fn().mockResolvedValue(true)
    const onSetPrerequisites = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    renderWithI18n(
      <SubjectTree
        subjects={[s1, s2, s3]}
        missions={[]}
        decks={[]}
        disabled={false}
        onEdit={vi.fn()}
        onArchive={vi.fn()}
        onSetMastery={onSetMastery}
        onSetPrerequisites={onSetPrerequisites}
        onAddLink={vi.fn()}
        onRemoveLink={vi.fn()}
      />,
    )

    expect(screen.getByText('2 matérias')).toBeVisible()
    expect(screen.getByTestId('subject-blocked-note-3')).toHaveTextContent(
      'Bloqueada por pré-requisitos pendentes: Cálculo I.',
    )
    expect(screen.getByTestId('subject-mastery-3-mastered')).toBeDisabled()

    fireEvent.click(screen.getByTestId('subject-mastery-1-mastered'))
    expect(onSetMastery).toHaveBeenCalledWith(1, 'mastered')

    // Abre pré-requisitos de s3, desmarca 1 e marca 2
    fireEvent.click(screen.getByTestId('subject-toggle-prereqs-3'))
    fireEvent.click(screen.getByTestId('subject-prereq-checkbox-3-1'))
    fireEvent.click(screen.getByTestId('subject-prereq-checkbox-3-2'))

    fireEvent.click(screen.getByTestId('subject-save-prereqs-3'))
    await waitFor(() => expect(onSetPrerequisites).toHaveBeenCalledTimes(1))
    expect(onSetPrerequisites).toHaveBeenLastCalledWith(3, [999, 2])
    expect(screen.getByTestId('subject-prereqs-panel-3')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('subject-save-prereqs-3'))
    await waitFor(() =>
      expect(screen.queryByTestId('subject-prereqs-panel-3')).not.toBeInTheDocument(),
    )

    // Abre e fecha painel de vínculos
    fireEvent.click(screen.getByTestId('subject-toggle-links-1'))
    expect(screen.getByTestId('subject-links-panel-1')).toBeVisible()
    fireEvent.click(screen.getByTestId('subject-toggle-links-1'))
    expect(screen.queryByTestId('subject-links-panel-1')).not.toBeInTheDocument()
  })

  it.each([
    ['pt-BR', 'Banco de dados', 'Fazer simulado', 'Fazer simulado de Banco de dados'],
    ['en', 'Databases', 'Take practice test', 'Take practice test for Databases'],
  ] as const)(
    'atalho de simulado tem nome acessível com a matéria e segue ativo mesmo bloqueado (%s)',
    (locale, title, visibleLabel, accessibleName) => {
      const subject = makeSubject({ id: 7, title })
      const onStartQuiz = vi.fn()

      renderWithI18n(
        <SubjectTree
          subjects={[subject]}
          missions={[]}
          decks={[]}
          disabled={true}
          onEdit={vi.fn()}
          onArchive={vi.fn()}
          onSetMastery={vi.fn()}
          onSetPrerequisites={vi.fn()}
          onAddLink={vi.fn()}
          onRemoveLink={vi.fn()}
          onStartQuiz={onStartQuiz}
        />,
        { locale },
      )

      const button = screen.getByRole('button', { name: accessibleName })
      expect(button).toHaveTextContent(visibleLabel)
      expect(button).toHaveClass('min-h-11')
      expect(button).toBeEnabled()
      fireEvent.click(button)
      expect(onStartQuiz).toHaveBeenCalledExactlyOnceWith(7)
    },
  )
})
