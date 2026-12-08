import { useEffect, useImperativeHandle, useRef, type ReactElement, type Ref } from 'react'
import { LoadFailureMessage } from '../../shared/i18n/LoadFailureMessage'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT, type Translate } from '../../shared/i18n/useT'
import { formatSnapshotTime } from '../../shared/storage/snapshotCache'
import type { SessionScope } from '../../shared/types/account'
import { ART, Badge, Button, Panel, StatusLine, type BadgeTone } from '../../shared/ui'
import { useKairya } from '../kairya'
import type { JournalEntry, JournalFilterKind, JournalKind, JournalWindowDays } from './journalApi'
import { useStudyJournal, type StudyJournalState } from './useStudyJournal'

export interface StudyJournalPanelHandle {
  refresh: () => void
}

const KIND_FILTERS: readonly JournalFilterKind[] = [
  'all',
  'focus',
  'mission',
  'evaluation',
  'reschedule',
  'achievement',
  'flashcards',
]

const WINDOW_OPTIONS: readonly {
  days: JournalWindowDays
  testId: string
  labelKey: 'journal.window.7d' | 'journal.window.30d' | 'journal.window.90d'
}[] = [
  { days: 7, testId: 'journal-window-7d', labelKey: 'journal.window.7d' },
  { days: 30, testId: 'journal-window-30d', labelKey: 'journal.window.30d' },
  { days: 90, testId: 'journal-window-90d', labelKey: 'journal.window.90d' },
]

const KIND_TONES: Record<JournalKind, BadgeTone> = {
  focus: 'action',
  mission: 'success',
  evaluation: 'action',
  reschedule: 'neutral',
  achievement: 'success',
  flashcards: 'neutral',
}

function formatCivilDate(isoDate: string, locale: string): string {
  const date = new Date(`${isoDate}T12:00:00Z`)
  return new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}

function formatEntryTime(occurredAt: string, timezone: string, locale: string): string {
  const date = new Date(occurredAt)
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: timezone,
  }).format(date)
}

function formatDeadline(isoTimestamp: string, timezone: string, locale: string): string {
  const date = new Date(isoTimestamp)
  return new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: timezone,
  }).format(date)
}

function formatFocusDuration(seconds: number, t: Translate): string {
  if (seconds < 60) {
    return t('journal.duration.seconds', { seconds })
  }
  const totalMinutes = Math.round(seconds / 60)
  if (totalMinutes < 60) {
    return t('journal.duration.minutes', { minutes: totalMinutes })
  }
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return t('journal.duration.hoursMinutes', { hours, minutes })
}

function formatMissionType(value: unknown, t: Translate): string | null {
  switch (value) {
    case 'avulsa':
      return t('journal.missionType.avulsa')
    case 'diaria':
      return t('journal.missionType.diaria')
    case 'especial':
      return t('journal.missionType.especial')
    default:
      return null
  }
}

function formatVerdict(value: unknown, t: Translate): string | null {
  switch (value) {
    case 'atende':
      return t('journal.verdict.atende')
    case 'parcial':
      return t('journal.verdict.parcial')
    case 'nao_atende':
      return t('journal.verdict.nao_atende')
    default:
      return null
  }
}

function formatRescheduleReason(value: unknown, t: Translate): string | null {
  switch (value) {
    case 'dificuldade':
      return t('journal.reschedule.reason.dificuldade')
    case 'falta_de_tempo':
      return t('journal.reschedule.reason.falta_de_tempo')
    case 'mudanca_de_prioridade':
      return t('journal.reschedule.reason.mudanca_de_prioridade')
    default:
      return null
  }
}

function formatFlashcardResult(value: unknown, t: Translate): string | null {
  switch (value) {
    case 'remembered':
      return t('journal.flashcards.result.remembered')
    case 'again':
      return t('journal.flashcards.result.again')
    default:
      return null
  }
}

