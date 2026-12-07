import { useImperativeHandle, type ReactElement, type Ref } from 'react'
import { LoadFailureMessage } from '../../shared/i18n/LoadFailureMessage'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT, type Translate } from '../../shared/i18n/useT'
import { Badge, Button, EmptyState, Panel, ProgressBar, StatusLine } from '../../shared/ui'
import type { AnalyticsWindowDays, IntensityLevel, ProgressAnalytics } from './types'
import { useProgressAnalytics, type ProgressAnalyticsState } from './useProgressAnalytics'

export interface StudyAnalyticsPanelHandle {
  refresh: () => void
}

const INTENSITY_STYLES: Record<IntensityLevel, { classes: string; cue: string }> = {
  0: {
    classes: 'border-border-subtle bg-bg-canvas text-text-muted',
    cue: '·',
  },
  1: {
    classes: 'border-border-strong bg-bg-surface text-text-muted',
    cue: '◔',
  },
  2: {
    classes: 'border-border-strong bg-bg-raised text-text-primary',
    cue: '◑',
  },
  3: {
    classes: 'border-action-primary bg-bg-raised text-action-primary',
    cue: '◕',
  },
  4: {
    classes: 'border-transparent bg-action-primary text-text-on-action font-bold',
    cue: '●',
  },
}

const INTENSITY_LEVELS: readonly IntensityLevel[] = [0, 1, 2, 3, 4]

function formatCivilDay(isoDate: string, locale: string): string {
  const date = new Date(`${isoDate}T12:00:00Z`)
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    timeZone: 'UTC',
  }).format(date)
}

function formatShortDate(isoDate: string, locale: string): string {
  const date = new Date(`${isoDate}T12:00:00Z`)
  return new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'UTC',
  }).format(date)
}

function retentionBadgeTone(rate: number | null): 'neutral' | 'success' | 'action' | 'danger' {
  if (rate === null) return 'neutral'
  if (rate >= 0.8) return 'success'
  if (rate >= 0.5) return 'action'
  return 'danger'
}

function formatDeckRetention(rate: number | null, t: Translate): string {
  if (rate === null) {
    return t('progression.analytics.deckRetentionNone')
  }
  return t('progression.analytics.deckRetentionPercent', { percent: Math.round(rate * 100) })
}

function StaleBanner({ onReload }: { onReload: () => void }): ReactElement {
  const t = useT()
  return (
    <div
      role="alert"
      data-testid="study-analytics-stale"
      className="mt-3 flex flex-col items-start gap-2 text-sm"
    >
      <p className="text-action-primary">{t('progression.analytics.stale')}</p>
      <Button data-testid="study-analytics-refresh" onClick={onReload}>
        {t('progression.analytics.refresh')}
      </Button>
    </div>
  )
}

