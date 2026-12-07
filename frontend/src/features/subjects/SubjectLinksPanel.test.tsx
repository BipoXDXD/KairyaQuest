import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { renderWithI18n } from '../../test/i18n'
import { SubjectLinksPanel } from './index'

describe('features/subjects/SubjectLinksPanel', () => {
  it('renderiza vazio sem opções disponíveis', () => {
    renderWithI18n(
      <SubjectLinksPanel
        subjectId={1}
        links={[]}
        missions={[]}
        decks={[]}
        disabled={false}
        onAddLink={vi.fn()}
        onRemoveLink={vi.fn()}
      />,
    )

    expect(screen.getByText('Nenhum vínculo adicionado nesta matéria.')).toBeVisible()
    expect(screen.getByText('Nenhuma missão disponível para vincular.')).toBeVisible()
    expect(screen.getByText('Nenhum baralho ativo disponível para vincular.')).toBeVisible()
  })

  it('adiciona vínculos de missão e baralho e remove vínculo existente', async () => {
    const onAddLink = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
    const onRemoveLink = vi.fn().mockResolvedValue(true)

    renderWithI18n(
      <SubjectLinksPanel
        subjectId={1}
        links={[
          { id: 10, mission_id: 1, deck_id: null, title: 'Missão já ligada' },
          { id: 11, mission_id: null, deck_id: 2, title: 'Baralho já ligado' },
        ]}
        missions={[
          { id: 1, title: 'Missão já ligada' },
          { id: 2, title: 'Nova missão' },
        ]}
        decks={[
          { id: 2, title: 'Baralho já ligado' },
          { id: 3, title: 'Novo baralho' },
        ]}
        disabled={false}
        onAddLink={onAddLink}
        onRemoveLink={onRemoveLink}
      />,
    )

    expect(screen.getByTestId('subject-link-item-10')).toHaveTextContent('Missão já ligada')
    expect(screen.getByTestId('subject-link-item-11')).toHaveTextContent('Baralho já ligado')

    fireEvent.click(screen.getByTestId('subject-unlink-10'))
    expect(onRemoveLink).toHaveBeenCalledWith(1, 10)

    const missionSelect = screen.getByTestId('subject-mission-select-1')
    fireEvent.change(missionSelect, { target: { value: '2' } })
    fireEvent.click(screen.getByTestId('subject-add-mission-1'))
    await waitFor(() => expect(onAddLink).toHaveBeenCalledTimes(1))
    expect(missionSelect).toHaveValue('2')

    fireEvent.click(screen.getByTestId('subject-add-mission-1'))
    await waitFor(() => expect(missionSelect).toHaveValue(''))

    const deckSelect = screen.getByTestId('subject-deck-select-1')
    fireEvent.change(deckSelect, { target: { value: '3' } })
    fireEvent.click(screen.getByTestId('subject-add-deck-1'))
    await waitFor(() => expect(onAddLink).toHaveBeenCalledTimes(3))
    expect(deckSelect).toHaveValue('3')

    fireEvent.click(screen.getByTestId('subject-add-deck-1'))
    await waitFor(() => expect(deckSelect).toHaveValue(''))
  })
})
