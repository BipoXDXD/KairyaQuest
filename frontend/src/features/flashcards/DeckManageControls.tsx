import { useState, type FormEvent } from 'react'
import { ApiError } from '../../shared/api/client'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { Button, ConfirmDialog, Field, StatusLine } from '../../shared/ui'
import { MAX_TITLE_LENGTH, validatePlainField, type TextValidationError } from './drafts'

export interface DeckManageControlsProps {
  deckId: number
  title: string
  contentVersion: number
  isOffline: boolean
  frozen: boolean
  error?: unknown
  onRename: (deckId: number, title: string, expectedContentVersion: number) => Promise<boolean>
  onArchive: (deckId: number) => Promise<boolean>
}

const TEXT_ERROR_KEY: Record<TextValidationError, MessageKey> = {
  required: 'flashcards.editor.error.required',
  tooLong: 'flashcards.editor.error.tooLong',
  invalidChars: 'flashcards.editor.error.invalidChars',
}

type FeedbackState = {
  tone: 'success' | 'danger'
  action: 'rename' | 'archive'
} | null

function errorMessageKey(action: 'rename' | 'archive', error: unknown): MessageKey {
  if (action === 'archive') {
    return 'flashcards.decks.manage.archiveError'
  }
  if (error instanceof ApiError && error.code === 'flashcard_conteudo_alterado') {
    return 'flashcards.decks.manage.renameConflict'
  }
  return 'flashcards.decks.manage.renameError'
}

export function DeckManageControls({
  deckId,
  title,
  contentVersion,
  isOffline,
  frozen,
  error = null,
  onRename,
  onArchive,
}: DeckManageControlsProps) {
  const t = useT()
  const [renameOpen, setRenameOpen] = useState(false)
  const [draftTitle, setDraftTitle] = useState(title)
  const [attempted, setAttempted] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [feedback, setFeedback] = useState<FeedbackState>(null)

  const titleIssue = validatePlainField(draftTitle, MAX_TITLE_LENGTH)
  const controlsDisabled = isOffline || frozen

  function toggleRename() {
    if (renameOpen) {
      setRenameOpen(false)
      setAttempted(false)
      return
    }
    setDraftTitle(title)
    setAttempted(false)
    setFeedback(null)
    setRenameOpen(true)
  }

  async function handleRenameSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setAttempted(true)
    setFeedback(null)
    if (titleIssue !== null) {
      return
    }
    setRenaming(true)
    try {
      const ok = await onRename(deckId, draftTitle.trim(), contentVersion)
      if (ok) {
        setRenameOpen(false)
        setAttempted(false)
        setFeedback({ tone: 'success', action: 'rename' })
      } else {
        setFeedback({ tone: 'danger', action: 'rename' })
      }
    } finally {
      setRenaming(false)
    }
  }

  async function handleConfirmArchive() {
    setFeedback(null)
    setArchiving(true)
    try {
      const ok = await onArchive(deckId)
      setConfirmOpen(false)
      if (!ok) {
        setFeedback({ tone: 'danger', action: 'archive' })
      }
    } finally {
      setArchiving(false)
    }
  }

  const statusFeedback =
    feedback === null
      ? null
      : {
          tone: feedback.tone,
          text:
            feedback.tone === 'success'
              ? t('flashcards.decks.manage.renamed')
              : t(errorMessageKey(feedback.action, error)),
        }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          data-testid="deck-rename-toggle"
          disabled={controlsDisabled || archiving || renaming}
          onClick={toggleRename}
        >
          {t(
            renameOpen
              ? 'flashcards.decks.manage.renameCancel'
              : 'flashcards.decks.manage.renameOpen',
          )}
        </Button>
        <Button
          variant="tertiary"
          data-testid="deck-archive-button"
          loading={archiving}
          disabled={controlsDisabled || renaming}
          onClick={() => setConfirmOpen(true)}
        >
          {t(archiving ? 'flashcards.decks.manage.archiving' : 'flashcards.decks.manage.archive')}
        </Button>
      </div>

      {renameOpen && (
        <form
          noValidate
          data-testid="deck-rename-form"
          onSubmit={(e) => void handleRenameSubmit(e)}
          className="flex flex-col gap-3 rounded-ui border border-border-subtle bg-bg-surface p-3"
        >
          <Field
            label={t('flashcards.decks.manage.renameLabel', { title })}
            error={attempted && titleIssue !== null ? t(TEXT_ERROR_KEY[titleIssue]) : undefined}
          >
            {(control) => (
              <input
                {...control}
                type="text"
                maxLength={MAX_TITLE_LENGTH}
                readOnly={controlsDisabled || renaming}
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
              />
            )}
          </Field>
          <div>
            <Button type="submit" variant="primary" loading={renaming} disabled={controlsDisabled}>
              {t(
                renaming
                  ? 'flashcards.decks.manage.renaming'
                  : 'flashcards.decks.manage.renameSave',
              )}
            </Button>
          </div>
        </form>
      )}

      {statusFeedback !== null && (
        <StatusLine tone={statusFeedback.tone}>{statusFeedback.text}</StatusLine>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title={t('flashcards.decks.manage.archiveTitle')}
        body={t('flashcards.decks.manage.archiveBody', { title })}
        confirmLabel={t('flashcards.decks.manage.archiveConfirm')}
        onConfirm={handleConfirmArchive}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  )
}
