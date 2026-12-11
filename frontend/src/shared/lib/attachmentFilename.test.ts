import { describe, expect, it } from 'vitest'
import { attachmentFilename } from './attachmentFilename'

describe('attachmentFilename', () => {
  it('lê o nome entre aspas do Content-Disposition', () => {
    const headers = new Headers({ 'Content-Disposition': 'attachment; filename="deck-2.csv"' })

    expect(attachmentFilename(headers)).toBe('deck-2.csv')
  })

  it.each([undefined, 'attachment', 'attachment; filename=""'])(
    'devolve null quando não há nome: %s',
    (disposition) => {
      const headers = new Headers(
        disposition === undefined ? {} : { 'Content-Disposition': disposition },
      )

      expect(attachmentFilename(headers)).toBeNull()
    },
  )
})
