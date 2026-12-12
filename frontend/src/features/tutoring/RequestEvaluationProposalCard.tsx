import { useId } from 'react'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import type { Verdict } from '../../shared/types/mission'
import { Panel } from '../../shared/ui'
import { ProposalOutcome } from './DecisionControls'
import { targetMissionLabel } from './proposalTarget'
import type { ProposalCardProps, RequestEvaluationAction } from './types'
import { useProposalDecisionFeedback } from './useProposalDecisionFeedback'

const VERDICT_META: Readonly<Record<Verdict, { label: MessageKey; tone: string }>> = {
  atende: {
    label: 'missions.evaluation.verdict.meets',
    tone: 'text-feedback-success',
  },
  parcial: {
    label: 'missions.evaluation.verdict.partial',
    tone: 'text-action-primary',
  },
  nao_atende: {
    label: 'missions.evaluation.verdict.notMet',
    tone: 'text-feedback-danger',
  },
}

/**
 * Cartao confirmavel para solicitar avaliacao da Kairya sobre uma missao com evidencia (`request_reward_evaluation`).
 */
export function RequestEvaluationProposalCard({
  action,
  keys,
  onChanged,
  onMissionCreated,
  onRefresh,
  boardHref,
  onGoToBoard,
}: ProposalCardProps<RequestEvaluationAction>) {
  const t = useT()
  const targetId = useId()
  const { payload } = action
  const missionLabel = targetMissionLabel(payload)

  // Usa o desfecho da confirmacao para anunciar veredito/bonus na regiao viva
  // quando o foco saiu do botao; uma execucao carregada do historico usa o anuncio padrao.
  const {
    state: decision,
    confirm,
    reject,
    cardRef,
    outcomeRef,
    announcement,
    confirmResult,
    waiting,
    cancelWaiting,
  } = useProposalDecisionFeedback(
    action,
    keys,
    { changed: onChanged, missionCreated: onMissionCreated },
    {
      confirmed: t('tutoring.requestEvaluation.doneAnnouncement', { mission: missionLabel }),
      rejected: t('tutoring.requestEvaluation.rejectedAnnouncement', { mission: missionLabel }),
    },
  )

  const evaluation = confirmResult?.evaluation ?? null
  const reward = confirmResult?.reward ?? null
  const verdict = evaluation?.verdict ?? null
  const verdictMeta = verdict === null ? null : VERDICT_META[verdict]

  const liveAnnouncement =
    announcement !== '' && action.state === 'executada' && verdictMeta !== null
      ? reward !== null
        ? t('tutoring.requestEvaluation.doneWithBonusAnnouncement', {
            verdict: t(verdictMeta.label),
            xp: reward.xp_awarded,
            mission: missionLabel,
          })
        : t('tutoring.requestEvaluation.doneWithVerdictAnnouncement', {
            verdict: t(verdictMeta.label),
            mission: missionLabel,
          })
      : announcement

  const extraExecuted =
    verdictMeta !== null || reward !== null ? (
      <div
        data-testid="proposal-evaluation-summary"
        className="rounded-ui border border-border-subtle bg-bg-surface p-2 text-sm text-text-primary"
      >
        {verdictMeta !== null && (
          <p data-testid="proposal-evaluation-verdict" className={`font-bold ${verdictMeta.tone}`}>
            {t(verdictMeta.label)}
          </p>
        )}
        {evaluation !== null && evaluation.feedback !== null && evaluation.feedback !== '' && (
          <p data-testid="proposal-evaluation-feedback" className="mt-1 whitespace-pre-line">
            {evaluation.feedback}
          </p>
        )}
        {reward !== null && (
          <div data-testid="proposal-evaluation-reward" className="mt-1 flex flex-col gap-1">
            <p
              data-testid="proposal-evaluation-bonus-xp"
              className="font-bold text-feedback-success"
            >
              {t('tutoring.requestEvaluation.bonusXp', { xp: reward.xp_awarded })}
            </p>
            {reward.level_after > reward.level_before && (
              <p data-testid="proposal-evaluation-level-up" className="text-feedback-success">
                {t('tutoring.requestEvaluation.levelUp', { level: reward.level_after })}
              </p>
            )}
          </div>
        )}
      </div>
    ) : undefined

  return (
    <div
      ref={cardRef}
      data-testid="tutor-evaluation-proposal"
      data-action-id={action.id}
      data-state={action.state}
      className="mt-3 min-w-0 wrap-anywhere"
    >
      <Panel>
        <h3 className="text-sm text-text-primary">{t('tutoring.requestEvaluation.title')}</h3>
        <p
          id={targetId}
          data-testid="request-evaluation-target"
          className="mt-1 text-sm text-text-primary"
        >
          <span className="text-text-muted">{t('tutoring.requestEvaluation.mission')} </span>
          {missionLabel}
        </p>
        <p className="mt-1 text-sm text-text-muted">
          {t('tutoring.requestEvaluation.description')}
        </p>
        <ProposalOutcome
          state={action.state}
          errorCode={action.error_code}
          target={t('tutoring.requestEvaluation.target', { mission: missionLabel })}
          decision={decision}
          queue={{ waiting, onCancel: cancelWaiting }}
          onConfirm={confirm}
          onReject={reject}
          onRefresh={onRefresh}
          doneLabel={t('tutoring.requestEvaluation.done')}
          doneTestId="proposal-evaluation-done"
          boardHref={boardHref}
          onGoToBoard={onGoToBoard}
          outcomeRef={outcomeRef}
          describedBy={targetId}
          extraExecuted={extraExecuted}
        />
      </Panel>
      <p role="status" aria-atomic="true" className="sr-only">
        {liveAnnouncement}
      </p>
    </div>
  )
}
