import { ApiError } from '../../shared/api/client'
import type { MessageKey, MessageVars } from '../../shared/i18n/catalog'
import type { Locale } from '../../shared/i18n/locale'
import { plural } from '../../shared/i18n/plural'
import type { Translate } from '../../shared/i18n/useT'
import { isoToSaoPauloCivil, saoPauloCivilDate } from '../../shared/lib/deadline'
import type { StatusTone } from '../../shared/ui'
import { DeviceTimeoutError } from './deviceQueue'
import type { DevicePlatform, ReminderDeviceRead, RemindersRead } from './remindersApi'

/** O retorno de uma ação, traduzido só na hora de desenhar. */
export interface Notice {
  tone: StatusTone
  key: MessageKey
  vars?: MessageVars
  /** Aparece junto ao seletor de horário, e não no fim do painel. */
  nearHour?: boolean
}

const DAY_MS = 86_400_000

export const PLATFORM_KEY: Record<DevicePlatform, MessageKey> = {
  ios: 'reminders.platform.ios',
  android: 'reminders.platform.android',
  macos: 'reminders.platform.macos',
  windows: 'reminders.platform.windows',
  linux: 'reminders.platform.linux',
  other: 'reminders.platform.other',
}

export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

/** O dia civil e a hora cheia de agora em São Paulo, onde o servidor decide o aviso. */
export function saoPauloNow(): { day: string; hour: number } {
  const civil = isoToSaoPauloCivil(new Date().toISOString())
  return { day: civil.slice(0, 10), hour: Number(civil.slice(11, 13)) }
}

/** Dias civis em São Paulo; nunca negativo, mesmo com o relógio do aparelho atrasado. */
function daysSince(iso: string): number {
  const today = Date.parse(saoPauloCivilDate(new Date().toISOString()))
  return Math.max(0, (today - Date.parse(saoPauloCivilDate(iso))) / DAY_MS)
}

export function deviceLabel(
  t: Translate,
  locale: Locale,
  device: ReminderDeviceRead,
  isThis: boolean,
): string {
  const days = daysSince(device.last_opened_at)
  const opened = plural<MessageKey>(locale, days, {
    zero: 'reminders.device.openedToday',
    one: 'reminders.device.openedYesterday',
    other: 'reminders.device.openedDaysAgo',
  })
  return t(isThis ? 'reminders.device.itemThis' : 'reminders.device.item', {
    platform: t(PLATFORM_KEY[device.platform]),
    opened: t(opened, { days }),
  })
}

/** Sem resposta do servidor: queda de rede ou prazo esgotado. */
export function isOffline(error: unknown): boolean {
  return error instanceof ApiError && (error.kind === 'network' || error.kind === 'timeout')
}

export function httpStatus(error: unknown): number | null {
  return error instanceof ApiError ? error.status : null
}

const HOUR_SAVED_KEY = {
  paused: 'reminders.hour.savedPaused',
  quiet_hours: 'reminders.hour.savedQuietHours',
} as const

/** Salvar não basta quando nada vai chegar: o bloqueio vai no mesmo anúncio. */
export function hourSaved(
  { reminder_hour, blocked_by }: Pick<RemindersRead, 'reminder_hour' | 'blocked_by'>,
  startsTomorrow: boolean,
): Notice {
  const vars = { hour: hourLabel(reminder_hour) }
  if (blocked_by !== null) return { tone: 'neutral', key: HOUR_SAVED_KEY[blocked_by], vars }
  const key = startsTomorrow ? 'reminders.hour.savedTomorrow' : 'reminders.hour.saved'
  return { tone: 'success', key, vars }
}

const ACTIVE_KEY = {
  paused: 'reminders.activePaused',
  quiet_hours: 'reminders.activeQuietHours',
} as const

/** A linha de estado não diz só "ativo" quando, logo abaixo, nada será enviado. */
export function activeLine(
  t: Translate,
  { reminder_hour, blocked_by }: Pick<RemindersRead, 'reminder_hour' | 'blocked_by'>,
): string {
  if (blocked_by === null) return t('reminders.active')
  return t(ACTIVE_KEY[blocked_by], { hour: hourLabel(reminder_hour) })
}

const BLOCKED_KEY = {
  paused: 'reminders.blocked.announcePaused',
  quiet_hours: 'reminders.blocked.announceQuietHours',
} as const

/** O bloqueio que surgiu fora daqui, em versão curta: o aviso visível já traz o que fazer. */
export function blockNotice({
  reminder_hour,
  blocked_by,
}: Pick<RemindersRead, 'reminder_hour' | 'blocked_by'>): Notice | null {
  if (blocked_by === null) return null
  return {
    tone: 'neutral',
    key: BLOCKED_KEY[blocked_by],
    vars: { hour: hourLabel(reminder_hour) },
  }
}

/** `4xx`: o servidor leu o pedido e não salvou. Nos outros casos ele pode ter salvo. */
export function wasRefused(error: unknown): boolean {
  const status = httpStatus(error)
  return status !== null && status >= 400 && status < 500
}

export function enableFailure(error: unknown): Notice {
  if (error instanceof DeviceTimeoutError)
    return { tone: 'danger', key: 'reminders.enable.browserTimeout' }
  if (isOffline(error)) return { tone: 'danger', key: 'reminders.enable.offline' }
  const status = httpStatus(error)
  if (status === 429) return { tone: 'danger', key: 'reminders.enable.rateLimited' }
  if (status === 503) return { tone: 'danger', key: 'reminders.enable.unavailable' }
  return { tone: 'danger', key: 'reminders.enable.failed' }
}

export function testFailure(error: unknown): Notice {
  if (isOffline(error)) return { tone: 'danger', key: 'reminders.test.offline' }
  const status = httpStatus(error)
  if (status === 429) return { tone: 'danger', key: 'reminders.test.rateLimited' }
  if (status === 502) return { tone: 'danger', key: 'reminders.test.pushFailed' }
  return { tone: 'danger', key: 'reminders.test.failed' }
}
