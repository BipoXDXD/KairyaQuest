import { useRef, type ReactElement, type ReactNode, type RefObject } from 'react'
import { failedActionText } from './actionFailure'
import type { ActionState } from './types'
import type { DecisionState } from './useDecideAction'
import { QueueNotice } from '../../shared/ai'
import { useActivity } from '../../shared/activity/useActivity'
import { FailureMessage } from '../../shared/i18n/FailureMessage'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { Button } from '../../shared/ui'

/** A espera pela vez da Kairya, só na proposta que a usa ao confirmar. */
export interface DecisionQueue {
  waiting: number | null
  onCancel: () => void
}

function confirmLabel(decision: DecisionState): MessageKey {
  if (decision.status === 'confirming') {
    return 'tutoring.decision.confirming'
  }
  return decision.status === 'failed' && decision.attempted === 'confirm'
    ? 'tutoring.retry'
    : 'tutoring.decision.confirm'
}

function rejectLabel(decision: DecisionState): MessageKey {
  if (decision.status === 'rejecting') {
    return 'tutoring.decision.rejecting'
  }
  return decision.status === 'failed' && decision.attempted === 'reject'
    ? 'tutoring.retry'
    : 'tutoring.decision.reject'
}

/**
 * Confirmar e Recusar de uma proposta ainda em aberto, de qualquer `kind`.
 *
 * - **decidindo**: os DOIS botoes desabilitados. E a guarda contra o clique
 *   duplo (pendencia 34): o hook nao se protege sozinho.
 * - **falha que se repete**: o aviso, e o botao da acao tentada vira "Tentar
 *   de novo"; o outro volta ao normal.
 * - **falha que nao se repete** (ja decidida, nao existe mais): o aviso, e
 *   "Atualizar a conversa" no lugar dos dois. Repetir so daria o mesmo erro.
 *
 * Com `queue`, o Confirmar ocupado continua focável: é para ele que o foco volta
 * quando a espera na fila termina.
 *
 * `target` completa o nome acessivel de cada botao com QUAL proposta ele
 * afeta, num `sr-only` ("a proposta: ...", "o reagendamento: ..."): com duas
 * propostas na conversa, "Confirmar" sozinho seria o mesmo nome nos dois. O
 * espaco fica FORA do `span` (licao medida no Incremento A).
 *
 * Extraido do `ProposalCard` no Incremento F (F22) sem mudar o que desenha:
 * os testes do cartao da criacao continuam os mesmos.
 */
export function DecisionControls({
  target,
  decision,
  queue,
  onConfirm,
  onReject,
  onRefresh,
}: {
  target: string
  decision: DecisionState
  queue?: DecisionQueue
  onConfirm: () => void
  onReject: () => void
  onRefresh: () => void
}) {
  const t = useT()
  const { snapshot } = useActivity()
  const failure = decision.status === 'failed' ? decision.failure : null
  const busy = decision.status === 'confirming' || decision.status === 'rejecting'
  const blocked = busy || snapshot.frozen
  const confirmButton = useRef<HTMLButtonElement>(null)
  const focusableWhileBusy = queue !== undefined && decision.status === 'confirming'

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {queue != null && queue.waiting !== null && (
        <div className="w-full">
          <QueueNotice
            ahead={queue.waiting}
            onCancel={queue.onCancel}
            returnFocusTo={confirmButton}
          />
        </div>
      )}
      {failure?.action === 'refresh' ? (
        <Button data-testid="proposal-refresh" disabled={snapshot.frozen} onClick={onRefresh}>
          {t('tutoring.decision.refresh')}
        </Button>
      ) : (
        <>
          <Button
            ref={confirmButton}
            variant="primary"
            data-testid="proposal-confirm"
            loading={focusableWhileBusy}
            disabled={blocked && !focusableWhileBusy}
            onClick={onConfirm}
          >
            {t(confirmLabel(decision))} <span className="sr-only">{target}</span>
          </Button>
          <Button data-testid="proposal-reject" disabled={blocked} onClick={onReject}>
            {t(rejectLabel(decision))} <span className="sr-only">{target}</span>
          </Button>
        </>
      )}
      {failure !== null && (
        <p
          role="alert"
          data-testid="proposal-failure"
          className={`w-full text-sm ${failure.left === true ? 'text-text-primary' : 'text-feedback-danger'}`}
        >
          <FailureMessage failure={failure} />
        </p>
      )}
    </div>
  )
}

