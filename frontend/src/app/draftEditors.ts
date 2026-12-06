import type { DraftEditorTarget } from '../features/drafts'

/** P2 fornece editores públicos. Cada editor lê e valida seu payload pelo scope ativo. */
export type DraftEditors = Partial<
  Record<DraftEditorTarget['kind'], (resourceKey: string) => void | Promise<void>>
>
export async function openDraftEditor(
  target: DraftEditorTarget,
  editors: DraftEditors,
): Promise<void> {
  const editor = editors[target.kind]
  if (editor === undefined) throw new Error('draft_editor_unavailable')
  await editor(target.resourceKey)
}
