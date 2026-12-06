import type { DraftKind } from '../../shared/storage/draftRepository'
import type { SessionScope } from '../../shared/types/account'

export type DraftEditorTarget = Readonly<{ kind: DraftKind; resourceKey: string }>
export type DraftsHubProps = {
  scope: SessionScope
  onOpen: (target: DraftEditorTarget) => void | Promise<void>
  readOnly?: boolean
  /** P2 adquire a admissão síncrona; null recusa, a função retornada libera. */
  tryStartAction?: () => (() => void) | null
}
