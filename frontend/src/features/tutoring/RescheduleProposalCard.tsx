import { useId, type ReactElement, type RefObject } from 'react'
import { formatDeadline } from '../../shared/lib/deadline'
import { RESCHEDULE_REASON_LABELS } from '../../shared/types/mission'
import { BoardLink, DecisionControls, RecordedFailure } from './DecisionControls'
import type { ProposalCardProps, RescheduleMissionAction } from './types'
import type { DecisionState } from './useDecideAction'
import { useProposalDecisionFeedback } from './useProposalDecisionFeedback'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { Panel } from '../../shared/ui'

/**
 * O fim do cartao, um ramo por estado da acao.
 *
 * Tipo de retorno declarado: um estado novo em `ActionState` torna o fim
 * alcancavel e o `tsc` reprova (mesma tecnica do `ProposalCard`). O estado cru
 * e o `error_code` nunca vao para a tela.
 */
function Outcome({
  action,
  decision,
  onConfirm,
  onReject,
  onRefresh,
  boardHref,
  onGoToBoard,
  outcomeRef,
  instructionsId,
}: {
  action: RescheduleMissionAction
  decision: DecisionState
  onConfirm: () => void
  onReject: () => void
  onRefresh: () => void
  boardHref?: string
  onGoToBoard?: () => void
  outcomeRef: RefObject<HTMLParagraphElement | null>
  instructionsId: string
}): ReactElement {
  const t = useT()
  switch (action.state) {
    case 'proposta':
      return (
        <DecisionControls
          target={t('tutoring.reschedule.target', { instructions: action.payload.instructions })}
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
            aria-describedby={instructionsId}
            data-testid="proposal-rescheduled"
            className="rounded-ui font-bold text-feedback-success focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t('tutoring.reschedule.done')}
          </p>
          <BoardLink href={boardHref} onGoToBoard={onGoToBoard} />
        </div>
      )
    case 'recusada':
      return (
        <p
          ref={outcomeRef}
          tabIndex={-1}
          aria-describedby={instructionsId}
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
 * A proposta de reagendamento que a Kairya fez, como cartao (F22).
 *
 * Mostra o RETRATO que o backend gravou com a proposta (F16): a missao pelas
 * `instructions` e o prazo "de quando a Kairya propos" (`previous_deadline`).
 * Nao busca a missao -- isso seria importar `missions` (`docs/ARCHITECTURE.md`
 * §5, regra 1) -- e por isso o "Prazo atual" pode estar velho na hora de
 * confirmar (pendencia 114). A confirmacao revalida tudo no backend (F17), e
 * se a missao mudou a acao volta `falhou`/`reagendamento_invalido`.
 *
 * Como o cartao da criacao, guarda so o estado da decisao em andamento; a
 * acao e as chaves moram no painel.
 */
export function RescheduleProposalCard({
  action,
  keys,
  onChanged,
  onMissionCreated,
  onRefresh,
  boardHref,
  onGoToBoard,
}: ProposalCardProps<RescheduleMissionAction>) {
  const t = useT()
  const instructionsId = useId()
  const { locale } = useLocale()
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
      confirmed: t('tutoring.reschedule.doneAnnouncement', {
        instructions: action.payload.instructions,
      }),
      rejected: t('tutoring.proposal.rejectedAnnouncement', {
        instructions: action.payload.instructions,
      }),
    },
  )
  const { payload } = action

  return (
    <div
      ref={cardRef}
      data-testid="tutor-reschedule-proposal"
      data-action-id={action.id}
      data-state={action.state}
      className="mt-3 min-w-0 wrap-anywhere"
    >
      <Panel>
        <h3 className="text-sm text-text-primary">{t('tutoring.reschedule.title')}</h3>
        <p
          id={instructionsId}
          data-testid="reschedule-instructions"
          className="mt-1 text-sm text-text-primary"
        >
          {payload.instructions}
        </p>
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-sm text-text-primary">
          <dt className="text-text-muted">{t('tutoring.reschedule.previousDeadline')}</dt>
          <dd>
            <time data-testid="reschedule-previous-deadline" dateTime={payload.previous_deadline}>
              {formatDeadline(payload.previous_deadline, locale)}
            </time>
          </dd>

          <dt className="text-text-muted">{t('tutoring.reschedule.newDeadline')}</dt>
          <dd>
            <time data-testid="reschedule-new-deadline" dateTime={payload.new_deadline}>
              {formatDeadline(payload.new_deadline, locale)}
            </time>
          </dd>
        </dl>
        <p data-testid="reschedule-reason" className="mt-1 text-sm text-text-primary">
          <span className="text-text-muted">{t('tutoring.reschedule.reason')} </span>
          {t(RESCHEDULE_REASON_LABELS[payload.reason])}
        </p>
        <Outcome
          action={action}
          decision={decision}
          onConfirm={confirm}
          onReject={reject}
          onRefresh={onRefresh}
          boardHref={boardHref}
          onGoToBoard={onGoToBoard}
          outcomeRef={outcomeRef}
          instructionsId={instructionsId}
        />
      </Panel>
      <p role="status" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
    </div>
  )
}
