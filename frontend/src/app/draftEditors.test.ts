import { describe, expect, it } from 'vitest'
import { openDraftEditor } from './draftEditors'

describe('composição de editores de rascunhos', () => {
  it('encaminha apenas a chave opaca para o editor do tipo exato', async () => {
    const opened: string[] = []
    const kinds = [
      'tutor-message',
      'evidence',
      'reschedule',
      'weekly-plan',
      'card-editor',
      'card-suggestion',
      'create-mission',
    ] as const
    const editors = Object.fromEntries(
      kinds.map((kind) => [
        kind,
        (key: string) => {
          opened.push(kind + ':' + key)
        },
      ]),
    )
    for (const kind of kinds) await openDraftEditor({ kind, resourceKey: 'opaque' }, editors)
    expect(opened).toEqual([
      'tutor-message:opaque',
      'evidence:opaque',
      'reschedule:opaque',
      'weekly-plan:opaque',
      'card-editor:opaque',
      'card-suggestion:opaque',
      'create-mission:opaque',
    ])
  })
  it('recusa editor ainda não integrado sem simular sucesso', async () => {
    await expect(
      openDraftEditor({ kind: 'weekly-plan', resourceKey: 'opaque' }, {}),
    ).rejects.toThrow('draft_editor_unavailable')
  })
})
