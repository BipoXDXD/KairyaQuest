/**
 * As marcas do `localStorage` que falam do uso de uma conta. São do aparelho, e
 * não da conta: moram juntas aqui para que nenhuma fique de fora quando a conta
 * ativa é excluída.
 */
export const GREETING_STORAGE_KEY = 'kairyaquest.lastGreeting'
export const STREAK_STORAGE_KEY = 'kairyaquest.lastStreak'
/** O último dia cuja lanterna acesa foi vista. */
export const LANTERN_REVEAL_KEY = 'kairyaquest.lanternRevealSeen'

/** A ativação dos lembretes neste aparelho; o formato é de `features/reminders`. */
export const REMINDER_DEVICE_KEY = 'kairyaquest.reminderDevice'

/** Apaga as marcas acima. Idioma, som e painel são preferências e ficam. */
export function clearDeviceMarks(storage: Storage | null): void {
  try {
    for (const key of [
      GREETING_STORAGE_KEY,
      STREAK_STORAGE_KEY,
      LANTERN_REVEAL_KEY,
      REMINDER_DEVICE_KEY,
    ])
      storage?.removeItem(key)
  } catch {
    // Storage bloqueado: o navegador também não deixou gravar marca nenhuma.
  }
}
