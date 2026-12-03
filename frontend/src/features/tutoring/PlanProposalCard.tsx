import { useId, type ReactElement, type RefObject } from 'react'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { civilWeekday, formatCivilDate } from '../../shared/lib/civilDate'
import { MAX_DIFFICULTY } from '../../shared/types/mission'
import { Badge, Panel } from '../../shared/ui'
import { BoardLink, DecisionControls, RecordedFailure } from './DecisionControls'
import type { ProposalCardProps, ProposePlanAction } from './types'
import type { DecisionState } from './useDecideAction'
import { useProposalDecisionFeedback } from './useProposalDecisionFeedback'

const MS_PER_DAY = 24 * 60 * 60 * 1000

/** A data civil `days` dias depois de `civil` ("YYYY-MM-DD"), sem fuso na conta. */
function addCivilDays(civil: string, days: number): string {
  const noonUtc = Date.UTC(
    Number(civil.slice(0, 4)),
    Number(civil.slice(5, 7)) - 1,
    Number(civil.slice(8, 10)),
    12,
  )
  return new Date(noonUtc + days * MS_PER_DAY).toISOString().slice(0, 10)
}

/**
 * O fim do cartao semanal, exaustivo sobre `ActionState`.
 * Um estado novo torna o fim alcancavel e o `tsc` reprova.
 */
function Outcome({
  action,
  weekText,
  decision,
  onConfirm,
  onReject,
  onRefresh,
  campaignsHref,
  onGoToCampaigns,
  outcomeRef,
  weekId,
}: {
  action: ProposePlanAction
  weekText: string
  decision: DecisionState
  onConfirm: () => void
  onReject: () => void
  onRefresh: () => void
  campaignsHref?: string
  onGoToCampaigns?: () => void
  outcomeRef: RefObject<HTMLParagraphElement | null>
  weekId: string
}): ReactElement {
  const t = useT()
  switch (action.state) {
    case 'proposta':
      return (
        <DecisionControls
          target={t('tutoring.plan.target', { week: weekText })}
          decision={decision}
          onConfirm={onConfirm}
          onReject={onReject}
          onRefresh={onRefresh}
        />
      )
    case 'executada':
      return (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          <p
            ref={outcomeRef}
            tabIndex={-1}
            aria-describedby={weekId}
            data-testid="proposal-plan-confirmed"
            className="rounded-ui font-bold text-feedback-success focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t('tutoring.plan.confirmed')}
          </p>
          <BoardLink
            href={campaignsHref}
            label={t('tutoring.plan.campaignsLink')}
            testId="proposal-campaigns-link"
            onGoToBoard={onGoToCampaigns}
          />
        </div>
      )
    case 'recusada':
      return (
        <p
          ref={outcomeRef}
          tabIndex={-1}
          aria-describedby={weekId}
          data-testid="proposal-rejected"
          className="mt-3 rounded-ui text-sm text-text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t('tutoring.proposal.rejected')}
        </p>
      )
    case 'falhou':
      return (
        <RecordedFailure errorCode={action.error_code} announce={decision.status === 'failed'} />
      )
  }
}

/**
 * Cartao semanal consolidado de `propose_plan`.
 *
 * Mostra o cabeçalho com badge (`Novo plano` / `Replanejamento parcial`), a prova
 * da semana em destaque, e os 7 dias recolhidos em `<details>` com badge
 * `Preservado` para os slots que nao serao alterados.
 */
