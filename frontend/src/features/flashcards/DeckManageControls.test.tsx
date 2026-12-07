import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { renderWithI18n } from '../../test/i18n'
import { DeckManageControls } from './DeckManageControls'

describe('DeckManageControls', () => {
  it('valida titulo, renomeia, exibe conflito 409 e cobre cancelar/offline/frozen', async () => {
    const onRename = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
    const onArchive = vi.fn().mockResolvedValue(true)

    const view = renderWithI18n(
      <DeckManageControls
        deckId={1}
        title="Algoritmos"
        contentVersion={2}
        isOffline={false}
        frozen={false}
        onRename={onRename}
        onArchive={onArchive}
      />,
    )

    // Sem feedback inicial, StatusLine nao renderiza ponto ocioso
    expect(screen.queryByRole('status')).toBeNull()

    // Abre e cancela formulario inline
    fireEvent.click(screen.getByTestId('deck-rename-toggle'))
    expect(screen.getByTestId('deck-rename-form')).toBeVisible()
    fireEvent.click(screen.getByTestId('deck-rename-toggle'))
    expect(screen.queryByTestId('deck-rename-form')).not.toBeInTheDocument()

    // Reabre, submete vazio -> validacao local
    fireEvent.click(screen.getByTestId('deck-rename-toggle'))
    fireEvent.change(screen.getByLabelText('Novo título de Algoritmos'), {
      target: { value: '   ' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-rename-form'))
    })
    expect(screen.getByText('Preencha este campo.')).toBeVisible()
    expect(onRename).not.toHaveBeenCalled()

    // Submete titulo valido -> sucesso
    fireEvent.change(screen.getByLabelText('Novo título de Algoritmos'), {
      target: { value: '  Algoritmos II  ' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-rename-form'))
    })
    expect(onRename).toHaveBeenCalledWith(1, 'Algoritmos II', 2)
    expect(screen.getByText('Baralho renomeado.')).toBeVisible()

    // Falha com conflito 409
    view.rerender(
      <DeckManageControls
        deckId={1}
        title="Algoritmos II"
        contentVersion={2}
        isOffline={false}
        frozen={false}
        error={new ApiError('conflito', 409, 'flashcard_conteudo_alterado', { kind: 'http' })}
        onRename={onRename}
        onArchive={onArchive}
      />,
    )
    fireEvent.click(screen.getByTestId('deck-rename-toggle'))
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-rename-form'))
    })
    expect(screen.getByText(/alterado em outro lugar/i)).toBeVisible()

    // Falha generica
    view.rerender(
      <DeckManageControls
        deckId={1}
        title="Algoritmos II"
        contentVersion={2}
        isOffline={false}
        frozen={false}
        error={new Error('net')}
        onRename={onRename}
        onArchive={onArchive}
      />,
    )
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-rename-form'))
    })
    expect(screen.getByText('Não foi possível renomear o baralho.')).toBeVisible()

    // Desabilitado quando offline ou frozen
    view.rerender(
      <DeckManageControls
        deckId={1}
        title="Algoritmos II"
        contentVersion={2}
        isOffline={true}
        frozen={false}
        onRename={onRename}
        onArchive={onArchive}
      />,
    )
    expect(screen.getByTestId('deck-rename-toggle')).toBeDisabled()
    expect(screen.getByTestId('deck-archive-button')).toBeDisabled()

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('confirma e cancela arquivamento do baralho e trata erro', async () => {
    const onRename = vi.fn().mockResolvedValue(true)
    const onArchive = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    const view = renderWithI18n(
      <DeckManageControls
        deckId={7}
        title="Redes"
        contentVersion={1}
        isOffline={false}
        frozen={false}
        onRename={onRename}
        onArchive={onArchive}
      />,
    )

    // Abre e cancela dialogo
    fireEvent.click(screen.getByTestId('deck-archive-button'))
    expect(screen.getByRole('heading', { name: 'Arquivar baralho?' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('heading', { name: 'Arquivar baralho?' })).not.toBeInTheDocument()

    // Confirma e falha
    fireEvent.click(screen.getByTestId('deck-archive-button'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar arquivamento' }))
    })
    await waitFor(() =>
      expect(screen.getByText('Não foi possível arquivar o baralho.')).toBeVisible(),
    )

    // Confirma com sucesso
    fireEvent.click(screen.getByTestId('deck-archive-button'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar arquivamento' }))
    })
    expect(onArchive).toHaveBeenCalledTimes(2)
    expect(onArchive).toHaveBeenLastCalledWith(7)

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })
})
