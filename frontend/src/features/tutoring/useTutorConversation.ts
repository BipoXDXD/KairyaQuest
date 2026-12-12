import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { refreshAiQuota, resultMayExist, withAiTurn } from '../../shared/ai'
import { postStream, requestJson, type StreamEvent } from '../../shared/api/client'
import {
  assertSessionContext,
  getSessionContext,
  type SessionContext,
} from '../../shared/api/sessionContext'
import { runSyncActivity, UNMANAGED_ACTIVITY } from '../../shared/activity/useActivity'
import { useRefreshOnReturn } from '../../shared/hooks/useRefreshOnReturn'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import { readDraft, saveDraft } from '../../shared/storage/draftRepository'
import { DRAFT_TTL_MS, invalidLocalData, record } from '../../shared/storage/codecs'
import {
  listOperations,
  prepareOperation,
  settleOperation,
  type PendingOperation,
} from '../../shared/storage/pendingOperations'
import { tutorDraftCodec, TutorDraftSession, withTutorOperation } from './tutorDraft'
import {
  appendTurn,
  pendingFromHistory,
  replaceAction,
  settleInterrupted,
  type PendingQuestion,
} from './conversationHistory'
import {
  describePreStreamFailure,
  describeStreamErrorEvent,
  LIMIT_RENEWED,
  QUEUE_LEFT,
  UNKNOWN_RESULT,
  type MessageFailure,
} from './messageFailure'
import { describeQuestionLength, type QuestionLength } from './questionLimit'
import { readDelta, readHistory, readStreamMessage } from './responses'
import type { ActionRead, MessageRead } from './types'

export type HistoryState =
  { status: 'loading' } | { status: 'error' } | { status: 'loaded'; messages: MessageRead[] }

/**
 * O envio de UMA pergunta, como uniao discriminada.
 *
 * - `sending`: o POST saiu e o `user_message` ainda nao chegou. Nada foi
 *   confirmado; o texto continua no campo.
 * - `writing`: a pergunta foi GRAVADA (`user_message`) e os `delta` chegam.
 *   `question` e `null` so num stream fora do contrato (delta antes do
 *   `user_message`).
 * - `failed`: sabe-se o que houve -- o `code`, antes do stream ou no `error`.
 * - `unknown`: nao se sabe se a resposta chegou: o stream acabou sem `done`
 *   nem `error`, ou caiu no meio. Repetir com o mesmo id e seguro.
 *
 * `idle.answer` distingue "nada aconteceu ainda" (`null`, na montagem) de
 * "a Kairya acabou de responder" (a resposta do `done`): e o que deixa a regiao
 * viva do painel anunciar o FIM da resposta (spec, "Escrevendo") -- e dizer se
 * ela chegou inteira ou cortada (pendencia 121).
 */
export type SendState =
  | { status: 'idle'; answer: MessageRead | null }
  | { status: 'sending'; pending: PendingQuestion }
  /** Na fila: a Kairya atende outra pessoa, e `ahead` estão na frente. */
  | { status: 'queued'; pending: PendingQuestion; ahead: number }
  | { status: 'writing'; pending: PendingQuestion; question: MessageRead | null; partial: string }
  | {
      status: 'failed'
      pending: PendingQuestion
      question: MessageRead | null
      partial: string
      failure: MessageFailure
      /** O servidor ainda pode ter a resposta de uma tentativa anterior. */
      resultUnknown?: boolean
    }
  | { status: 'unknown'; pending: PendingQuestion; question: MessageRead | null; partial: string }

export interface UseTutorConversationResult {
  history: HistoryState
  /** O historico mais a pergunta em voo, se ela ainda nao estiver nele. */
  messages: MessageRead[]
  send: SendState
  draft: string
  setDraft: (text: string) => void
  length: QuestionLength
  /** Ha o que enviar e nada em andamento. (A disponibilidade e do painel.) */
  canSubmit: boolean
  submit: () => void
  /** O que "Tentar de novo" reenvia, ou `null` quando nao ha o que repetir. */
  retryTarget: PendingQuestion | null
  retry: () => void
  /** Sai da fila. Fora da espera, não faz nada. A pergunta fica guardada. */
  cancelWaiting: () => void
  reloadHistory: () => void
  updateAction: (action: ActionRead) => void
}

