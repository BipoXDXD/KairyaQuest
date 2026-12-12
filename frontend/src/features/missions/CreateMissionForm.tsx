import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useActivity, useFlightActivity } from '../../shared/activity/useActivity'
import { ApiError } from '../../shared/api/client'
import { limitReachedKey } from '../../shared/i18n/limitText'
import type { MessageKey } from '../../shared/i18n/catalog'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT, type Translate } from '../../shared/i18n/useT'
import { isoToSaoPauloCivil } from '../../shared/lib/deadline'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import {
  MAX_DEADLINE_DAYS,
  MAX_DIFFICULTY,
  MAX_ESTIMATE_MINUTES,
  MAX_MISSION_TEXT_LENGTH,
  MIN_ESTIMATE_MINUTES,
  type Mission,
} from '../../shared/types/mission'
import { Button, Field, Panel, StatusLine } from '../../shared/ui'
import { createMission } from './api'
import {
  MIN_CREATE_DIFFICULTY,
  QUICK_DURATION_PRESETS,
  discardCreateMissionDraft,
  emptyCreateMissionDraft,
  isCreateMissionDraftEmpty,
  missionTextExcess,
  readCreateMissionDraft,
  saveCreateMissionDraft,
  toMissionCreateInput,
  validateCreateMissionDraft,
  type CreateMissionDraft,
  type CreateMissionField,
  type CreateMissionFieldError,
} from './createMissionDraft'

const MS_PER_DAY = 24 * 60 * 60 * 1000
const DIFFICULTY_LEVELS = Array.from(
  { length: MAX_DIFFICULTY - MIN_CREATE_DIFFICULTY + 1 },
  (_, index) => MIN_CREATE_DIFFICULTY + index,
)

export interface CreateMissionFormProps {
  scope?: SessionScope
  activity?: ActivityPort
  defaultOpen?: boolean
  onCreated: (mission: Mission) => void
}

type MissionTextField = 'instructions' | 'completionCriterion'

type SubmitFailure = {
  kind: 'retryable' | 'reusedKey' | 'validation'
  messageKey: MessageKey
  vars?: Record<string, number>
}

function describeCreateFailure(error: unknown): SubmitFailure {
  if (error instanceof ApiError) {
    if (error.kind === 'network') {
      return { kind: 'retryable', messageKey: 'missions.create.failure.offline' }
    }
    if (error.kind === 'timeout') {
      return { kind: 'retryable', messageKey: 'missions.create.failure.unconfirmed' }
    }
    if (error.code === 'chave_de_idempotencia_reutilizada') {
      return { kind: 'reusedKey', messageKey: 'missions.create.failure.reusedKey' }
    }
    if (error.code === 'estimativa_fora_do_limite') {
      return {
        kind: 'validation',
        messageKey: 'missions.create.failure.estimateOutOfBounds',
        vars: { min: MIN_ESTIMATE_MINUTES, max: MAX_ESTIMATE_MINUTES },
      }
    }
    if (error.code === 'prazo_fora_do_limite') {
      return {
        kind: 'validation',
        messageKey: 'missions.create.failure.deadlineOutOfBounds',
        vars: { days: MAX_DEADLINE_DAYS },
      }
    }
    const limit = limitReachedKey(error)
    if (limit !== null) {
      return { kind: 'validation', messageKey: limit }
    }
    if (error.status === 422 || error.status === 400) {
      return { kind: 'validation', messageKey: 'missions.create.failure.invalid' }
    }
  }
  return { kind: 'retryable', messageKey: 'missions.create.failure.unconfirmed' }
}

