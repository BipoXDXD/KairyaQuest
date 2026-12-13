import { ApiError } from '../../shared/api/client'
import { SessionChangedError } from '../../shared/api/sessionContext'
import type { FailureText } from '../../shared/i18n/failureText'
import { registerLocalWriteFlusher } from '../../shared/storage/localWrites'
import type { SessionScope } from '../../shared/types/account'
import type { Reward } from '../../shared/types/reward'
import { quizApi } from './api'
import { RESPONSE_REJECTED, describeQuizFailure } from './quizFailure'
import type { Quiz, QuizCreate, QuizMark, QuizOptions, QuizPanelProps, QuizRequeue } from './types'
import { createWriteQueue, isTransient, retryDelayMs, type WriteStatus } from './writeQueue'

export type QuizHooks = Pick<
  QuizPanelProps,
  'isOffline' | 'readOnly' | 'onBeforeRequeue' | 'onRequeued' | 'onReward'
>

export type QuizView =
  | { kind: 'loading' }
  | { kind: 'failed'; failure: FailureText }
  /** `arrivals` sobe quando a pessoa volta às opções: é a hora de mover o foco. */
  | { kind: 'setup'; options: QuizOptions; arrivals: number }
  | { kind: 'quiz'; quiz: Quiz }

export type QuizAction =
  'start' | 'open' | 'finish' | 'complete' | 'requeue' | 'discard' | 'startOver'

export interface QuizSessionState {
  view: QuizView
  position: number
  saveStatus: WriteStatus
  timeUp: 'none' | 'all_saved' | 'last_part_lost'
  /** O tempo acabou e a entrega ainda não foi confirmada. */
  expiring: boolean
  /** A etapa mudou sem esta aba pedir. */
  movedOn: boolean
  action: QuizAction | null
  failure: FailureText | null
  reward: Reward | null
  requeue: QuizRequeue | null
  /** Os cartões trazidos, gravados nos baralhos baixados. O servidor já fez a parte dele. */
  deviceUpdate: 'idle' | 'saving' | 'failed'
}

const INITIAL: QuizSessionState = {
  view: { kind: 'loading' },
  position: 1,
  saveStatus: 'idle',
  timeUp: 'none',
  expiring: false,
  movedOn: false,
  action: null,
  failure: null,
  reward: null,
  requeue: null,
  deviceUpdate: 'idle',
}

const TYPING_PAUSE_MS = 2000

/** O simulado está em outra etapa: reler resolve, e não há o que pedir à pessoa. */
const STAGE_CODES: ReadonlySet<string | null> = new Set([
  'quiz_not_answering',
  'quiz_not_grading',
  'quiz_marks_incomplete',
  'quiz_not_completed',
  'quiz_already_completed',
])
/** O que as opções mostram está velho. */
const STALE_OPTIONS_CODES: ReadonlySet<string | null> = new Set([
  'quiz_not_found',
  'quiz_already_open',
  'quiz_not_enough_cards',
])

function codeOf(error: unknown): string | null {
  return error instanceof ApiError ? error.code : null
}

function firstBlank(quiz: Quiz): number {
  return quiz.items.find((item) => item.response === null)?.position ?? 1
}

function deadlinePassed(quiz: Quiz): boolean {
  return quiz.deadline_at !== null && Date.parse(quiz.server_now) >= Date.parse(quiz.deadline_at)
}

function withItem<Q extends Quiz>(
  quiz: Q,
  position: number,
  change: Partial<Q['items'][number]>,
): Q {
  const items = quiz.items.map((item) =>
    item.position === position ? { ...item, ...change } : item,
  )
  return { ...quiz, items }
}

/**
 * O simulado aberto nesta aba: etapa, textos ainda não salvos e ações, fora do
 * React. Pertence à sessão que abriu a tela; se a conta muda, o cliente HTTP
 * recusa as respostas antigas e nada aqui se mexe.
 */