/** De quanto em quanto tempo se confere se o limite diario ja voltou. */
const LIMIT_CHECK_MS = 30_000

type HistoryReadKind = 'reload' | 'silent'

/** Há um envio em andamento, na fila ou na conversa. */
export function isInFlight({ status }: SendState): boolean {
  return status === 'sending' || status === 'queued' || status === 'writing'
}

/** Só decisões conhecidas DEPOIS do início desta leitura corrigem seu snapshot. */
function reconcileActions(
  messages: MessageRead[],
  updates: Map<number, ActionRead>,
): MessageRead[] {
  let reconciled = messages
  for (const action of updates.values()) {
    reconciled = replaceAction(reconciled, action)
  }
  return reconciled
}

type TurnOutcome =
  | { kind: 'done'; question: MessageRead | null; answer: MessageRead }
  | {
      kind: 'failed'
      question: MessageRead | null
      partial: string
      failure: MessageFailure
      /** O que derrubou o envio antes do stream; ausente se a Kairya respondeu. */
      error?: unknown
    }
  | { kind: 'unknown'; question: MessageRead | null; partial: string }
  | { kind: 'aborted' }

/** A espera pela vez de um turno. `turn` para o turno inteiro, fila e stream. */
interface TurnQueue {
  turn: AbortController
  onWaiting: (ahead: number) => void
  onTurn: () => void
}

/**
 * Os eventos de um turno. Com a Kairya ocupada agora, espera a vez na fila e
 * refaz o MESMO pedido. A fila cobre só até o primeiro evento: dali em diante a
 * pergunta já chegou, e repetir é decisão da pessoa.
 */
async function* openTurn(
  pending: PendingQuestion,
  { turn, onWaiting, onTurn }: TurnQueue,
  scope: SessionScope | undefined,
): AsyncGenerator<StreamEvent, void, undefined> {
  const { stream, first } = await withAiTurn(
    async () => {
      onTurn()
      const stream = postStream(
        '/tutoring/messages',
        { client_message_id: pending.clientMessageId, content: pending.content },
        turn.signal,
        { scope },
      )
      return { stream, first: await stream.next() }
    },
    { scope, signal: turn.signal, onWaiting },
  )
  try {
    for (let next = first; !next.done; next = await stream.next()) yield next.value
  } finally {
    await stream.return()
  }
}

/**
 * Consome o stream de um turno e diz como ele terminou.
 *
 * O final e decidido so por `done` e `error` (spec, "O stream"). Um nome de
 * evento desconhecido e IGNORADO: um backend mais novo pode acrescentar
 * evento, e sem final o resultado e `unknown` do mesmo jeito -- ignorar nao
 * esconde nada.
 */
async function readTurn(
  pending: PendingQuestion,
  signal: AbortSignal,
  onQuestion: (question: MessageRead) => void,
  onDelta: (question: MessageRead | null, partial: string) => void,
  context: SessionContext,
  scope: SessionScope | undefined,
  queue: TurnQueue,
): Promise<TurnOutcome> {
  let question: MessageRead | null = null
  let partial = ''
  try {
    assertSessionContext(context, scope)
    for await (const { event, data } of openTurn(pending, queue, scope)) {
      if (signal.aborted) return { kind: 'aborted' }
      assertSessionContext(context, scope)
      if (event === 'user_message') {
        const received = readStreamMessage(data)
        if (
          scope !== undefined &&
          (received.client_message_id !== pending.clientMessageId ||
            received.content !== pending.content)
        )
          continue
        question = received
        onQuestion(question)
      } else if (event === 'delta') {
        if (scope !== undefined && question === null) continue
        partial += readDelta(data)
        onDelta(question, partial)
      } else if (event === 'done') {
        const received = readStreamMessage(data)
        if (scope !== undefined && (question === null || received.reply_to_id !== question.id))
          continue
        return { kind: 'done', question, answer: received }
      } else if (event === 'error') {
        if (scope !== undefined && question === null) continue
        const failure = describeStreamErrorEvent(data)
        return { kind: 'failed', question, partial, failure }
      }
    }
  } catch (error) {
    if (signal.aborted) {
      return { kind: 'aborted' }
    }
    if (queue.turn.signal.aborted) {
      return { kind: 'failed', question, partial, failure: QUEUE_LEFT }
    }
    // Depois do `user_message`, qualquer queda e resultado desconhecido: a
    // pergunta esta gravada e a resposta pode ter terminado. Antes dele, o
    // `code` diz o que houve -- ou nao diz, e tambem e desconhecido.
    const failure = question === null ? describePreStreamFailure(error) : UNKNOWN_RESULT
    return failure === UNKNOWN_RESULT
      ? { kind: 'unknown', question, partial }
      : { kind: 'failed', question, partial, failure, error }
  }
  return { kind: 'unknown', question, partial }
}