function fieldErrorText(
  error: CreateMissionFieldError | undefined,
  t: Translate,
): string | undefined {
  if (error === undefined) return undefined
  switch (error) {
    case 'required':
      return t('missions.create.error.required')
    case 'invalidChars':
      return t('missions.create.error.invalidChars')
    case 'tooLong':
      return t('missions.create.error.tooLong', { max: MAX_MISSION_TEXT_LENGTH })
    case 'minutesRange':
      return t('missions.create.error.minutesRange', {
        min: MIN_ESTIMATE_MINUTES,
        max: MAX_ESTIMATE_MINUTES,
      })
    case 'missingDeadline':
      return t('missions.create.error.missingDeadline')
    case 'nonexistentTime':
      return t('missions.create.error.nonexistentTime')
    case 'deadlinePast':
      return t('missions.create.error.deadlinePast')
    case 'deadlineTooFar':
      return t('missions.create.error.deadlineTooFar', { days: MAX_DEADLINE_DAYS })
  }
}

export function CreateMissionForm({
  scope,
  activity,
  defaultOpen = false,
  onCreated,
}: CreateMissionFormProps) {
  const scopeKey = scope === undefined ? '' : `${scope.accountId}:${String(scope.epoch)}`
  return (
    <ScopedCreateMissionForm
      key={scopeKey}
      scope={scope}
      activity={activity}
      defaultOpen={defaultOpen}
      onCreated={onCreated}
    />
  )
}

