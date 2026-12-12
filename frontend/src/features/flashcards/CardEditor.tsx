import { useId, useState, type FormEvent } from 'react'
import { ApiError } from '../../shared/api/client'
import { limitReachedKey } from '../../shared/i18n/limitText'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { Button, ConfirmDialog, Field, Panel, StatusLine } from '../../shared/ui'
import {
  MAX_ANSWER_LENGTH,
  MAX_QUESTION_LENGTH,
  MAX_SUBJECT_LENGTH,
  MAX_TITLE_LENGTH,
  validatePlainField,
  type CardEditorDraft,
  type TextValidationError,
} from './drafts'
import { SyncBlockedByUpdateError } from './outbox'
import { FlashcardValidationError, type DraftWriteStatus } from './useFlashcards'

export interface CardEditorProps {
  draft: CardEditorDraft
  decks: Array<{ id: number; title: string }>
  writeStatus: DraftWriteStatus
  submitting: boolean
  error: unknown
  successMessage: string | null
  isOffline?: boolean
  frozen: boolean
  onChange: (patch: Partial<CardEditorDraft>) => void
  onModeCreateDeck: () => void
  onModeCreateCard: (deckId: number) => void
  onSubmit: () => Promise<boolean> | boolean
  onArchiveCard?: (cardId: number, deckId: number) => Promise<boolean>
}

const TEXT_ERROR_KEY: Record<TextValidationError, MessageKey> = {
  required: 'flashcards.editor.error.required',
  tooLong: 'flashcards.editor.error.tooLong',
  invalidChars: 'flashcards.editor.error.invalidChars',
}

function submitErrorKey(error: unknown, failedAction: 'submit' | 'archive'): MessageKey {
  if (error instanceof SyncBlockedByUpdateError) {
    return 'flashcards.page.frozen'
  }
  if (failedAction === 'archive') {
    return 'flashcards.editor.error.archiveFailed'
  }
  if (error instanceof FlashcardValidationError) {
    return 'flashcards.editor.error.noDeck'
  }
  if (error instanceof ApiError && error.code === 'flashcard_conteudo_alterado') {
    return 'flashcards.editor.error.contentConflict'
  }
  return limitReachedKey(error) ?? 'flashcards.editor.error.saveFailed'
}

function successKey(code: string): MessageKey {
  if (code === 'deck_created') return 'flashcards.editor.success.deckCreated'
  if (code === 'card_updated') return 'flashcards.editor.success.cardUpdated'
  if (code === 'card_archived') return 'flashcards.editor.success.cardArchived'
  return 'flashcards.editor.success.cardCreated'
}

