import { canonicalJson } from '../../shared/storage/codecs'
import type { PlanCreateBody } from './types'

function normalizePlanBody(body: PlanCreateBody): PlanCreateBody {
  return {
    week_start: body.week_start,
    days: body.days.map((day) => ({
      instructions: day.instructions,
      completion_criterion: day.completion_criterion,
      difficulty: day.difficulty,
      estimated_minutes: day.estimated_minutes,
    })),
    bonus: {
      instructions: body.bonus.instructions,
      completion_criterion: body.bonus.completion_criterion,
      estimated_minutes: body.bonus.estimated_minutes,
    },
  }
}

/**
 * JSON canonico UTF-8 de `PlanCreateBody` com chaves ordenadas recursivamente,
 * preservando a ordem dos sete dias, sem normalizacao Unicode (NFC/NFD) e sem trim.
 */
export function canonicalPlanJson(body: PlanCreateBody): string {
  return canonicalJson(normalizePlanBody(body))
}

/** Impressao SHA-256 hexadecimal minuscula de 64 caracteres de `PlanCreateBody`. */
export async function creationFingerprint(body: PlanCreateBody): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalPlanJson(body))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
