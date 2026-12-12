import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { clearOwnerAndQueueRevocation } from '../../shared/storage/localSessionBridge'
import type { SessionScope } from '../../shared/types/account'
import {
  createMissionDraftCodec,
  createMissionDraftKey,
  discardCreateMissionDraft,
  emptyCreateMissionDraft,
  isCreateMissionDraftEmpty,
  readCreateMissionDraft,
  saveCreateMissionDraft,
  toMissionCreateInput,
  validateCreateMissionDraft,
} from './createMissionDraft'

const scopeA1: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const scopeA2: SessionScope = {
  ...scopeA1,
  epoch: 2,
}

const scopeB1: SessionScope = {
  accountId: '99999999-9999-4999-8999-999999999999',
  sessionId: '88888888-8888-4888-8888-888888888888',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

let db: LocalDatabase

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openLocalDatabase()
  await db.activateSession(scopeA1)
})

afterEach(() => {
  db.close()
  vi.unstubAllGlobals()
})

describe('createMissionDraft', () => {
  it('valida limites de texto, dificuldade, minutos (1..1440) e prazo (futuro..365d)', () => {
    const nowMs = Date.parse('2026-10-01T15:00:00Z')
    expect(validateCreateMissionDraft(emptyCreateMissionDraft(), nowMs)).toEqual({
      instructions: 'required',
      completionCriterion: 'required',
      deadlineCivil: 'missingDeadline',
    })

    expect(
      validateCreateMissionDraft(
        {
          instructions: 'a\u0000b',
          completionCriterion: 'b\u0000c',
          difficulty: 9,
          estimatedMinutes: '0',
          deadlineCivil: '2026-10-01T12:00', // 15:00Z em SP = 12:00, igual ao agora
        },
        nowMs,
      ),
    ).toEqual({
      instructions: 'invalidChars',
      completionCriterion: 'invalidChars',
      difficulty: 'required',
      estimatedMinutes: 'minutesRange',
      deadlineCivil: 'deadlinePast',
    })

    expect(
      validateCreateMissionDraft(
        {
          instructions: 'Ler capítulo 4',
          completionCriterion: 'Resumo pronto',
          difficulty: 3,
          estimatedMinutes: '1441',
          deadlineCivil: '2027-10-02T12:00', // > 365 dias
        },
        nowMs,
      ),
    ).toEqual({
      estimatedMinutes: 'minutesRange',
      deadlineCivil: 'deadlineTooFar',
    })

    expect(
      validateCreateMissionDraft(
        {
          instructions: 'Ler capítulo 4',
          completionCriterion: 'Resumo pronto',
          difficulty: 3,
          estimatedMinutes: '',
          deadlineCivil: '2018-11-04T00:30', // hora inexistente na virada do horario de verao de SP
        },
        nowMs,
      ),
    ).toEqual({
      estimatedMinutes: 'required',
      deadlineCivil: 'nonexistentTime',
    })

    expect(
      validateCreateMissionDraft(
        {
          instructions: 'Ler capítulo 4',
          completionCriterion: 'Resumo pronto',
          difficulty: 3,
          estimatedMinutes: '1e2',
          deadlineCivil: '2026-10-01T13:00',
        },
        nowMs,
      ),
    ).toEqual({
      estimatedMinutes: 'minutesRange',
    })

    const valid = {
      instructions: '  Ler capítulo 4  ',
      completionCriterion: '  Resumo escrito  ',
      difficulty: 4,
      estimatedMinutes: '60',
      deadlineCivil: '2026-10-02T12:00',
    }
    expect(validateCreateMissionDraft(valid, nowMs)).toEqual({})
    expect(toMissionCreateInput(valid)).toEqual({
      instructions: 'Ler capítulo 4',
      completion_criterion: 'Resumo escrito',
      difficulty: 4,
      estimated_minutes: 60,
      deadline: '2026-10-02T15:00:00.000Z',
    })
    expect(() => toMissionCreateInput({ ...valid, deadlineCivil: '' })).toThrow()
  })

  describe.each(['instructions', 'completionCriterion'] as const)(
    'limite de texto em %s',
    (field) => {
      const issueOf = (text: string) =>
        validateCreateMissionDraft({ ...emptyCreateMissionDraft(), [field]: text }, 0)[field]

      it.each([
        ['500 caracteres', 'a'.repeat(500), undefined],
        ['501 caracteres', 'a'.repeat(501), 'tooLong'],
        // 500 emojis sao 1.000 unidades em JavaScript e 500 caracteres na API.
        ['500 emojis', '😀'.repeat(500), undefined],
        ['501 emojis', '😀'.repeat(501), 'tooLong'],
        ['500 letras com espacos em volta', `  ${'a'.repeat(500)}\n `, undefined],
        ['nulo num texto longo', `${'a'.repeat(501)}\u0000`, 'invalidChars'],
      ])('%s', (_caso, text, expected) => {
        expect(issueOf(text)).toBe(expected)
      })
    },
  )

  it('detecta rascunho vazio e rejeita payloads corrompidos no codec', () => {
    const base = emptyCreateMissionDraft()
    expect(isCreateMissionDraftEmpty(base)).toBe(true)
    expect(isCreateMissionDraftEmpty({ ...base, instructions: 'x' })).toBe(false)

    expect(createMissionDraftCodec.decode(base)).toEqual(base)
    expect(() => createMissionDraftCodec.decode(null)).toThrow()
    expect(() => createMissionDraftCodec.decode({ ...base, extra: 1 })).toThrow()
    expect(() => createMissionDraftCodec.decode({ ...base, difficulty: 0 })).toThrow()
    expect(() => createMissionDraftCodec.decode({ ...base, difficulty: 6 })).toThrow()
    expect(() => createMissionDraftCodec.decode({ ...base, estimatedMinutes: 25 })).toThrow()
  })

  it('isola rascunho em IndexedDB por accountId:epoch e limpa no envio e no logout', async () => {
    expect(createMissionDraftKey(scopeA1)).toBe(
      `create-mission:${scopeA1.accountId}:${String(scopeA1.epoch)}`,
    )
    expect(await readCreateMissionDraft(scopeA1)).toBeNull()

    const draft = {
      instructions: 'Estudar grafos',
      completionCriterion: '5 exercícios resolvidos',
      difficulty: 3,
      estimatedMinutes: '45',
      deadlineCivil: '2026-10-10T18:00',
    }
    const saved = await saveCreateMissionDraft(scopeA1, draft, null)
    expect(saved.revision).toBe(1)
    expect((await readCreateMissionDraft(scopeA1))?.payload).toEqual(draft)

    // Nova época da mesma conta não herda rascunho da época anterior
    await db.activateSession(scopeA2)
    expect(await readCreateMissionDraft(scopeA2)).toBeNull()

    // Outra conta não vê rascunho de A
    const scopeB = { ...scopeB1, epoch: await db.reserveSessionEpoch() }
    await db.activateSession(scopeB)
    expect(await readCreateMissionDraft(scopeB)).toBeNull()

    // Descartar após envio limpa o rascunho da época ativa
    const scopeA3 = { ...scopeA1, epoch: await db.reserveSessionEpoch() }
    await db.activateSession(scopeA3)
    const savedA3 = await saveCreateMissionDraft(scopeA3, draft, null)
    await discardCreateMissionDraft(scopeA3, savedA3.revision)
    expect(await readCreateMissionDraft(scopeA3)).toBeNull()

    // Logout limpa os dados locais do owner
    const savedBeforeLogout = await saveCreateMissionDraft(scopeA3, draft, null)
    expect(savedBeforeLogout.revision).toBeGreaterThanOrEqual(1)
    await clearOwnerAndQueueRevocation(scopeA3, null, db)
    const scopeA4 = { ...scopeA1, epoch: await db.reserveSessionEpoch() }
    await db.activateSession(scopeA4)
    expect(await readCreateMissionDraft(scopeA4)).toBeNull()
  })
})