function entryDetailText(
  entry: JournalEntry,
  timezone: string,
  locale: string,
  t: Translate,
): string | null {
  switch (entry.kind) {
    case 'focus': {
      const duration = entry.metadata.duration_seconds
      return typeof duration === 'number' ? formatFocusDuration(duration, t) : null
    }
    case 'mission':
      return formatMissionType(entry.metadata.mission_type, t)
    case 'evaluation':
      return formatVerdict(entry.metadata.verdict, t)
    case 'reschedule': {
      const reason = formatRescheduleReason(entry.metadata.reason, t)
      const deadlineRaw = entry.metadata.new_deadline
      const deadlineText =
        typeof deadlineRaw === 'string' && !Number.isNaN(Date.parse(deadlineRaw))
          ? t('journal.reschedule.newDeadline', {
              date: formatDeadline(deadlineRaw, timezone, locale),
            })
          : null
      if (reason !== null && deadlineText !== null) {
        return `${reason} · ${deadlineText}`
      }
      return reason ?? deadlineText
    }
    case 'achievement':
      return entry.subtitle
    case 'flashcards': {
      const resultText = formatFlashcardResult(entry.metadata.result, t)
      const subject = entry.metadata.subject
      if (resultText !== null && typeof subject === 'string' && subject.trim().length > 0) {
        return `${resultText} · ${subject}`
      }
      return resultText
    }
  }
}

interface DayGroup {
  civilDate: string
  entries: JournalEntry[]
}

function groupEntriesByCivilDate(entries: readonly JournalEntry[]): DayGroup[] {
  const groups: DayGroup[] = []
  let current: DayGroup | null = null
  for (const entry of entries) {
    if (current === null || current.civilDate !== entry.civil_date) {
      current = { civilDate: entry.civil_date, entries: [entry] }
      groups.push(current)
    } else {
      current.entries.push(entry)
    }
  }
  return groups
}

function StaleBanner({ onReload }: { onReload: () => void }): ReactElement {
  const t = useT()
  return (
    <div
      role="alert"
      data-testid="journal-stale"
      className="mt-4 flex flex-col items-start gap-2 text-sm"
    >
      <p className="text-action-primary">{t('journal.stale.message')}</p>
      <Button data-testid="journal-refresh" onClick={onReload}>
        {t('journal.stale.refresh')}
      </Button>
    </div>
  )
}

