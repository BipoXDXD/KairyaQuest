import { useId, useRef, useState, type ReactElement } from 'react'
import { LoadFailureMessage } from '../../shared/i18n/LoadFailureMessage'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import type { SessionScope } from '../../shared/types/account'
import { Button, Panel, Skeleton, StatusLine } from '../../shared/ui'
import { useWeeklySummary } from './useWeeklySummary'
import type { WeekChoice, WeeklyAttention, WeeklyProgress, WeeklyTotals } from './weeklyApi'
import { WeeklyFocusBars } from './WeeklyFocusBars'
import {
  attentionText,
  comparisonText,
  differenceText,
  quizText,
  savedCopyText,
  totalText,
  type WeeklyMetric,
} from './weeklyText'

interface WeeklyActions {
  onOpenHeadquarters: () => void
  onOpenFlashcards: () => void
  onOpenMission: (missionId: number) => void
  onPlanWithKairya: () => void
}

export interface WeeklySummaryPanelProps extends WeeklyActions {
  scope?: SessionScope
  isOffline: boolean
}

const WEEKS: readonly { choice: WeekChoice; labelKey: MessageKey }[] = [
  { choice: 'current', labelKey: 'progression.week.choice.current' },
  { choice: 'previous', labelKey: 'progression.week.choice.previous' },
]

const METRICS: readonly {
  metric: WeeklyMetric
  labelKey: MessageKey
  field: keyof WeeklyTotals
}[] = [
  { metric: 'focus', labelKey: 'progression.week.metric.focus', field: 'focus_minutes' },
  { metric: 'missions', labelKey: 'progression.week.metric.missions', field: 'missions_completed' },
  { metric: 'cards', labelKey: 'progression.week.metric.cards', field: 'flashcards_reviewed' },
  {
    metric: 'retention',
    labelKey: 'progression.week.metric.retention',
    field: 'retention_percent',
  },
]

const SKELETON_LINES = 5

function isBlank(totals: WeeklyTotals): boolean {
  return (
    totals.focus_minutes === 0 &&
    totals.missions_completed === 0 &&
    totals.flashcards_reviewed === 0 &&
    totals.quizzes_completed === 0
  )
}