export function PlanProposalCard({
  action,
  keys,
  onChanged,
  onMissionCreated,
  onRefresh,
  campaignsHref,
  onGoToCampaigns,
}: ProposalCardProps<ProposePlanAction>) {
  const t = useT()
  const { locale } = useLocale()
  const weekId = useId()
  const { payload } = action
  const weekText = formatCivilDate(payload.week_start, locale)
  const resolvedCampaignsHref =
    campaignsHref ?? (onGoToCampaigns === undefined ? '#campaigns' : undefined)
  const {
    state: decision,
    confirm,
    reject,
    cardRef,
    outcomeRef,
    announcement,
  } = useProposalDecisionFeedback(
    action,
    keys,
    { changed: onChanged, missionCreated: onMissionCreated },
    {
      confirmed: t('tutoring.plan.confirmedAnnouncement', { week: weekText }),
      rejected: t('tutoring.plan.rejectedAnnouncement', { week: weekText }),
    },
  )

  return (
    <div
      ref={cardRef}
      data-testid="tutor-plan-proposal"
      data-action-id={action.id}
      data-state={action.state}
      className="mt-3 min-w-0 wrap-anywhere"
    >
      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm text-text-primary">{t('tutoring.plan.title')}</h3>
          <Badge
            data-testid="plan-proposal-mode"
            tone={payload.mode === 'replan' ? 'action' : 'neutral'}
          >
            {t(
              payload.mode === 'replan' ? 'tutoring.plan.mode.replan' : 'tutoring.plan.mode.create',
            )}
          </Badge>
        </div>
        <p
          id={weekId}
          data-testid="plan-proposal-week"
          className="mt-1 text-sm font-bold text-text-primary"
        >
          {t('tutoring.plan.week', { date: weekText })}
        </p>

        <div
          data-testid="plan-proposal-special"
          className="mt-2 rounded-ui border border-action-primary bg-bg-surface p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-bold text-text-primary">
              {t('tutoring.plan.special.title')}
            </h4>
            {payload.special_preserved && (
              <Badge tone="neutral" data-testid="plan-proposal-special-preserved">
                {t('tutoring.plan.special.preserved')}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-text-primary">{payload.bonus.instructions}</p>
          <p className="mt-1 text-xs text-text-muted">
            {t('tutoring.proposal.criterion')}{' '}
            <span className="text-text-primary">{payload.bonus.completion_criterion}</span>
          </p>
          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-text-primary">
            <dt className="text-text-muted">{t('tutoring.proposal.difficulty')}</dt>
            <dd>
              {t('tutoring.proposal.difficultyValue', {
                value: MAX_DIFFICULTY,
                max: MAX_DIFFICULTY,
              })}
            </dd>
            <dt className="text-text-muted">{t('tutoring.proposal.estimate')}</dt>
            <dd>{t('tutoring.proposal.minutes', { minutes: payload.bonus.estimated_minutes })}</dd>
          </dl>
        </div>

        <h4 className="mt-3 text-xs font-bold text-text-muted">{t('tutoring.plan.days.title')}</h4>
        <ol className="mt-1 flex flex-col gap-2">
          {payload.days.map((day, index) => {
            const civilDay = addCivilDays(payload.week_start, index)
            const preserved = payload.preserved_days.includes(civilDay)
            return (
              <li key={civilDay}>
                <details
                  data-testid="plan-proposal-day"
                  data-day={civilDay}
                  className="rounded-ui border border-border-subtle bg-bg-surface p-2"
                >
                  <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 text-sm font-bold text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring">
                    <span className="min-w-0 flex-1 truncate">
                      {`${civilWeekday(civilDay, locale)} · ${day.instructions}`}
                    </span>
                    {preserved && (
                      <Badge tone="neutral" data-testid="plan-proposal-day-preserved">
                        {t('tutoring.plan.day.preserved')}
                      </Badge>
                    )}
                  </summary>
                  <div className="mt-2 flex flex-col gap-1 text-xs text-text-primary">
                    <p>{day.instructions}</p>
                    <p className="text-text-muted">
                      {t('tutoring.proposal.criterion')}{' '}
                      <span className="text-text-primary">{day.completion_criterion}</span>
                    </p>
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
                      <dt className="text-text-muted">{t('tutoring.proposal.difficulty')}</dt>
                      <dd>
                        {t('tutoring.proposal.difficultyValue', {
                          value: day.difficulty,
                          max: MAX_DIFFICULTY,
                        })}
                      </dd>
                      <dt className="text-text-muted">{t('tutoring.proposal.estimate')}</dt>
                      <dd>{t('tutoring.proposal.minutes', { minutes: day.estimated_minutes })}</dd>
                    </dl>
                  </div>
                </details>
              </li>
            )
          })}
        </ol>

        <Outcome
          action={action}
          weekText={weekText}
          decision={decision}
          onConfirm={confirm}
          onReject={reject}
          onRefresh={onRefresh}
          campaignsHref={resolvedCampaignsHref}
          onGoToCampaigns={onGoToCampaigns}
          outcomeRef={outcomeRef}
          weekId={weekId}
        />
      </Panel>
      <p role="status" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
    </div>
  )
}
