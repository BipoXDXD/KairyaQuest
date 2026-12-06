import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefCallback,
} from 'react'
import { MUTATION_TIMEOUT_MS, postJson } from '../../shared/api/client'
import { getSessionContext } from '../../shared/api/sessionContext'
import { runSyncActivity, useActivity } from '../../shared/activity/useActivity'
import type { MessageKey } from '../../shared/i18n/catalog'
import type { Locale } from '../../shared/i18n/locale'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT, type Translate } from '../../shared/i18n/useT'
import { formatCivilDate } from '../../shared/lib/civilDate'
import { registerLocalWriteFlusher } from '../../shared/storage/localSessionBridge'
import { LocalStorageError } from '../../shared/storage/types'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import { MAX_DIFFICULTY } from '../../shared/types/mission'
import { Badge, Button, Field, Panel, StatusLine, type StatusTone } from '../../shared/ui'
import { addCivilDays, weekStartsOf, type WeekChoice } from './planDates'
import { describePlanFailure, type PlanFailure } from './planFailure'
import type { Plan } from './types'
import {
  COUNTER_VISIBLE_FROM,
  MAX_MINUTES,
  MAX_TEXT_LENGTH,
  MIN_DIFFICULTY,
  MIN_MINUTES,
  WeekPlanDraftSession,
  copyMondayToUntouched,
  dayFieldKey,
  emptyStoredDraft,
  isDayReady,
  toPlanBody,
  toPlanDraft,
  trialFieldKey,
  validateDraft,
  type DayDraft,
  type DraftWriteState,
  type FieldError,
  type ReceiptCheckResult,
  type StoredWeekPlanDraft,
  type TrialDraft,
  type WeekPlanPendingEntry,
} from './weekPlanDraft'

const WEEKS: readonly WeekChoice[] = ['current', 'next']

const WEEK_LABEL: Record<WeekChoice, MessageKey> = {
  current: 'campaigns.form.week.current',
  next: 'campaigns.form.week.next',
}

const ERROR_TEXT: Record<FieldError, MessageKey> = {
  required: 'campaigns.form.error.required',
  tooLong: 'campaigns.form.error.tooLong',
  minutesRange: 'campaigns.form.error.minutesRange',
  invalidChars: 'campaigns.form.error.invalidChars',
}

const DIFFICULTIES = Array.from(
  { length: MAX_DIFFICULTY - MIN_DIFFICULTY + 1 },
  (_, index) => MIN_DIFFICULTY + index,
)

const LEGEND_CLASS = 'mb-2 font-body text-base font-bold text-text-primary'
const FIELDSET_CLASS = 'flex min-w-0 flex-col gap-4'

const STORAGE_ERRORS: Partial<Record<LocalStorageError['code'], MessageKey>> = {
  quota_exceeded: 'campaigns.form.draft.error.quota',
  revision_conflict: 'campaigns.form.draft.error.conflict',
  operation_conflict: 'campaigns.form.draft.error.conflict',
  stale_session: 'campaigns.form.draft.error.scope',
  session_expired: 'campaigns.form.draft.error.scope',
  invalid_schema: 'campaigns.form.draft.error.schema',
  future_schema: 'campaigns.form.draft.error.schema',
}

function storageErrorKey(error: unknown): MessageKey {
  if (error instanceof LocalStorageError) {
    return STORAGE_ERRORS[error.code] ?? 'campaigns.form.draft.error.generic'
  }
  return 'campaigns.form.draft.error.generic'
}

type PendingFeedback =
  'unknown' | 'not_found' | 'missing_fingerprint' | 'fingerprint_mismatch' | 'check_error'

const PENDING_MESSAGE: Record<PendingFeedback, MessageKey> = {
  unknown: 'campaigns.form.pending.unknown',
  not_found: 'campaigns.form.pending.notFound',
  missing_fingerprint: 'campaigns.form.pending.missingFingerprint',
  fingerprint_mismatch: 'campaigns.form.pending.mismatch',
  check_error: 'campaigns.form.pending.checkError',
}

/** O que a linha de status diz agora; o rascunho e as falhas de campo vivem fora dele. */
type Notice =
  | { kind: 'none' }
  | { kind: 'copied' }
  | { kind: 'copiedToWeek'; weekStart: string }
  | { kind: 'receiptConfirmed'; weekStart: string }
  | { kind: 'sending' }
  | { kind: 'created' }
  | { kind: 'failed'; failure: PlanFailure }

