import { useImperativeHandle, useState, type ReactElement, type Ref } from 'react'
import { LoadFailureMessage } from '../../shared/i18n/LoadFailureMessage'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT, type Translate } from '../../shared/i18n/useT'
import { Button, EmptyState, Panel, StatusLine } from '../../shared/ui'
import type { ProgressSummary } from './types'
import { useProgressSummary, type ProgressSummaryState } from './useProgressSummary'

export type SummaryWindow = '7d' | '30d'

export interface StudySummaryPanelHandle {
  refresh: () => void
}

function formatStudyDuration(seconds: number, t: Translate): string {
  const totalMinutes = Math.floor(seconds / 60)
  if (totalMinutes <= 0) {
    return t('progression.summary.durationZero')
  }
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours === 0) {
    return t('progression.summary.durationMinutes', { minutes })
  }
  if (minutes === 0) {
    return t('progression.summary.durationHours', { hours })
  }
  return t('progression.summary.durationHoursMinutes', { hours, minutes })
}

function formatRetention(rate: number | null, t: Translate): string {
  if (rate === null) {
    return t('progression.summary.retentionEmpty')
  }
  return t('progression.summary.retentionPercent', { percent: Math.round(rate * 100) })
}

function LoadedSummary({
  summary,
  windowDays,
}: {
  summary: ProgressSummary
  windowDays: SummaryWindow
}): ReactElement {
  const t = useT()
  const { locale } = useLocale()
  const focusSeconds = windowDays === '7d' ? summary.focus_seconds_7d : summary.focus_seconds_30d
  const completedMissions =
    windowDays === '7d' ? summary.missions_completed_7d : summary.missions_completed_30d
  const streakKey = plural(locale, summary.streak, {
    zero: 'progression.summary.streakDays.zero',
    one: 'progression.summary.streakDays.one',
    other: 'progression.summary.streakDays.other',
  })

  return (
    <div data-testid="study-summary-metrics" className="grid gap-3 sm:grid-cols-2">
      <div className="flex flex-col gap-1 rounded-ui bg-bg-raised p-4">
        <p className="text-sm text-text-muted">{t('progression.summary.focusTime')}</p>
        <p data-testid="study-summary-focus" className="font-display text-2xl text-text-primary">
          {formatStudyDuration(focusSeconds, t)}
        </p>
      </div>

      <div className="flex flex-col gap-1 rounded-ui bg-bg-raised p-4">
        <p className="text-sm text-text-muted">{t('progression.summary.missionsCompleted')}</p>
        <p data-testid="study-summary-missions" className="font-display text-2xl text-text-primary">
          {completedMissions}
        </p>
      </div>

      <div className="flex flex-col gap-1 rounded-ui bg-bg-raised p-4">
        <p className="text-sm text-text-muted">{t('progression.summary.streak')}</p>
        <p data-testid="study-summary-streak" className="font-display text-2xl text-text-primary">
          {t(streakKey, { count: summary.streak })}
        </p>
      </div>

      <div className="flex flex-col gap-1 rounded-ui bg-bg-raised p-4">
        <p className="text-sm text-text-muted">{t('progression.summary.flashcardsTitle')}</p>
        <p
          data-testid="study-summary-flashcards-due"
          className="font-display text-2xl text-text-primary"
        >
          {t('progression.summary.flashcardsDue', { count: summary.flashcards_due })}
        </p>
        <p data-testid="study-summary-flashcards-detail" className="text-sm text-text-muted">
          {`${t('progression.summary.flashcardsReviewed7d', {
            count: summary.flashcards_reviewed_7d,
          })} · ${t('progression.summary.flashcardsRetention', {
            value: formatRetention(summary.flashcards_retention_rate, t),
          })}`}
        </p>
      </div>
    </div>
  )
}