export function CardEditor({
  draft,
  decks,
  writeStatus,
  submitting,
  error,
  successMessage,
  isOffline = false,
  frozen,
  onChange,
  onModeCreateDeck,
  onModeCreateCard,
  onSubmit,
  onArchiveCard,
}: CardEditorProps) {
  const t = useT()
  const titleId = useId()
  const [attempted, setAttempted] = useState(false)
  const [confirmArchiveOpen, setConfirmArchiveOpen] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [failedAction, setFailedAction] = useState<'submit' | 'archive'>('submit')

  const headingKey: MessageKey =
    draft.mode === 'create-deck'
      ? 'flashcards.editor.titleCreateDeck'
      : draft.mode === 'edit-card'
        ? 'flashcards.editor.titleEditCard'
        : 'flashcards.editor.titleCreateCard'

  const submitLabelKey: MessageKey = submitting
    ? 'flashcards.editor.submitting'
    : draft.mode === 'create-deck'
      ? 'flashcards.editor.submitCreateDeck'
      : draft.mode === 'edit-card'
        ? 'flashcards.editor.submitEditCard'
        : 'flashcards.editor.submitCreateCard'

  const titleIssue =
    draft.mode === 'create-deck' ? validatePlainField(draft.deckTitle, MAX_TITLE_LENGTH) : null
  const questionIssue =
    draft.mode !== 'create-deck' ? validatePlainField(draft.question, MAX_QUESTION_LENGTH) : null
  const answerIssue =
    draft.mode !== 'create-deck' ? validatePlainField(draft.answer, MAX_ANSWER_LENGTH) : null
  const subjectIssue =
    draft.mode !== 'create-deck' ? validatePlainField(draft.subject, MAX_SUBJECT_LENGTH) : null

  const draftTone =
    writeStatus === 'error' ? 'danger' : writeStatus === 'saved' ? 'success' : 'neutral'
  const draftText =
    writeStatus === 'saving'
      ? t('flashcards.editor.draft.saving')
      : writeStatus === 'saved'
        ? t('flashcards.editor.draft.saved')
        : writeStatus === 'error'
          ? t('flashcards.editor.draft.error')
          : ''

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setAttempted(true)
    setFailedAction('submit')
    const ok = await onSubmit()
    if (ok) {
      setAttempted(false)
    }
  }

  const defaultDeckId = draft.deckId ?? decks[0]?.id ?? null
  const canArchiveCard =
    draft.mode === 'edit-card' &&
    draft.cardId !== null &&
    draft.deckId !== null &&
    onArchiveCard !== undefined

  async function handleConfirmArchive() {
    setFailedAction('archive')
    setArchiving(true)
    try {
      await onArchiveCard!(draft.cardId!, draft.deckId!)
      setConfirmArchiveOpen(false)
    } finally {
      setArchiving(false)
    }
  }

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="flashcards-card-editor">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id={titleId} className="text-xl text-text-primary">
            {t(headingKey)}
          </h2>
          <div className="flex flex-wrap gap-2">
            <Button
              variant={draft.mode === 'create-deck' ? 'primary' : 'secondary'}
              disabled={frozen || submitting}
              onClick={onModeCreateDeck}
            >
              {t('flashcards.editor.modeCreateDeck')}
            </Button>
            {defaultDeckId !== null && (
              <Button
                variant={draft.mode === 'create-card' ? 'primary' : 'secondary'}
                disabled={frozen || submitting}
                onClick={() => onModeCreateCard(defaultDeckId)}
              >
                {t('flashcards.editor.modeCreateCard')}
              </Button>
            )}
          </div>
        </div>

        <StatusLine tone={draftTone}>{draftText}</StatusLine>

        <form noValidate onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
          {draft.mode === 'create-deck' ? (
            <Field
              label={t('flashcards.editor.deckTitle')}
              help={t('flashcards.editor.deckTitleHelp')}
              error={attempted && titleIssue !== null ? t(TEXT_ERROR_KEY[titleIssue]) : undefined}
            >
              {(control) => (
                <input
                  {...control}
                  type="text"
                  maxLength={MAX_TITLE_LENGTH}
                  readOnly={frozen}
                  value={draft.deckTitle}
                  onChange={(e) => onChange({ deckTitle: e.target.value })}
                />
              )}
            </Field>
          ) : (
            <>
              {draft.mode === 'create-card' && (
                <Field label={t('flashcards.editor.deckSelect')}>
                  {(control) => (
                    <select
                      {...control}
                      disabled={frozen || submitting}
                      value={draft.deckId === null ? '' : String(draft.deckId)}
                      onChange={(e) =>
                        onChange({ deckId: e.target.value === '' ? null : Number(e.target.value) })
                      }
                    >
                      {decks.map((deck) => (
                        <option key={deck.id} value={String(deck.id)}>
                          {deck.title}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              )}

              <Field
                label={t('flashcards.editor.subject')}
                help={t('flashcards.editor.subjectHelp')}
                error={
                  attempted && subjectIssue !== null ? t(TEXT_ERROR_KEY[subjectIssue]) : undefined
                }
              >
                {(control) => (
                  <input
                    {...control}
                    type="text"
                    maxLength={MAX_SUBJECT_LENGTH}
                    readOnly={frozen}
                    value={draft.subject}
                    onChange={(e) => onChange({ subject: e.target.value })}
                  />
                )}
              </Field>

              <Field
                label={t('flashcards.editor.question')}
                help={t('flashcards.editor.questionHelp')}
                error={
                  attempted && questionIssue !== null ? t(TEXT_ERROR_KEY[questionIssue]) : undefined
                }
              >
                {(control) => (
                  <textarea
                    {...control}
                    rows={3}
                    maxLength={MAX_QUESTION_LENGTH}
                    readOnly={frozen}
                    value={draft.question}
                    onChange={(e) => onChange({ question: e.target.value })}
                  />
                )}
              </Field>

              <Field
                label={t('flashcards.editor.answer')}
                help={t('flashcards.editor.answerHelp')}
                error={
                  attempted && answerIssue !== null ? t(TEXT_ERROR_KEY[answerIssue]) : undefined
                }
              >
                {(control) => (
                  <textarea
                    {...control}
                    rows={4}
                    maxLength={MAX_ANSWER_LENGTH}
                    readOnly={frozen}
                    value={draft.answer}
                    onChange={(e) => onChange({ answer: e.target.value })}
                  />
                )}
              </Field>
            </>
          )}

          {error !== null && (
            <p role="alert" className="text-sm text-feedback-danger">
              {t(submitErrorKey(error, failedAction))}
            </p>
          )}

          <StatusLine tone={successMessage !== null ? 'success' : 'neutral'}>
            {successMessage !== null ? t(successKey(successMessage)) : ''}
          </StatusLine>

          <div className="flex flex-wrap gap-3">
            <Button
              type="submit"
              variant="primary"
              loading={submitting}
              disabled={frozen || archiving}
            >
              {t(submitLabelKey)}
            </Button>
            {canArchiveCard && (
              <Button
                variant="tertiary"
                data-testid="card-archive-button"
                loading={archiving}
                disabled={isOffline || frozen || submitting}
                onClick={() => setConfirmArchiveOpen(true)}
              >
                {t('flashcards.editor.archiveCard')}
              </Button>
            )}
          </div>
        </form>

        <ConfirmDialog
          open={confirmArchiveOpen}
          title={t('flashcards.editor.archiveCardTitle')}
          body={t('flashcards.editor.archiveCardBody')}
          confirmLabel={t('flashcards.editor.archiveCardConfirm')}
          onConfirm={handleConfirmArchive}
          onCancel={() => setConfirmArchiveOpen(false)}
        />
      </div>
    </Panel>
  )
}
