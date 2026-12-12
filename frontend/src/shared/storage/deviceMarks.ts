/**
 * As marcas de estudo do `localStorage`. São do aparelho, e não da conta: moram
 * juntas aqui para que nenhuma fique de fora quando a conta ativa é excluída.
 */
export const GREETING_STORAGE_KEY = 'kairyaquest.lastGreeting'
export const STREAK_STORAGE_KEY = 'kairyaquest.lastStreak'
/** O último dia cuja lanterna acesa foi vista. */
export const LANTERN_REVEAL_KEY = 'kairyaquest.lanternRevealSeen'

/** Apaga as marcas de estudo. Idioma, som e painel são preferências e ficam. */
export function clearDeviceMarks(storage: Storage | null): void {
  try {
    for (const key of [GREETING_STORAGE_KEY, STREAK_STORAGE_KEY, LANTERN_REVEAL_KEY])
      storage?.removeItem(key)
  } catch {
    // Storage bloqueado: o navegador também não deixou gravar marca nenhuma.
  }
}
