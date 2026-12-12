import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { renderWithI18n } from '../../test/i18n'
import { KairyaBubble } from '../kairya'
import { DeckImportExportPanel, MAX_IMPORT_BYTES } from './DeckImportExportPanel'
import { SyncBlockedByUpdateError } from './outbox'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('DeckImportExportPanel', () => {
  it('exporta em JSON, TSV e CSV via Blob e trata lista vazia e falha de exportacao', async () => {
    const onExport = vi
      .fn()
      .mockResolvedValueOnce({
        content: '{"schema_version":1,"cards":[]}',
        mediaType: 'application/json; charset=utf-8',
        filename: 'deck-2.json',
      })
      .mockResolvedValueOnce({
        content: 'question\tanswer\tsubject\nP\tR\tS\n',
        mediaType: 'text/tab-separated-values; charset=utf-8',
        filename: 'deck-2.tsv',
      })
      .mockResolvedValueOnce(null)
    const onImport = vi.fn().mockResolvedValue(null)

    const createObjectURL = vi.fn(() => 'blob:test-url')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const view = renderWithI18n(
      <DeckImportExportPanel
        decks={[]}
        isOffline={false}
        frozen={false}
        onExport={onExport}
        onImport={onImport}
      />,
    )
    expect(
      screen.getByText('Crie um baralho para habilitar a exportação em JSON, TSV ou CSV.'),
    ).toBeVisible()

    view.rerender(
      <DeckImportExportPanel
        decks={[
          { id: 1, title: 'Algoritmos' },
          { id: 2, title: 'Redes' },
        ]}
        isOffline={false}
        frozen={false}
        onExport={onExport}
        onImport={onImport}
      />,
    )

    fireEvent.change(screen.getByLabelText('Baralho para exportar'), { target: { value: '2' } })
    await act(async () => {
      fireEvent.click(screen.getByTestId('deck-export-json'))
    })
    expect(onExport).toHaveBeenCalledWith(2, 'json')
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(clickSpy).toHaveBeenCalledTimes(1)
    // A URL continua valendo: o navegador pode ler o arquivo depois do clique.
    expect(revokeObjectURL).not.toHaveBeenCalled()
    expect(screen.getByTestId('deck-export-status')).toHaveTextContent(
      'Arquivo deck-2.json pronto para download.',
    )

    await act(async () => {
      fireEvent.click(screen.getByTestId('deck-export-tsv'))
    })
    expect(onExport).toHaveBeenCalledWith(2, 'tsv')

    await act(async () => {
      fireEvent.click(screen.getByTestId('deck-export-csv'))
    })
    expect(screen.getByTestId('deck-export-status')).toHaveTextContent(
      'Não foi possível exportar o baralho agora.',
    )

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('valida payload/tamanho/NUL/titulo CSV-TSV, envia operation_id estavel, trata erros HTTP e dispara fala Kairya', async () => {
    const onExport = vi.fn().mockResolvedValue(null)
    const onImport = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        operation_id: 'op-1',
        deck: {
          id: 5,
          title: 'Anki Importado',
          mission_id: null,
          content_version: 1,
          created_at: '2026-12-06T00:00:00Z',
          updated_at: '2026-12-06T00:00:00Z',
        },
        imported_count: 2,
        card_ids: [100, 101],
      })
      .mockResolvedValueOnce({
        operation_id: 'op-2',
        deck: {
          id: 6,
          title: 'JSON Sem Override',
          mission_id: null,
          content_version: 1,
          created_at: '2026-12-06T00:00:00Z',
          updated_at: '2026-12-06T00:00:00Z',
        },
        imported_count: 1,
        card_ids: [102],
      })

    const view = renderWithI18n(
      <>
        <KairyaBubble />
        <DeckImportExportPanel
          decks={[{ id: 1, title: 'Algoritmos' }]}
          isOffline={false}
          frozen={false}
          importError={null}
          onExport={onExport}
          onImport={onImport}
        />
      </>,
    )

    // Payload vazio
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-import-form'))
    })
    expect(screen.getByTestId('deck-import-payload')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('Selecione um arquivo ou cole o conteúdo para importar.')).toBeVisible()

    // Caractere NUL
    fireEvent.change(screen.getByTestId('deck-import-payload'), {
      target: { value: 'a\u0000b' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-import-form'))
    })
    expect(screen.getByTestId('deck-import-payload')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText(/Revise o formato/)).toBeVisible()

    // Payload acima de 256 KB no textarea
    fireEvent.change(screen.getByTestId('deck-import-payload'), {
      target: { value: 'x'.repeat(MAX_IMPORT_BYTES + 1) },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-import-form'))
    })
    expect(screen.getByTestId('deck-import-payload')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('O conteúdo excede o limite de 256 KB.')).toBeVisible()

    // Arquivo grande demais no input file (por size e por texto UTF-8 multi-byte)
    const fileInput = screen.getByTestId('deck-import-file') as HTMLInputElement
    const bigFile = new File(['abc'], 'big.csv', { type: 'text/csv' })
    Object.defineProperty(bigFile, 'size', { value: MAX_IMPORT_BYTES + 1 })
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [bigFile] } })
    })
    expect(fileInput).toHaveAttribute('aria-invalid', 'true')
    expect(fileInput.value).toBe('')
    expect(screen.getByText('O conteúdo excede o limite de 256 KB.')).toBeVisible()

    const multiByteText = 'á'.repeat(150_000)
    const multiByteFile = {
      name: 'utf8.tsv',
      size: 150_000,
      text: vi.fn().mockResolvedValue(multiByteText),
    } as unknown as File
    await act(async () => {
      fireEvent.change(fileInput, {
        target: { files: [multiByteFile] },
      })
    })
    expect(fileInput).toHaveAttribute('aria-invalid', 'true')
    expect(fileInput.value).toBe('')
    expect(screen.getByText('O conteúdo excede o limite de 256 KB.')).toBeVisible()

    // Arquivo valido preenche payload; TSV exige titulo
    const validFile = {
      name: 'deck.tsv',
      size: 16,
      text: vi.fn().mockResolvedValue('Q1\tA1\nQ2\tA2'),
    } as unknown as File
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [validFile] } })
    })
    expect(screen.getByTestId('deck-import-payload')).toHaveValue('Q1\tA1\nQ2\tA2')

    expect(screen.getByTestId('deck-import-title')).not.toBeRequired()
    fireEvent.change(screen.getByTestId('deck-import-format'), { target: { value: 'tsv' } })
    expect(screen.getByTestId('deck-import-title')).toBeRequired()
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-import-form'))
    })
    expect(screen.getByTestId('deck-import-title')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText(/Informe o título do baralho/)).toBeVisible()

    // Preenche titulo e assunto e testa retentativa com operation_id estavel + erros HTTP
    fireEvent.change(screen.getByTestId('deck-import-title'), {
      target: { value: 'Anki Importado' },
    })
    fireEvent.change(screen.getByTestId('deck-import-subject'), { target: { value: 'Redes' } })

    const errorCases: Array<[unknown, RegExp]> = [
      [new SyncBlockedByUpdateError(), /Atualização em andamento/],
      [new ApiError('reused', 409, 'flashcard_operacao_reutilizada'), /já foi enviada/],
      [new ApiError('invalid', 422, null), /Revise o formato/],
      [new ApiError('decks', 422, 'limite_de_baralhos'), /100 baralhos ativos/],
      [new ApiError('cards', 422, 'limite_de_cartoes'), /5\.000 cartões ativos/],
      [new ApiError('invalid-code', 400, 'flashcard_importacao_invalida'), /Revise o formato/],
      [new ApiError('server', 500, null), /Não foi possível importar/],
      [new Error('boom'), /Não foi possível importar/],
    ]
    const seenOperationIds: string[] = []
    for (const [err, pattern] of errorCases) {
      view.rerender(
        <>
          <KairyaBubble />
          <DeckImportExportPanel
            decks={[{ id: 1, title: 'Algoritmos' }]}
            isOffline={false}
            frozen={false}
            importError={err}
            onExport={onExport}
            onImport={onImport}
          />
        </>,
      )
      await act(async () => {
        fireEvent.submit(screen.getByTestId('deck-import-form'))
      })
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(pattern))
      const lastArg = onImport.mock.calls.at(-1)?.[0] as { operation_id: string }
      seenOperationIds.push(lastArg.operation_id)
    }
    // Todas as retentativas com mesmos dados mantem o mesmo operation_id
    expect(new Set(seenOperationIds).size).toBe(1)

    // Submissao bem-sucedida limpa campos e aciona fala da Kairya (deckImported)
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-import-form'))
    })
    expect(screen.getByTestId('deck-import-status')).toHaveTextContent(
      'Baralho "Anki Importado" importado com 2 cartão(ões).',
    )
    expect(screen.getByTestId('deck-import-payload')).toHaveValue('')
    expect(screen.getByRole('figure', { name: 'Kairya' })).toHaveTextContent(
      /Baralho pronto na mesa/,
    )

    // Submissao JSON sem title nem defaultSubject envia null nos campos opcionais
    fireEvent.change(screen.getByTestId('deck-import-format'), { target: { value: 'json' } })
    fireEvent.change(screen.getByTestId('deck-import-payload'), {
      target: { value: '{"schema_version":1,"title":"JSON Sem Override","cards":[]}' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-import-form'))
    })
    expect(onImport).toHaveBeenLastCalledWith(
      expect.objectContaining({
        format: 'json',
        title: null,
        default_subject: null,
      }),
    )

    // Arquivo vazio (cancelado) nao quebra
    fireEvent.change(screen.getByTestId('deck-import-file'), { target: { files: [] } })

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('nao lanca TypeError se desmontar durante importacao em voo e faz fallback quando baralho selecionado some', async () => {
    let resolvePendingImport!: (value: {
      operation_id: string
      deck: {
        id: number
        title: string
        mission_id: null
        content_version: number
        created_at: string
        updated_at: string
      }
      imported_count: number
      card_ids: number[]
    }) => void
    const onExport = vi.fn().mockResolvedValue(null)
    const onImport = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePendingImport = resolve
        }),
    )

    const view = renderWithI18n(
      <DeckImportExportPanel
        decks={[
          { id: 1, title: 'Algoritmos' },
          { id: 2, title: 'Redes' },
        ]}
        isOffline={false}
        frozen={false}
        onExport={onExport}
        onImport={onImport}
      />,
    )

    // Seleciona deck 2 e remove deck 2 via rerender -> volta para deck 1
    fireEvent.change(screen.getByLabelText('Baralho para exportar'), { target: { value: '2' } })
    view.rerender(
      <DeckImportExportPanel
        decks={[{ id: 1, title: 'Algoritmos' }]}
        isOffline={false}
        frozen={false}
        onExport={onExport}
        onImport={onImport}
      />,
    )
    expect(screen.getByLabelText('Baralho para exportar')).toHaveValue('1')

    // Inicia importacao, desmonta antes da resposta e resolve depois -> sem TypeError
    fireEvent.change(screen.getByTestId('deck-import-payload'), {
      target: { value: '{"schema_version":1,"title":"T","cards":[]}' },
    })
    fireEvent.submit(screen.getByTestId('deck-import-form'))
    view.unmount()

    await act(async () => {
      resolvePendingImport({
        operation_id: 'op-unmount',
        deck: {
          id: 9,
          title: 'T',
          mission_id: null,
          content_version: 1,
          created_at: '2026-12-06T00:00:00Z',
          updated_at: '2026-12-06T00:00:00Z',
        },
        imported_count: 1,
        card_ids: [1],
      })
    })
  })
})
