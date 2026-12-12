import {
  Fragment,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ReactElement,
  type Ref,
} from 'react'
import { unansweredNote } from './answerOutcome'
import { latestAnswerTo } from './conversationHistory'
import { LIMIT_RENEWED, UNKNOWN_RESULT } from './messageFailure'
import { applyShortcut, SHORTCUT_KEYS } from './shortcuts'
import type { ActionRead, MessageRead, MessageStatus } from './types'
import { isInFlight, type UseTutorConversationResult } from './useTutorConversation'
import type { TutorStatus } from './useTutorStatus'
import { QueueNotice, quotaBlocks, QuotaLine, type AiQuota } from '../../shared/ai'
import { runSyncActivity, useActivity, useFlightActivity } from '../../shared/activity/useActivity'
import { FailureMessage } from '../../shared/i18n/FailureMessage'
import type { MessageKey } from '../../shared/i18n/catalog'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { Button, Skeleton, StatusLine } from '../../shared/ui'
import type { Counter } from '../../shared/types/counter'
import { MAX_QUESTION_LENGTH } from './questionLimit'

/**
 * O texto do estado indisponivel, literal da spec: e o mesmo fato (e o mesmo
 * texto) da falha `provedor_nao_configurado` do envio, por isso a mesma chave.
 */
const UNAVAILABLE_TEXT: MessageKey = 'tutoring.messageFailure.providerNotConfigured.message'

/**
 * A marca de cada estado de mensagem, EXAUSTIVA sobre o tipo: um estado novo
 * reprova o `tsc` ate ganhar marca (ou `null`, decidido). O estado cru nunca
 * vai para a tela.
 */
const STATUS_MARK: Record<MessageStatus, MessageKey | null> = {
  completa: null,
  gerando: 'tutoring.message.mark.generating',
  interrompida: 'tutoring.message.mark.interrupted',
  falhou: 'tutoring.message.mark.failed',
}

/**
 * A frase da bolha quando a Kairya so chamou a ferramenta e devolveu texto
 * vazio (ou so espacos): sem ela a bolha mostraria so o cartao, e o leitor de
 * tela nao leria nada de quem propos. So a resposta `completa` ganha a frase:
 * a `gerando`, `interrompida` ou `falhou` ja tem a marca do estado. `null` para
 * quem nao tem proposta, ou tem uma de `kind` que esta versao nao conhece (o cartao ja avisa).
 */
function proposalLine(message: MessageRead): MessageKey | null {
  const [first] = message.actions
  if (message.status !== 'completa' || message.content.trim() !== '' || first === undefined) {
    return null
  }
  switch (first.kind) {
    case 'create_mission':
      return 'tutoring.proposal.line.create'
    case 'reschedule_mission':
      return 'tutoring.proposal.line.reschedule'
    case 'propose_plan':
      return 'tutoring.proposal.line.plan'
    case 'split_mission':
      return 'tutoring.proposal.line.split'
    case 'submit_activity':
      return 'tutoring.proposal.line.submitActivity'
    case 'request_reward_evaluation':
      return 'tutoring.proposal.line.requestEvaluation'
    default:
      return null
  }
}

const BUBBLE = {
  user: 'ml-8 rounded-ui bg-bg-raised p-3 text-sm text-text-primary',
  tutor: 'mr-8 rounded-ui border border-border-subtle bg-bg-surface p-3 text-sm text-text-primary',
} as const

function Author({ role }: { role: MessageRead['role'] }) {
  const t = useT()
  return (
    <p className="mb-1 text-xs font-bold text-text-muted">
      {t(role === 'user' ? 'tutoring.message.author.user' : 'tutoring.name')}
    </p>
  )
}

/**
 * O texto do contador no idioma. `n` entra como `{count}`; o `{max}` da frase
 * de excesso vem de `MAX_QUESTION_LENGTH`. O excesso nunca e 0, e por isso nao
 * tem forma `zero`.
 */
