/**
 * Chaves dos 5 atalhos rapidos da conversa (incluindo "Divida esta missao"
 * para orientar a Kairya a propor `split_mission`).
 */
export const SHORTCUT_KEYS = [
  'tutoring.shortcut.notUnderstood',
  'tutoring.shortcut.wantHint',
  'tutoring.shortcut.splitMission',
  'tutoring.shortcut.shortOnTime',
  'tutoring.shortcut.replanWeek',
] as const

/**
 * Combina o atalho escolhido com o rascunho atual: substitui quando o campo
 * esta vazio ou contem outro atalho, e anexa em nova linha quando ha texto
 * proprio do estudante (decisao Q8/Q14).
 */
export function applyShortcut(
  draft: string,
  shortcutText: string,
  allShortcutTexts: readonly string[],
): string {
  const trimmed = draft.trim()
  if (trimmed === '' || allShortcutTexts.includes(trimmed)) {
    return shortcutText
  }
  return `${draft.trimEnd()}\n${shortcutText}`
}
