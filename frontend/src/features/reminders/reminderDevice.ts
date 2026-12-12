import { ApiError } from '../../shared/api/client'
import { saoPauloCivilDate } from '../../shared/lib/deadline'
import { dropPushSubscription } from '../../shared/lib/pushSubscription'
import { settlesWithin } from '../../shared/lib/settlesWithin'
import { REMINDER_DEVICE_KEY } from '../../shared/storage/deviceMarks'
import type { SessionScope } from '../../shared/types/account'
import { queueDeviceOperation, SETTLE_LIMIT_MS } from './deviceQueue'
import { readDevicePlatform } from './deviceSupport'
import {
  activateDevice,
  removeDevice,
  renewDevice,
  type DeviceSubscription,
  type RemindersRead,
} from './remindersApi'

/** O que este navegador lembra da própria ativação. */
export interface ReminderDevice {
  accountId: string
  deviceId: string
  sessionId: string
  endpoint: string
  /** Dia civil em São Paulo da última ativação ou renovação. */
  renewedOn: string
}

/** O registro local, ou `null` se não houver, estiver estragado ou o armazenamento for bloqueado. */
export function readReminderDevice(): ReminderDevice | null {
  try {
    const value = JSON.parse(
      window.localStorage.getItem(REMINDER_DEVICE_KEY) ?? 'null',
    ) as Partial<ReminderDevice> | null
    if (value === null) return null
    const { accountId, deviceId, sessionId, endpoint, renewedOn } = value
    if (
      typeof accountId !== 'string' ||
      typeof deviceId !== 'string' ||
      typeof sessionId !== 'string' ||
      typeof endpoint !== 'string' ||
      typeof renewedOn !== 'string'
    )
      return null
    return { accountId, deviceId, sessionId, endpoint, renewedOn }
  } catch {
    return null
  }
}

function saveReminderDevice(device: ReminderDevice): void {
  window.localStorage.setItem(REMINDER_DEVICE_KEY, JSON.stringify(device))
}

function currentRecord(
  scope: SessionScope,
  deviceId: string,
  subscription: PushSubscription,
): ReminderDevice {
  return {
    accountId: scope.accountId,
    deviceId,
    sessionId: scope.sessionId,
    endpoint: subscription.endpoint,
    renewedOn: saoPauloCivilDate(new Date().toISOString()),
  }
}

function clearReminderDevice(): void {
  try {
    window.localStorage.removeItem(REMINDER_DEVICE_KEY)
  } catch {
    // Armazenamento bloqueado: também não havia registro para ler.
  }
}

function decodeKey(publicKey: string): Uint8Array<ArrayBuffer> {
  const binary = atob(publicKey.replaceAll('-', '+').replaceAll('_', '/'))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

function usesKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const current = subscription.options.applicationServerKey
  if (current === null) return false
  const bytes = new Uint8Array(current)
  return bytes.length === key.length && bytes.every((byte, index) => byte === key[index])
}

/** Reaproveita a inscrição existente; com a chave antiga do servidor ela nunca mais receberia. */
async function subscribe(
  pushManager: PushManager,
  key: Uint8Array<ArrayBuffer>,
): Promise<PushSubscription> {
  const existing = await pushManager.getSubscription()
  if (existing !== null) {
    if (usesKey(existing, key)) return existing
    await existing.unsubscribe()
  }
  return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
}

function subscriptionInput(subscription: PushSubscription): DeviceSubscription {
  const { p256dh, auth } = subscription.toJSON().keys as { p256dh: string; auth: string }
  return { endpoint: subscription.endpoint, p256dh, auth }
}

/** O servidor pode ter gravado o aparelho sem que a resposta chegasse inteira aqui. */
function mayHaveActivated(error: unknown): boolean {
  if (error instanceof ApiError) return error.kind !== 'http' || Number(error.status) >= 500
  return error instanceof SyntaxError
}

/**
 * Liga os lembretes neste aparelho. Chame direto do toque do aluno: o iOS só
 * aceita o pedido de permissão antes de qualquer espera.
 *
 * Com a resposta perdida, a inscrição do navegador fica: tocar de novo repete o
 * mesmo `endpoint`, e o servidor mantém o mesmo aparelho em vez de criar outro.
 */