function CounterText({ counter }: { counter: Counter }) {
  const t = useT()
  const { locale } = useLocale()
  const key =
    counter.kind === 'remaining'
      ? plural(locale, counter.n, {
          zero: 'tutoring.counter.remaining.zero',
          one: 'tutoring.counter.remaining.one',
          other: 'tutoring.counter.remaining.other',
        })
      : plural(locale, counter.n, {
          one: 'tutoring.counter.over.one',
          other: 'tutoring.counter.over.other',
        })
  return <>{t(key, { count: counter.n, max: MAX_QUESTION_LENGTH })}</>
}

/**
 * Uma mensagem, e abaixo do texto da Kairya um cartao por acao que ela propos.
 *
 * Quem desenha o cartao e o painel (`renderAction`): e la que moram as chaves
 * de confirmacao e o endereco do quadro, que esta arvore nao conhece.
 */
function MessageItem({
  message,
  renderAction,
}: {
  message: MessageRead
  renderAction: (action: ActionRead) => ReactElement
}) {
  const t = useT()
  const mark = STATUS_MARK[message.status]
  // So proposta, sem texto: a frase padrao ocupa o lugar do texto.
  const line = proposalLine(message)
  const text = line === null ? message.content : t(line)
  return (
    <li data-testid="tutor-message" data-message-id={message.id} className={BUBBLE[message.role]}>
      <Author role={message.role} />
      {/* Sem texto (a recusada, ou a falha antes do primeiro pedaco), a bolha
          fica com o autor e a marca: um paragrafo vazio so abriria espaco. */}
      {text !== '' && (
        <p data-testid="tutor-message-content" className="wrap-anywhere whitespace-pre-wrap">
          {text}
        </p>
      )}
      {mark !== null && (
        <p data-testid="tutor-message-mark" className="mt-1 text-xs font-bold text-action-primary">
          {t(mark)}
        </p>
      )}
      {/* Pendencia 174: outro modelo escreveu a resposta (o fallback do
          servidor depois de uma recusa). Dentro do `li`, para o leitor de
          tela ler junto com a mensagem; sem alarme e sem a categoria. */}
      {message.fallback_model !== null && (
        <p data-testid="tutor-message-fallback" className="mt-1 text-xs text-text-muted">
          {t('tutoring.message.fallback', { model: message.fallback_model })}
        </p>
      )}
      {message.actions.map((action) => (
        <Fragment key={action.id}>{renderAction(action)}</Fragment>
      ))}
    </li>
  )
}

/**
 * O que aparece no lugar da lista enquanto ela nao existe, ou quando esta
 * vazia. Retorna `null` quando ha lista para mostrar.
 *
 * Tipo de retorno declarado: um estado novo em `HistoryState` torna o fim
 * alcancavel e o `tsc` reprova (mesma tecnica de `MissionList.tsx`).
 */
function HistoryPlaceholder({
  conversation,
}: {
  conversation: UseTutorConversationResult
}): ReactElement | null {
  const t = useT()
  const { history, messages } = conversation
  switch (history.status) {
    case 'loading':
      return <Skeleton data-testid="tutor-history-loading" label={t('tutoring.history.loading')} />
    case 'error':
      return (
        <div data-testid="tutor-history-error" className="flex flex-col items-start gap-2 text-sm">
          <p className="text-feedback-danger">{t('tutoring.history.loadFailed')}</p>
          <Button data-testid="tutor-history-retry" onClick={conversation.reloadHistory}>
            {t('tutoring.retryLoad')}
          </Button>
        </div>
      )
    case 'loaded':
      return messages.length === 0 && conversation.send.status === 'idle' ? (
        <p data-testid="tutor-greeting" className="text-sm text-text-muted">
          {t('tutoring.conversation.greeting')}
        </p>
      ) : null
  }
}

/**
 * A bolha da resposta que ESTA sendo escrita. A que falhou ou foi
 * interrompida ja esta na lista (`settleInterrupted`), com a marca do estado.
 */
function PartialAnswer({ send }: { send: UseTutorConversationResult['send'] }) {
  const t = useT()
  if (send.status !== 'writing') {
    return null
  }
  return (
    <li data-testid="tutor-partial" className={BUBBLE.tutor}>
      <Author role="tutor" />
      <p className="wrap-anywhere whitespace-pre-wrap">{send.partial}</p>
      <p className="mt-1 text-xs text-action-primary">{t('tutoring.writing')}</p>
    </li>
  )
}