/** Abort encerra a espera de rede; uma finalização IDB já iniciada continua aguardada. */
async function runTurn(...args: Parameters<typeof readTurn>): Promise<TurnOutcome> {
  const signal = args[1]
  const { turn } = args[6]
  let onAbort!: () => void
  const aborted = new Promise<TurnOutcome>((resolve) => {
    onAbort = () => {
      turn.abort(signal.reason)
      resolve({ kind: 'aborted' })
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([readTurn(...args), aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** O que "Tentar de novo" reenvia em cada estado. */
function retryTargetOf(send: SendState, history: HistoryState): PendingQuestion | null {
  if (send.status === 'unknown') {
    return send.pending
  }
  if (send.status === 'failed') {
    const repeatable =
      send.failure.action === 'retry' || send.failure.action === 'retry-with-new-id'
    return repeatable ? send.pending : null
  }
  if (send.status === 'idle' && history.status === 'loaded') {
    return pendingFromHistory(history.messages)
  }
  return null
}

/**
 * A conversa com a Kairya: historico, rascunho, envio e reenvio.
 *
 * Vive no TOPO do painel (`TutorPanel`), acima dos conteineres de desktop e de
 * celular: trocar de layout remonta o conteiner, e o rascunho e o stream
 * precisam sobreviver a isso (README §7: o texto digitado nao se perde).
 *
 * O stream usa o sinal de um `AbortController` que nasce com a montagem e
 * aborta na desmontagem. Abortar e a desconexao que o backend grava como
 * `interrompida`; o reenvio com o mesmo id, depois, e seguro.
 */
export type TutorDraftStatus =
  { status: 'loading' | 'ready' | 'saving' | 'saved' } | { status: 'error'; error: unknown }

export type PersistentTutorConversationResult = UseTutorConversationResult & {
  canEdit: boolean
  /** Põe uma frase pronta no campo, só se ele estiver vazio. Não envia. */
  offerDraft: (text: string) => void
  draftStatus: TutorDraftStatus
  flushDraftWrites: () => Promise<void>
  hasPendingDraftWrites: () => boolean
}

/** P2 passa snapshot.scope e remonta a árvore privada por conta + época. */
export function useTutorConversation(
  providedScope?: SessionScope,
  activity: ActivityPort = UNMANAGED_ACTIVITY,
): PersistentTutorConversationResult {
  // Também captura o contexto do render na chamada legada, antes de qualquer await.
  const context = getSessionContext()
  const renderedScope = providedScope ?? context.scope ?? undefined
  const accountId = renderedScope?.accountId
  const sessionId = renderedScope?.sessionId
  const epoch = renderedScope?.epoch
  const offlineUntil = renderedScope?.offlineUntil
  const runtime = useMemo(
    () =>
      new TutorDraftSession(
        accountId === undefined
          ? undefined
          : Object.freeze({
              accountId,
              sessionId: sessionId!,
              epoch: epoch!,
              offlineUntil: offlineUntil!,
            }),
        context,
      ),
    [accountId, sessionId, epoch, offlineUntil, context],
  )
  const [history, setHistory] = useState<HistoryState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [send, setSend] = useState<SendState>({ status: 'idle', answer: null })
  const [draft, setDraftText] = useState('')
  const [draftStatus, setDraftStatus] = useState<TutorDraftStatus>({
    status: runtime.ready ? 'ready' : 'loading',
  })
  const [activeRuntime, setActiveRuntime] = useState(runtime)
  if (activeRuntime !== runtime) {
    setActiveRuntime(runtime)
    setHistory({ status: 'loading' })
    setSend({ status: 'idle', answer: null })
    setDraftText('')
    setDraftStatus({ status: runtime.ready ? 'ready' : 'loading' })
  }
  const lifetime = useRef<AbortController | null>(null)
  const isLive = useCallback(
    (signal: AbortSignal) => {
      if (signal.aborted) return false
      try {
        assertSessionContext(runtime.context, runtime.scope)
        return true
      } catch {
        return false
      }
    },
    [runtime],
  )
  const setDraft = useCallback(
    (text: string) => {
      const signal = lifetime.current!.signal
      if (!runtime.ready || !isLive(signal)) return
      const revision = runtime.edit(text)
      setDraftText(text)
      if (runtime.scope === undefined) return
      const scope = runtime.scope
      const now = Date.now()
      setDraftStatus({ status: 'saving' })
      runtime.enqueue(
        async () => {
          const saved = await saveDraft(
            scope,
            {
              kind: 'tutor-message',
              resourceKey: 'tutor:composer',
              payload: { content: text, revision },
              updatedAt: new Date(now).toISOString(),
              expiresAt: new Date(now + DRAFT_TTL_MS).toISOString(),
            },
            runtime.storedRevision,
            tutorDraftCodec,
          )
          runtime.saved(saved.revision)
          if (isLive(signal) && runtime.editRevision === revision)
            setDraftStatus({ status: 'saved' })
        },
        (error: unknown) => {
          runtime.failed(error)
          if (isLive(signal)) setDraftStatus({ status: 'error', error })
        },
      )
    },
    [runtime, isLive],
  )
  const offerDraft = useCallback(
    (text: string) => {
      // Sem o rascunho salvo lido, não se sabe se o campo está vazio. O pedido
      // fica na sessão deste callback: o de uma conta antiga nunca chega à nova.
      if (!runtime.ready) {
        runtime.holdOffer(text)
        return
      }
      if (runtime.sending || runtime.content.trim() !== '') return
      setDraft(text)
    },
    [runtime, setDraft],
  )
  const flushDraftWrites = useCallback(() => runtime.flushDraftWrites(), [runtime])
  const hasPendingDraftWrites = useCallback(() => runtime.hasPendingDraftWrites(), [runtime])
  // No máximo dois candidatos: a recarga atual e a leitura silenciosa atual.
  // Cada um guarda só o último callback por ação desde seu início. Leituras
  // posteriores começam vazias: o servidor volta a ser a fonte autoritativa.
  const historyReads = useRef<Record<HistoryReadKind, Map<number, ActionRead> | null>>({
    reload: null,
    silent: null,
  })
  const beginHistoryRead = useCallback((kind: HistoryReadKind) => {
    historyReads.current[kind]?.clear()
    const updates = new Map<number, ActionRead>()
    historyReads.current[kind] = updates
    return updates
  }, [])
  const finishHistoryRead = useCallback(
    (kind: HistoryReadKind, updates: Map<number, ActionRead>) => {
      if (historyReads.current[kind] === updates) {
        historyReads.current[kind] = null
      }
      updates.clear()
    },
    [],
  )

  useEffect(() => {
    // Um controlador POR montagem: no StrictMode o efeito roda, limpa e roda
    // de novo, e um controlador criado uma vez so ficaria abortado para sempre.
    const controller = new AbortController()
    lifetime.current = controller
    const reads = historyReads.current
    return () => {
      controller.abort()
      reads.silent?.clear()
      reads.silent = null
    }
  }, [runtime])

  useEffect(() => {
    if (runtime.scope === undefined || runtime.ready) return
    const signal = lifetime.current!.signal
    let ignore = false
    const scope = runtime.scope
    void Promise.all([readDraft(scope, 'tutor:composer', tutorDraftCodec), listOperations(scope)])
      .then(([saved, operations]) => {
        if (ignore || !isLive(signal)) return
        const pending = operations
          .filter(
            (operation) =>
              operation.kind === 'tutor-message' && operation.resourceKey === 'tutor:composer',
          )
          .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
        for (const operation of pending) {
          const body = record(operation.requestBody)
          if (
            typeof body.content !== 'string' ||
            typeof body.client_message_id !== 'string' ||
            body.client_message_id !== operation.operationId ||
            Object.keys(body).length !== 2 ||
            operation.fingerprint !==
              JSON.stringify({ client_message_id: body.client_message_id, content: body.content })
          )
            return invalidLocalData()
          runtime.operations.set(operation.operationId, operation)
        }
        runtime.hydrate(saved)
        setDraftText(runtime.content)
        setDraftStatus({ status: saved === null ? 'ready' : 'saved' })
        const last = pending.at(-1)
        if (last !== undefined) {
          const body = last.requestBody as { client_message_id: string; content: string }
          setSend({
            status: 'unknown',
            pending: { clientMessageId: body.client_message_id, content: body.content },
            question: null,
            partial: '',
          })
        }
        // A carga acontece uma vez por sessão: o pedido não precisa ser apagado.
        const offer = runtime.pendingOffer
        if (offer !== null) runSyncActivity(activity, () => offerDraft(offer))
      })
      .catch((error: unknown) => {
        if (!ignore && isLive(signal)) setDraftStatus({ status: 'error', error })
      })
    return () => {
      ignore = true
    }
  }, [runtime, attempt, isLive, offerDraft, activity])

  const reloadHistory = useCallback(() => {
    if (!isLive(lifetime.current!.signal)) return
    setHistory({ status: 'loading' })
    setAttempt((n) => n + 1)
  }, [isLive])

  // Geracao do historico: cada recarga pega um numero novo, e o `done` tambem
  // (ele sabe mais que qualquer GET que saiu antes dele). Uma lista que chega
  // so e gravada se nada mais novo aconteceu desde que o pedido saiu: sem
  // isso, um GET lento que chegasse depois do `done` voltaria a lista para a
  // versao sem a resposta, ou com a linha `gerando` vazia.
  const generation = useRef(0)
  // O status do historico para o `done`, que chega numa promessa com o
  // `history` da closure ja velho.
  const historyStatus = useRef<HistoryState['status']>('loading')
  useEffect(() => {
    historyStatus.current = history.status
  }, [history.status])

  useEffect(() => {
    const controller = new AbortController()
    generation.current += 1
    // A recarga supera também a leitura silenciosa da geração anterior.
    // Libera suas decisões mesmo se aquele GET continuar pendente na rede.
    const previousSilent = historyReads.current.silent
    if (previousSilent !== null) {
      finishHistoryRead('silent', previousSilent)
    }
    const requested = generation.current
    const updates = beginHistoryRead('reload')
    requestJson('/tutoring/messages', controller.signal, { scope: runtime.scope })
      .then(readHistory)
      .then((messages) => {
        if (requested === generation.current && isLive(controller.signal)) {
          setHistory({ status: 'loaded', messages: reconcileActions(messages, updates) })
        }
      })
      .catch(() => {
        if (isLive(controller.signal)) {
          setHistory({ status: 'error' })
        }
      })
      .finally(() => finishHistoryRead('reload', updates))
    return () => {
      controller.abort()
      finishHistoryRead('reload', updates)
    }
  }, [attempt, beginHistoryRead, finishHistoryRead, runtime, isLive])

  // Ids das respostas provisorias (-1, -2, ...): nunca colidem com os do banco.
  const placeholderIds = useRef(0)
  // O numero da atualizacao silenciosa mais recente (ver `refreshSilently`).
  const silentRequest = useRef(0)

  /**
   * Busca o historico SEM passar por `loading`: a lista da tela fica ate a do
   * servidor chegar. Falhar aqui nao e erro para mostrar -- a resposta
   * provisoria continua na lista, marcada, e a proxima recarga corrige.
   */
  const refreshSilently = useCallback(() => {
    // Nao pega geracao nova: uma recarga em voo e tao nova quanto ela, e e a
    // fonte (a lista so e gravada aqui se ja estiver carregada) -- invalida-la
    // deixaria a tela em "carregando" para sempre.
    const requested = generation.current
    // Entre si, as atualizacoes silenciosas usam o proprio numero (o
    // `requestId` de `useCycle`/`useCurrentPlan`): duas falhas seguidas, sem
    // `done` entre elas, disparam duas com a MESMA geracao, e so a mais
    // recente pode gravar -- a mais antiga, chegando por ultimo, traria a
    // lista de antes do segundo turno.
    const id = (silentRequest.current += 1)
    const updates = beginHistoryRead('silent')
    requestJson('/tutoring/messages', lifetime.current!.signal, {
      scope: runtime.scope,
    })
      .then(readHistory)
      .then((messages) => {
        if (
          isLive(lifetime.current!.signal) &&
          requested === generation.current &&
          id === silentRequest.current
        ) {
          const reconciled = reconcileActions(messages, updates)
          setHistory((current) =>
            current.status === 'loaded' ? { status: 'loaded', messages: reconciled } : current,
          )
        }
      })
      .catch(() => undefined)
      .finally(() => finishHistoryRead('silent', updates))
  }, [beginHistoryRead, finishHistoryRead, runtime, isLive])

  /** Presente só enquanto o envio espera a vez na fila. */
  const leaveQueue = useRef<(() => void) | null>(null)

  const run = useCallback(
    (input: PendingQuestion) => {
      // O registro preparado é autoridade no retry; o objeto exposto à tela
      // não acompanha a espera por armazenamento nem muda o corpo original.
      const existing = runtime.operations.get(input.clientMessageId)
      const pending = Object.freeze(
        existing === undefined
          ? { ...input }
          : {
              clientMessageId: existing.operationId,
              content: (existing.requestBody as { content: string }).content,
            },
      )
      // O efeito de montagem ja rodou: `run` so e chamado por clique.
      const signal = lifetime.current!.signal
      if (!runtime.ready || runtime.sending || !isLive(signal)) return
      runtime.start()
      const sentRevision = runtime.editRevision
      const fenceWords = crypto.getRandomValues(new Uint32Array(2))
      const attemptFence = `${fenceWords[0]!.toString(16)}-${fenceWords[1]!.toString(16)}`
      setSend({ status: 'sending', pending })
      const turn = new AbortController()
      const queue: TurnQueue = {
        turn,
        onWaiting: (ahead) => {
          leaveQueue.current = () => turn.abort()
          setSend({ status: 'queued', pending, ahead })
        },
        onTurn: () => {
          if (leaveQueue.current === null) return
          leaveQueue.current = null
          setSend({ status: 'sending', pending })
        },
      }
      const start = () =>
        runTurn(
          pending,
          signal,
          (question) => {
            // So agora a pergunta esta gravada, e so agora o campo pode ser limpo
            // -- e so se ainda contem ESTA pergunta: o que foi digitado depois do
            // envio e outra pergunta, e nao pode sumir.
            if (runtime.editRevision === sentRevision && runtime.content.trim() === pending.content)
              setDraft('')
            setSend({ status: 'writing', pending, question, partial: '' })
          },
          (question, partial) => {
            setSend({ status: 'writing', pending, question, partial })
          },
          runtime.context,
          runtime.scope,
          queue,
        ).then(async (outcome) => {
          leaveQueue.current = null
          if (!isLive(signal) || outcome.kind === 'aborted') {
            runtime.finish()
            return
          }
          // Recusar o retry antes do stream não informa o resultado da
          // operação anterior. Só um final correspondente (ou a recusa do
          // primeiro envio, ainda sem resultado anterior) permite encerrá-la.
          const outOfQueue = outcome.kind === 'failed' && outcome.failure.queue !== undefined
          if (outOfQueue && runtime.content.trim() === '') setDraft(pending.content)
          if (outOfQueue) await runtime.tail
          // Fora da fila, a pergunta precisa continuar guardada em algum lugar:
          // a operação só sai se o rascunho gravado já é esta mesma pergunta.
          const kept = !outOfQueue || (runtime.content.trim() === pending.content && !runtime.error)
          const resolved =
            outcome.kind === 'done' ||
            (outcome.kind === 'failed' &&
              (outcome.question !== null || (existing === undefined && kept)))
          if (runtime.scope !== undefined && resolved) {
            try {
              await settleOperation(runtime.scope, pending.clientMessageId, attemptFence)
              runtime.operations.delete(pending.clientMessageId)
            } catch (error) {
              if (isLive(signal)) setDraftStatus({ status: 'error', error })
            }
          }
          // O próximo gesto só é liberado depois do commit (ou falha) local.
          runtime.finish()
          if (!isLive(signal)) return
          refreshAiQuota()
          if (outcome.kind === 'done') {
            // O `done` e mais novo que todo historico pedido antes dele: esses
            // pedidos deixam de gravar. Com a lista carregada, o turno entra
            // nela; com uma recarga em voo (ou em erro), a recarga saiu ANTES do
            // `done` e pode nao ter o fim da resposta -- pede-se outra.
            generation.current += 1
            // Esses candidatos perderam a geração: não precisam reter decisões
            // enquanto um GET obsoleto continua pendente na rede.
            for (const kind of ['reload', 'silent'] as const) {
              const updates = historyReads.current[kind]
              if (updates !== null) {
                finishHistoryRead(kind, updates)
              }
            }
            setHistory((current) =>
              current.status === 'loaded'
                ? {
                    status: 'loaded',
                    messages: appendTurn(current.messages, outcome.question, outcome.answer),
                  }
                : current,
            )
            if (historyStatus.current !== 'loaded') {
              setAttempt((n) => n + 1)
            }
            setSend({ status: 'idle', answer: outcome.answer })
            return
          }
          const { question } = outcome
          if (question !== null) {
            // A pergunta foi gravada: o parcial entra na LISTA, marcado, e o
            // historico do servidor (que ja tem a linha `falhou`, ou a
            // `interrompida`/`completa` que a queda deixou) o substitui.
            placeholderIds.current -= 1
            const placeholderId = placeholderIds.current
            const status = outcome.kind === 'failed' ? 'falhou' : 'interrompida'
            // A recusa descarta o parcial (pendencia 120), como o backend.
            const partial =
              outcome.kind === 'failed' && outcome.failure.discardsPartial ? '' : outcome.partial
            setHistory((current) =>
              current.status === 'loaded'
                ? {
                    status: 'loaded',
                    messages: settleInterrupted(
                      current.messages,
                      question,
                      partial,
                      status,
                      placeholderId,
                    ),
                  }
                : current,
            )
            refreshSilently()
          }
          setSend(
            outcome.kind === 'failed'
              ? {
                  status: 'failed',
                  pending,
                  question: outcome.question,
                  partial: outcome.partial,
                  failure: outcome.failure,
                  resultUnknown:
                    outcome.error !== undefined &&
                    resultMayExist(outcome.error, existing !== undefined),
                }
              : {
                  status: 'unknown',
                  pending,
                  question: outcome.question,
                  partial: outcome.partial,
                },
          )
        })
      if (runtime.scope === undefined) {
        void start()
        return
      }
      const scope = runtime.scope
      const requestBody = { client_message_id: pending.clientMessageId, content: pending.content }
      const operation: PendingOperation =
        existing === undefined
          ? {
              ownerId: scope.accountId,
              kind: 'tutor-message',
              resourceKey: 'tutor:composer',
              operationId: pending.clientMessageId,
              requestBody,
              fingerprint: JSON.stringify(requestBody),
              state: 'unknown',
              createdAt: new Date().toISOString(),
            }
          : { ...existing, state: 'unknown' }
      void runtime.tail
        .then(() =>
          withTutorOperation(scope, pending.clientMessageId, async () => {
            if (runtime.error) throw new Error('O rascunho ainda não foi salvo.')
            if (!isLive(signal)) return
            await prepareOperation(scope, operation, attemptFence)
            if (!isLive(signal)) return
            runtime.operations.set(operation.operationId, operation)
            await start()
          }),
        )
        .catch((error: unknown) => {
          runtime.finish()
          if (isLive(signal)) {
            setDraftStatus({ status: 'error', error })
            setSend(
              existing === undefined
                ? { status: 'idle', answer: null }
                : { status: 'unknown', pending, question: null, partial: '' },
            )
          }
        })
    },
    [refreshSilently, finishHistoryRead, runtime, isLive, setDraft],
  )

  // GET é reconciliação, nunca um gatilho para reenviar. Apenas o turno com
  // o mesmo id E corpo pode encerrar a operação; o editor atual não é apagado.
  useEffect(() => {
    if (!runtime.ready || runtime.scope === undefined || history.status !== 'loaded') return
    const scope = runtime.scope
    const signal = lifetime.current!.signal
    for (const operation of runtime.operations.values()) {
      const body = operation.requestBody as { client_message_id: string; content: string }
      const question = history.messages.find(
        (message) =>
          message.role === 'user' &&
          message.client_message_id === body.client_message_id &&
          message.content === body.content,
      )
      if (question === undefined) continue
      const answer = history.messages.findLast((message) => message.reply_to_id === question.id)
      // Falhas/interrupções antigas não identificam a tentativa unknown.
      // Uma completa é imutável: o servidor a reutiliza para este mesmo ID.
      if (answer?.status !== 'completa') continue
      void withTutorOperation(scope, operation.operationId, async () => {
        if (!isLive(signal) || !runtime.operations.has(operation.operationId)) return
        await settleOperation(scope, operation.operationId)
        runtime.operations.delete(operation.operationId)
        if (!isLive(signal)) return
        setSend((current) =>
          current.status === 'unknown' && current.pending.clientMessageId === operation.operationId
            ? { status: 'idle', answer: null }
            : current,
        )
      }).catch((error: unknown) => {
        if (isLive(signal)) setDraftStatus({ status: 'error', error })
      })
    }
  }, [runtime, history, draftStatus.status, isLive])

  // Confere o relogio em vez de agendar o prazo: um temporizador de horas
  // atrasa quando o aparelho dorme. Voltar para a aba confere na hora.
  const availableAt = send.status === 'failed' ? send.failure.availableAt : undefined
  const releaseLimit = useCallback(() => {
    if (availableAt === undefined || Date.now() < availableAt) return
    setSend((current) =>
      current.status === 'failed' && current.failure.availableAt === availableAt
        ? { ...current, failure: LIMIT_RENEWED }
        : current,
    )
  }, [availableAt])
  useRefreshOnReturn(releaseLimit)
  useEffect(() => {
    if (availableAt === undefined) return
    const timer = setInterval(releaseLimit, LIMIT_CHECK_MS)
    return () => clearInterval(timer)
  }, [availableAt, releaseLimit])

  const retryTarget = retryTargetOf(send, history)
  const length = describeQuestionLength(draft)
  const busy = isInFlight(send)
  const canSubmit = runtime.ready && length.sendable && !busy && history.status === 'loaded'
  const needsNewId = send.status === 'failed' && send.failure.action === 'retry-with-new-id'

  const submit = useCallback(() => {
    if (!canSubmit) {
      return
    }
    const content = draft.trim()
    // O mesmo texto depois de uma falha e a MESMA pergunta: um id novo
    // duplicaria uma pergunta que talvez ja esteja gravada.
    const reuse = retryTarget !== null && retryTarget.content === content && !needsNewId
    run(reuse ? retryTarget : { clientMessageId: crypto.randomUUID(), content })
  }, [canSubmit, draft, needsNewId, retryTarget, run])

  const retry = useCallback(() => {
    if (!runtime.ready || retryTarget === null) {
      return
    }
    run(needsNewId ? { ...retryTarget, clientMessageId: crypto.randomUUID() } : retryTarget)
  }, [needsNewId, retryTarget, run, runtime])

  const cancelWaiting = useCallback(() => leaveQueue.current?.(), [])

  const updateAction = useCallback(
    (action: ActionRead) => {
      if (!isLive(lifetime.current!.signal)) return
      // Não invalida uma recarga necessária nem mantém override global. Só os
      // GETs que já saíram podem conter a versão anterior à decisão conhecida.
      for (const updates of Object.values(historyReads.current)) {
        updates?.set(action.id, action)
      }
      setHistory((current) =>
        current.status === 'loaded'
          ? { status: 'loaded', messages: replaceAction(current.messages, action) }
          : current,
      )
    },
    [isLive],
  )

  const messages = useMemo(() => {
    if (history.status !== 'loaded') {
      return []
    }
    // So o turno ESCREVENDO fica fora da lista; o que falhou ja entrou nela
    // (`settleInterrupted`), e continua visivel durante o proximo `sending`.
    const inFlight = send.status === 'writing' ? send.question : null
    return inFlight === null || history.messages.some((m) => m.id === inFlight.id)
      ? history.messages
      : [...history.messages, inFlight]
  }, [history, send])

  return {
    canEdit: runtime.ready,
    offerDraft,
    draftStatus,
    flushDraftWrites,
    hasPendingDraftWrites,
    history,
    messages,
    send,
    draft,
    setDraft,
    length,
    canSubmit,
    submit,
    retryTarget,
    retry,
    cancelWaiting,
    reloadHistory,
    updateAction,
  }
}