function WeekTotals({ summary }: { summary: WeeklyProgress }): ReactElement {
  const t = useT()
  const { locale } = useLocale()
  // Pela largura do painel, e não da janela: a conversa aberta ao lado a encolhe.
  return (
    <dl data-testid="week-totals" className="grid grid-cols-2 gap-4 @lg:grid-cols-4">
      {METRICS.map(({ metric, labelKey, field }) => (
        <div key={metric}>
          <dt className="text-sm text-text-muted">{t(labelKey)}</dt>
          <dd className="font-display text-xl text-text-primary">
            {totalText(t, locale, metric, summary.totals[field])}
          </dd>
          <dd className="text-sm text-text-muted">
            {differenceText(t, locale, metric, summary.totals[field], summary.comparison[field])}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function AttentionAction({
  item,
  onOpenHeadquarters,
  onOpenFlashcards,
  onOpenMission,
}: { item: WeeklyAttention } & WeeklyActions): ReactElement {
  const t = useT()
  switch (item.code) {
    case 'overdue_missions':
      return (
        <Button onClick={onOpenHeadquarters}>
          {t('progression.week.attention.overdueMissions.action')}
        </Button>
      )
    case 'due_flashcards':
      return (
        <Button onClick={onOpenFlashcards}>
          {t('progression.week.attention.dueFlashcards.action')}
        </Button>
      )
    case 'evaluation_needs_work':
      return (
        <Button onClick={() => onOpenMission(item.mission_id)}>
          {t('progression.week.attention.evaluation.action')}
        </Button>
      )
  }
}

function AttentionList({
  items,
  ...actions
}: { items: readonly WeeklyAttention[] } & WeeklyActions): ReactElement {
  const t = useT()
  const { locale } = useLocale()
  const titleId = useId()
  return (
    <div>
      <h3 id={titleId} className="mb-2 text-base text-text-primary">
        {t('progression.week.attention.title')}
      </h3>
      <ul aria-labelledby={titleId}>
        {items.map((item) => (
          <li
            key={item.code}
            className="flex items-center justify-between gap-4 border-t border-border-subtle py-2"
          >
            <span className="min-w-0 break-words">{attentionText(t, locale, item)}</span>
            {/* O título quebra em linhas; o botão, não. */}
            <span className="shrink-0 whitespace-nowrap">
              <AttentionAction item={item} {...actions} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function PlanWithKairya({
  isOffline,
  onPlan,
}: {
  isOffline: boolean
  onPlan: () => void
}): ReactElement {
  const t = useT()
  const reasonId = useId()
  return (
    <div className="flex flex-col items-start gap-2">
      {/* `aria-disabled`, e não `disabled`: o botão segue no Tab e o motivo é ouvido. */}
      <Button
        variant="primary"
        aria-disabled={isOffline || undefined}
        aria-describedby={isOffline ? reasonId : undefined}
        onClick={isOffline ? undefined : onPlan}
      >
        {t('progression.week.plan')}
      </Button>
      {isOffline && (
        <p id={reasonId} className="text-sm text-text-muted">
          {t('progression.week.plan.offline')}
        </p>
      )}
    </div>
  )
}

/** O convite da semana em branco: só aponta para "o que está aberto" se houver algo. */
function blankKey({ week, attention }: WeeklyProgress): MessageKey {
  if (week === 'previous') return 'progression.week.blank.previous'
  return attention.length === 0 ? 'progression.week.blank.nothingOpen' : 'progression.week.blank'
}

function LoadedWeek({
  summary,
  savedAt,
  isOffline,
  ...actions
}: {
  summary: WeeklyProgress
  savedAt: string | null
  isOffline: boolean
} & WeeklyActions): ReactElement {
  const t = useT()
  const { locale } = useLocale()
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <p className="text-sm text-text-muted">
          {comparisonText(t, locale, summary.period, summary.comparison_period)}
        </p>
        {savedAt !== null && (
          <StatusLine tone="neutral" data-testid="week-offline-badge">
            {savedCopyText(t, locale, savedAt)}
          </StatusLine>
        )}
      </div>
      {isBlank(summary.totals) ? (
        <p className="text-base text-text-primary">{t(blankKey(summary))}</p>
      ) : (
        <>
          <div className="flex flex-col gap-4">
            <WeekTotals summary={summary} />
            {summary.quiz_results !== null && (
              <p className="text-base text-text-primary">
                {quizText(t, locale, summary.totals.quizzes_completed, summary.quiz_results)}
              </p>
            )}
          </div>
          <WeeklyFocusBars days={summary.daily_focus} lastDay={summary.period.end} />
        </>
      )}
      {summary.attention.length > 0 && <AttentionList items={summary.attention} {...actions} />}
      <PlanWithKairya isOffline={isOffline} onPlan={actions.onPlanWithKairya} />
    </div>
  )
}

/** A semana no topo do Diário: o que rendeu, comparada com a anterior, e o que pede atenção. */
export function WeeklySummaryPanel({
  scope,
  isOffline,
  ...actions
}: WeeklySummaryPanelProps): ReactElement {
  const t = useT()
  const titleId = useId()
  const { state, week, setWeek, reload } = useWeeklySummary(scope)
  const content = useRef<HTMLDivElement>(null)
  const [heldHeight, setHeldHeight] = useState(0)

  const choose = (next: WeekChoice) => {
    // A linha do tempo abaixo não pode pular enquanto a outra semana carrega.
    setHeldHeight(content.current!.offsetHeight)
    setWeek(next)
  }

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="week-summary">
      <div className="@container">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
          <h2 id={titleId} className="text-lg text-text-primary">
            {t('progression.week.title')}
          </h2>
          <div
            role="group"
            aria-label={t('progression.week.choice.label')}
            className="flex flex-wrap gap-2"
          >
            {WEEKS.map(({ choice, labelKey }) => (
              <button
                key={choice}
                type="button"
                aria-pressed={week === choice}
                onClick={() => choose(choice)}
                // Marcado pela superfície e pela borda: a cor da lanterna é só das barras e do botão principal.
                className={`inline-flex min-h-11 items-center justify-center rounded-pill border px-4 font-body text-sm font-bold transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ${
                  week === choice
                    ? 'border-text-primary bg-bg-raised text-text-primary'
                    : 'border-border-strong text-text-muted hover:border-text-primary hover:text-text-primary'
                }`}
              >
                {t(labelKey)}
              </button>
            ))}
          </div>
        </div>
        <div
          ref={content}
          data-testid="week-content"
          style={state.status === 'loading' ? { minHeight: heldHeight } : undefined}
        >
          {state.status === 'loading' && (
            <Skeleton lines={SKELETON_LINES} label={t('progression.week.loading')} />
          )}
          {state.status === 'error' && (
            <div role="alert" className="flex flex-col items-start gap-2 text-sm">
              <p className="text-feedback-danger">
                <LoadFailureMessage
                  failure={state.failure}
                  unexpected="progression.week.unexpectedFailure"
                />
              </p>
              <Button onClick={reload}>{t('progression.week.retry')}</Button>
            </div>
          )}
          {state.status === 'loaded' && (
            <LoadedWeek
              summary={state.summary}
              savedAt={state.savedAt}
              isOffline={isOffline}
              {...actions}
            />
          )}
        </div>
      </div>
    </Panel>
  )
}