export async function enableReminders(
  scope: SessionScope,
  publicKey: string,
): Promise<'enabled' | 'denied' | 'unsupported'> {
  const key = decodeKey(publicKey)
  if ((await Notification.requestPermission()) !== 'granted') return 'denied'
  return queueDeviceOperation(() => activateThisBrowser(scope, key))
}

async function activateThisBrowser(
  scope: SessionScope,
  key: Uint8Array<ArrayBuffer>,
): Promise<'enabled' | 'unsupported'> {
  const registration = await navigator.serviceWorker.getRegistration()
  if (!registration?.active) return 'unsupported'
  const subscription = await subscribe(registration.pushManager, key)
  try {
    const deviceId = await activateDevice(scope, {
      ...subscriptionInput(subscription),
      platform: readDevicePlatform(),
    })
    saveReminderDevice(currentRecord(scope, deviceId, subscription))
  } catch (error) {
    if (!mayHaveActivated(error)) await dropThisBrowser()
    throw error
  }
  return 'enabled'
}

/** Desliga um aparelho na API. O `404` conta como feito: alguém já o desligou. */
export async function turnOffDevice(scope: SessionScope, id: string): Promise<void> {
  try {
    await removeDevice(scope, id)
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error
  }
}

/** Cancela a inscrição e apaga o registro, sem falar com a API. Só de dentro da fila. */
async function dropThisBrowser(): Promise<void> {
  await dropPushSubscription()
  clearReminderDevice()
}

/** O servidor já apagou o aparelho `id`: limpa este navegador, se ainda for ele. */
export function forgetThisDevice(id: string): Promise<void> {
  return queueDeviceOperation(async () => {
    if (readReminderDevice()?.deviceId === id) await dropThisBrowser()
  })
}

/** Desliga neste aparelho. Se a API falhar, nada muda e o aluno pode tentar de novo. */
export function disableThisDevice(scope: SessionScope): Promise<void> {
  return queueDeviceOperation(async () => {
    const device = readReminderDevice()
    if (device?.accountId === scope.accountId) await turnOffDevice(scope, device.deviceId)
    await dropThisBrowser()
  })
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration()
  return (await registration?.pushManager.getSubscription()) ?? null
}

/**
 * Deixa o registro, o navegador e a API de acordo. Rejeita sem mudar nada
 * quando a API não responde. Nunca ativa: isso é só do toque do aluno. Só de
 * dentro da fila.
 */
export async function syncThisDevice(scope: SessionScope): Promise<void> {
  const device = readReminderDevice()
  // Sem registro, uma inscrição viva é de uma ativação cuja resposta se perdeu,
  // talvez de outra conta, e quem entrou agora receberia os avisos dela.
  if (device?.accountId !== scope.accountId) return dropThisBrowser()
  const subscription = await currentSubscription()
  if (subscription === null) {
    await turnOffDevice(scope, device.deviceId)
    clearReminderDevice()
    return
  }
  const renewed = currentRecord(scope, device.deviceId, subscription)
  if (
    device.renewedOn === renewed.renewedOn &&
    device.sessionId === renewed.sessionId &&
    device.endpoint === renewed.endpoint
  )
    return
  try {
    await renewDevice(scope, device.deviceId, subscriptionInput(subscription))
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error
    return dropThisBrowser()
  }
  saveReminderDevice(renewed)
}

/**
 * Qual aparelho da lista é este, e se ele recebe de verdade: sem inscrição no
 * navegador, ou com a inscrição feita para outra chave, nenhum aviso chega.
 */
export async function findThisDevice(
  scope: SessionScope,
  reminders: Pick<RemindersRead, 'devices'> & { public_key: string },
): Promise<{ id: string; active: boolean } | null> {
  const device = readReminderDevice()
  if (device?.accountId !== scope.accountId) return null
  const { deviceId: id } = device
  if (!reminders.devices.some((listed) => listed.id === id)) return null
  const reading = currentSubscription()
  if (!(await settlesWithin(reading, SETTLE_LIMIT_MS))) return { id, active: false }
  try {
    const subscription = await reading
    const key = decodeKey(reminders.public_key)
    return { id, active: subscription !== null && usesKey(subscription, key) }
  } catch {
    return { id, active: false }
  }
}