function failureText(failure: PlanFailure, t: Translate): string {
  return failure.recovery === undefined
    ? t(failure.message)
    : `${t(failure.message)} ${t(failure.recovery)}`
}

/** A linha de status: texto e tom, ou texto vazio no repouso (a `StatusLine` fica montada). */
function statusOf(
  notice: Notice,
  summaryCount: number,
  t: Translate,
  locale: Locale,
): { tone: StatusTone; text: string } {
  if (notice.kind === 'failed') {
    return { tone: 'danger', text: failureText(notice.failure, t) }
  }
  if (notice.kind === 'created') {
    return { tone: 'success', text: t('campaigns.form.success') }
  }
  if (notice.kind === 'receiptConfirmed') {
    return {
      tone: 'success',
      text: t('campaigns.form.receipt.confirmed', {
        date: formatCivilDate(notice.weekStart, locale),
      }),
    }
  }
  if (summaryCount > 0) {
    const key = plural(locale, summaryCount, {
      one: 'campaigns.form.error.summary.one',
      other: 'campaigns.form.error.summary.other',
    })
    return { tone: 'danger', text: t(key, { n: summaryCount }) }
  }
  if (notice.kind === 'copied') {
    return { tone: 'neutral', text: t('campaigns.form.copyMonday.done') }
  }
  if (notice.kind === 'copiedToWeek') {
    return {
      tone: 'neutral',
      text: t('campaigns.form.ended.copied', {
        date: formatCivilDate(notice.weekStart, locale),
      }),
    }
  }
  return { tone: 'neutral', text: '' }
}

function weekChoiceOf(weekStart: string, weeks: Record<WeekChoice, string>): WeekChoice | null {
  if (weekStart === weeks.current) return 'current'
  if (weekStart === weeks.next) return 'next'
  return null
}

function feedbackForReceiptResult(
  result: Exclude<ReceiptCheckResult, { status: 'confirmed' }>,
): PendingFeedback {
  return result.status
}

interface Binding {
  /** O erro a mostrar neste campo agora, ou `undefined`. */
  error: (key: string) => string | undefined
  touch: (key: string) => void
  register: (key: string) => RefCallback<HTMLElement>
  readOnly: boolean
}

function TextArea({
  fieldKey,
  label,
  help,
  value,
  bind,
  onChange,
}: {
  fieldKey: string
  label: string
  help: string
  value: string
  bind: Binding
  onChange: (value: string) => void
}) {
  const t = useT()
  const used = value.length
  const counter =
    used >= COUNTER_VISIBLE_FROM
      ? ` ${t('campaigns.form.counter', { used, max: MAX_TEXT_LENGTH })}`
      : ''
  return (
    <Field label={label} help={`${help}${counter}`} error={bind.error(fieldKey)}>
      {(control) => (
        <textarea
          {...control}
          ref={bind.register(fieldKey)}
          data-testid={`week-plan-${fieldKey}`}
          rows={3}
          maxLength={MAX_TEXT_LENGTH}
          required
          value={value}
          readOnly={bind.readOnly}
          aria-readonly={bind.readOnly ? true : undefined}
          onChange={(event) => {
            onChange(event.target.value)
          }}
          onBlur={() => {
            bind.touch(fieldKey)
          }}
        />
      )}
    </Field>
  )
}

function MinutesInput({
  fieldKey,
  value,
  bind,
  onChange,
}: {
  fieldKey: string
  value: string
  bind: Binding
  onChange: (value: string) => void
}) {
  const t = useT()
  return (
    <Field label={t('campaigns.form.field.minutes')} error={bind.error(fieldKey)}>
      {(control) => (
        <input
          {...control}
          ref={bind.register(fieldKey)}
          data-testid={`week-plan-${fieldKey}`}
          type="number"
          inputMode="numeric"
          min={MIN_MINUTES}
          max={MAX_MINUTES}
          step={1}
          required
          value={value}
          readOnly={bind.readOnly}
          aria-readonly={bind.readOnly ? true : undefined}
          onChange={(event) => {
            onChange(event.target.value)
          }}
          onBlur={() => {
            bind.touch(fieldKey)
          }}
        />
      )}
    </Field>
  )
}