/**
 * A lista que a tela desenha: `messages` sem a linha `gerando` da resposta
 * que o `PartialAnswer` ja esta desenhando.
 *
 * Essa linha chega quando uma atualizacao do historico (a silenciosa de uma
 * falha anterior, atrasada) cai no meio do `writing`: o servidor ja gravou a
 * resposta nova como `gerando`, vazia. Desenhada, seria a mesma resposta duas
 * vezes -- uma bolha "em andamento" ao lado do parcial. So a resposta A ESTA
 * pergunta sai; um `gerando` de outra pergunta continua, com a marca.
 */
function visibleMessages(
  messages: MessageRead[],
  send: UseTutorConversationResult['send'],
): MessageRead[] {
  if (send.status !== 'writing' || send.question === null) {
    return messages
  }
  const questionId = send.question.id
  return messages.filter((m) => m.status !== 'gerando' || m.reply_to_id !== questionId)
}

/**
 * O reenvio pode só buscar uma resposta que o servidor já tem, e por isso passa
 * mesmo com a cota zerada. A que o servidor já deu por falhada ou interrompida
 * custaria outro pedido.
 */
function retryMayFetchAnswer({ send, retryTarget, messages }: UseTutorConversationResult): boolean {
  if (send.status === 'failed') return send.resultUnknown === true
  if (send.status === 'unknown') return true
  return retryTarget !== null && latestAnswerTo(messages, retryTarget.clientMessageId) === undefined
}

/** O aviso e o botao abaixo dele, alinhado a esquerda (o `Button` nao estica). */
const NOTICE = 'mt-2 flex flex-col items-start gap-2 text-sm'

/** O aviso da falha e o "Tentar de novo", quando ha o que repetir. */
function FailureNotice({
  conversation,
  canRetry,
  onRetry,
}: {
  conversation: UseTutorConversationResult
  /** Falso com a Kairya indisponivel ou sem status: reenviar so daria 503. */
  canRetry: boolean
  onRetry: () => void
}) {
  const t = useT()
  const { draft, send, retryTarget } = conversation
  const renewed = send.status === 'failed' && send.failure === LIMIT_RENEWED
  const typed = draft.trim()
  // "Enviar pergunta" ao lado de um texto editado mandaria o texto antigo.
  const edited = renewed && typed !== '' && typed !== retryTarget?.content
  const retryButton =
    retryTarget === null || !canRetry || edited ? null : (
      <Button data-testid="tutor-retry" onClick={onRetry}>
        {t(renewed ? 'tutoring.messageFailure.limitRenewed.send' : 'tutoring.retry')}
      </Button>
    )
  if (renewed || (send.status === 'failed' && send.failure.action === 'daily-limit')) {
    return (
      <div className={NOTICE}>
        {!renewed && (
          <p role="alert" data-testid="tutor-failure" className="text-feedback-danger">
            <FailureMessage failure={send.failure} />
          </p>
        )}
        {/* Montada ja no bloqueio, vazia: so assim a renovacao e anunciada. */}
        <div className={renewed ? undefined : 'sr-only'}>
          <StatusLine data-testid="tutor-limit-renewed">
            {renewed && <FailureMessage failure={LIMIT_RENEWED} />}
          </StatusLine>
        </div>
        {retryButton}
      </div>
    )
  }
  if (send.status === 'failed' && send.failure.action !== 'unavailable') {
    const { queue } = send.failure
    return (
      <div role="alert" data-testid="tutor-failure" className={NOTICE}>
        {/* Sair da fila foi escolha da pessoa, e não erro: sem cor de falha. */}
        <p className={queue === 'left' ? 'text-text-primary' : 'text-feedback-danger'}>
          <FailureMessage failure={send.failure} />
        </p>
        {/* O campo já tem outro texto: a pergunta guardada aparece aqui. */}
        {queue !== undefined && typed !== send.pending.content && (
          <p
            data-testid="tutor-waiting-question"
            className="wrap-anywhere whitespace-pre-wrap text-text-primary"
          >
            <span className="text-text-muted">{t('ai.queue.waitingQuestion')} </span>
            {send.pending.content}
          </p>
        )}
        {retryButton}
      </div>
    )
  }
  if (send.status === 'unknown') {
    return (
      <div role="alert" data-testid="tutor-failure" className={NOTICE}>
        <p className="text-feedback-danger">
          <FailureMessage failure={UNKNOWN_RESULT} />
        </p>
        {retryButton}
      </div>
    )
  }
  if (send.status === 'idle' && retryTarget !== null && canRetry) {
    return (
      <div className={NOTICE}>
        <p data-testid="tutor-history-retry-note" className="text-text-muted">
          {t(unansweredNote(latestAnswerTo(conversation.messages, retryTarget.clientMessageId)))}
        </p>
        {retryButton}
      </div>
    )
  }
  return null
}