function ScopedCreateMissionForm({
  scope,
  activity,
  defaultOpen = false,
  onCreated,
}: CreateMissionFormProps) {
  const t = useT()
  const { locale } = useLocale()
  const formId = useId()
  const difficultyLabelId = `${formId}-difficulty-label`
  const presetsLabelId = `${formId}-presets-label`
  const { port: activityPort, snapshot: activitySnapshot } = useActivity(activity)
  const frozen = activitySnapshot.frozen

  const [open, setOpen] = useState(defaultOpen)
  const [draft, setDraft] = useState<CreateMissionDraft>(emptyCreateMissionDraft)
  const [attempted, setAttempted] = useState(false)
  const [validationNowMs, setValidationNowMs] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [failure, setFailure] = useState<SubmitFailure | null>(null)
  const [createdNotice, setCreatedNotice] = useState(false)
  const [draftLoading, setDraftLoading] = useState(scope !== undefined)
  const [draftSaved, setDraftSaved] = useState(false)
  const [draftError, setDraftError] = useState(false)

  useFlightActivity(activityPort, submitting)

  const mountedRef = useRef(true)
  const draftRef = useRef<CreateMissionDraft>(draft)
  const revisionRef = useRef<number | null>(null)
  const persistSeqRef = useRef(0)
  const writeChainRef = useRef<Promise<void>>(Promise.resolve())
  const pendingKeyRef = useRef<string | null>(null)
  const inFlightRef = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)
  const [refusedSubmits, setRefusedSubmits] = useState(0)

  // Depois do render, quando os erros do envio recusado ja estao nos campos.
  useEffect(() => {
    if (refusedSubmits > 0) {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
    }
  }, [refusedSubmits])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (scope === undefined) return
    let active = true
    void readCreateMissionDraft(scope)
      .then((envelope) => {
        if (!active || !mountedRef.current) return
        if (envelope !== null) {
          revisionRef.current = envelope.revision
          draftRef.current = envelope.payload
          setDraft(envelope.payload)
          setDraftSaved(true)
          if (!isCreateMissionDraftEmpty(envelope.payload)) {
            setOpen(true)
          }
        }
        setDraftError(false)
      })
      .catch(() => {
        if (!active || !mountedRef.current) return
        setDraftError(true)
      })
      .finally(() => {
        if (active && mountedRef.current) setDraftLoading(false)
      })
    return () => {
      active = false
    }
  }, [scope])

  const enqueuePersist = useCallback(
    (nextDraft: CreateMissionDraft) => {
      if (scope === undefined) return
      const seq = ++persistSeqRef.current
      setDraftSaved(false)
      writeChainRef.current = writeChainRef.current
        .then(async () => {
          const empty = isCreateMissionDraftEmpty(nextDraft)
          if (empty) {
            if (revisionRef.current === null) {
              return
            }
            await discardCreateMissionDraft(scope, revisionRef.current)
            revisionRef.current = null
            if (mountedRef.current) {
              setDraftError(false)
            }
            return
          }
          const saved = await saveCreateMissionDraft(scope, nextDraft, revisionRef.current)
          revisionRef.current = saved.revision
          if (mountedRef.current && persistSeqRef.current === seq) {
            setDraftSaved(true)
            setDraftError(false)
          }
        })
        .catch(() => {
          if (mountedRef.current) setDraftError(true)
        })
    },
    [scope],
  )

  const updateDraft = useCallback(
    (updater: (current: CreateMissionDraft) => CreateMissionDraft) => {
      pendingKeyRef.current = null
      setFailure(null)
      setCreatedNotice(false)
      const next = updater(draftRef.current)
      draftRef.current = next
      setDraft(next)
      enqueuePersist(next)
    },
    [enqueuePersist],
  )

  const handleDiscard = useCallback(async () => {
    pendingKeyRef.current = null
    setFailure(null)
    setAttempted(false)
    const clean = emptyCreateMissionDraft()
    draftRef.current = clean
    setDraft(clean)
    enqueuePersist(clean)
    await writeChainRef.current
  }, [enqueuePersist])

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (inFlightRef.current || submitting || frozen) return
    const nowMs = Date.now()
    setValidationNowMs(nowMs)
    setAttempted(true)
    setFailure(null)
    setCreatedNotice(false)

    const issues = validateCreateMissionDraft(draft, nowMs)
    if (Object.keys(issues).length > 0) {
      setRefusedSubmits((count) => count + 1)
      return
    }

    const idempotencyKey = pendingKeyRef.current ?? crypto.randomUUID()
    pendingKeyRef.current = idempotencyKey
    inFlightRef.current = true
    setSubmitting(true)

    try {
      const mission = await createMission(toMissionCreateInput(draft), idempotencyKey, scope)
      if (!mountedRef.current) return
      pendingKeyRef.current = null
      setAttempted(false)
      const clean = emptyCreateMissionDraft()
      draftRef.current = clean
      setDraft(clean)
      if (scope !== undefined) {
        enqueuePersist(clean)
        await writeChainRef.current
      }
      if (!mountedRef.current) return
      setCreatedNotice(true)
      setOpen(false)
      onCreated(mission)
    } catch (error) {
      if (!mountedRef.current) return
      const nextFailure = describeCreateFailure(error)
      if (nextFailure.kind !== 'retryable') {
        pendingKeyRef.current = null
      }
      setFailure(nextFailure)
    } finally {
      inFlightRef.current = false
      if (mountedRef.current) setSubmitting(false)
    }
  }

  const issues = validateCreateMissionDraft(draft, validationNowMs)
  const errorOf = (field: CreateMissionField) =>
    attempted ? fieldErrorText(issues[field], t) : undefined
  // O texto longo demais aparece na hora, porque nao depende de a pessoa
  // terminar de preencher; os outros erros esperam a primeira tentativa.
  const textErrorOf = (field: MissionTextField) => {
    if (issues[field] !== 'tooLong') return errorOf(field)
    const count = missionTextExcess(draft[field])
    const key = plural(locale, count, {
      one: 'missions.create.error.tooLong.one',
      other: 'missions.create.error.tooLong.other',
    })
    return t(key, { count, max: MAX_MISSION_TEXT_LENGTH })
  }
  // Sem o numero, que mudaria a cada tecla e faria o leitor de tela repetir.
  // Vazio com o formulario fechado: reabrir com o texto longo volta a anunciar.
  const limitAnnouncement = (field: MissionTextField, label: MessageKey) =>
    open && issues[field] === 'tooLong' ? `${t(label)}: ${fieldErrorText('tooLong', t)}` : ''
  const minCivil = isoToSaoPauloCivil(new Date(validationNowMs || 0).toISOString())
  const maxCivil = isoToSaoPauloCivil(
    new Date(
      (validationNowMs || Date.UTC(2030, 0, 1)) + MAX_DEADLINE_DAYS * MS_PER_DAY,
    ).toISOString(),
  )

  return (
    <div className="mb-4 flex flex-col gap-3" data-testid="create-mission-container">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button
          variant={open ? 'secondary' : 'primary'}
          data-testid="create-mission-toggle"
          aria-expanded={open}
          disabled={submitting}
          onClick={() => {
            setValidationNowMs(Date.now())
            setOpen((was) => !was)
          }}
        >
          {t(open ? 'missions.create.close' : 'missions.create.open')}
        </Button>

        <div className={createdNotice ? undefined : 'sr-only'}>
          <StatusLine
            tone={createdNotice ? 'success' : 'neutral'}
            data-testid="create-mission-status"
          >
            {createdNotice ? t('missions.create.success') : ''}
          </StatusLine>
        </div>
      </div>

      {/* Fora do formulario, para ja existirem quando o rascunho longo o abre. O
          texto nao muda enquanto a pessoa digita, entao cada aparicao fala uma vez. */}
      <div className="sr-only" data-testid="create-mission-instructions-limit">
        <StatusLine tone="danger">
          {limitAnnouncement('instructions', 'missions.create.field.instructions')}
        </StatusLine>
      </div>
      <div className="sr-only" data-testid="create-mission-criterion-limit">
        <StatusLine tone="danger">
          {limitAnnouncement('completionCriterion', 'missions.create.field.criterion')}
        </StatusLine>
      </div>

      {draftLoading && (
        <StatusLine data-testid="create-mission-draft-loading">
          {t('missions.create.draft.loading')}
        </StatusLine>
      )}

      {draftError && (
        <p
          role="alert"
          data-testid="create-mission-draft-error"
          className="text-sm text-feedback-danger"
        >
          {t('missions.create.draft.error')}
        </p>
      )}

      {open && (
        <Panel as="section" elevation="surface" aria-labelledby={`${formId}-title`}>
          <form
            ref={formRef}
            noValidate
            data-testid="create-mission-form"
            onSubmit={(event) => void handleSubmit(event)}
            className="flex flex-col gap-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 id={`${formId}-title`} className="text-lg text-text-primary">
                  {t('missions.create.title')}
                </h3>
                <p className="mt-1 text-sm text-text-muted">{t('missions.create.subtitle')}</p>
              </div>
              {draftSaved && (
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    data-testid="create-mission-draft-saved"
                    className="text-xs text-text-muted"
                  >
                    {t('missions.create.draft.saved')}
                  </span>
                  <Button
                    variant="tertiary"
                    data-testid="create-mission-discard"
                    disabled={submitting || frozen}
                    onClick={() => void handleDiscard()}
                  >
                    {t('missions.create.draft.discard')}
                  </Button>
                </div>
              )}
            </div>

            <Field
              label={t('missions.create.field.instructions')}
              help={t('missions.create.field.instructionsHelp', { max: MAX_MISSION_TEXT_LENGTH })}
              error={textErrorOf('instructions')}
            >
              {(control) => (
                <textarea
                  {...control}
                  rows={2}
                  disabled={submitting || frozen}
                  data-testid="create-mission-instructions"
                  value={draft.instructions}
                  onChange={(event) =>
                    updateDraft((prev) => ({ ...prev, instructions: event.target.value }))
                  }
                />
              )}
            </Field>

            <Field
              label={t('missions.create.field.criterion')}
              help={t('missions.create.field.criterionHelp', { max: MAX_MISSION_TEXT_LENGTH })}
              error={textErrorOf('completionCriterion')}
            >
              {(control) => (
                <input
                  {...control}
                  type="text"
                  disabled={submitting || frozen}
                  data-testid="create-mission-criterion"
                  value={draft.completionCriterion}
                  onChange={(event) =>
                    updateDraft((prev) => ({ ...prev, completionCriterion: event.target.value }))
                  }
                />
              )}
            </Field>

            <div className="flex flex-col gap-2">
              <p id={presetsLabelId} className="font-body text-base font-bold text-text-primary">
                {t('missions.create.presets.label')}
              </p>
              <div role="group" aria-labelledby={presetsLabelId} className="flex flex-wrap gap-2">
                {QUICK_DURATION_PRESETS.map((minutes) => {
                  const selected = draft.estimatedMinutes.trim() === String(minutes)
                  return (
                    <button
                      key={minutes}
                      type="button"
                      data-testid={`create-mission-preset-${String(minutes)}`}
                      aria-pressed={selected}
                      disabled={submitting || frozen}
                      onClick={() =>
                        updateDraft((prev) => ({ ...prev, estimatedMinutes: String(minutes) }))
                      }
                      className={`inline-flex min-h-11 items-center justify-center rounded-pill border px-4 font-body text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-60 ${
                        selected
                          ? 'border-transparent bg-action-primary text-text-on-action'
                          : 'border-border-strong bg-bg-raised text-text-primary hover:border-text-primary'
                      }`}
                    >
                      {t('missions.create.presets.minutes', { minutes })}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t('missions.create.field.estimatedMinutes')}
                help={t('missions.create.field.estimatedMinutesHelp', {
                  min: MIN_ESTIMATE_MINUTES,
                  max: MAX_ESTIMATE_MINUTES,
                })}
                error={errorOf('estimatedMinutes')}
              >
                {(control) => (
                  <input
                    {...control}
                    type="number"
                    inputMode="numeric"
                    min={MIN_ESTIMATE_MINUTES}
                    max={MAX_ESTIMATE_MINUTES}
                    disabled={submitting || frozen}
                    data-testid="create-mission-minutes"
                    value={draft.estimatedMinutes}
                    onChange={(event) =>
                      updateDraft((prev) => ({ ...prev, estimatedMinutes: event.target.value }))
                    }
                  />
                )}
              </Field>

              <Field
                label={t('missions.create.field.deadline')}
                help={t('missions.create.field.deadlineHelp', { days: MAX_DEADLINE_DAYS })}
                error={errorOf('deadlineCivil')}
              >
                {(control) => (
                  <input
                    {...control}
                    type="datetime-local"
                    min={validationNowMs > 0 ? minCivil : undefined}
                    max={validationNowMs > 0 ? maxCivil : undefined}
                    disabled={submitting || frozen}
                    data-testid="create-mission-deadline"
                    value={draft.deadlineCivil}
                    onChange={(event) =>
                      updateDraft((prev) => ({ ...prev, deadlineCivil: event.target.value }))
                    }
                  />
                )}
              </Field>
            </div>

            <div className="flex flex-col gap-2">
              <p id={difficultyLabelId} className="font-body text-base font-bold text-text-primary">
                {t('missions.create.field.difficulty')}
              </p>
              <div
                role="group"
                aria-labelledby={difficultyLabelId}
                className="flex flex-wrap gap-2"
              >
                {DIFFICULTY_LEVELS.map((level) => {
                  const selected = draft.difficulty === level
                  return (
                    <button
                      key={level}
                      type="button"
                      data-testid={`create-mission-difficulty-${String(level)}`}
                      aria-pressed={selected}
                      disabled={submitting || frozen}
                      onClick={() => updateDraft((prev) => ({ ...prev, difficulty: level }))}
                      className={`inline-flex min-h-11 items-center justify-center rounded-pill border px-3 font-body text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-60 ${
                        selected
                          ? 'border-transparent bg-action-primary text-text-on-action'
                          : 'border-border-strong bg-bg-raised text-text-primary hover:border-text-primary'
                      }`}
                    >
                      {t('missions.create.field.difficultyOption', {
                        n: level,
                        max: MAX_DIFFICULTY,
                      })}
                    </button>
                  )
                })}
              </div>
            </div>

            {failure !== null && (
              <p
                role="alert"
                data-testid="create-mission-error"
                className="text-sm text-feedback-danger"
              >
                {t(failure.messageKey, failure.vars)}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                variant="primary"
                loading={submitting}
                disabled={frozen}
                data-testid="create-mission-submit"
              >
                {t(
                  submitting
                    ? 'missions.create.submitting'
                    : failure?.kind === 'retryable'
                      ? 'missions.create.retry'
                      : 'missions.create.submit',
                )}
              </Button>
            </div>
          </form>
        </Panel>
      )}
    </div>
  )
}
