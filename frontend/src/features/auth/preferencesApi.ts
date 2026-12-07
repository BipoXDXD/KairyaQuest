import { ApiError, MUTATION_TIMEOUT_MS, patchJson, requestJson } from '../../shared/api/client'
import type { SessionScope } from '../../shared/types/account'

export type CoachingIntensity = 'gentle' | 'balanced' | 'firm'

export interface CoachingPreferencesRead {
  intensity: CoachingIntensity
  reminders_paused: boolean
  quiet_start_hour: number | null
  quiet_end_hour: number | null
  is_quiet_now: boolean
  updated_at: string | null
}

export interface CoachingPreferencesUpdate {
  intensity?: CoachingIntensity
  reminders_paused?: boolean
  quiet_start_hour?: number | null
  quiet_end_hour?: number | null
}

function invalidFormat(): never {
  throw new ApiError('A resposta de preferências chegou num formato inesperado.', 200, null, {
    kind: 'format',
  })
}

function isHour(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 23
}

function decodeQuietHours(
  start: unknown,
  end: unknown,
): { quiet_start_hour: number | null; quiet_end_hour: number | null } {
  if (start === null && end === null) {
    return { quiet_start_hour: null, quiet_end_hour: null }
  }
  if (isHour(start) && isHour(end) && start !== end) {
    return { quiet_start_hour: start, quiet_end_hour: end }
  }
  return invalidFormat()
}

function decodeUpdatedAt(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || value.length === 0 || !Number.isFinite(Date.parse(value))) {
    return invalidFormat()
  }
  return value
}

export function decodeCoachingPreferences(value: unknown): CoachingPreferencesRead {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return invalidFormat()
  }
  const data = value as Record<string, unknown>
  if (
    (data.intensity !== 'gentle' && data.intensity !== 'balanced' && data.intensity !== 'firm') ||
    typeof data.reminders_paused !== 'boolean' ||
    typeof data.is_quiet_now !== 'boolean'
  ) {
    return invalidFormat()
  }
  const quiet = decodeQuietHours(data.quiet_start_hour, data.quiet_end_hour)
  return {
    intensity: data.intensity,
    reminders_paused: data.reminders_paused,
    quiet_start_hour: quiet.quiet_start_hour,
    quiet_end_hour: quiet.quiet_end_hour,
    is_quiet_now: data.is_quiet_now,
    updated_at: decodeUpdatedAt(data.updated_at),
  }
}

export async function fetchCoachingPreferences(
  signal?: AbortSignal,
): Promise<CoachingPreferencesRead> {
  return decodeCoachingPreferences(await requestJson<unknown>('/me/preferences', signal))
}

export async function updateCoachingPreferences(
  payload: CoachingPreferencesUpdate,
  scope?: SessionScope,
): Promise<CoachingPreferencesRead> {
  return decodeCoachingPreferences(
    await patchJson<unknown>('/me/preferences', payload, {
      timeoutMs: MUTATION_TIMEOUT_MS,
      scope,
    }),
  )
}
