import { useId } from 'react'
import { useT } from '../../shared/i18n/useT'
import { Panel } from '../../shared/ui'
import { ProposalOutcome } from './DecisionControls'
import { targetMissionLabel } from './proposalTarget'
import type { ProposalCardProps, SubmitActivityAction } from './types'
import { useProposalDecisionFeedback } from './useProposalDecisionFeedback'

/**
 * Cartao confirmavel para registrar evidencia de atividade em uma missao (`submit_activity`).
 */
export function SubmitActivityProposalCard({
  action,
  keys,
  onChanged,
  onMissionCreated,
  onRefresh,
  boardHref,
  onGoToBoard,
}: ProposalCardProps<SubmitActivityAction>) {
  const t = useT()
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
      confirmed: t('tutoring.submitActivity.doneAnnouncement', { mission: missionLabel }),
      rejected: t('tutoring.submitActivity.rejectedAnnouncement', { mission: missionLabel }),
    },
  )

  return (
    <div
      ref={cardRef}
      data-testid="tutor-submit-proposal"
      data-action-id={action.id}
      data-state={action.state}
      className="mt-3 min-w-0 wrap-anywhere"
    >
      <Panel>
        <h3 className="text-sm text-text-primary">{t('tutoring.submitActivity.title')}</h3>
        <p
          id={targetId}
          data-testid="submit-activity-target"
          className="mt-1 text-sm text-text-primary"
        >
          <span className="text-text-muted">{t('tutoring.submitActivity.mission')} </span>
          {missionLabel}
        </p>
        <div className="mt-2 rounded-ui border border-border-subtle bg-bg-surface p-2 text-sm text-text-primary">
          <p className="text-xs font-bold text-text-muted">
            {t('tutoring.submitActivity.evidenceLabel')}
          </p>
          <p data-testid="submit-activity-evidence" className="mt-1 whitespace-pre-wrap">
            {payload.evidence_text}
          </p>
        </div>
        <ProposalOutcome
          state={action.state}
          errorCode={action.error_code}
          target={t('tutoring.submitActivity.target', { mission: missionLabel })}
          decision={decision}
          onConfirm={confirm}
          onReject={reject}
          onRefresh={onRefresh}
          doneLabel={t('tutoring.submitActivity.done')}
          doneTestId="proposal-activity-submitted"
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