function StudySummaryContent({
  state,
  windowDays,
  onReload,
}: {
  state: ProgressSummaryState
  windowDays: SummaryWindow
  onReload: () => void
}): ReactElement {
  const t = useT()
  switch (state.status) {
    case 'loading':
      return (
        <StatusLine data-testid="study-summary-loading">
          {t('progression.summary.loading')}
        </StatusLine>
      )

    case 'error':
      return (
        <div
          role="alert"
          data-testid="study-summary-error"
          className="flex flex-col items-start gap-2 text-sm"
        >
          <p className="text-feedback-danger">
            <LoadFailureMessage
              failure={state.failure}
              unexpected="progression.summary.unexpectedFailure"
            />
          </p>
          <Button data-testid="study-summary-retry" onClick={onReload}>
            {t('progression.summary.retry')}
          </Button>
        </div>
      )

    case 'empty':
      return (
        <>
          <EmptyState
            art="missions"
            headingLevel={3}
            data-testid="study-summary-empty"
            title={t('progression.summary.emptyTitle')}
            body={t('progression.summary.emptyBody')}
          />
          {state.refreshFailed && (
            <div
              role="alert"
              data-testid="study-summary-stale"
              className="mt-3 flex flex-col items-start gap-2 text-sm"
            >
              <p className="text-action-primary">{t('progression.summary.stale')}</p>
              <Button data-testid="study-summary-refresh" onClick={onReload}>
                {t('progression.summary.refresh')}
              </Button>
            </div>
          )}
        </>
      )

    case 'loaded':
      return (
        <>
          <LoadedSummary summary={state.summary} windowDays={windowDays} />
          {state.refreshFailed && (
            <div
              role="alert"
              data-testid="study-summary-stale"
              className="mt-3 flex flex-col items-start gap-2 text-sm"
            >
              <p className="text-action-primary">{t('progression.summary.stale')}</p>
              <Button data-testid="study-summary-refresh" onClick={onReload}>
                {t('progression.summary.refresh')}
              </Button>
            </div>
          )}
        </>
      )
  }
}

/**
 * Painel de resumo analítico de estudo e retenção (7d / 30d), inspirado no Quizlet.
 */
export function StudySummaryPanel({ ref }: { ref?: Ref<StudySummaryPanelHandle> }) {
  const t = useT()
  const [windowDays, setWindowDays] = useState<SummaryWindow>('7d')
  const { state, reload, refresh } = useProgressSummary()
  useImperativeHandle(ref, () => ({ refresh }), [refresh])

  return (
    <div className="mb-6">
      <Panel as="section" aria-labelledby="study-summary-heading" data-testid="study-summary">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 id="study-summary-heading" className="text-lg text-text-primary">
            {t('progression.summary.title')}
          </h2>

          <div
            role="group"
            aria-label={t('progression.summary.windowLabel')}
            className="flex flex-wrap gap-2"
          >
            <button
              type="button"
              data-testid="study-summary-window-7d"
              aria-pressed={windowDays === '7d'}
              onClick={() => setWindowDays('7d')}
              className={`inline-flex min-h-11 items-center justify-center rounded-pill border px-4 font-body text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ${
                windowDays === '7d'
                  ? 'border-transparent bg-action-primary text-text-on-action'
                  : 'border-border-strong bg-bg-raised text-text-primary hover:border-text-primary'
              }`}
            >
              {t('progression.summary.window7d')}
            </button>
            <button
              type="button"
              data-testid="study-summary-window-30d"
              aria-pressed={windowDays === '30d'}
              onClick={() => setWindowDays('30d')}
              className={`inline-flex min-h-11 items-center justify-center rounded-pill border px-4 font-body text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ${
                windowDays === '30d'
                  ? 'border-transparent bg-action-primary text-text-on-action'
                  : 'border-border-strong bg-bg-raised text-text-primary hover:border-text-primary'
              }`}
            >
              {t('progression.summary.window30d')}
            </button>
          </div>
        </div>

        <StudySummaryContent state={state} windowDays={windowDays} onReload={reload} />
      </Panel>
    </div>
  )
}