export function createQuizSession(scope: SessionScope | undefined, hooks: QuizHooks) {
  let state = INITIAL
  let connected = false
  let loading = false
  let arrivals = 0
  /** Identifica a ação em curso; o fim do tempo toma a vez de um "Terminar" lento. */
  let turn = 0
  let creation: { request: string; operationId: string } | null = null
  const listeners = new Set<() => void>()

  function update(patch: Partial<QuizSessionState>): void {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }

  function current<S extends Quiz['state']>(stage: S): Extract<Quiz, { state: S }> | null {
    const { view } = state
    return view.kind === 'quiz' && view.quiz.state === stage
      ? (view.quiz as Extract<Quiz, { state: S }>)
      : null
  }

  /** O id do simulado na tela. As filas só têm algo a enviar com um aberto. */
  let quizId = 0

  const responses = createWriteQueue<string | null>({
    batch: 'one',
    send: ([[position, text]]) => quizApi.saveResponse(scope, quizId, position, text),
    onStatus: (saveStatus) => update({ saveStatus }),
    onRefused: handleRefusal,
  })
  const marks = createWriteQueue<QuizMark>({
    batch: 'all',
    send: (entries) =>
      quizApi.setMarks(
        scope,
        quizId,
        entries.map(([position, mark]) => ({ position, mark })),
      ),
    onStatus: (saveStatus) => update({ saveStatus }),
    onRefused: handleRefusal,
  })

  function clearWrites(): void {
    responses.clear()
    marks.clear()
  }

  function show(quiz: Quiz, patch: Partial<QuizSessionState> = {}): void {
    const position = quiz.id === quizId ? state.position : firstBlank(quiz)
    quizId = quiz.id
    clearWrites()
    update({
      view: { kind: 'quiz', quiz },
      position,
      failure: null,
      expiring: false,
      timeUp: 'none',
      movedOn: false,
      ...patch,
    })
  }

  async function loadOptions(byRequest: boolean, failure: FailureText | null = null) {
    const options = await quizApi.options(scope)
    clearWrites()
    quizId = 0
    if (byRequest) arrivals += 1
    update({
      ...INITIAL,
      action: state.action,
      view: { kind: 'setup', options, arrivals },
      failure,
    })
  }

  async function load(byRequest: boolean): Promise<void> {
    if (loading) return
    loading = true
    update({ view: { kind: 'loading' } })
    try {
      await loadOptions(byRequest)
    } catch (error) {
      if (!(error instanceof SessionChangedError)) {
        update({ view: { kind: 'failed', failure: describeQuizFailure(error) } })
      }
    } finally {
      loading = false
    }
  }

  /** Outra aba ou o relógio mudou a etapa: mostra a atual e diz por quê. */
  async function reread(before: Quiz, lost: boolean): Promise<void> {
    const quiz = await quizApi.read(scope, before.id)
    if (quiz.state === before.state) {
      show(quiz)
    } else if (before.state === 'answering' && deadlinePassed(quiz)) {
      show(quiz, { timeUp: lost ? 'last_part_lost' : 'all_saved' })
    } else {
      show(quiz, { movedOn: true })
    }
  }

  async function recover(error: unknown, lost: boolean): Promise<void> {
    const code = codeOf(error)
    const { view } = state
    if (STAGE_CODES.has(code)) {
      await (view.kind === 'quiz' ? reread(view.quiz, lost) : loadOptions(true))
    } else if (STALE_OPTIONS_CODES.has(code)) {
      await loadOptions(true, describeQuizFailure(error))
    } else {
      update({ failure: describeQuizFailure(error) })
    }
  }

  async function handleFailure(error: unknown, lost = responses.hasPending()): Promise<void> {
    try {
      await recover(error, lost)
    } catch (next) {
      // Numa conta trocada ou numa tela que saiu, não há a quem contar.
      if (next instanceof SessionChangedError) return
      update({ failure: describeQuizFailure(next) })
    }
  }

  /** Recusa de um salvamento em segundo plano. Com uma ação em curso, ela mesma trata. */
  function handleRefusal(error: unknown): void {
    if (state.action !== null || state.expiring || error instanceof SessionChangedError) return
    if (error instanceof ApiError && error.status === 422 && error.code === null) {
      update({ failure: RESPONSE_REJECTED })
      return
    }
    void handleFailure(error)
  }

  async function perform(action: QuizAction, work: () => Promise<void>): Promise<void> {
    if (state.action !== null || state.expiring || hooks.isOffline || hooks.readOnly) return
    turn += 1
    const mine = turn
    update({ action, failure: null })
    try {
      await work()
    } catch (error) {
      if (turn === mine && !(error instanceof SessionChangedError)) await handleFailure(error)
    } finally {
      if (turn === mine) update({ action: null })
    }
  }

  /** Repete enquanto a falha for passageira e a tela existir. */
  async function persist<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await work()
      } catch (error) {
        if (!isTransient(error)) throw error
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs(error, attempt)))
        if (!connected) throw error
      }
    }
  }

  async function expire(): Promise<void> {
    const quiz = current('answering')
    if (quiz === null || state.expiring) return
    update({ expiring: true, failure: null })
    let lost = false
    try {
      await persist(() => responses.flush())
    } catch {
      lost = true
    }
    try {
      if (!connected) return
      const graded = await persist(() => quizApi.close(scope, quiz.id))
      // Um "Terminar" tocado antes pode ter chegado primeiro.
      const timeUp = lost ? 'last_part_lost' : 'all_saved'
      if (current('answering') === null) update({ timeUp, expiring: false })
      else {
        turn += 1
        show(graded, { timeUp, action: null })
      }
    } catch (error) {
      if (error instanceof SessionChangedError || !connected) return
      await handleFailure(error, lost)
      update({ expiring: false })
    }
  }

  async function updateDevice(requeue: QuizRequeue): Promise<void> {
    update({ deviceUpdate: 'saving' })
    try {
      await hooks.onRequeued(requeue)
      if (state.requeue === requeue) update({ deviceUpdate: 'idle' })
    } catch {
      if (state.requeue === requeue) update({ deviceUpdate: 'failed' })
    }
  }

  function canEdit(): boolean {
    return !hooks.readOnly && !state.expiring && state.action === null
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    configure(next: QuizHooks): void {
      const backOnline = hooks.isOffline && !next.isOffline
      hooks = next
      if (!backOnline || !connected) return
      if (state.view.kind === 'quiz') {
        void responses.flush().catch(() => undefined)
        void marks.flush().catch(() => undefined)
      } else if (state.view.kind !== 'setup') {
        void load(false)
      }
    },

    connect(): () => void {
      connected = true
      responses.resume()
      marks.resume()
      if (state.view.kind === 'loading' && !hooks.isOffline) void load(false)
      const saveBeforeHiding = () => {
        if (document.visibilityState === 'hidden') responses.hurry()
      }
      document.addEventListener('visibilitychange', saveBeforeHiding)
      const unregister =
        scope === undefined
          ? undefined
          : registerLocalWriteFlusher(scope, { flush, hasPendingWrites })
      return () => {
        connected = false
        document.removeEventListener('visibilitychange', saveBeforeHiding)
        unregister?.()
        responses.suspend()
        marks.suspend()
      }
    },

    reload: () => void load(true),
    open: (id: number) => void perform('open', async () => show(await quizApi.read(scope, id))),

    start(body: Omit<QuizCreate, 'operation_id'>): void {
      void perform('start', async () => {
        const request = JSON.stringify(body)
        if (creation?.request !== request) {
          creation = { request, operationId: crypto.randomUUID() }
        }
        try {
          show(await quizApi.create(scope, { operation_id: creation.operationId, ...body }))
          creation = null
        } catch (error) {
          // Só a falha passageira repete com a mesma chave.
          if (!isTransient(error)) creation = null
          throw error
        }
      })
    },

    goTo(position: number): void {
      responses.hurry()
      update({ position })
    },

    setResponse(text: string): void {
      const quiz = current('answering')
      if (quiz === null || !canEdit()) return
      const next = withItem(quiz, state.position, { response: text })
      update({ view: { kind: 'quiz', quiz: next }, failure: null })
      responses.set(state.position, text.trim() === '' ? null : text, TYPING_PAUSE_MS)
    },

    finish(): void {
      const quiz = current('answering')
      if (quiz === null) return
      void perform('finish', async () => {
        await responses.flush()
        const graded = await quizApi.close(scope, quiz.id)
        if (current('answering') !== null) show(graded)
      })
    },
    expire: () => void expire(),

    setMark(position: number, mark: QuizMark): void {
      const quiz = current('grading')
      if (quiz === null || !canEdit()) return
      update({ view: { kind: 'quiz', quiz: withItem(quiz, position, { mark }) } })
      marks.set(position, mark, 0)
    },

    markRest(): void {
      const quiz = current('grading')
      if (quiz === null || !canEdit()) return
      const items = quiz.items.map((item) => ({ ...item, mark: item.mark ?? ('wrong' as const) }))
      update({ view: { kind: 'quiz', quiz: { ...quiz, items } } })
      for (const [n, { mark }] of quiz.items.entries()) {
        if (mark === null) marks.set(quiz.items[n].position, 'wrong', TYPING_PAUSE_MS)
      }
      marks.hurry()
    },

    complete: () =>
      void perform('complete', async () => {
        await marks.flush()
        const { quiz, reward } = await quizApi.complete(scope, quizId)
        show(quiz, { reward })
        if (reward !== null) hooks.onReward()
      }),

    bringBack: () =>
      void perform('requeue', async () => {
        const quiz = current('completed')
        if (quiz === null || !(await hooks.onBeforeRequeue())) return
        const requeue = await quizApi.requeue(scope, quiz.id)
        const next = { ...quiz, requeued_at: requeue.generated_at }
        update({ view: { kind: 'quiz', quiz: next }, requeue })
        await updateDevice(requeue)
      }),

    /** Repete só a gravação local: não precisa de internet. */
    updateDevice(): void {
      const { requeue, deviceUpdate } = state
      if (requeue !== null && deviceUpdate === 'failed') void updateDevice(requeue)
    },

    discard: (id: number) =>
      void perform('discard', async () => {
        await quizApi.discard(scope, id)
        await loadOptions(true)
      }),
    startOver: () => void perform('startOver', () => loadOptions(true)),

    flush,
    hasPendingWrites,
  }

  async function flush(): Promise<void> {
    await responses.flush()
    await marks.flush()
  }
  function hasPendingWrites(): boolean {
    return responses.hasPending() || marks.hasPending()
  }
}

export type QuizSession = ReturnType<typeof createQuizSession>
