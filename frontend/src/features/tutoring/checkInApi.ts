import { MUTATION_TIMEOUT_MS, postJson, requestJson } from '../../shared/api/client'
import { readCheckIn } from './responses'

export type CheckInStatus =
  'active' | 'clear' | 'dismissed_today' | 'suppressed_paused' | 'suppressed_quiet_hours'

export type CheckInIntensity = 'gentle' | 'balanced' | 'firm'

export type CheckInReasonCode =
  'overdue_missions' | 'pending_daily' | 'upcoming_missions' | 'due_flashcards'

export type CheckInSuggestedAction =
  'resume_mission' | 'start_daily' | 'review_flashcards' | 'talk_to_kairya'

export interface CheckInRead {
  status: CheckInStatus
  intensity: CheckInIntensity
  civil_date: string
  reason_codes: CheckInReasonCode[]
  pending_daily: boolean
  overdue_missions_count: number
  upcoming_missions_count: number
  due_flashcards_count: number
  next_mission_id: number | null
  suggested_action: CheckInSuggestedAction | null
}

/** Busca o retrato determinístico de check-in da Kairya sem consumo de IA. */
export async function fetchKairyaCheckIn(signal?: AbortSignal): Promise<CheckInRead> {
  return readCheckIn(await requestJson('/tutoring/check-in', signal))
}

/** Registra a dispensa idempotente do check-in para o dia civil atual. */
export async function dismissKairyaCheckIn(): Promise<CheckInRead> {
  return readCheckIn(
    await postJson('/tutoring/check-in/dismiss', {}, { timeoutMs: MUTATION_TIMEOUT_MS }),
  )
}
