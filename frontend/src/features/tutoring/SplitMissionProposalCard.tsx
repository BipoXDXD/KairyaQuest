import { useId } from 'react'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { formatDeadline } from '../../shared/lib/deadline'
import { MAX_DIFFICULTY } from '../../shared/types/mission'
import { Panel } from '../../shared/ui'
import { ProposalOutcome } from './DecisionControls'
import { targetMissionLabel } from './proposalTarget'
import type { ProposalCardProps, SplitMissionAction } from './types'
import { useProposalDecisionFeedback } from './useProposalDecisionFeedback'

/**
 * Cartao confirmavel para dividir uma missao avulsa em 2 a 5 partes menores (`split_mission`).
 */
export function SplitMissionProposalCard({
  action,
  keys,
  onChanged,
  onMissionCreated,
  onRefresh,
  boardHref,
  onGoToBoard,
}: ProposalCardProps<SplitMissionAction>) {
  const t = useT()
  const { locale } = useLocale()
  const targetId = useId()
  const { payload } = action
  const missionLabel = targetMissionLabel(payload)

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
      confirmed: t('tutoring.split.doneAnnouncement', { mission: missionLabel }),
      rejected: t('tutoring.split.rejectedAnnouncement', { mission: missionLabel }),
    },
  )

  return (
    <div
      ref={cardRef}
      data-testid="tutor-split-proposal"
      data-action-id={action.id}
      data-state={action.state}
      className="mt-3 min-w-0 wrap-anywhere"
    >
      <Panel>
        <h3 className="text-sm text-text-primary">{t('tutoring.split.title')}</h3>
        <p
          id={targetId}
          data-testid="split-mission-target"
          className="mt-1 text-sm text-text-primary"
        >
          <span className="text-text-muted">{t('tutoring.split.originalMission')} </span>
          {missionLabel}
        </p>
        <h4 className="mt-2 text-xs font-bold text-text-muted">
          {t('tutoring.split.partsTitle', { count: payload.parts.length })}
        </h4>
        <ol data-testid="split-mission-parts" className="mt-1 flex flex-col gap-2">
          {payload.parts.map((part, index) => (
            <li
              key={`${String(index)}-${part.instructions}`}
              data-testid="split-mission-part"
              className="rounded-ui border border-border-subtle bg-bg-surface p-2 text-sm text-text-primary"
            >
              <p className="font-bold">
                {t('tutoring.split.partHeading', {
                  index: index + 1,
                  instructions: part.instructions,
                })}
              </p>
              {part.completion_criterion !== undefined &&
                part.completion_criterion.trim() !== '' && (
                  <p className="mt-1 text-xs text-text-muted">
                    {t('tutoring.proposal.criterion')}{' '}
                    <span className="text-text-primary">{part.completion_criterion}</span>
                  </p>
                )}
              <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-text-primary">
                <dt className="text-text-muted">{t('tutoring.proposal.difficulty')}</dt>
                <dd>
                  {t('tutoring.proposal.difficultyValue', {
                    value: part.difficulty,
                    max: MAX_DIFFICULTY,
                  })}
                </dd>

                <dt className="text-text-muted">{t('tutoring.proposal.estimate')}</dt>
                <dd>{t('tutoring.proposal.minutes', { minutes: part.estimated_minutes })}</dd>

                <dt className="text-text-muted">{t('tutoring.proposal.deadline')}</dt>
                <dd>
                  <time dateTime={part.deadline}>{formatDeadline(part.deadline, locale)}</time>
                </dd>
              </dl>
            </li>
          ))}
        </ol>
        <ProposalOutcome
          state={action.state}
          errorCode={action.error_code}
          target={t('tutoring.split.target', { mission: missionLabel })}
          decision={decision}
          onConfirm={confirm}
          onReject={reject}
          onRefresh={onRefresh}
          doneLabel={t('tutoring.split.done')}
          doneTestId="proposal-split-done"
          boardHref={boardHref}
          onGoToBoard={onGoToBoard}
          outcomeRef={outcomeRef}
          describedBy={targetId}
        />
      </Panel>
      <p role="status" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
    </div>
  )
}
