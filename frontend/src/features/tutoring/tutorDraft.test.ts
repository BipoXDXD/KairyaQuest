import { describe, expect, it } from 'vitest'
import { tutorDraftCodec, withTutorOperation } from './tutorDraft'

describe('rascunho de conversa', () => {
  it('preserva texto literal e revisão de edição sem reter objetos mutáveis', () => {
    const value = { content: '  Pergunta\ncom detalhes  ', revision: 0 }
    const encoded = tutorDraftCodec.encode(value)
    value.content = 'alterado depois'
    expect(tutorDraftCodec.decode(encoded)).toEqual({
      content: '  Pergunta\ncom detalhes  ',
      revision: 0,
    })
  })
  it.each([
    null,
    [],
    {},
    { content: 1, revision: 1 },
    { content: '', revision: -1 },
    { content: '', revision: 1.5 },
    { content: '', revision: Number.MAX_SAFE_INTEGER + 1 },
    { content: '', revision: 0, password: 'não persistir' },
  ])('recusa payload inválido %j', (value) => {
    expect(() => tutorDraftCodec.decode(value)).toThrow()
  })
})

describe('fila de escrita das operações de tutoria', () => {
  const scope = {
    accountId: 'queue-a',
    sessionId: 's',
    epoch: 1,
    offlineUntil: '2035-01-01T00:00:00Z',
  }
  it('serializa a mesma linha e permite outras contas/operações durante a espera', async () => {
    const effects: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = withTutorOperation(scope, 'one', async () => {
      effects.push('first-start')
      await gate
      effects.push('first-commit')
      return 1
    })
    const second = withTutorOperation(scope, 'one', async () => {
      effects.push('second-write')
      return 2
    })
    const otherOwner = withTutorOperation({ ...scope, accountId: 'queue-b' }, 'one', async () => {
      effects.push('other-owner')
      return 3
    })
    const otherOperation = withTutorOperation(scope, 'two', async () => {
      effects.push('other-operation')
      return 4
    })
    await expect(Promise.all([otherOwner, otherOperation])).resolves.toEqual([3, 4])
    try {
      expect(effects).toEqual(['first-start', 'other-owner', 'other-operation'])
    } finally {
      release()
    }
    await expect(Promise.all([first, second])).resolves.toEqual([1, 2])
    expect(effects.slice(-2)).toEqual(['first-commit', 'second-write'])
  })
  it('propaga falha sem liberar antecipadamente nem envenenar a ação seguinte', async () => {
    const effects: string[] = []
    const error = new Error('commit recusado')
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = withTutorOperation(scope, 'failed', async () => {
      effects.push('first-start')
      await gate
      throw error
    })
    const rejected = expect(first).rejects.toBe(error)
    const next = withTutorOperation(scope, 'failed', async () => {
      effects.push('next-write')
      return 'salvo'
    })
    await Promise.resolve()
    try {
      expect(effects).toEqual(['first-start'])
    } finally {
      release()
    }
    await rejected
    await expect(next).resolves.toBe('salvo')
    await expect(withTutorOperation(scope, 'failed', async () => 'depois')).resolves.toBe('depois')
    expect(effects).toEqual(['first-start', 'next-write'])
  })
})