function LoadedTimeline({
  items,
  nextCursor,
  timezone,
  loadingMore,
  loadMoreFailure,
  readOnly,
  onLoadMore,
}: {
  items: readonly JournalEntry[]
  nextCursor: string | null
  timezone: string
  loadingMore: boolean
  loadMoreFailure: ReturnType<typeof useStudyJournal>['state'] extends infer S
    ? S extends { status: 'loaded'; loadMoreFailure: infer F }
      ? F
      : never
    : never
  readOnly: boolean
  onLoadMore: () => void
}): ReactElement {
  const t = useT()
  const { locale } = useLocale()
  const groups = groupEntriesByCivilDate(items)

  return (
    <div className="flex flex-col gap-6">
      <div data-testid="journal-timeline" className="flex flex-col gap-6">
        {groups.map((group) => {
          const countKey = plural(locale, group.entries.length, {
            one: 'journal.dayCount.one',
            other: 'journal.dayCount.other',
          })
          const headingId = `journal-day-${group.civilDate}`
          return (
            <section
              key={group.civilDate}
              aria-labelledby={headingId}
              data-testid="journal-day-group"
              data-date={group.civilDate}
              className="flex flex-col gap-3"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border-subtle pb-2">
                <h3 id={headingId} className="text-base text-text-primary">
                  {formatCivilDate(group.civilDate, locale)}
                </h3>
                <span className="text-xs text-text-muted">
                  {t(countKey, { count: group.entries.length })}
                </span>
              </div>

              <ul role="list" className="flex flex-col gap-3">
                {group.entries.map((entry) => {
                  const detail = entryDetailText(entry, timezone, locale, t)
                  const timeLabel = formatEntryTime(entry.occurred_at, timezone, locale)
                  return (
                    <li
                      key={entry.id}
                      data-testid="journal-entry"
                      data-kind={entry.kind}
                      className="flex flex-col gap-2 rounded-ui border border-border-subtle bg-bg-raised p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={KIND_TONES[entry.kind]}>
                            {t(`journal.entryKind.${entry.kind}`)}
                          </Badge>
                          <time dateTime={entry.occurred_at} className="text-xs text-text-muted">
                            {timeLabel}
                          </time>
                        </div>
                        {entry.xp_delta !== null && (
                          <Badge tone="action" data-testid="journal-entry-xp">
                            {t('journal.xpDelta', { xp: entry.xp_delta })}
                          </Badge>
                        )}
                      </div>

                      <p className="min-w-0 break-words text-base font-bold text-text-primary">
                        {entry.title}
                      </p>

                      {detail !== null && (
                        <p className="min-w-0 break-words text-sm text-text-muted">{detail}</p>
                      )}
                    </li>
                  )
                })}
              </ul>
            </section>
          )
        })}
      </div>

      {loadMoreFailure !== null && (
        <div
          role="alert"
          data-testid="journal-load-more-error"
          className="text-sm text-feedback-danger"
        >
          <LoadFailureMessage failure={loadMoreFailure} unexpected="journal.loadMoreError" />
        </div>
      )}

      {nextCursor !== null && !readOnly && (
        <div className="flex justify-center">
          <Button
            variant="secondary"
            data-testid="journal-load-more"
            disabled={loadingMore}
            onClick={onLoadMore}
          >
            {loadingMore ? t('journal.loadingMore') : t('journal.loadMore')}
          </Button>
        </div>
      )}
    </div>
  )
}

function JournalContent({
  state,
  readOnly,
  onReload,
  onLoadMore,
}: {
  state: StudyJournalState
  readOnly: boolean
  onReload: () => void
  onLoadMore: () => void
}): ReactElement {
  const t = useT()
  switch (state.status) {
    case 'loading':
      return <StatusLine data-testid="journal-loading">{t('journal.loading')}</StatusLine>

    case 'error':
      return (
        <div
          role="alert"
          data-testid="journal-error"
          className="flex flex-col items-start gap-2 text-sm"
        >
          <p className="text-feedback-danger">
            <LoadFailureMessage failure={state.failure} unexpected="journal.error.unexpected" />
          </p>
          <Button data-testid="journal-retry" onClick={onReload}>
            {t('journal.error.retry')}
          </Button>
        </div>
      )

    case 'empty':
      return (
        <>
          <div data-testid="journal-empty" className="flex flex-col items-center gap-4 text-center">
            <img
              src={ART.empty.journal}
              alt={t('journal.empty.artAlt')}
              width={160}
              height={160}
              loading="lazy"
              className="size-40 rounded-ui border border-border-subtle object-cover"
            />
            <h3 className="text-xl text-text-primary">{t('journal.empty.title')}</h3>
            <p className="max-w-prose text-text-muted">{t('journal.empty.body')}</p>
          </div>
          {state.refreshFailed && <StaleBanner onReload={onReload} />}
        </>
      )

    case 'loaded':
      return (
        <>
          <LoadedTimeline
            items={state.items}
            nextCursor={state.nextCursor}
            timezone={state.timezone}
            loadingMore={state.loadingMore}
            loadMoreFailure={state.loadMoreFailure}
            readOnly={readOnly}
            onLoadMore={onLoadMore}
          />
          {state.refreshFailed && <StaleBanner onReload={onReload} />}
        </>
      )
  }
}

/**
 * Painel da linha do tempo unificada de estudos com filtros, janela e paginação por cursor.
 */