function LoadedAnalytics({ analytics }: { analytics: ProgressAnalytics }): ReactElement {
  const t = useT()
  const { locale } = useLocale()
  const maxDue = Math.max(1, ...analytics.due_forecast_7d.map((day) => day.due_count))
  const firstActivityDay = analytics.daily_activity[0]
  const lastActivityDay = analytics.daily_activity.at(-1)

  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="study-analytics-heatmap-heading" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="study-analytics-heatmap-heading" className="text-base text-text-primary">
            {t('progression.analytics.heatmapTitle')}
          </h3>
          <p className="text-sm text-text-muted">
            {t('progression.analytics.heatmapSummary', {
              days: analytics.window_days,
              timezone: analytics.timezone,
            })}
          </p>
        </div>

        <ul
          data-testid="study-analytics-heatmap"
          className="flex flex-wrap gap-1"
          aria-label={t('progression.analytics.heatmapTitle')}
        >
          {analytics.daily_activity.map((day) => {
            const style = INTENSITY_STYLES[day.intensity_level]
            const focusMinutes = Math.round(day.focus_seconds / 60)
            const label = t('progression.analytics.heatmapCellLabel', {
              date: day.date,
              level: day.intensity_level,
              minutes: focusMinutes,
              missions: day.missions_completed,
              reviews: day.flashcards_reviewed,
            })
            return (
              <li
                key={day.date}
                data-testid="study-analytics-heatmap-cell"
                data-date={day.date}
                data-intensity={day.intensity_level}
                title={label}
                className={`flex size-6 items-center justify-center rounded-ui border text-xs ${style.classes}`}
              >
                <span aria-hidden="true">{style.cue}</span>
                <span className="sr-only">{label}</span>
              </li>
            )
          })}
        </ul>

        {firstActivityDay !== undefined && lastActivityDay !== undefined && (
          <div
            data-testid="study-analytics-heatmap-range"
            className="flex items-center justify-between text-xs text-text-muted"
          >
            <span>{formatShortDate(firstActivityDay.date, locale)}</span>
            <span>{formatShortDate(lastActivityDay.date, locale)}</span>
          </div>
        )}

        <div
          aria-label={t('progression.analytics.heatmapLegendLabel')}
          className="flex flex-wrap items-center gap-2 text-xs text-text-muted"
        >
          <span>{t('progression.analytics.heatmapLegendLow')}</span>
          <div className="flex items-center gap-1" aria-hidden="true">
            {INTENSITY_LEVELS.map((level) => {
              const style = INTENSITY_STYLES[level]
              return (
                <span
                  key={level}
                  className={`flex size-6 items-center justify-center rounded-ui border text-xs ${style.classes}`}
                >
                  {style.cue}
                </span>
              )
            })}
          </div>
          <span>{t('progression.analytics.heatmapLegendHigh')}</span>
        </div>
      </section>

      <section aria-labelledby="study-analytics-forecast-heading" className="flex flex-col gap-3">
        <h3 id="study-analytics-forecast-heading" className="text-base text-text-primary">
          {t('progression.analytics.forecastTitle')}
        </h3>
        <ul data-testid="study-analytics-forecast" className="flex flex-col gap-2">
          {analytics.due_forecast_7d.map((day, index) => {
            const dayLabel =
              index === 0
                ? t('progression.analytics.forecastDayToday')
                : formatCivilDay(day.date, locale)
            const countKey = plural(locale, day.due_count, {
              zero: 'progression.analytics.forecastCount.zero',
              one: 'progression.analytics.forecastCount.one',
              other: 'progression.analytics.forecastCount.other',
            })
            const countText = t(countKey, { count: day.due_count })
            return (
              <li
                key={day.date}
                data-testid="study-analytics-forecast-day"
                className="grid grid-cols-1 gap-2 rounded-ui bg-bg-raised p-3 sm:grid-cols-3 sm:items-center"
              >
                <span className="text-sm font-bold text-text-primary">{dayLabel}</span>
                <div className="sm:col-span-2 flex flex-col gap-1">
                  <div className="flex items-center justify-end text-xs text-text-muted">
                    <span>{countText}</span>
                  </div>
                  <ProgressBar
                    value={day.due_count}
                    max={maxDue}
                    label={t('progression.analytics.forecastBarLabel', {
                      day: dayLabel,
                      count: countText,
                    })}
                    valueText={countText}
                  />
                </div>
              </li>
            )
          })}
        </ul>
      </section>

      <section aria-labelledby="study-analytics-retention-heading" className="flex flex-col gap-3">
        <h3 id="study-analytics-retention-heading" className="text-base text-text-primary">
          {t('progression.analytics.deckRetentionTitle')}
        </h3>
        {analytics.deck_retention.length === 0 ? (
          <p data-testid="study-analytics-deck-retention" className="text-sm text-text-muted">
            {t('progression.analytics.deckRetentionEmpty')}
          </p>
        ) : (
          <ul data-testid="study-analytics-deck-retention" className="flex flex-col gap-2">
            {analytics.deck_retention.map((deck) => (
              <li
                key={deck.deck_id}
                data-testid="study-analytics-deck-retention-item"
                className="flex flex-wrap items-center justify-between gap-3 rounded-ui border border-border-subtle bg-bg-raised p-3"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="min-w-0 break-words text-base font-bold text-text-primary">
                    {deck.deck_title}
                  </span>
                  <span className="text-sm text-text-muted">
                    {`${t('progression.analytics.deckCards', { count: deck.card_count })} · ${t(
                      'progression.analytics.deckDue',
                      { count: deck.due_count },
                    )} · ${t('progression.analytics.deckReviewed30d', {
                      count: deck.reviewed_30d,
                    })}`}
                  </span>
                </div>
                <Badge tone={retentionBadgeTone(deck.retention_rate_30d)}>
                  {formatDeckRetention(deck.retention_rate_30d, t)}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function StudyAnalyticsContent({
  state,
  onReload,
}: {
  state: ProgressAnalyticsState
  onReload: () => void
}): ReactElement {
  const t = useT()
  switch (state.status) {
    case 'loading':
      return (
        <StatusLine data-testid="study-analytics-loading">
          {t('progression.analytics.loading')}
        </StatusLine>
      )

    case 'error':
      return (
        <div
          role="alert"
          data-testid="study-analytics-error"
          className="flex flex-col items-start gap-2 text-sm"
        >
          <p className="text-feedback-danger">
            <LoadFailureMessage
              failure={state.failure}
              unexpected="progression.analytics.unexpectedFailure"
            />
          </p>
          <Button data-testid="study-analytics-retry" onClick={onReload}>
            {t('progression.analytics.retry')}
          </Button>
        </div>
      )

    case 'empty':
      return (
        <>
          <EmptyState
            art="missions"
            headingLevel={3}
            data-testid="study-analytics-empty"
            title={t('progression.analytics.emptyTitle')}
            body={t('progression.analytics.emptyBody')}
          />
          {state.refreshFailed && <StaleBanner onReload={onReload} />}
        </>
      )

    case 'loaded':
      return (
        <>
          <LoadedAnalytics analytics={state.analytics} />
          {state.refreshFailed && <StaleBanner onReload={onReload} />}
        </>
      )
  }
}

/**
 * Painel longitudinal de analytics SM-2: heatmap 30d/90d, previsão de 7d e retenção por baralho.
 */
export function StudyAnalyticsPanel({ ref }: { ref?: Ref<StudyAnalyticsPanelHandle> }) {
  const t = useT()
  const { days, setDays, state, reload, refresh } = useProgressAnalytics(30)
  useImperativeHandle(ref, () => ({ refresh }), [refresh])

  const windowOptions: readonly [AnalyticsWindowDays, string, string][] = [
    [30, 'study-analytics-window-30d', t('progression.analytics.window30d')],
    [90, 'study-analytics-window-90d', t('progression.analytics.window90d')],
  ]

  return (
    <Panel
      as="section"
      aria-labelledby="study-analytics-heading"
      data-testid="study-analytics-panel"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="study-analytics-heading" className="text-lg text-text-primary">
          {t('progression.analytics.title')}
        </h2>
        <div
          role="group"
          aria-label={t('progression.analytics.windowLabel')}
          className="flex flex-wrap gap-2"
        >
          {windowOptions.map(([optionDays, testId, label]) => (
            <button
              key={optionDays}
              type="button"
              data-testid={testId}
              aria-pressed={days === optionDays}
              onClick={() => setDays(optionDays)}
              className={`inline-flex min-h-11 items-center justify-center rounded-pill border px-4 font-body text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ${
                days === optionDays
                  ? 'border-transparent bg-action-primary text-text-on-action'
                  : 'border-border-strong bg-bg-raised text-text-primary hover:border-text-primary'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <StudyAnalyticsContent state={state} onReload={reload} />
    </Panel>
  )
}
