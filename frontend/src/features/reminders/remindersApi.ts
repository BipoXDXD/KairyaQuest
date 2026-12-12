import {
  ApiError,
  deleteJson,
  MUTATION_TIMEOUT_MS,
  patchJson,
  postJson,
  requestJson,
} from '../../shared/api/client'
import type { SessionScope } from '../../shared/types/account'

const PLATFORMS = ['ios', 'android', 'macos', 'windows', 'linux', 'other'] as const
export const FIRST_HOUR = 6
export const LAST_HOUR = 22

export type DevicePlatform = (typeof PLATFORMS)[number]

export interface ReminderDeviceRead {
  id: string
  platform: DevicePlatform
  created_at: string
  last_opened_at: string
}

export interface RemindersRead {
  available: boolean
  public_key: string | null
  reminder_hour: number
  blocked_by: 'paused' | 'quiet_hours' | null
  show_offer: boolean
  devices: ReminderDeviceRead[]
}

export interface RemindersUpdate {
  reminder_hour?: number
  offer_dismissed?: true
}

export interface DeviceSubscription {
  endpoint: string
  p256dh: string
  auth: string
}

function invalidFormat(): never {
  throw new ApiError('A resposta dos lembretes chegou num formato inesperado.', 200, null, {
    kind: 'format',
  })
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return invalidFormat()
  return value as Record<string, unknown>
}

function text(value: unknown): string {
  return typeof value === 'string' && value !== '' ? value : invalidFormat()
}

function flag(value: unknown): boolean {
  return typeof value === 'boolean' ? value : invalidFormat()
}

function instant(value: unknown): string {
  const iso = text(value)
  return Number.isFinite(Date.parse(iso)) ? iso : invalidFormat()
}

function hour(value: unknown): number {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= FIRST_HOUR &&
    value <= LAST_HOUR
    ? value
    : invalidFormat()
}

function blockedBy(value: unknown): RemindersRead['blocked_by'] {
  return value === null || value === 'paused' || value === 'quiet_hours' ? value : invalidFormat()
}

function decodeDevice(value: unknown): ReminderDeviceRead {
  const data = object(value)
  return {
    id: text(data.id),
    platform: PLATFORMS.find((platform) => platform === data.platform) ?? invalidFormat(),
    created_at: instant(data.created_at),
    last_opened_at: instant(data.last_opened_at),
  }
}

function decodeReminders(value: unknown): RemindersRead {
  const data = object(value)
  const available = flag(data.available)
  // A chave existe se, e só se, o servidor pode enviar.
  const publicKey = available ? text(data.public_key) : data.public_key
  if (!available && publicKey !== null) return invalidFormat()
  return {
    available,
    public_key: publicKey as string | null,
    reminder_hour: hour(data.reminder_hour),
    blocked_by: blockedBy(data.blocked_by),
    show_offer: flag(data.show_offer),
    devices: Array.isArray(data.devices) ? data.devices.map(decodeDevice) : invalidFormat(),
  }
}

const ROOT = '/me/reminders'

function devicePath(id: string): string {
  return `${ROOT}/devices/${encodeURIComponent(id)}`
}

function mutation(scope: SessionScope) {
  return { scope, timeoutMs: MUTATION_TIMEOUT_MS }
}

export async function fetchReminders(scope: SessionScope): Promise<RemindersRead> {
  return decodeReminders(await requestJson<unknown>(ROOT, undefined, { scope }))
}

export async function updateReminders(
  scope: SessionScope,
  change: RemindersUpdate,
): Promise<RemindersRead> {
  return decodeReminders(await patchJson<unknown>(ROOT, change, mutation(scope)))
}

/** Ativa este aparelho e devolve o `id`. Repetir o mesmo `endpoint` mantém o `id`. */
export async function activateDevice(
  scope: SessionScope,
  input: DeviceSubscription & { platform: DevicePlatform },
): Promise<string> {
  return text(object(await postJson<unknown>(`${ROOT}/devices`, input, mutation(scope))).id)
}

export async function renewDevice(
  scope: SessionScope,
  id: string,
  input: DeviceSubscription,
): Promise<void> {
  await patchJson<unknown>(devicePath(id), input, mutation(scope))
}

export async function removeDevice(scope: SessionScope, id: string): Promise<void> {
  await deleteJson<unknown>(devicePath(id), mutation(scope))
}

export async function sendTestReminder(scope: SessionScope, id: string): Promise<void> {
  await postJson<unknown>(`${devicePath(id)}/test`, {}, mutation(scope))
}