export function StudyJournalPanel({
  ref,
  scope,
}: {
  ref?: Ref<StudyJournalPanelHandle>
  scope?: SessionScope
} = {}): ReactElement {
  const t = useT()
  const { locale } = useLocale()
  const { dispatch } = useKairya()
  const { kind, setKind, days, setDays, state, snapshotSyncedAt, reload, refresh, loadMore } =
    useStudyJournal('all', 30, scope)
  useImperativeHandle(ref, () => ({ refresh }), [refresh])

  const milestoneTracker = useRef<{
    initialized: boolean
    filterKey: string
    seenIds: Set<string>
  }>({
    initialized: false,
    filterKey: `${kind}:${days}`,
    seenIds: new Set(),
  })

  useEffect(() => {
    const tracker = milestoneTracker.current
    const currentFilterKey = `${kind}:${days}`
    if (state.status === 'loading' || state.status === 'error') {
      return
    }
    if (state.status === 'empty') {
      tracker.initialized = true
      tracker.filterKey = currentFilterKey
      return
    }
    const filterChanged = tracker.filterKey !== currentFilterKey
    if (!tracker.initialized || filterChanged || snapshotSyncedAt !== null) {
      tracker.initialized = true
      tracker.filterKey = currentFilterKey
      for (const item of state.items) {
        tracker.seenIds.add(item.id)
      }
      return
    }
    const newest = state.items[0]
    if (!tracker.seenIds.has(newest.id)) {
      dispatch({ type: 'say', topic: 'journalMilestone' })
    }
    for (const item of state.items) {
      tracker.seenIds.add(item.id)
    }
  }, [days, dispatch, kind, snapshotSyncedAt, state])

  return (
    <Panel as="section" aria-labelledby="study-journal-heading" data-testid="study-journal-panel">
      <div className="mb-4 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="study-journal-heading" className="text-lg text-text-primary">
              {t('journal.panel.title')}
            </h2>
            {(state.status === 'loaded' || state.status === 'empty') && (
              <p className="text-sm text-text-muted">
                {t('journal.panel.subtitle', { days, timezone: state.timezone })}
              </p>
            )}
          </div>

          <div
            role="group"
            aria-label={t('journal.filters.windowLabel')}
            className="flex flex-wrap gap-2"
          >
            {WINDOW_OPTIONS.map((option) => (
              <button
                key={option.days}
                type="button"
                data-testid={option.testId}
                aria-pressed={days === option.days}
                onClick={() => setDays(option.days)}
                className={`inline-flex min-h-11 items-center justify-center rounded-pill border px-4 font-body text-sm font-bold transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ${
                  days === option.days
                    ? 'border-transparent bg-action-primary text-text-on-action'
                    : 'border-border-strong bg-bg-raised text-text-primary hover:border-text-primary'
                }`}
              >
                {t(option.labelKey)}
              </button>
            ))}
          </div>
        </div>

        <div
          role="group"
          aria-label={t('journal.filters.kindLabel')}
          className="flex flex-wrap gap-2"
        >
          {KIND_FILTERS.map((option) => (
            <button
              key={option}
              type="button"
              data-testid={`journal-filter-kind-${option}`}
              aria-pressed={kind === option}
              onClick={() => setKind(option)}
              className={`inline-flex min-h-11 items-center justify-center rounded-pill border px-3 font-body text-sm font-bold transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ${
                kind === option
                  ? 'border-transparent bg-action-primary text-text-on-action'
                  : 'border-border-strong bg-bg-raised text-text-primary hover:border-text-primary'
              }`}
            >
              {t(`journal.kind.${option}`)}
            </button>
          ))}
        </div>
      </div>

      {snapshotSyncedAt !== null && (
        <div className="mb-4">
          <StatusLine tone="neutral" data-testid="offline-snapshot-badge">
            {t('shell.offlineSnapshot.badge', {
              time: formatSnapshotTime(snapshotSyncedAt, locale),
            })}
          </StatusLine>
        </div>
      )}

      <JournalContent
        state={state}
        readOnly={snapshotSyncedAt !== null}
        onReload={reload}
        onLoadMore={loadMore}
      />
    </Panel>
  )
}
