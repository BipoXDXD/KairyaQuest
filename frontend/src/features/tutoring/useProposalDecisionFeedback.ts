import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useActivity } from '../../shared/activity/useActivity'
import type { ActionRead, ConfirmRead } from './types'
import type { ActionKeys } from './useActionKeys'
import { useDecideAction, type DecisionState } from './useDecideAction'

interface Attempt {
  id: number
  kind: ActionRead['kind']
  expected: 'executada' | 'recusada'
  origin: HTMLElement | null
  navigated: boolean
  cancelled: boolean
  settled: boolean
  succeeded: boolean
}

/** Visibilidade sem geometria: também funciona no jsdom, que não faz layout. */
function visible(element: HTMLElement | null): boolean {
  if (element === null || !element.isConnected) return false
  for (let node: HTMLElement | null = element; node !== null; node = node.parentElement) {
    if (node.hidden || node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('inert')) {
      return false
    }
    const style = getComputedStyle(node)
    if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility)) {
      return false
    }
  }
  return true
}

/**
 * Feedback das decisões dos DOIS cartões de proposta, sem mudar transporte,
 * chaves ou o hook de decisão. Só o callback local pode produzir um evento;
 * uma transição de props, por si, nunca anuncia nem recupera foco.
 */
export function useProposalDecisionFeedback(
  action: ActionRead,
  keys: ActionKeys,
  on: { changed: (updated: ActionRead) => void; missionCreated: () => void },
  messages: { confirmed: string; rejected: string },
): {
  state: DecisionState
  confirm: () => void
  reject: () => void
  cardRef: RefObject<HTMLDivElement | null>
  outcomeRef: RefObject<HTMLParagraphElement | null>
  announcement: string
  confirmResult: ConfirmRead | null
  waiting: number | null
  cancelWaiting: () => void
} {
  const cardRef = useRef<HTMLDivElement>(null)
  const outcomeRef = useRef<HTMLParagraphElement>(null)
  const attempt = useRef<Attempt | null>(null)
  const busy = useRef(false)
  const mounted = useRef(false)
  const identity = useRef(`${action.kind}:${String(action.id)}`)
  const published = useRef('')
  const [announcement, setAnnouncement] = useState('')
  const { changed, missionCreated } = on

  const localChanged = useCallback(
    (updated: ActionRead) => {
      const pending = attempt.current
      if (mounted.current && pending !== null) {
        pending.settled = true
        pending.succeeded =
          updated.id === pending.id &&
          updated.kind === pending.kind &&
          updated.state === pending.expected
        pending.cancelled ||= !visible(cardRef.current)
      }
      changed(updated)
    },
    [changed],
  )
  const { state, confirm, reject, confirmResult, waiting, cancelWaiting } = useDecideAction(
    action,
    keys,
    { changed: localChanged, missionCreated },
  )
  const { port: activityPort } = useActivity()
  // O cartão voltou à tela com uma confirmação já em andamento.
  const resumed = useRef(state.status === 'confirming')
  const resumedAction = useRef(action)

  useLayoutEffect(() => {
    mounted.current = true
    if (resumed.current) {
      // Quem recebe o retorno é o cartão antigo; este só espera a ação mudar. O
      // foco só conta como "no botão" se voltar a ele depois daqui.
      resumed.current = false
      attempt.current = {
        id: resumedAction.current.id,
        kind: resumedAction.current.kind,
        expected: 'executada',
        origin: cardRef.current!.querySelector<HTMLElement>('[data-testid="proposal-confirm"]'),
        navigated: true,
        cancelled: false,
        settled: true,
        succeeded: true,
      }
    }
    const checkVisibility = () => {
      if ((attempt.current !== null || published.current !== '') && !visible(cardRef.current)) {
        if (attempt.current !== null) attempt.current.cancelled = true
        if (published.current !== '') {
          published.current = ''
          setAnnouncement('')
        }
      }
    }
    const movedFocus = (event: FocusEvent) => {
      const pending = attempt.current
      // O foco que volta ao botão (como o do Cancelar da fila) desfaz a saída.
      if (pending !== null && event.target === pending.origin) pending.navigated = false
      if (
        pending !== null &&
        event.target !== pending.origin &&
        event.target !== document.body &&
        event.target !== document.documentElement
      ) {
        pending.navigated = true
      }
    }
    const movedPointer = (event: PointerEvent) => {
      const pending = attempt.current
      if (
        pending !== null &&
        event.target instanceof Node &&
        !pending.origin?.contains(event.target)
      ) {
        pending.navigated = true
      }
    }
    const movedKeyboard = (event: KeyboardEvent) => {
      if (event.key === 'Tab' && attempt.current !== null) attempt.current.navigated = true
    }
    const observer = new MutationObserver(checkVisibility)
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['hidden', 'aria-hidden', 'inert', 'class', 'style'],
    })
    document.addEventListener('focusin', movedFocus)
    document.addEventListener('pointerdown', movedPointer, true)
    document.addEventListener('keydown', movedKeyboard, true)
    window.addEventListener('resize', checkVisibility)
    return () => {
      mounted.current = false
      attempt.current = null
      observer.disconnect()
      document.removeEventListener('focusin', movedFocus)
      document.removeEventListener('pointerdown', movedPointer, true)
      document.removeEventListener('keydown', movedKeyboard, true)
      window.removeEventListener('resize', checkVisibility)
    }
  }, [])

  // O evento espera o resultado real no DOM e usa o idioma deste commit.
  // Depois de consumido, props/locale não o recriam.
  useLayoutEffect(() => {
    const currentIdentity = `${action.kind}:${String(action.id)}`
    if (identity.current !== currentIdentity) {
      identity.current = currentIdentity
      if (attempt.current !== null) attempt.current.cancelled = true
      if (published.current !== '') {
        published.current = ''
        setAnnouncement('')
      }
    }
    if (state.status === 'failed') {
      busy.current = false
      attempt.current = null
      return
    }
    const pending = attempt.current
    if (pending === null || !pending.settled) return
    busy.current = false
    if (
      !pending.succeeded ||
      pending.cancelled ||
      pending.id !== action.id ||
      pending.kind !== action.kind
    ) {
      attempt.current = null
      return
    }
    if (action.state !== pending.expected) return
    attempt.current = null
    const result = outcomeRef.current
    if (!visible(result)) return
    const active = document.activeElement
    if (
      pending.origin !== null &&
      !pending.navigated &&
      (active === pending.origin || active === document.body)
    ) {
      result!.focus({ preventScroll: true })
      return
    }
    const text = pending.expected === 'executada' ? messages.confirmed : messages.rejected
    published.current = text
    setAnnouncement(text)
  }, [action.kind, action.id, action.state, state.status, messages.confirmed, messages.rejected])

  const start = (expected: Attempt['expected'], send: () => void) => {
    // A segunda chamada no mesmo tick não pode substituir a origem da primeira.
    if (busy.current) return
    if (!keys.decisions.holdActivity(action.id, activityPort)) return
    busy.current = true
    const active = document.activeElement
    attempt.current = {
      id: action.id,
      kind: action.kind,
      expected,
      origin:
        active instanceof HTMLElement &&
        active.tagName === 'BUTTON' &&
        cardRef.current?.contains(active)
          ? active
          : null,
      navigated: false,
      cancelled: !visible(cardRef.current),
      settled: false,
      succeeded: false,
    }
    published.current = ''
    setAnnouncement('')
    try {
      send()
    } catch (error) {
      // operationIdFor pode lançar ANTES de useDecideAction adquirir sua guarda.
      keys.decisions.releaseActivity(action.id)
      busy.current = false
      attempt.current = null
      throw error
    }
  }

  return {
    state,
    confirm: () => start('executada', confirm),
    reject: () => start('recusada', reject),
    cardRef,
    outcomeRef,
    announcement,
    confirmResult,
    waiting,
    cancelWaiting,
  }
}
