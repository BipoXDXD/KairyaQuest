import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { renderWithI18n } from '../../test/i18n'
import { MAX_SUBJECT_DESCRIPTION_LENGTH, MAX_SUBJECT_TITLE_LENGTH, SubjectForm } from './index'

const subjectSample = {
  id: 1,
  title: 'Álgebra Linear',
  description: 'Matrizes',
  mastery_state: 'studying' as const,
  prerequisites: [],
  blocked_by: [],
  is_unlocked: true,
  depth: 0,
  linked_missions_count: 0,
  linked_decks_count: 0,
  links: [],
  created_at: '2026-12-07T10:00:00Z',
  updated_at: '2026-12-07T10:00:00Z',
}

describe('features/subjects/SubjectForm', () => {
  it('valida limites de título e descrição e limpa campos após criar com sucesso', async () => {
    const onSubmit = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const onCancel = vi.fn()

    renderWithI18n(
      <SubjectForm
        mode="create"
        submitting={false}
        disabled={false}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />,
    )

    fireEvent.submit(screen.getByTestId('subject-form'))
    expect(screen.getByText('Informe o título da matéria.')).toBeVisible()
    expect(onSubmit).not.toHaveBeenCalled()

    fireEvent.change(screen.getByTestId('subject-title-input'), {
      target: { value: 'a'.repeat(MAX_SUBJECT_TITLE_LENGTH + 1) },
    })
    fireEvent.change(screen.getByTestId('subject-description-input'), {
      target: { value: 'b'.repeat(MAX_SUBJECT_DESCRIPTION_LENGTH + 1) },
    })
    fireEvent.submit(screen.getByTestId('subject-form'))
    expect(
      screen.getByText(`O título pode ter no máximo ${MAX_SUBJECT_TITLE_LENGTH} caracteres.`),
    ).toBeVisible()
    expect(
      screen.getByText(
        `A descrição pode ter no máximo ${MAX_SUBJECT_DESCRIPTION_LENGTH} caracteres.`,
      ),
    ).toBeVisible()

    fireEvent.change(screen.getByTestId('subject-title-input'), {
      target: { value: '  Cálculo I  ' },
    })
    fireEvent.change(screen.getByTestId('subject-description-input'), {
      target: { value: '  Derivadas  ' },
    })

    // Primeira submissão retorna false -> mantém valores
    fireEvent.submit(screen.getByTestId('subject-form'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit).toHaveBeenLastCalledWith({ title: 'Cálculo I', description: 'Derivadas' })
    expect(screen.getByTestId('subject-title-input')).toHaveValue('  Cálculo I  ')

    // Segunda submissão retorna true -> limpa valores
    fireEvent.submit(screen.getByTestId('subject-form'))
    await waitFor(() => expect(screen.getByTestId('subject-title-input')).toHaveValue(''))
    expect(screen.getByTestId('subject-description-input')).toHaveValue('')

    fireEvent.click(screen.getByTestId('subject-form-cancel'))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('renderiza modo edição, estado disabled e estado submitting', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true)
    const view = renderWithI18n(
      <SubjectForm
        mode="edit"
        initialSubject={subjectSample}
        submitting={false}
        disabled={true}
        onSubmit={onSubmit}
      />,
    )

    expect(screen.getByRole('heading', { level: 2, name: 'Editar matéria' })).toBeVisible()
    expect(screen.getByTestId('subject-title-input')).toHaveValue('Álgebra Linear')
    fireEvent.submit(screen.getByTestId('subject-form'))
    expect(onSubmit).not.toHaveBeenCalled()

    view.rerender(
      <SubjectForm
        mode="edit"
        initialSubject={subjectSample}
        submitting={true}
        disabled={false}
        onSubmit={onSubmit}
      />,
    )
    expect(screen.getByTestId('subject-form-submit')).toHaveTextContent('Salvando…')

    view.rerender(
      <SubjectForm
        mode="edit"
        initialSubject={subjectSample}
        submitting={false}
        disabled={false}
        onSubmit={onSubmit}
      />,
    )
    fireEvent.submit(screen.getByTestId('subject-form'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('subject-title-input')).toHaveValue('Álgebra Linear')
  })
})
