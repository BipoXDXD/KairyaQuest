import { useId, useRef, useState, type FormEvent } from 'react'
import {
  queueFailureText,
  QueueNotice,
  quotaBlocks,
  QuotaLine,
  type AiQuota,
} from '../../shared/ai'
import { ApiError } from '../../shared/api/client'
import type { MessageKey } from '../../shared/i18n/catalog'
import { FailureMessage } from '../../shared/i18n/FailureMessage'
import { aiLimitText, type FailureText, isDailyWait } from '../../shared/i18n/failureText'
import { limitReachedKey } from '../../shared/i18n/limitText'
import { useT } from '../../shared/i18n/useT'
import { Button, Field, Panel, StatusLine } from '../../shared/ui'
import {
  MAX_ANSWER_LENGTH,
  MAX_QUESTION_LENGTH,
  MAX_SOURCE_TEXT_LENGTH,
  MAX_SUBJECT_LENGTH,
  MAX_SUGGESTION_COUNT,
  MIN_SUGGESTION_COUNT,
  validatePlainField,
  type SuggestionDraft,
  type TextValidationError,
} from './drafts'
import { SyncBlockedByUpdateError } from './outbox'
import { FlashcardValidationError, type DraftWriteStatus } from './useFlashcards'

export interface SuggestionEditorProps {
  draft: SuggestionDraft
  decks: Array<{ id: number; title: string }>
  writeStatus: DraftWriteStatus
  generating: boolean
  /** Quantos estão na frente na fila da Kairya, ou `null` fora da espera. */
  waiting: number | null
  quota: AiQuota | null
  /** Este mesmo pedido já saiu, e não se sabe se o servidor tem a resposta. */
  resultUnknown: boolean
  saving: boolean
  error: unknown
  successCount: number | null
  frozen: boolean
  onChange: (patch: Partial<SuggestionDraft>) => void
  onUpdateCandidate: (
    id: string,
    patch: Partial<{ selected: boolean; question: string; answer: string; subject: string }>,
  ) => void
  onRemoveCandidate: (id: string) => void
  onGenerate: () => Promise<boolean> | boolean
  onCancelWaiting: () => void
  onSaveSelected: () => Promise<boolean> | boolean
}

const TEXT_ERROR_KEY: Record<TextValidationError, MessageKey> = {
  required: 'flashcards.editor.error.required',
  tooLong: 'flashcards.editor.error.tooLong',
  invalidChars: 'flashcards.editor.error.invalidChars',
}

/** A fila, ou um limite que não é o do dia: a causa, e que o texto ficou guardado. */
function suggestionFailure(error: unknown): (FailureText & { left?: true }) | null {
  if (
    error instanceof ApiError &&
    error.code === 'ai_limit_exceeded' &&
    !isDailyWait(error.retryAfterSeconds)
  ) {
    return { message: aiLimitText(error).message, recovery: 'ai.queue.saved.source' }
  }
  return queueFailureText(error, 'ai.queue.saved.source')
}

function suggestionErrorKey(error: unknown, hasCandidates: boolean): MessageKey {
  const limit = limitReachedKey(error)
  if (limit !== null) return limit
  if (error instanceof FlashcardValidationError) {
    return hasCandidates
      ? 'flashcards.suggestions.error.selection'
      : 'flashcards.editor.error.required'
  }
  if (error instanceof SyncBlockedByUpdateError) {
    return 'flashcards.page.frozen'
  }
  if (error instanceof ApiError) {
    if (error.code === 'ai_limit_exceeded') return 'flashcards.suggestions.error.dailyLimit'
    if (error.code === 'ai_request_too_large') return 'flashcards.suggestions.error.tooLarge'
    if (error.code === 'rate_limited') return 'flashcards.suggestions.error.rateLimited'
    if (error.status === 503) return 'flashcards.suggestions.error.unavailable'
  }
  return hasCandidates
    ? 'flashcards.suggestions.error.saveFailed'
    : 'flashcards.suggestions.error.generateFailed'
}

