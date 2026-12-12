import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { getSessionContext } from '../api/sessionContext'
import type { SessionScope } from '../types/account'
import { fetchAiQuota, type AiQuota } from './quotaApi'

/** Folga depois da virada, para o relógio do servidor já ter passado dela. */
const RESET_MARGIN_MS = 500
/** Relógio do aparelho adiantado: a virada "já passou" e não pode virar laço. */
const MIN_REREAD_MS = 30_000
/** `setTimeout` estoura acima de ~24 dias e dispararia na hora. */
const MAX_REREAD_MS = 86_400_000

/**
 * A cota de UMA sessão, dividida por todas as telas que a mostram: a conversa,
 * os cartões de avaliação e as sugestões fazem uma leitura só, têm um só
 * temporizador e veem o mesmo número. Existe enquanto houver tela montada.
 */
class QuotaStore {
  quota: AiQuota | null = null
  scope: SessionScope
  private readonly listeners = new Set<() => void>()
  private reading: AbortController | null = null
  private timer: number | undefined

  constructor(scope: SessionScope) {
    this.scope = scope
  }

  add(listener: () => void): void {
    this.listeners.add(listener)
    if (this.listeners.size > 1) return
    document.addEventListener('visibilitychange', this.onReturn)
    window.addEventListener('focus', this.onReturn)
    window.addEventListener('online', this.onReturn)
    this.read()
  }

  /** Devolve `true` quando saiu a última tela, e nada mais fica ligado. */
  remove(listener: () => void): boolean {
    this.listeners.delete(listener)
    if (this.listeners.size > 0) return false
    document.removeEventListener('visibilitychange', this.onReturn)
    window.removeEventListener('focus', this.onReturn)
    window.removeEventListener('online', this.onReturn)
    window.clearTimeout(this.timer)
    this.reading?.abort()
    return true
  }

  /** Lê de novo. A leitura anterior é abandonada: só a mais nova decide. */
  read(): void {
    this.reading?.abort()
    const reading = new AbortController()
    this.reading = reading
    void fetchAiQuota(this.scope, reading.signal)
      .catch(() => null)
      .then((quota) => {
        if (reading.signal.aborted) return
        this.reading = null
        this.quota = quota
        this.schedule()
        for (const listener of this.listeners) listener()
      })
  }

  /** `visibilitychange` e `focus` chegam juntos: a leitura em curso já serve. */
  private readonly onReturn = (): void => {
    if (document.visibilityState === 'visible' && this.reading === null) this.read()
  }

  private schedule(): void {
    window.clearTimeout(this.timer)
    if (this.quota === null) return
    const wait = Date.parse(this.quota.resets_at) - Date.now() + RESET_MARGIN_MS
    const delay = Math.min(Math.max(wait, MIN_REREAD_MS), MAX_REREAD_MS)
    this.timer = window.setTimeout(() => this.read(), delay)
  }
}

const stores = new Map<string, QuotaStore>()

function keyOf(scope: SessionScope): string {
  return JSON.stringify([scope.accountId, scope.sessionId, scope.epoch])
}

/**
 * Relê a cota da sessão atual, se alguma tela a mostra. Para quem gasta um
 * pedido sem ter a cota em mãos: a confirmação de um cartão da Kairya.
 */
export function refreshAiQuota(): void {
  const { scope } = getSessionContext()
  if (scope !== null) stores.get(keyOf(scope))?.read()
}

/**
 * A cota de hoje, ou `null` enquanto não se sabe (sem conta, lendo pela
 * primeira vez, ou leitura que falhou). Muda sozinha ao voltar à aba, ao voltar
 * a internet e na virada do dia.
 */
export function useAiQuota(scope: SessionScope | undefined): {
  quota: AiQuota | null
  refresh: () => void
} {
  const key = scope === undefined ? null : keyOf(scope)

  useEffect(() => {
    if (scope === undefined || key === null) return
    const store = stores.get(key)
    // A revalidação da sessão troca o prazo offline do mesmo escopo, e o cliente
    // recusa o prazo antigo. A leitura que caiu por isso é refeita.
    if (store === undefined || store.scope.offlineUntil === scope.offlineUntil) return
    store.scope = scope
    store.read()
  }, [key, scope])

  const subscribe = useCallback(
    (listener: () => void) => {
      if (scope === undefined || key === null) return () => undefined
      const store = stores.get(key) ?? new QuotaStore(scope)
      stores.set(key, store)
      store.add(listener)
      return () => {
        if (store.remove(listener)) stores.delete(key)
      }
    },
    // `key` resume o escopo: um objeto novo da mesma sessão não religa nada, e o
    // prazo novo chega pelo efeito acima.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  )
  const quota = useSyncExternalStore(subscribe, () =>
    key === null ? null : (stores.get(key)?.quota ?? null),
  )
  const refresh = useCallback(() => {
    if (key !== null) stores.get(key)?.read()
  }, [key])
  return { quota, refresh }
}