function DifficultySelect({
  fieldKey,
  value,
  bind,
  onChange,
}: {
  fieldKey: string
  value: number
  bind: Binding
  onChange: (value: number) => void
}) {
  const t = useT()
  return (
    <Field label={t('campaigns.form.field.difficulty')} error={bind.error(fieldKey)}>
      {(control) => (
        <select
          {...control}
          ref={bind.register(fieldKey)}
          data-testid={`week-plan-${fieldKey}`}
          required
          value={value}
          disabled={bind.readOnly}
          onChange={(event) => {
            onChange(Number(event.target.value))
          }}
        >
          {DIFFICULTIES.map((n) => (
            <option key={n} value={n}>
              {t('campaigns.form.field.difficulty.option', { n })}
            </option>
          ))}
        </select>
      )}
    </Field>
  )
}

function DayFields({
  index,
  day,
  bind,
  onChange,
}: {
  index: number
  day: DayDraft
  bind: Binding
  onChange: (patch: Partial<DayDraft>) => void
}) {
  const t = useT()
  return (
    <div className="flex flex-col gap-4 pt-4">
      <TextArea
        fieldKey={dayFieldKey(index, 'instructions')}
        label={t('campaigns.form.field.instructions')}
        help={t('campaigns.form.field.instructions.help')}
        value={day.instructions}
        bind={bind}
        onChange={(instructions) => {
          onChange({ instructions })
        }}
      />
      <TextArea
        fieldKey={dayFieldKey(index, 'criterion')}
        label={t('campaigns.form.field.criterion')}
        help={t('campaigns.form.field.criterion.help')}
        value={day.criterion}
        bind={bind}
        onChange={(criterion) => {
          onChange({ criterion })
        }}
      />
      <DifficultySelect
        fieldKey={dayFieldKey(index, 'difficulty')}
        value={day.difficulty}
        bind={bind}
        onChange={(difficulty) => {
          onChange({ difficulty })
        }}
      />
      <MinutesInput
        fieldKey={dayFieldKey(index, 'minutes')}
        value={day.minutes}
        bind={bind}
        onChange={(minutes) => {
          onChange({ minutes })
        }}
      />
    </div>
  )
}

function TrialFields({
  trial,
  bind,
  onChange,
}: {
  trial: TrialDraft
  bind: Binding
  onChange: (patch: Partial<TrialDraft>) => void
}) {
  const t = useT()
  return (
    <>
      <TextArea
        fieldKey={trialFieldKey('instructions')}
        label={t('campaigns.form.field.instructions')}
        help={t('campaigns.form.field.instructions.help')}
        value={trial.instructions}
        bind={bind}
        onChange={(instructions) => {
          onChange({ instructions })
        }}
      />
      <TextArea
        fieldKey={trialFieldKey('criterion')}
        label={t('campaigns.form.field.criterion')}
        help={t('campaigns.form.field.criterion.help')}
        value={trial.criterion}
        bind={bind}
        onChange={(criterion) => {
          onChange({ criterion })
        }}
      />
      <MinutesInput
        fieldKey={trialFieldKey('minutes')}
        value={trial.minutes}
        bind={bind}
        onChange={(minutes) => {
          onChange({ minutes })
        }}
      />
    </>
  )
}

function Fieldset({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset className={FIELDSET_CLASS}>
      <legend className={LEGEND_CLASS}>{legend}</legend>
      {children}
    </fieldset>
  )
}

export interface WeekPlanFormProps {
  /** O servidor criou o plano (201 ou recibo correspondente confirmado). */
  onCreated: (week: WeekChoice, weekStart: string) => void
  /** A semana atual ja tinha plano (409): quem chama recarrega para mostra-lo. */
  onExists: () => void
  onCancel: () => void
  /** Escopo capturado da conta/sessao (P2 passa snapshot.scope; omitido = modo legado em memoria). */
  scope?: SessionScope
  /** Porta de atividade P5 para bloqueio sincrono e modo somente leitura no freeze. */
  activity?: ActivityPort
  /** Recurso alvo vindo do hub de rascunhos (`weekly-plan:composer` ou `weekly-plan:YYYY-MM-DD`). */
  initialResourceKey?: string
}

/**
 * O formulario do plano da semana (#142, R5): a semana absoluta, sete treinos e a prova.
 * Quando `scope` e informado, persiste rascunho e operacao pendente no IndexedDB,
 * consulta `GET /api/plans/receipt` e preserva `week_start` original na virada do domingo.
 */