/**
 * A conversa desenhada: lista, resposta em voo, aviso de falha e campo.
 *
 * Nao tem estado proprio -- tudo vem de `conversation`, que mora no topo do
 * painel. E o que deixa o painel desenhar esta mesma arvore na lateral do
 * desktop ou na folha do celular sem perder o rascunho.
 */
export function TutorConversation({
  conversation,
  quota = null,
  status,
  onReloadStatus,
  renderAction,
  inputRef,
}: {
  conversation: UseTutorConversationResult & { canEdit?: boolean }
  /** `null`: não se sabe quantos pedidos restam, e nada é bloqueado por isso. */
  quota?: AiQuota | null
  status: TutorStatus
  onReloadStatus: () => void
  /** O cartao de uma acao proposta pela Kairya, montado pelo painel. */
  renderAction: (action: ActionRead) => ReactElement
  inputRef?: Ref<HTMLTextAreaElement>
}) {
  const t = useT()
  const { port: activityPort, snapshot: activitySnapshot } = useActivity()
  const counterId = useId()
  const localInputRef = useRef<HTMLTextAreaElement | null>(null)
  const pendingSelection = useRef<number | null>(null)
  const regionRef = useRef<HTMLDivElement | null>(null)
  const noticeRef = useRef<HTMLDivElement | null>(null)
  const { send, length } = conversation
  const unavailable =
    status.status === 'unavailable' ||
    (send.status === 'failed' && send.failure.action === 'unavailable')
  const dailyLimitReached = send.status === 'failed' && send.failure.action === 'daily-limit'
  const inputDisabled = unavailable || dailyLimitReached || status.status !== 'available'
  const canEdit = conversation.canEdit ?? true
  const readOnly = activitySnapshot.frozen || !canEdit
  const busy = isInFlight(send)
  const blocked = quotaBlocks(quota)
  const quotaId = `${counterId}-quota`
  const sendFlight = useFlightActivity(activityPort, busy)
  const shortcutTexts = SHORTCUT_KEYS.map((key) => t(key))

  useImperativeHandle(inputRef, () => localInputRef.current!, [])

  useLayoutEffect(() => {
    if (pendingSelection.current !== null) {
      const pos = pendingSelection.current
      pendingSelection.current = null
      localInputRef.current!.setSelectionRange(pos, pos)
    }
  }, [conversation.draft])

  // O aviso fica no fim da região que rola: numa conversa longa, ficaria abaixo da vista.
  useLayoutEffect(() => {
    if (send.status !== 'failed' && send.status !== 'unknown') return
    const region = regionRef.current!
    region.scrollTop +=
      noticeRef.current!.getBoundingClientRect().top - region.getBoundingClientRect().top
  }, [send.status])

  const handleShortcut = (shortcutText: string) => {
    const next = applyShortcut(conversation.draft, shortcutText, shortcutTexts)
    const field = localInputRef.current!
    if (next === conversation.draft) {
      field.focus()
      field.setSelectionRange(next.length, next.length)
    } else {
      runSyncActivity(activityPort, () => {
        pendingSelection.current = next.length
        conversation.setDraft(next)
        field.focus()
      })
    }
  }

  return (
    <div className="tutor-conversation flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      {/* A regiao rola; sem nada focavel dentro (sem proposta nem Tentar de
          novo), so o tabIndex deixa quem usa teclado rola-la (axe
          scrollable-region-focusable). O nome diz o que o foco alcancou. */}
      <div
        ref={regionRef}
        role="region"
        aria-label={t('tutoring.conversation.region')}
        tabIndex={0}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto rounded-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
      >
        {unavailable && (
          <p data-testid="tutor-unavailable" className="mb-3 text-sm font-bold text-action-primary">
            {t(UNAVAILABLE_TEXT)}
          </p>
        )}
        {status.status === 'error' && (
          <div
            data-testid="tutor-status-error"
            className="mb-3 flex flex-col items-start gap-2 text-sm"
          >
            <p className="text-feedback-danger">{t('tutoring.status.loadFailed')}</p>
            <Button data-testid="tutor-status-retry" onClick={onReloadStatus}>
              {t('tutoring.retryLoad')}
            </Button>
          </div>
        )}
        <HistoryPlaceholder conversation={conversation} />
        {conversation.messages.length > 0 || send.status !== 'idle' ? (
          <ol role="list" data-testid="tutor-messages" className="flex flex-col gap-2">
            {visibleMessages(conversation.messages, send).map((message) => (
              <MessageItem key={message.id} message={message} renderAction={renderAction} />
            ))}
            <PartialAnswer send={send} />
          </ol>
        ) : null}
        <div ref={noticeRef}>
          <FailureNotice
            conversation={conversation}
            canRetry={
              !inputDisabled &&
              !activitySnapshot.frozen &&
              (!blocked || retryMayFetchAnswer(conversation))
            }
            onRetry={() => {
              if (sendFlight.begin()) {
                conversation.retry()
              }
            }}
          />
        </div>
      </div>

      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (readOnly || blocked || !conversation.canSubmit) return
          if (sendFlight.begin()) {
            conversation.submit()
          }
        }}
      >
        {/* Na espera, o aviso ocupa o lugar dos atalhos, que não servem agora:
            fica à vista mesmo com a conversa longa, e o campo não sai do lugar. */}
        {send.status === 'queued' ? (
          <QueueNotice
            ahead={send.ahead}
            onCancel={conversation.cancelWaiting}
            returnFocusTo={localInputRef}
          />
        ) : (
          <div
            role="group"
            aria-label={t('tutoring.shortcuts.label')}
            data-testid="tutor-shortcuts"
            className="flex flex-wrap gap-2"
          >
            {SHORTCUT_KEYS.map((key) => {
              const label = t(key)
              return (
                <button
                  key={key}
                  type="button"
                  disabled={inputDisabled || busy || readOnly}
                  onClick={() => handleShortcut(label)}
                  className="min-h-11 rounded-pill border border-border-strong bg-bg-raised px-3 py-2 text-sm text-text-primary hover:border-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-60 motion-safe:transition-colors motion-safe:duration-150"
                >
                  {label}
                </button>
              )
            })}
          </div>
        )}
        <label
          htmlFor={`${counterId}-input`}
          className="font-body text-base font-bold text-text-primary"
        >
          {t('tutoring.input.label')}
        </label>
        <textarea
          id={`${counterId}-input`}
          ref={localInputRef}
          data-testid="tutor-input"
          rows={3}
          value={conversation.draft}
          disabled={inputDisabled}
          readOnly={readOnly}
          aria-readonly={readOnly ? true : undefined}
          aria-describedby={length.counter === null ? undefined : counterId}
          onChange={(event) => {
            const nextValue = event.target.value
            runSyncActivity(activityPort, () => {
              conversation.setDraft(nextValue)
            })
          }}
          className="w-full resize-none rounded-ui border border-border-strong bg-bg-canvas px-3 py-2 font-body text-base text-text-primary placeholder:text-text-muted hover:border-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-60"
        />
        <QuotaLine id={quotaId} quota={quota} />
        <div className="flex items-center justify-between gap-2">
          <p id={counterId} data-testid="tutor-counter" className="text-xs text-text-muted">
            {length.counter !== null && <CounterText counter={length.counter} />}
          </p>
          <Button
            type="submit"
            variant="primary"
            data-testid="tutor-send"
            disabled={inputDisabled || blocked || !conversation.canSubmit || readOnly}
            aria-describedby={quota === null ? undefined : quotaId}
          >
            {t(busy ? 'tutoring.send.busy' : 'tutoring.send.idle')}
          </Button>
        </div>
      </form>
    </div>
  )
}
