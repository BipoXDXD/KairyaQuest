import { useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { ApiError } from '../../shared/api/client'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { Button, Field, Panel, StatusLine } from '../../shared/ui'
import { useKairya } from '../kairya'
import { MAX_SUBJECT_LENGTH, MAX_TITLE_LENGTH } from './drafts'
import { SyncBlockedByUpdateError } from './outbox'
import type { DeckExportResult, DeckImportFormat, DeckImportRead, DeckImportRequest } from './types'

export const MAX_IMPORT_BYTES = 262_144

export interface DeckImportExportPanelProps {
  decks: Array<{ id: number; title: string }>
  isOffline: boolean
  frozen: boolean
  importError?: unknown
  onExport: (deckId: number, format: DeckImportFormat) => Promise<DeckExportResult | null>
  onImport: (request: DeckImportRequest) => Promise<DeckImportRead | null>
}

function triggerBlobDownload(result: DeckExportResult): void {
  const blob = new Blob([result.content], { type: result.mediaType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = result.filename
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    URL.revokeObjectURL(url)
  }
}

function importErrorKey(error: unknown): MessageKey {
  if (error instanceof SyncBlockedByUpdateError) {
    return 'flashcards.page.frozen'
  }
  if (error instanceof ApiError) {
    if (error.code === 'flashcard_operacao_reutilizada') {
      return 'flashcards.portable.error.reusedOperation'
    }
    if (error.status === 422 || error.code === 'flashcard_importacao_invalida') {
      return 'flashcards.portable.error.invalidPayload'
    }
  }
  return 'flashcards.portable.error.importFailed'
}

export function DeckImportExportPanel({
  decks,
  isOffline,
  frozen,
  importError = null,
  onExport,
  onImport,
}: DeckImportExportPanelProps) {
  const t = useT()
  const titleId = useId()
  const { dispatch } = useKairya()

  const [selectedDeckId, setSelectedDeckId] = useState<number | null>(decks[0]?.id ?? null)
  const [exportingFormat, setExportingFormat] = useState<DeckImportFormat | null>(null)
  const [exportStatus, setExportStatus] = useState<{
    tone: 'neutral' | 'success' | 'danger'
    text: string
  }>({ tone: 'neutral', text: '' })

  const [format, setFormat] = useState<DeckImportFormat>('json')
  const [title, setTitle] = useState('')
  const [defaultSubject, setDefaultSubject] = useState('')
  const [payload, setPayload] = useState('')
  const [importing, setImporting] = useState(false)
  const [validationIssue, setValidationIssue] = useState<{
    target: 'title' | 'file' | 'payload'
    key: MessageKey
  } | null>(null)
  const [importSuccessText, setImportSuccessText] = useState<string | null>(null)
  const [submittedFailed, setSubmittedFailed] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const pendingOperationRef = useRef<{ signature: string; operationId: string } | null>(null)

  const resolvedDeck =
    (selectedDeckId !== null ? decks.find((d) => d.id === selectedDeckId) : undefined) ??
    decks[0] ??
    null

  function clearFileInput() {
    if (fileInputRef.current !== null) {
      fileInputRef.current.value = ''
    }
  }

  async function handleExport(deckId: number, targetFormat: DeckImportFormat) {
    setExportingFormat(targetFormat)
    setExportStatus({ tone: 'neutral', text: '' })
    try {
      const result = await onExport(deckId, targetFormat)
      if (result === null) {
        setExportStatus({ tone: 'danger', text: t('flashcards.portable.exportError') })
        return
      }
      triggerBlobDownload(result)
      setExportStatus({
        tone: 'success',
        text: t('flashcards.portable.exported', { filename: result.filename }),
      })
    } finally {
      setExportingFormat(null)
    }
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    setValidationIssue(null)
    setImportSuccessText(null)
    setSubmittedFailed(false)
    if (file.size > MAX_IMPORT_BYTES) {
      clearFileInput()
      setValidationIssue({ target: 'file', key: 'flashcards.portable.error.tooLarge' })
      return
    }
    const text = await file.text()
    if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) {
      clearFileInput()
      setValidationIssue({ target: 'file', key: 'flashcards.portable.error.tooLarge' })
      return
    }
    pendingOperationRef.current = null
    setPayload(text)
  }

  async function handleImportSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setValidationIssue(null)
    setImportSuccessText(null)
    setSubmittedFailed(false)

    if (payload.trim().length === 0) {
      setValidationIssue({ target: 'payload', key: 'flashcards.portable.error.emptyPayload' })
      return
    }
    if (payload.includes('\u0000')) {
      setValidationIssue({ target: 'payload', key: 'flashcards.portable.error.invalidPayload' })
      return
    }
    if (new TextEncoder().encode(payload).length > MAX_IMPORT_BYTES) {
      setValidationIssue({ target: 'payload', key: 'flashcards.portable.error.tooLarge' })
      return
    }
    const trimmedTitle = title.trim()
    if (format !== 'json' && trimmedTitle.length === 0) {
      setValidationIssue({ target: 'title', key: 'flashcards.portable.error.titleRequired' })
      return
    }
    const trimmedSubject = defaultSubject.trim()

    const signature = JSON.stringify([format, trimmedTitle, trimmedSubject, payload])
    const operationId =
      pendingOperationRef.current?.signature === signature
        ? pendingOperationRef.current.operationId
        : crypto.randomUUID()
    pendingOperationRef.current = { signature, operationId }

    setImporting(true)
    try {
      const result = await onImport({
        operation_id: operationId,
        format,
        title: trimmedTitle.length > 0 ? trimmedTitle : null,
        default_subject: trimmedSubject.length > 0 ? trimmedSubject : null,
        payload,
      })
      if (result === null) {
        setSubmittedFailed(true)
        return
      }
      pendingOperationRef.current = null
      setTitle('')
      setDefaultSubject('')
      setPayload('')
      clearFileInput()
      setImportSuccessText(
        t('flashcards.portable.importSuccess', {
          title: result.deck.title,
          count: result.imported_count,
        }),
      )
      dispatch({ type: 'say', topic: 'deckImported' })
    } finally {
      setImporting(false)
    }
  }

  const exportButtons: readonly [DeckImportFormat, string, MessageKey][] = [
    ['json', 'deck-export-json', 'flashcards.portable.exportJson'],
    ['tsv', 'deck-export-tsv', 'flashcards.portable.exportTsv'],
    ['csv', 'deck-export-csv', 'flashcards.portable.exportCsv'],
  ]

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="deck-import-export-panel">
      <div className="flex flex-col gap-6">
        <h2 id={titleId} className="text-xl text-text-primary">
          {t('flashcards.portable.title')}
        </h2>

        <div className="flex flex-col gap-3 rounded-ui border border-border-subtle bg-bg-raised p-4">
          <h3 className="text-lg text-text-primary">{t('flashcards.portable.exportTitle')}</h3>
          {resolvedDeck === null ? (
            <p className="text-sm text-text-muted">{t('flashcards.portable.exportEmpty')}</p>
          ) : (
            <>
              <Field label={t('flashcards.portable.exportDeckLabel')}>
                {(control) => (
                  <select
                    {...control}
                    disabled={isOffline || exportingFormat !== null}
                    value={String(resolvedDeck.id)}
                    onChange={(e) => setSelectedDeckId(Number(e.target.value))}
                  >
                    {decks.map((deck) => (
                      <option key={deck.id} value={String(deck.id)}>
                        {deck.title}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <div className="flex flex-wrap gap-2">
                {exportButtons.map(([fmt, testId, labelKey]) => (
                  <Button
                    key={fmt}
                    variant="secondary"
                    data-testid={testId}
                    loading={exportingFormat === fmt}
                    disabled={isOffline || (exportingFormat !== null && exportingFormat !== fmt)}
                    onClick={() => void handleExport(resolvedDeck.id, fmt)}
                  >
                    {t(labelKey)}
                  </Button>
                ))}
              </div>
            </>
          )}
          <StatusLine tone={exportStatus.tone} data-testid="deck-export-status">
            {exportStatus.text}
          </StatusLine>
        </div>

        <form
          noValidate
          data-testid="deck-import-form"
          onSubmit={(e) => void handleImportSubmit(e)}
          className="flex flex-col gap-4 rounded-ui border border-border-subtle bg-bg-raised p-4"
        >
          <h3 className="text-lg text-text-primary">{t('flashcards.portable.importTitle')}</h3>

          <Field label={t('flashcards.portable.importFormat')}>
            {(control) => (
              <select
                {...control}
                data-testid="deck-import-format"
                disabled={isOffline || frozen || importing}
                value={format}
                onChange={(e) => {
                  pendingOperationRef.current = null
                  setValidationIssue(null)
                  setFormat(e.target.value as DeckImportFormat)
                }}
              >
                <option value="json">{t('flashcards.portable.formatJson')}</option>
                <option value="tsv">{t('flashcards.portable.formatTsv')}</option>
                <option value="csv">{t('flashcards.portable.formatCsv')}</option>
              </select>
            )}
          </Field>

          <Field
            label={t('flashcards.portable.importTitleField')}
            help={t('flashcards.portable.importTitleHelp')}
            error={validationIssue?.target === 'title' ? t(validationIssue.key) : undefined}
          >
            {(control) => (
              <input
                {...control}
                data-testid="deck-import-title"
                type="text"
                required={format !== 'json'}
                maxLength={MAX_TITLE_LENGTH}
                readOnly={isOffline || frozen || importing}
                value={title}
                onChange={(e) => {
                  pendingOperationRef.current = null
                  setValidationIssue(null)
                  setTitle(e.target.value)
                }}
              />
            )}
          </Field>

          <Field
            label={t('flashcards.portable.importSubjectField')}
            help={t('flashcards.portable.importSubjectHelp')}
          >
            {(control) => (
              <input
                {...control}
                data-testid="deck-import-subject"
                type="text"
                maxLength={MAX_SUBJECT_LENGTH}
                readOnly={isOffline || frozen || importing}
                value={defaultSubject}
                onChange={(e) => {
                  pendingOperationRef.current = null
                  setDefaultSubject(e.target.value)
                }}
              />
            )}
          </Field>

          <Field
            label={t('flashcards.portable.importFileLabel')}
            error={validationIssue?.target === 'file' ? t(validationIssue.key) : undefined}
          >
            {(control) => (
              <input
                {...control}
                ref={fileInputRef}
                data-testid="deck-import-file"
                type="file"
                accept=".json,.tsv,.csv,.txt"
                disabled={isOffline || frozen || importing}
                onChange={(e) => void handleFileChange(e)}
              />
            )}
          </Field>

          <Field
            label={t('flashcards.portable.importPayloadLabel')}
            help={t('flashcards.portable.importPayloadHelp')}
            error={validationIssue?.target === 'payload' ? t(validationIssue.key) : undefined}
          >
            {(control) => (
              <textarea
                {...control}
                data-testid="deck-import-payload"
                rows={4}
                readOnly={isOffline || frozen || importing}
                value={payload}
                onChange={(e) => {
                  pendingOperationRef.current = null
                  setValidationIssue(null)
                  setPayload(e.target.value)
                }}
              />
            )}
          </Field>

          {submittedFailed && (
            <p role="alert" className="text-sm text-feedback-danger">
              {t(importErrorKey(importError))}
            </p>
          )}

          <StatusLine
            tone={importSuccessText !== null ? 'success' : 'neutral'}
            data-testid="deck-import-status"
          >
            {importSuccessText ?? ''}
          </StatusLine>

          <div>
            <Button
              type="submit"
              variant="primary"
              data-testid="deck-import-submit"
              loading={importing}
              disabled={isOffline || frozen}
            >
              {t(importing ? 'flashcards.portable.importing' : 'flashcards.portable.importSubmit')}
            </Button>
          </div>
        </form>
      </div>
    </Panel>
  )
}
