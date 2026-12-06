import type { CardRead, ReviewResult } from './types'

export const SCHEDULE_VERSION = 1 as const
export const INTERVAL_DAYS = [1, 3, 7, 14, 30] as const

const AGAIN_INTERVAL_MS = 10 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const ISO_WITH_TZ =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

export type CardStep = 0 | 1 | 2 | 3 | 4 | 5

export interface ScheduledReview {
  step: CardStep
  due_at: string
  effective_at: string
}

/** Valida instante ISO com fuso horario explicito e retorna milissegundos UTC. */
export function parseUtcInstant(value: string): number {
  const match = ISO_WITH_TZ.exec(value)
  if (match === null) {
    throw new RangeError('O instante precisa estar em ISO 8601 com fuso horario.')
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const check = new Date(Date.UTC(year, month - 1, day, 12, 0, 0))
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new RangeError('Data ou hora invalida no instante ISO.')
  }
  return Date.parse(value)
}

/** Formata milissegundos UTC em string ISO com sufixo `Z` consistente com fixtures Python. */
export function formatUtcIso(ms: number): string {
  const iso = new Date(ms).toISOString()
  return iso.endsWith('.000Z') ? `${iso.slice(0, -5)}Z` : iso
}

/** Limite inferior de um cartao para agendamento: max(created_at, last_reviewed_at). */
export function cardLowerBound(card: Pick<CardRead, 'created_at' | 'last_reviewed_at'>): string {
  if (card.last_reviewed_at === null) {
    return card.created_at
  }
  return parseUtcInstant(card.last_reviewed_at) >= parseUtcInstant(card.created_at)
    ? card.last_reviewed_at
    : card.created_at
}

/**
 * Calcula a agenda deterministica `schedule_version=1`, limitando `declaredAt`
 * ao intervalo `[lowerBound, receivedAt]` sem usar `Math.random` ou rede.
 */
export function scheduleReview(input: {
  step: number
  lowerBound: string
  result: ReviewResult
  declaredAt: string
  receivedAt: string
}): ScheduledReview {
  if (!Number.isInteger(input.step) || input.step < 0 || input.step > INTERVAL_DAYS.length) {
    throw new RangeError('A etapa precisa ser um inteiro entre 0 e 5.')
  }
  if (input.result !== 'again' && input.result !== 'remembered') {
    throw new RangeError('Resultado de revisao invalido.')
  }
  const lowerMs = parseUtcInstant(input.lowerBound)
  const declaredMs = parseUtcInstant(input.declaredAt)
  const receivedMs = parseUtcInstant(input.receivedAt)
  if (receivedMs < lowerMs) {
    throw new RangeError('O recebimento nao pode anteceder o historico do cartao.')
  }
  const effectiveMs = Math.max(lowerMs, Math.min(declaredMs, receivedMs))
  if (input.result === 'again') {
    return {
      step: 0,
      effective_at: formatUtcIso(effectiveMs),
      due_at: formatUtcIso(effectiveMs + AGAIN_INTERVAL_MS),
    }
  }
  const nextStep = Math.min(input.step + 1, INTERVAL_DAYS.length) as CardStep
  const days = INTERVAL_DAYS[nextStep - 1]
  return {
    step: nextStep,
    effective_at: formatUtcIso(effectiveMs),
    due_at: formatUtcIso(effectiveMs + days * DAY_MS),
  }
}