export function SuggestionEditor({
  draft,
  decks,
  writeStatus,
  generating,
  waiting,
  quota,
  resultUnknown,
  saving,
  error,
  successCount,
  frozen,
  onChange,
  onUpdateCandidate,
  onRemoveCandidate,
  onGenerate,
  onCancelWaiting,
  onSaveSelected,
}: SuggestionEditorProps) {
  const t = useT()
  const titleId = useId()
  const quotaId = useId()
  const generateButton = useRef<HTMLButtonElement>(null)
  // A cota segura um pedido novo, e nunca o reenvio que pode só buscar a resposta.
  const blocked = quotaBlocks(quota) && !generating && !resultUnknown
  const failure = suggestionFailure(error)
  const [attemptedGenerate, setAttemptedGenerate] = useState(false)
  const [attemptedSave, setAttemptedSave] = useState(false)

  const subjectIssue = validatePlainField(draft.subject, MAX_SUBJECT_LENGTH)
  const sourceIssue = validatePlainField(draft.sourceText, MAX_SOURCE_TEXT_LENGTH)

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

  async function handleGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (blocked) return
    setAttemptedGenerate(true)
    const ok = await onGenerate()
    if (ok) {
      setAttemptedGenerate(false)
    }
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setAttemptedSave(true)
    const ok = await onSaveSelected()
    if (ok) {
      setAttemptedSave(false)
    }
  }

  const countOptions = Array.from(
    { length: MAX_SUGGESTION_COUNT - MIN_SUGGESTION_COUNT + 1 },
    (_, i) => MIN_SUGGESTION_COUNT + i,
  )

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="flashcards-suggestion-editor">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <h2 id={titleId} className="text-xl text-text-primary">
            {t('flashcards.suggestions.title')}
          </h2>
          <p className="max-w-prose text-sm text-text-muted">
            {t('flashcards.suggestions.notice')}
          </p>
        </div>

        <StatusLine tone={draftTone}>{draftText}</StatusLine>

        <form noValidate onSubmit={(e) => void handleGenerate(e)} className="flex flex-col gap-4">
          <Field
            label={t('flashcards.suggestions.subject')}
            help={t('flashcards.editor.subjectHelp')}
            error={
              attemptedGenerate && subjectIssue !== null
                ? t(TEXT_ERROR_KEY[subjectIssue])
                : undefined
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
            label={t('flashcards.suggestions.sourceText')}
            help={t('flashcards.suggestions.sourceHelp')}
            error={
              attemptedGenerate && sourceIssue !== null ? t(TEXT_ERROR_KEY[sourceIssue]) : undefined
            }
          >
            {(control) => (
              <textarea
                {...control}
                rows={4}
                maxLength={MAX_SOURCE_TEXT_LENGTH}
                readOnly={frozen}
                value={draft.sourceText}
                onChange={(e) => onChange({ sourceText: e.target.value })}
              />
            )}
          </Field>

          <Field label={t('flashcards.suggestions.count')}>
            {(control) => (
              <select
                {...control}
                disabled={frozen || generating}
                value={String(draft.count)}
                onChange={(e) => onChange({ count: Number(e.target.value) })}
              >
                {countOptions.map((n) => (
                  <option key={n} value={String(n)}>
                    {String(n)}
                  </option>
                ))}
              </select>
            )}
          </Field>

          {waiting !== null && (
            <QueueNotice
              ahead={waiting}
              onCancel={onCancelWaiting}
              returnFocusTo={generateButton}
            />
          )}
          <QuotaLine id={quotaId} quota={quota} />
          <div>
            <Button
              ref={generateButton}
              type="submit"
              variant="secondary"
              data-testid="suggestions-generate"
              loading={generating}
              disabled={frozen || saving || blocked}
              aria-describedby={quota === null ? undefined : quotaId}
            >
              {t(
                generating
                  ? 'flashcards.suggestions.generating'
                  : 'flashcards.suggestions.generate',
              )}
            </Button>
          </div>
        </form>

        {error !== null && (
          <p
            role="alert"
            className={`text-sm ${failure?.left === true ? 'text-text-primary' : 'text-feedback-danger'}`}
          >
            {failure !== null ? (
              <FailureMessage failure={failure} />
            ) : (
              t(suggestionErrorKey(error, draft.candidates.length > 0))
            )}
          </p>
        )}

        <StatusLine tone={successCount !== null ? 'success' : 'neutral'}>
          {successCount !== null
            ? t('flashcards.suggestions.savedCount', { count: successCount })
            : ''}
        </StatusLine>

        {draft.candidates.length > 0 && (
          <form
            noValidate
            onSubmit={(e) => void handleSave(e)}
            className="flex flex-col gap-4 border-t border-border-subtle pt-4"
          >
            <h3 className="text-lg text-text-primary">
              {t('flashcards.suggestions.candidatesTitle')}
            </h3>

            <Field label={t('flashcards.suggestions.deck')}>
              {(control) => (
                <select
                  {...control}
                  disabled={frozen || saving}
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

            <ol className="flex flex-col gap-4">
              {draft.candidates.map((candidate, index) => {
                const candidateNum = index + 1
                const qErr =
                  attemptedSave && candidate.selected
                    ? validatePlainField(candidate.question, MAX_QUESTION_LENGTH)
                    : null
                const aErr =
                  attemptedSave && candidate.selected
                    ? validatePlainField(candidate.answer, MAX_ANSWER_LENGTH)
                    : null
                const sErr =
                  attemptedSave && candidate.selected
                    ? validatePlainField(candidate.subject, MAX_SUBJECT_LENGTH)
                    : null
                return (
                  <li key={candidate.id}>
                    <fieldset className="flex flex-col gap-3 rounded-ui border border-border-subtle bg-bg-raised p-4">
                      <legend className="font-bold text-text-primary">
                        {t('flashcards.suggestions.candidateLabel', { number: candidateNum })}
                      </legend>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-text-primary">
                          <input
                            type="checkbox"
                            disabled={frozen || saving}
                            checked={candidate.selected}
                            onChange={(e) =>
                              onUpdateCandidate(candidate.id, { selected: e.target.checked })
                            }
                            className="h-6 w-6 accent-action-primary"
                          />
                          <span>
                            {t('flashcards.suggestions.selectCandidate', { number: candidateNum })}
                          </span>
                        </label>

                        <Button
                          variant="tertiary"
                          disabled={frozen || saving}
                          onClick={() => onRemoveCandidate(candidate.id)}
                        >
                          {t('flashcards.suggestions.removeCandidate', { number: candidateNum })}
                        </Button>
                      </div>

                      <Field
                        label={t('flashcards.editor.subject')}
                        error={sErr !== null ? t(TEXT_ERROR_KEY[sErr]) : undefined}
                      >
                        {(control) => (
                          <input
                            {...control}
                            type="text"
                            maxLength={MAX_SUBJECT_LENGTH}
                            readOnly={frozen}
                            value={candidate.subject}
                            onChange={(e) =>
                              onUpdateCandidate(candidate.id, { subject: e.target.value })
                            }
                          />
                        )}
                      </Field>

                      <Field
                        label={t('flashcards.editor.question')}
                        error={qErr !== null ? t(TEXT_ERROR_KEY[qErr]) : undefined}
                      >
                        {(control) => (
                          <textarea
                            {...control}
                            rows={2}
                            maxLength={MAX_QUESTION_LENGTH}
                            readOnly={frozen}
                            value={candidate.question}
                            onChange={(e) =>
                              onUpdateCandidate(candidate.id, { question: e.target.value })
                            }
                          />
                        )}
                      </Field>

                      <Field
                        label={t('flashcards.editor.answer')}
                        error={aErr !== null ? t(TEXT_ERROR_KEY[aErr]) : undefined}
                      >
                        {(control) => (
                          <textarea
                            {...control}
                            rows={3}
                            maxLength={MAX_ANSWER_LENGTH}
                            readOnly={frozen}
                            value={candidate.answer}
                            onChange={(e) =>
                              onUpdateCandidate(candidate.id, { answer: e.target.value })
                            }
                          />
                        )}
                      </Field>
                    </fieldset>
                  </li>
                )
              })}
            </ol>

            <div>
              <Button
                type="submit"
                variant="primary"
                loading={saving}
                disabled={frozen || generating}
              >
                {t(
                  saving ? 'flashcards.suggestions.saving' : 'flashcards.suggestions.saveSelected',
                )}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Panel>
  )
}