export function WeekPlanForm(props: WeekPlanFormProps) {
  const { scope } = props
  const key =
    scope === undefined
      ? 'legacy'
      : JSON.stringify([scope.accountId, scope.sessionId, scope.epoch, scope.offlineUntil])
  return <ScopedWeekPlanForm key={key} {...props} />
}

function ScopedWeekPlanForm({
  onCreated,
  onExists,
  onCancel,
  scope,
  activity,
  initialResourceKey,
}: WeekPlanFormProps) {
  const t = useT()
  const { locale } = useLocale()
  const { port: activityPort, snapshot: activitySnapshot } = useActivity(activity)
  const frozen = activitySnapshot.frozen
  const titleId = useId()
  const weekName = useId()
  const copyWeekName = useId()
  const renderContext = useMemo(() => getSessionContext(), [])
  const legacyScope = useMemo(
    () => (scope === undefined ? (renderContext.scope ?? undefined) : undefined),
    [scope, renderContext],
  )
  const session = useMemo(
    () => (scope === undefined ? undefined : new WeekPlanDraftSession(scope, renderContext)),
    [scope, renderContext],
  )

  const [weeks] = useState(() => weekStartsOf(new Date()))
  const [storedDraft, setStoredDraft] = useState<StoredWeekPlanDraft>(() =>
    emptyStoredDraft(weeks.current),
  )
  const draftRef = useRef(storedDraft)
  const [draftReady, setDraftReady] = useState(() => session === undefined)
  const [hydrationError, setHydrationError] = useState<unknown>(null)
  const [writeState, setWriteState] = useState<DraftWriteState>('idle')
  const [writeError, setWriteError] = useState<unknown>(null)
  const [operationError, setOperationError] = useState<unknown>(null)
  const [hasSavedDraft, setHasSavedDraft] = useState(false)
  const [pendingEntries, setPendingEntries] = useState<WeekPlanPendingEntry[]>([])
  const [pendingFeedback, setPendingFeedback] = useState<Record<string, PendingFeedback>>({})
  const [checkingPendingId, setCheckingPendingId] = useState<string | null>(null)
  const [copyTarget, setCopyTarget] = useState<WeekChoice | null>(null)

  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set<string>())
  const [attempted, setAttempted] = useState(false)
  const [notice, setNotice] = useState<Notice>({ kind: 'none' })
  const [openDays, setOpenDays] = useState<ReadonlySet<number>>(() => new Set([0]))
  const [focusRequest, setFocusRequest] = useState<{ key: string } | null>(null)
  const fields = useRef(new Map<string, HTMLElement>())
  const firstRadio = useRef<HTMLInputElement>(null)
  const statusBox = useRef<HTMLDivElement>(null)
  const activeSubmission = useRef<symbol | null>(null)
  const focusedOnReady = useRef(false)

  const syncSession = useCallback(() => {
    if (session === undefined || !session.current()) return
    setWriteState(session.writeState)
    setWriteError(session.writeError)
    setHasSavedDraft(session.draft !== null || session.storedRevision !== null)
    setPendingEntries(session.allOperations())
  }, [session])

  const applyReceiptConfirmation = useCallback(
    (activeSession: WeekPlanDraftSession, weekStart: string) => {
      syncSession()
      const confirmedChoice = weekChoiceOf(weekStart, weeks)
      const draftWeek = activeSession.draft?.weekStart ?? weekStart
      if (confirmedChoice !== null && draftWeek === weekStart) {
        setNotice({ kind: 'created' })
        onCreated(confirmedChoice, weekStart)
        return
      }
      setNotice({ kind: 'receiptConfirmed', weekStart })
      if (confirmedChoice === 'current') {
        onExists()
      }
    },
    [onCreated, onExists, syncSession, weeks],
  )

  const runPendingReceiptAction = useCallback(
    async (
      activeSession: WeekPlanDraftSession,
      entry: WeekPlanPendingEntry,
      action: () => Promise<ReceiptCheckResult>,
      onActionError: (error: unknown) => void,
    ) => {
      const release = activityPort.tryStart()
      if (release === null) return
      setCheckingPendingId(entry.operation.operationId)
      try {
        const result = await action()
        if (!activeSession.current()) return
        if (result.status === 'confirmed') {
          applyReceiptConfirmation(activeSession, entry.body.week_start)
        } else {
          setPendingFeedback((previous) => ({
            ...previous,
            [entry.operation.operationId]: feedbackForReceiptResult(result),
          }))
        }
      } catch (error) {
        if (!activeSession.current()) return
        onActionError(error)
      } finally {
        release()
        if (activeSession.current()) {
          setCheckingPendingId(null)
          syncSession()
        }
      }
    },
    [activityPort, applyReceiptConfirmation, syncSession],
  )

  useEffect(() => {
    if (session === undefined) return
    session.mount()
    const stopFlusher = registerLocalWriteFlusher(session.scope, {
      flush: () => session.flushDraftWrites(),
      hasPendingWrites: () => session.hasPendingDraftWrites(),
    })
    void session
      .hydrate()
      .then(async () => {
        if (session.draft !== null) {
          draftRef.current = session.draft
          setStoredDraft(session.draft)
        }
        setDraftReady(true)
        syncSession()
        const target = session.latestOperation(initialResourceKey)
        if (target === null) return
        await runPendingReceiptAction(
          session,
          target,
          () => session.checkReceipt(target, syncSession),
          () => {
            setPendingFeedback((previous) => ({
              ...previous,
              [target.operation.operationId]: 'check_error',
            }))
          },
        )
      })
      .catch((error: unknown) => {
        if (session.current()) {
          setHydrationError(error)
        }
      })
    return () => {
      stopFlusher()
      session.unmount()
    }
  }, [initialResourceKey, runPendingReceiptAction, session, syncSession])

  useLayoutEffect(
    () => () => {
      activeSubmission.current = null
    },
    [],
  )
  useEffect(() => {
    if (draftReady && !focusedOnReady.current) {
      focusedOnReady.current = true
      firstRadio.current?.focus()
    }
  }, [draftReady])
  useEffect(() => {
    if (focusRequest !== null) {
      fields.current.get(focusRequest.key)?.focus()
    }
  }, [focusRequest])

  const draftWeekChoice = weekChoiceOf(storedDraft.weekStart, weeks)
  const isEndedWeek = draftWeekChoice === null
  const draftAsPlanDraft = toPlanDraft(storedDraft, draftWeekChoice ?? 'current')
  const issues = validateDraft(draftAsPlanDraft)
  const invalidKeys = new Map(issues.map((issue) => [issue.key, issue.error]))
  const bind: Binding = {
    readOnly: frozen,
    error: (key) => {
      const error = invalidKeys.get(key)
      return error !== undefined && (attempted || touched.has(key))
        ? t(ERROR_TEXT[error], {
            max: MAX_TEXT_LENGTH,
            minMinutes: MIN_MINUTES,
            maxMinutes: MAX_MINUTES,
          })
        : undefined
    },
    touch: (key) => {
      setTouched((previous) => new Set(previous).add(key))
    },
    register: (key) => (node) => {
      if (node === null) {
        fields.current.delete(key)
      } else {
        fields.current.set(key, node)
      }
    },
  }

  const activePending =
    pendingEntries.find((entry) => entry.body.week_start === storedDraft.weekStart) ??
    pendingEntries.at(-1) ??
    null
  const pendingForSelectedWeek =
    pendingEntries.find((entry) => entry.body.week_start === storedDraft.weekStart) ?? null

  const busy = notice.kind === 'sending' || notice.kind === 'created' || checkingPendingId !== null
  const blocked = busy || frozen
  const status = statusOf(notice, attempted ? issues.length : 0, t, locale)

  function commitDraft(updater: (previous: StoredWeekPlanDraft) => StoredWeekPlanDraft) {
    runSyncActivity(activityPort, () => {
      const next = updater(draftRef.current)
      draftRef.current = next
      setStoredDraft(next)
      setOperationError(null)
      if (session !== undefined) {
        session.save(next, syncSession)
        syncSession()
      }
    })
  }

  function updateDay(index: number, patch: Partial<DayDraft>) {
    commitDraft((previous) => ({
      ...previous,
      days: previous.days.map((day, i) => (i === index ? { ...day, ...patch } : day)),
    }))
  }

  function setDayOpen(index: number, open: boolean) {
    setOpenDays((previous) => {
      const next = new Set(previous)
      if (open) {
        next.add(index)
      } else {
        next.delete(index)
      }
      return next
    })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (blocked || isEndedWeek || pendingForSelectedWeek !== null) {
      return
    }
    setAttempted(true)
    const [first] = issues
    if (first !== undefined) {
      setNotice({ kind: 'none' })
      if (first.day !== null) {
        setDayOpen(first.day, true)
      }
      setFocusRequest({ key: first.key })
      return
    }
    const release = activityPort.tryStart()
    if (release === null) return
    const body = toPlanBody(draftAsPlanDraft, storedDraft.weekStart)
    const submission = Symbol()
    activeSubmission.current = submission
    setNotice({ kind: 'sending' })
    try {
      if (session !== undefined) {
        await session.submitNew(body, syncSession)
      } else {
        await postJson<Plan>('/plans', body, {
          timeoutMs: MUTATION_TIMEOUT_MS,
          scope: legacyScope,
        })
      }
    } catch (error) {
      if (
        activeSubmission.current !== submission ||
        (session !== undefined && !session.current())
      ) {
        return
      }
      if (session !== undefined && error instanceof LocalStorageError) {
        setOperationError(error)
        syncSession()
        setNotice({ kind: 'none' })
        return
      }
      const failure = describePlanFailure(error, draftWeekChoice)
      setNotice({ kind: 'failed', failure })
      // O foco estava no botao; a falha e dita na linha de status.
      statusBox.current?.focus()
      if (failure.action === 'choose-next') {
        commitDraft((previous) => ({ ...previous, weekStart: weeks.next }))
      }
      if (failure.action === 'refresh') {
        onExists()
      }
      syncSession()
      return
    } finally {
      release()
    }
    if (activeSubmission.current !== submission || (session !== undefined && !session.current())) {
      return
    }
    syncSession()
    setNotice({ kind: 'created' })
    onCreated(draftWeekChoice, storedDraft.weekStart)
  }

  async function handleCheckReceipt(
    activeSession: WeekPlanDraftSession,
    entry: WeekPlanPendingEntry,
  ) {
    await runPendingReceiptAction(
      activeSession,
      entry,
      () => activeSession.checkReceipt(entry, syncSession),
      () => {
        setPendingFeedback((previous) => ({
          ...previous,
          [entry.operation.operationId]: 'check_error',
        }))
      },
    )
  }

  async function handleRetryPending(
    activeSession: WeekPlanDraftSession,
    entry: WeekPlanPendingEntry,
    entryChoice: WeekChoice,
  ) {
    await runPendingReceiptAction(
      activeSession,
      entry,
      () => activeSession.retryOperation(entry, syncSession),
      (error) => {
        const failure = describePlanFailure(error, entryChoice)
        setNotice({ kind: 'failed', failure })
        statusBox.current?.focus()
      },
    )
  }

  async function handleDiscardPending(
    activeSession: WeekPlanDraftSession,
    entry: WeekPlanPendingEntry,
  ) {
    const release = activityPort.tryStart()
    if (release === null) return
    setCheckingPendingId(entry.operation.operationId)
    try {
      await activeSession.discardOperation(entry.operation.operationId)
    } finally {
      release()
      if (activeSession.current()) {
        setCheckingPendingId(null)
        syncSession()
      }
    }
  }

  if (hydrationError !== null) {
    return (
      <div className="flex flex-col gap-4" data-testid="week-plan-hydration-error">
        <p role="alert" className="text-feedback-danger">
          {t(storageErrorKey(hydrationError))}
        </p>
        <div>
          <Button data-testid="week-plan-cancel" onClick={onCancel}>
            {t('campaigns.form.cancel')}
          </Button>
        </div>
      </div>
    )
  }

  if (!draftReady) {
    return (
      <p data-testid="week-plan-loading" className="text-text-muted">
        {t('campaigns.form.loading')}
      </p>
    )
  }

  const activeFeedback =
    activePending === null
      ? null
      : (pendingFeedback[activePending.operation.operationId] ?? 'unknown')
  const activePendingChoice =
    activePending === null ? null : weekChoiceOf(activePending.body.week_start, weeks)

  return (
    <form
      noValidate
      aria-labelledby={titleId}
      data-testid="week-plan-form"
      onSubmit={(event) => {
        void submit(event)
      }}
      className="flex flex-col gap-6 text-left"
    >
      <div className="flex flex-col gap-2">
        <h3 id={titleId} className="text-xl text-text-primary">
          {t('campaigns.form.title')}
        </h3>
        <p className="text-text-muted">{t('campaigns.form.intro')}</p>
        {session !== undefined && (
          <div className="flex flex-wrap items-center gap-3">
            <p
              role="status"
              data-testid="week-plan-draft-status"
              className="text-sm text-text-muted"
            >
              {writeState === 'saving'
                ? t('campaigns.form.draft.saving')
                : writeState === 'saved'
                  ? t('campaigns.form.draft.saved')
                  : ''}
            </p>
            {hasSavedDraft && (
              <Button
                variant="tertiary"
                disabled={blocked}
                data-testid="week-plan-discard-draft"
                onClick={() => {
                  runSyncActivity(activityPort, () => {
                    const reset = emptyStoredDraft(weeks.current)
                    draftRef.current = reset
                    setStoredDraft(reset)
                    setOperationError(null)
                    session.discardComposerDraft(syncSession)
                    setTouched(new Set())
                    setAttempted(false)
                    setNotice({ kind: 'none' })
                    syncSession()
                  })
                }}
              >
                {t('campaigns.form.draft.discard')}
              </Button>
            )}
          </div>
        )}
        {(writeError ?? operationError) !== null && (
          <p
            role="alert"
            data-testid="week-plan-draft-error"
            className="text-sm text-feedback-danger"
          >
            {t(storageErrorKey(writeError ?? operationError))}
          </p>
        )}
      </div>

      {session !== undefined && activePending !== null && (
        <Panel elevation="raised" data-testid="week-plan-pending-panel">
          <div className="flex flex-col gap-3">
            <p className="font-bold text-text-primary">
              {t('campaigns.form.pending.title', {
                date: formatCivilDate(activePending.body.week_start, locale),
              })}
            </p>
            <p role="status" className="text-sm text-text-muted">
              {checkingPendingId === activePending.operation.operationId
                ? t('campaigns.form.pending.checking')
                : t(PENDING_MESSAGE[activeFeedback!], {
                    date: formatCivilDate(activePending.body.week_start, locale),
                  })}
            </p>
            <div className="flex flex-wrap gap-3">
              <Button
                data-testid="week-plan-check-receipt"
                disabled={blocked}
                onClick={() => {
                  void handleCheckReceipt(session, activePending)
                }}
              >
                {t('campaigns.form.pending.checkReceipt')}
              </Button>
              {activePendingChoice !== null && (
                <Button
                  data-testid="week-plan-retry-pending"
                  disabled={blocked}
                  onClick={() => {
                    void handleRetryPending(session, activePending, activePendingChoice)
                  }}
                >
                  {t('campaigns.form.pending.retryOriginal')}
                </Button>
              )}
              <Button
                variant="tertiary"
                data-testid="week-plan-discard-pending"
                disabled={blocked}
                onClick={() => {
                  void handleDiscardPending(session, activePending)
                }}
              >
                {t('campaigns.form.pending.discard')}
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {isEndedWeek ? (
        <Panel elevation="raised" data-testid="week-plan-copy-ended">
          <div className="flex flex-col gap-3">
            <p data-testid="week-plan-ended-week" className="text-text-primary">
              {t('campaigns.form.ended.notice', {
                date: formatCivilDate(storedDraft.weekStart, locale),
              })}
            </p>
            <fieldset className="flex min-w-0 flex-col gap-2">
              <legend className={LEGEND_CLASS}>{t('campaigns.form.ended.copyLegend')}</legend>
              {WEEKS.map((choice) => (
                <label
                  key={choice}
                  className="flex min-h-11 cursor-pointer items-center gap-3 text-base text-text-primary"
                >
                  <input
                    ref={choice === 'current' ? firstRadio : null}
                    type="radio"
                    name={copyWeekName}
                    value={choice}
                    disabled={frozen}
                    data-testid={`week-plan-copy-target-${choice}`}
                    checked={copyTarget === choice}
                    onChange={() => {
                      setCopyTarget(choice)
                    }}
                    className="size-6 accent-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  />
                  {t('campaigns.form.ended.copyWeekOption', {
                    label: t(WEEK_LABEL[choice]),
                    date: formatCivilDate(weeks[choice], locale),
                  })}
                </label>
              ))}
            </fieldset>
            <div>
              <Button
                data-testid="week-plan-copy-to-week"
                disabled={blocked || copyTarget === null}
                onClick={() => {
                  const targetWeekStart = weeks[copyTarget!]
                  commitDraft((previous) => ({ ...previous, weekStart: targetWeekStart }))
                  setCopyTarget(null)
                  setNotice({ kind: 'copiedToWeek', weekStart: targetWeekStart })
                }}
              >
                {t('campaigns.form.ended.copyAction')}
              </Button>
            </div>
          </div>
        </Panel>
      ) : (
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className={LEGEND_CLASS}>{t('campaigns.form.week.legend')}</legend>
          {WEEKS.map((choice) => (
            <label
              key={choice}
              className="flex min-h-11 cursor-pointer items-center gap-3 text-base text-text-primary"
            >
              <input
                ref={choice === 'current' ? firstRadio : null}
                type="radio"
                name={weekName}
                value={choice}
                disabled={frozen}
                data-testid={`week-plan-week-${choice}`}
                checked={draftWeekChoice === choice}
                onChange={() => {
                  commitDraft((previous) => ({ ...previous, weekStart: weeks[choice] }))
                }}
                className="size-6 accent-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              />
              {t(WEEK_LABEL[choice])}
            </label>
          ))}
        </fieldset>
      )}

      <Fieldset legend={t('campaigns.form.daily.legend')}>
        {storedDraft.days.map((day, index) => {
          const ready = isDayReady(day, index)
          return (
            <details
              key={index}
              open={openDays.has(index)}
              data-testid={`week-plan-day-${index}`}
              onToggle={(event) => {
                setDayOpen(index, event.currentTarget.open)
              }}
              className="rounded-ui border border-border-subtle bg-bg-raised p-4"
            >
              <summary
                data-testid={`week-plan-day-${index}-summary`}
                className="flex min-h-11 cursor-pointer flex-wrap items-center gap-3 rounded-ui font-body text-base font-bold text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                <span>{formatCivilDate(addCivilDays(storedDraft.weekStart, index), locale)}</span>
                <Badge
                  tone={ready ? 'success' : 'neutral'}
                  data-testid={`week-plan-day-${index}-badge`}
                >
                  {t(ready ? 'campaigns.form.daily.ready' : 'campaigns.form.daily.missing')}
                </Badge>
              </summary>
              <DayFields
                index={index}
                day={day}
                bind={bind}
                onChange={(patch) => {
                  updateDay(index, patch)
                }}
              />
            </details>
          )
        })}
        <div>
          <Button
            data-testid="week-plan-copy-monday"
            disabled={blocked}
            onClick={() => {
              commitDraft((previous) => {
                const copied = copyMondayToUntouched(
                  toPlanDraft(previous, draftWeekChoice ?? 'current'),
                )
                return { ...previous, days: copied.days }
              })
              setNotice({ kind: 'copied' })
            }}
          >
            {t('campaigns.form.copyMonday')}
          </Button>
        </div>
      </Fieldset>

      <Panel elevation="raised">
        <Fieldset legend={t('campaigns.form.trial.legend')}>
          <TrialFields
            trial={storedDraft.trial}
            bind={bind}
            onChange={(patch) => {
              commitDraft((previous) => ({
                ...previous,
                trial: { ...previous.trial, ...patch },
              }))
            }}
          />
        </Fieldset>
      </Panel>

      <div ref={statusBox} tabIndex={-1} className={status.text === '' ? 'sr-only' : undefined}>
        <StatusLine tone={status.tone} data-testid="week-plan-status">
          {status.text}
        </StatusLine>
      </div>

      <div className="flex flex-wrap gap-3">
        <Button
          type="submit"
          variant="primary"
          loading={busy}
          disabled={isEndedWeek || pendingForSelectedWeek !== null || frozen}
          data-testid="week-plan-submit"
        >
          {t(busy ? 'campaigns.form.submitting' : 'campaigns.form.submit')}
        </Button>
        <Button
          data-testid="week-plan-cancel"
          onClick={() => {
            // O servidor ainda pode gravar o plano. Descarte os efeitos desta abertura.
            activeSubmission.current = null
            onCancel()
          }}
        >
          {t('campaigns.form.cancel')}
        </Button>
      </div>
    </form>
  )
}
