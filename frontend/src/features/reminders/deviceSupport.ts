import { isIosDevice } from '../../pwa/installController'
import type { DevicePlatform } from './remindersApi'

export type ReminderSupport = 'ready' | 'ios-install' | 'denied' | 'unsupported'

function openedFromHomeScreen(): boolean {
  return (
    (navigator as { standalone?: boolean }).standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches
  )
}

/** O que este navegador permite agora, sem pedir nada ao aluno. */
export function readReminderSupport(): ReminderSupport {
  // Antes das APIs: fora da Tela de Início o iOS nem as oferece, e instalar resolve.
  if (isIosDevice(navigator) && !openedFromHomeScreen()) return 'ios-install'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return 'unsupported'
  return Notification.permission === 'denied' ? 'denied' : 'ready'
}

/** Só dá nome ao aparelho na lista; nenhuma regra depende disto. */
export function readDevicePlatform(): DevicePlatform {
  const { userAgent } = navigator
  if (isIosDevice(navigator)) return 'ios'
  // Antes do Linux, que também aparece no Android.
  if (userAgent.includes('Android')) return 'android'
  if (userAgent.includes('Windows')) return 'windows'
  if (userAgent.includes('Macintosh')) return 'macos'
  return userAgent.includes('Linux') ? 'linux' : 'other'
}
