import { describe, expect, it } from 'vitest'
import { evidenceDraftCodec, rescheduleDraftCodec, withMissionOperation } from './missionDrafts'

describe('codecs dos editores de missão', () => {
  it('preserva campos literais sem reter referências mutáveis', () => {
    const evidence = { text: '  Meu resumo\n', link: ' https://example.com/a ' }
    const encoded = evidenceDraftCodec.encode(evidence)
    evidence.text = 'outro'
    expect(evidenceDraftCodec.decode(encoded)).toEqual({
      text: '  Meu resumo\n',
      link: ' https://example.com/a ',
    })
    const original = {
      openedFor: '2026-12-08T18:00:59.123456-03:00',
      openedAtMs: 1000,
      draft: {
        civil: '2026-12-09T18:00',
        reason: 'mudanca_de_prioridade' as const,
        originalDeadline: '2026-12-08T18:00:59.123456-03:00',
      },
    }
    const saved = rescheduleDraftCodec.encode(original)
    original.draft.civil = ''
    expect(rescheduleDraftCodec.decode(saved)).toEqual({
      openedFor: '2026-12-08T18:00:59.123456-03:00',
      openedAtMs: 1000,
      draft: {
        civil: '2026-12-09T18:00',
        reason: 'mudanca_de_prioridade',
        originalDeadline: '2026-12-08T18:00:59.123456-03:00',
      },
    })
    expect(
      rescheduleDraftCodec.decode({
        openedFor: '2026-12-08T21:00:00Z',
        openedAtMs: 0,
        draft: { civil: '', reason: null },
      }),
    ).toEqual({
      openedFor: '2026-12-08T21:00:00Z',
      openedAtMs: 0,
      draft: { civil: '', reason: null },
    })
  })
  it.each([
    null,
    [],
    {},
    { text: '', link: '', password: 'extra' },
    { text: 1, link: '' },
    { text: '', link: null },
  ])('recusa evidência incompatível %j', (value) => {
    expect(() => evidenceDraftCodec.decode(value)).toThrow()
  })
  it.each([
    null,
    [],
    {},
    { openedFor: '', openedAtMs: 0, draft: { civil: '', reason: null } },
    { openedFor: 1, openedAtMs: 0, draft: { civil: '', reason: null } },
    { openedFor: '2026-12-08T21:00:00Z', openedAtMs: '0', draft: { civil: '', reason: null } },
    { openedFor: '2026-12-08T21:00:00Z', openedAtMs: -1, draft: { civil: '', reason: null } },
    { openedFor: '2026-12-08T21:00:00Z', openedAtMs: 0.5, draft: { civil: '', reason: null } },
    { openedFor: '2026-12-08T21:00:00Z', openedAtMs: 0, draft: { civil: 0, reason: null } },
    {
      openedFor: '2026-12-08T21:00:00Z',
      openedAtMs: 0,
      draft: { civil: '', reason: 'inexistente' },
    },
    {
      openedFor: '2026-12-08T21:00:00Z',
      openedAtMs: 0,
      draft: { civil: '', reason: null, originalDeadline: 0 },
    },
    {
      openedFor: '2026-12-08T21:00:00Z',
      openedAtMs: 0,
      draft: { civil: '', reason: null, originalDeadline: 'inválido' },
    },
    {
      openedFor: '2026-12-08T21:00:00Z',
      openedAtMs: 0,
      draft: { civil: '', reason: null, token: 'extra' },
    },
    {
      openedFor: '2026-12-08T21:00:00Z',
      openedAtMs: 0,
      draft: { civil: '', reason: null },
      extra: true,
    },
  ])('recusa reagendamento incompatível %j', (value) => {
    expect(() => rescheduleDraftCodec.decode(value)).toThrow()
  })
})

describe('fila de operações de missão', () => {
  const scope = { accountId: 'a', sessionId: 'sa', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' }
  it('serializa o commit da mesma linha, sem bloquear outras contas e identificadores', async () => {
    const effects: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = withMissionOperation(scope, 'id', async () => {
      effects.push('first')
      await gate
      effects.push('commit')
      return 1
    })
    const next = withMissionOperation(scope, 'id', async () => {
      effects.push('next')
      return 2
    })
    const other = withMissionOperation({ ...scope, accountId: 'b' }, 'id', async () => {
      effects.push('other')
      return 3
    })
    const separate = withMissionOperation(scope, 'other', async () => {
      effects.push('separate')
      return 4
    })
    await expect(Promise.all([other, separate])).resolves.toEqual([3, 4])
    try {
      expect(effects).toEqual(['first', 'other', 'separate'])
    } finally {
      release()
    }
    await expect(Promise.all([first, next])).resolves.toEqual([1, 2])
    expect(effects).toEqual(['first', 'other', 'separate', 'commit', 'next'])
  })
  it('propaga a falha original e permite a próxima tentativa depois dela', async () => {
    const failure = new Error('commit')
    const first = withMissionOperation(scope, 'failure', async () => {
      throw failure
    })
    const rejected = expect(first).rejects.toBe(failure)
    const next = withMissionOperation(scope, 'failure', async () => 'salvo')
    await rejected
    await expect(next).resolves.toBe('salvo')
    await expect(withMissionOperation(scope, 'failure', async () => 'novo')).resolves.toBe('novo')
  })
})