/**
 * O texto de uma proposta que ja esta `falhou`, comum aos dois cartoes.
 *
 * `announce` diz se a falha acabou de ser gravada POR ESTA TELA (a decisao do
 * cartao terminou em `failed`). So nesse caso o texto nasce como `role="alert"`:
 * o clique fez sumir o botao focado e o alerta da falha que se repete
 * (`DecisionControls`), e sem um aviso novo quem usa leitor de tela fica com o
 * foco no `body` e nenhuma fala. Uma falha que ja veio gravada do historico
 * NAO e anunciada -- abrir a conversa nao pode ler, de uma vez, todas as
 * propostas que cairam em outros dias.
 *
 * O cartao continua montado quando a acao vira `falhou` (a lista chaveia pelo
 * id da acao), e e por isso que o `decision` dele ainda sabe que a falha foi
 * daqui.
 */
export function RecordedFailure({
  errorCode,
  announce,
}: {
  errorCode: string | null
  announce: boolean
}) {
  return (
    <p
      data-testid="proposal-expired"
      role={announce ? 'alert' : undefined}
      className="mt-3 text-sm text-action-primary"
    >
      <FailureMessage failure={failedActionText(errorCode)} />
    </p>
  )
}

/**
 * O link para o quadro depois de uma proposta executada.
 *
 * No celular a folha cobre o quadro: quem a desenha passa `onGoToBoard` para
 * fecha-la. No desktop o painel fica ao lado, e o link so segue o endereco.
 */
export function BoardLink({
  href,
  onGoToBoard,
  label,
  testId = 'proposal-board-link',
}: {
  href?: string
  onGoToBoard?: () => void
  label?: string
  testId?: string
}) {
  const t = useT()
  const text = label ?? t('tutoring.proposal.boardLink')
  const className =
    'inline-flex min-h-11 cursor-pointer items-center rounded-ui text-action-primary underline underline-offset-2 hover:text-action-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring'
  if (href === undefined) {
    return (
      <button type="button" data-testid={testId} onClick={onGoToBoard} className={className}>
        {text}
      </button>
    )
  }
  return (
    <a href={href} data-testid={testId} onClick={onGoToBoard} className={className}>
      {text}
    </a>
  )
}

/**
 * Desfecho padrão das propostas de ação sobre uma missão (`split_mission`,
 * `submit_activity`, `request_reward_evaluation`), exaustivo sobre `ActionState`.
 */
export function ProposalOutcome({
  state,
  errorCode,
  target,
  decision,
  queue,
  onConfirm,
  onReject,
  onRefresh,
  doneLabel,
  doneTestId,
  boardHref,
  onGoToBoard,
  outcomeRef,
  describedBy,
  extraExecuted,
}: {
  state: ActionState
  errorCode: string | null
  target: string
  decision: DecisionState
  queue?: DecisionQueue
  onConfirm: () => void
  onReject: () => void
  onRefresh: () => void
  doneLabel: string
  doneTestId: string
  boardHref?: string
  onGoToBoard?: () => void
  outcomeRef: RefObject<HTMLParagraphElement | null>
  describedBy: string
  extraExecuted?: ReactNode
}): ReactElement {
  const t = useT()
  switch (state) {
    case 'proposta':
      return (
        <DecisionControls
          target={target}
          decision={decision}
          queue={queue}
          onConfirm={onConfirm}
          onReject={onReject}
          onRefresh={onRefresh}
        />
      )
    case 'executada':
      return (
        <div className="mt-3 flex flex-col gap-2 text-sm">
          <div className="flex flex-wrap items-center gap-3">
            <p
              ref={outcomeRef}
              tabIndex={-1}
              aria-describedby={describedBy}
              data-testid={doneTestId}
              className="rounded-ui font-bold text-feedback-success focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {doneLabel}
            </p>
            <BoardLink href={boardHref} onGoToBoard={onGoToBoard} />
          </div>
          {extraExecuted}
        </div>
      )
    case 'recusada':
      return (
        <p
          ref={outcomeRef}
          tabIndex={-1}
          aria-describedby={describedBy}
          data-testid="proposal-rejected"
          className="mt-3 rounded-ui text-sm text-text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t('tutoring.proposal.rejected')}
        </p>
      )
    case 'falhou':
      return <RecordedFailure errorCode={errorCode} announce={decision.status === 'failed'} />
  }
}
