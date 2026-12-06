import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { ApiError } from '../../shared/api/client'
import { getSessionContext, setSessionContext } from '../../shared/api/sessionContext'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { prepareOperation } from '../../shared/storage/pendingOperations'
import { saveDraft } from '../../shared/storage/draftRepository'
import { creationFingerprint } from './planCreationFingerprint'
import {
  COUNTER_VISIBLE_FROM,
  DAYS_IN_PLAN,
  MAX_TEXT_LENGTH,
  WEEKLY_PLAN_DRAFT_KEY,
  WeekPlanDraftSession,
  copyMondayToUntouched,
  dayFieldKey,
  decodePlanReceipt,
  emptyDraft,
  isCivilMonday,
  isDayReady,
  receiptMatchesOperation,
  toPlanBody,
  toPlanDraft,
  trialFieldKey,
  validateDraft,
  weekPlanDraftCodec,
  type DayDraft,
  type PlanDraft,
  type StoredWeekPlanDraft,
} from './weekPlanDraft'

const FILLED: DayDraft = {
  instructions: 'Resolver listas',
  criterion: 'Cinco exercicios corrigidos',
  difficulty: 3,
  minutes: '40',
}

function filledDraft(): PlanDraft {
  const draft = emptyDraft()
  return {
    ...draft,
    days: draft.days.map(() => ({ ...FILLED })),
    trial: { instructions: 'Prova simulada', criterion: 'Nota 7', minutes: '90' },
  }
}

function withDay(index: number, patch: Partial<DayDraft>): PlanDraft {
  const draft = filledDraft()
  return { ...draft, days: draft.days.map((d, i) => (i === index ? { ...d, ...patch } : d)) }
}

describe('emptyDraft', () => {
  it('abre na semana atual, com sete treinos nos padroes e a prova em branco', () => {
    const draft = emptyDraft()
    expect(draft.week).toBe('current')
    expect(draft.days).toHaveLength(DAYS_IN_PLAN)
    expect(draft.days[0]).toEqual({ instructions: '', criterion: '', difficulty: 2, minutes: '25' })
    expect(draft.trial).toEqual({ instructions: '', criterion: '', minutes: '25' })
  })

  it('cada treino e um objeto proprio', () => {
    const draft = emptyDraft()
    expect(draft.days[0]).not.toBe(draft.days[1])
  })
})

describe('validateDraft', () => {
  it('o rascunho vazio reprova os dois textos de cada treino e da prova, e so isso', () => {
    const issues = validateDraft(emptyDraft())
    expect(issues).toHaveLength(2 * DAYS_IN_PLAN + 2)
    expect(issues.every((i) => i.error === 'required')).toBe(true)
  })

  it('lista na ordem da tela: segunda a domingo, depois a prova', () => {
    const keys = validateDraft(emptyDraft()).map((i) => i.key)
    expect(keys[0]).toBe('day-0-instructions')
    expect(keys[1]).toBe('day-0-criterion')
    expect(keys[2]).toBe('day-1-instructions')
    expect(keys.slice(-2)).toEqual(['trial-instructions', 'trial-criterion'])
  })

  it('um rascunho completo e valido', () => {
    expect(validateDraft(filledDraft())).toEqual([])
  })

  it('so espacos conta como vazio', () => {
    expect(validateDraft(withDay(2, { instructions: '  \n\t ' }))).toEqual([
      { key: 'day-2-instructions', day: 2, error: 'required' },
    ])
  })

  it.each([
    ['1 caractere', 'a', null],
    ['500 caracteres', 'a'.repeat(MAX_TEXT_LENGTH), null],
    ['501 caracteres', 'a'.repeat(MAX_TEXT_LENGTH + 1), 'tooLong'],
    ['500 unidades UTF-16 com emoji (250 emojis)', '😀'.repeat(MAX_TEXT_LENGTH / 2), null],
    ['502 unidades UTF-16 com emoji (251 emojis)', '😀'.repeat(MAX_TEXT_LENGTH / 2 + 1), 'tooLong'],
    ['501 com espacos nas pontas que caem fora', ` ${'a'.repeat(MAX_TEXT_LENGTH)} `, null],
  ])('texto com %s', (_name, text, error) => {
    const issues = validateDraft(withDay(0, { criterion: text }))
    expect(issues).toEqual(error === null ? [] : [{ key: 'day-0-criterion', day: 0, error }])
  })

  it.each([
    ['0', 'minutesRange'],
    ['1', null],
    ['1440', null],
    ['1441', 'minutesRange'],
    ['-5', 'minutesRange'],
    ['1.5', 'minutesRange'],
    ['1e2', 'minutesRange'],
    ['abc', 'minutesRange'],
    ['', 'required'],
    ['   ', 'required'],
    [' 25 ', null],
  ])('minutos %j', (minutes, error) => {
    expect(validateDraft(withDay(4, { minutes }))).toEqual(
      error === null ? [] : [{ key: 'day-4-minutes', day: 4, error }],
    )
  })

  it.each([
    [0, 'required'],
    [1, null],
    [5, null],
    [6, 'required'],
    [2.5, 'required'],
  ])('dificuldade %d', (difficulty, error) => {
    expect(validateDraft(withDay(1, { difficulty }))).toEqual(
      error === null ? [] : [{ key: 'day-1-difficulty', day: 1, error }],
    )
  })

  it('os campos da prova tem as mesmas regras, sem dificuldade', () => {
    const draft = {
      ...filledDraft(),
      trial: { instructions: '', criterion: 'a'.repeat(501), minutes: '1441' },
    }
    expect(validateDraft(draft)).toEqual([
      { key: 'trial-instructions', day: null, error: 'required' },
      { key: 'trial-criterion', day: null, error: 'tooLong' },
      { key: 'trial-minutes', day: null, error: 'minutesRange' },
    ])
  })

  it.each([
    ['no meio', 'a\u0000b'],
    ['sozinho', '\u0000'],
    ['depois de espacos', '  \u0000'],
  ])('NUL %s e recusado, e nao vira "vazio"', (_name, text) => {
    expect(validateDraft(withDay(0, { instructions: text }))).toEqual([
      { key: 'day-0-instructions', day: 0, error: 'invalidChars' },
    ])
  })

  it('NUL tambem e recusado na prova', () => {
    const draft = { ...filledDraft(), trial: { ...filledDraft().trial, criterion: 'x\u0000' } }
    expect(validateDraft(draft)).toEqual([
      { key: 'trial-criterion', day: null, error: 'invalidChars' },
    ])
  })
})

describe('isDayReady', () => {
  it('pronto so com os quatro campos validos', () => {
    expect(isDayReady(FILLED, 0)).toBe(true)
    expect(isDayReady({ ...FILLED, criterion: '' }, 0)).toBe(false)
    expect(isDayReady({ ...FILLED, minutes: '0' }, 3)).toBe(false)
  })
})

describe('copyMondayToUntouched', () => {
  it('copia a segunda para os dias intocados', () => {
    const draft = {
      ...emptyDraft(),
      days: emptyDraft().days.map((d, i) => (i === 0 ? { ...FILLED } : d)),
    }
    const copied = copyMondayToUntouched(draft)
    expect(copied.days).toHaveLength(DAYS_IN_PLAN)
    expect(copied.days.every((d) => d.instructions === FILLED.instructions)).toBe(true)
    expect(copied.days[6]).toEqual(FILLED)
  })

  it('nao toca no dia onde a pessoa escreveu qualquer coisa', () => {
    const base = emptyDraft()
    const draft: PlanDraft = {
      ...base,
      days: base.days.map((d, i) => {
        if (i === 0) return { ...FILLED }
        if (i === 1) return { ...d, instructions: 'meu texto' }
        if (i === 2) return { ...d, criterion: 'meu criterio' }
        if (i === 3) return { ...d, difficulty: 4 }
        if (i === 4) return { ...d, minutes: '60' }
        return d
      }),
    }
    const copied = copyMondayToUntouched(draft)
    expect(copied.days[1]).toEqual(draft.days[1])
    expect(copied.days[2]).toEqual(draft.days[2])
    expect(copied.days[3]).toEqual(draft.days[3])
    expect(copied.days[4]).toEqual(draft.days[4])
    expect(copied.days[5]).toEqual(FILLED)
  })

  it('a copia e independente: editar um dia nao muda os outros', () => {
    const base = emptyDraft()
    const copied = copyMondayToUntouched({ ...base, days: [{ ...FILLED }, ...base.days.slice(1)] })
    expect(copied.days[1]).not.toBe(copied.days[0])
    expect(copied.days[1]).not.toBe(copied.days[2])
  })

  it('preserva a semana e a prova', () => {
    const draft = { ...filledDraft(), week: 'next' as const }
    const copied = copyMondayToUntouched(draft)
    expect(copied.week).toBe('next')
    expect(copied.trial).toEqual(draft.trial)
  })
})

describe('toPlanBody', () => {
  it('monta exatamente o corpo do PlanCreate, com texto sem as pontas e numeros', () => {
    const draft = filledDraft()
    draft.days[0] = {
      instructions: '  Ler  ',
      criterion: ' Resumo\n',
      difficulty: 4,
      minutes: ' 30 ',
    }
    draft.trial = { instructions: ' Prova ', criterion: ' Nota ', minutes: '120' }
    const body = toPlanBody(draft, '2026-09-28')
    expect(Object.keys(body).sort()).toEqual(['bonus', 'days', 'week_start'])
    expect(body.week_start).toBe('2026-09-28')
    expect(body.days).toHaveLength(7)
    expect(body.days[0]).toEqual({
      instructions: 'Ler',
      completion_criterion: 'Resumo',
      difficulty: 4,
      estimated_minutes: 30,
    })
    expect(body.bonus).toEqual({
      instructions: 'Prova',
      completion_criterion: 'Nota',
      estimated_minutes: 120,
    })
    expect(Object.keys(body.bonus).sort()).toEqual([
      'completion_criterion',
      'estimated_minutes',
      'instructions',
    ])
  })
})

describe('chaves e constantes', () => {
  it('chaves de campo', () => {
    expect(dayFieldKey(3, 'minutes')).toBe('day-3-minutes')
    expect(trialFieldKey('criterion')).toBe('trial-criterion')
  })

  it('o contador aparece a 90% do teto', () => {
    expect(COUNTER_VISIBLE_FROM).toBe(450)
  })
})

describe('R5: semana absoluta, codecs e recibo', () => {
  const scopeA = {
    accountId: '11111111-1111-1111-1111-111111111111',
    sessionId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    epoch: 1,
    offlineUntil: '2035-01-01T00:00:00Z',
  }

  let database: LocalDatabase

  beforeEach(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    database = await openLocalDatabase()
    await database.activateSession(scopeA)
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
  })

  afterEach(() => {
    database.close()
    setSessionContext({ scope: null, csrfToken: null })
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('isCivilMonday aceita apenas segundas-feiras civis validas', () => {
    expect(isCivilMonday('2026-09-21')).toBe(true)
    expect(isCivilMonday('2026-09-22')).toBe(false)
    expect(isCivilMonday('2026-02-30')).toBe(false)
    expect(isCivilMonday('not-a-date')).toBe(false)
  })

  it('weekPlanDraftCodec preserva weekStart absoluto e recusa formatos invalidos', () => {
    const valid: StoredWeekPlanDraft = {
      weekStart: '2026-09-21',
      days: emptyDraft().days.map(() => ({ ...FILLED })),
      trial: { instructions: 'Prova', criterion: 'Nota 7', minutes: '90' },
    }
    const decoded = weekPlanDraftCodec.decode(weekPlanDraftCodec.encode(valid))
    expect(decoded).toEqual(valid)
    expect(decoded.days[0]).not.toBe(valid.days[0])

    expect(() => weekPlanDraftCodec.decode({ ...valid, weekStart: '2026-09-22' })).toThrow()
    expect(() => weekPlanDraftCodec.decode({ ...valid, extra: true })).toThrow()
    expect(() => weekPlanDraftCodec.decode({ ...valid, days: valid.days.slice(0, 6) })).toThrow()
    expect(() =>
      weekPlanDraftCodec.decode({
        ...valid,
        days: valid.days.map((d, i) => (i === 0 ? { ...d, difficulty: 9 } : d)),
      }),
    ).toThrow()
    expect(() =>
      weekPlanDraftCodec.decode({
        ...valid,
        days: valid.days.map((d, i) => (i === 0 ? { ...d, instructions: 123 } : d)),
      }),
    ).toThrow()
    expect(() =>
      weekPlanDraftCodec.decode({ ...valid, trial: { ...valid.trial, extra: 1 } }),
    ).toThrow()
  })

  it('toPlanDraft converte rascunho absoluto para a escolha informada', () => {
    const stored: StoredWeekPlanDraft = {
      weekStart: '2026-09-21',
      days: emptyDraft().days,
      trial: { instructions: 'x', criterion: 'y', minutes: '25' },
    }
    expect(toPlanDraft(stored, 'next').week).toBe('next')
  })

  it('decodePlanReceipt e receiptMatchesOperation validam forma e correspondencia', () => {
    const hash = 'a'.repeat(64)
    const receipt = decodePlanReceipt(
      { plan_id: 10, week_start: '2026-09-21', creation_fingerprint: hash },
      '2026-09-21',
    )
    expect(receiptMatchesOperation(receipt, hash)).toBe(true)
    expect(receiptMatchesOperation(receipt, 'b'.repeat(64))).toBe(false)

    const legacy = decodePlanReceipt(
      { plan_id: 10, week_start: '2026-09-21', creation_fingerprint: null },
      '2026-09-21',
    )
    expect(receiptMatchesOperation(legacy, hash)).toBe(false)

    expect(() =>
      decodePlanReceipt(
        { plan_id: 10, week_start: '2026-09-28', creation_fingerprint: hash },
        '2026-09-21',
      ),
    ).toThrow(ApiError)
    expect(() =>
      decodePlanReceipt(
        { plan_id: 10, week_start: '2026-09-21', creation_fingerprint: 'INVALID' },
        '2026-09-21',
      ),
    ).toThrow(ApiError)
    expect(() => decodePlanReceipt(null, '2026-09-21')).toThrow(ApiError)
    expect(() =>
      decodePlanReceipt(
        { plan_id: 0, week_start: '2026-09-21', creation_fingerprint: null },
        '2026-09-21',
      ),
    ).toThrow(ApiError)
    expect(() =>
      decodePlanReceipt(
        { plan_id: 10, week_start: '2026-09-21', creation_fingerprint: null, extra: 1 },
        '2026-09-21',
      ),
    ).toThrow(ApiError)
  })

  it('WeekPlanDraftSession hidrata rascunho e operacao e recusa fingerprint divergente', async () => {
    const body = toPlanBody(filledDraft(), '2026-09-21')
    const fingerprint = await creationFingerprint(body)
    await prepareOperation(scopeA, {
      ownerId: scopeA.accountId,
      kind: 'weekly-plan',
      resourceKey: 'weekly-plan:2026-09-21',
      operationId: `plan:2026-09-21:${fingerprint}`,
      requestBody: body,
      fingerprint,
      state: 'unknown',
      createdAt: '2026-09-23T15:00:00.000Z',
    })
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        kind: 'weekly-plan',
        resourceKey: WEEKLY_PLAN_DRAFT_KEY,
        payload: {
          weekStart: '2026-09-21',
          days: filledDraft().days,
          trial: filledDraft().trial,
        },
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      null,
      weekPlanDraftCodec,
    )

    const session = new WeekPlanDraftSession(scopeA, getSessionContext())
    session.mount()
    await session.hydrate()
    expect(session.ready).toBe(true)
    expect(session.draft?.weekStart).toBe('2026-09-21')
    expect(session.latestOperation()?.operation.fingerprint).toBe(fingerprint)

    await prepareOperation(scopeA, {
      ownerId: scopeA.accountId,
      kind: 'weekly-plan',
      resourceKey: 'weekly-plan:2026-09-28',
      operationId: 'plan:2026-09-28:tampered',
      requestBody: { ...body, week_start: '2026-09-28' },
      fingerprint: 'f'.repeat(64),
      state: 'unknown',
      createdAt: '2026-09-23T16:00:00.000Z',
    })
    const corrupted = new WeekPlanDraftSession(scopeA, getSessionContext())
    corrupted.mount()
    await expect(corrupted.hydrate()).rejects.toMatchObject({ code: 'invalid_schema' })

    // resourceKey divergente do week_start tambem e recusado (conta isolada para nao ler op anterior)
    const scopeKeyTest = { ...scopeA, accountId: 'acct-key-test', epoch: 2 }
    await database.activateSession(scopeKeyTest)
    setSessionContext({ scope: scopeKeyTest, csrfToken: 'csrf-a' })
    await prepareOperation(scopeKeyTest, {
      ownerId: scopeKeyTest.accountId,
      kind: 'weekly-plan',
      resourceKey: 'weekly-plan:2099-01-04',
      operationId: 'plan:wrong-key',
      requestBody: body,
      fingerprint,
      state: 'unknown',
      createdAt: '2026-09-23T17:00:00.000Z',
    })
    const wrongKeySession = new WeekPlanDraftSession(scopeKeyTest, getSessionContext())
    wrongKeySession.mount()
    await expect(wrongKeySession.hydrate()).rejects.toMatchObject({ code: 'invalid_schema' })

    // corpo de operacao invalido (week_start nao segunda / dia invalido / bonus invalido)
    const scopeBadBody = { ...scopeA, accountId: 'acct-bad-body', epoch: 3 }
    await database.activateSession(scopeBadBody)
    setSessionContext({ scope: scopeBadBody, csrfToken: 'csrf-a' })
    await prepareOperation(scopeBadBody, {
      ownerId: scopeBadBody.accountId,
      kind: 'weekly-plan',
      resourceKey: 'weekly-plan:2026-10-06',
      operationId: 'plan:bad-body',
      requestBody: { ...body, week_start: '2026-10-06' },
      fingerprint,
      state: 'unknown',
      createdAt: '2026-09-23T18:00:00.000Z',
    })
    const badBodySession = new WeekPlanDraftSession(scopeBadBody, getSessionContext())
    badBodySession.mount()
    await expect(badBodySession.hydrate()).rejects.toMatchObject({ code: 'invalid_schema' })

    const scopeBadDay = { ...scopeA, accountId: 'acct-bad-day', epoch: 4 }
    await database.activateSession(scopeBadDay)
    setSessionContext({ scope: scopeBadDay, csrfToken: 'csrf-a' })
    await prepareOperation(scopeBadDay, {
      ownerId: scopeBadDay.accountId,
      kind: 'weekly-plan',
      resourceKey: 'weekly-plan:2026-10-12',
      operationId: 'plan:bad-day',
      requestBody: {
        ...body,
        week_start: '2026-10-12',
        days: body.days.map((d, i) => (i === 0 ? { ...d, estimated_minutes: 0 } : d)),
      },
      fingerprint,
      state: 'unknown',
      createdAt: '2026-09-23T19:00:00.000Z',
    })
    const badDaySession = new WeekPlanDraftSession(scopeBadDay, getSessionContext())
    badDaySession.mount()
    await expect(badDaySession.hydrate()).rejects.toMatchObject({ code: 'invalid_schema' })

    const scopeBadBonus = { ...scopeA, accountId: 'acct-bad-bonus', epoch: 5 }
    await database.activateSession(scopeBadBonus)
    setSessionContext({ scope: scopeBadBonus, csrfToken: 'csrf-a' })
    await prepareOperation(scopeBadBonus, {
      ownerId: scopeBadBonus.accountId,
      kind: 'weekly-plan',
      resourceKey: 'weekly-plan:2026-10-19',
      operationId: 'plan:bad-bonus',
      requestBody: {
        ...body,
        week_start: '2026-10-19',
        bonus: { ...body.bonus, estimated_minutes: 9999 },
      },
      fingerprint,
      state: 'unknown',
      createdAt: '2026-09-23T20:00:00.000Z',
    })
    const badBonusSession = new WeekPlanDraftSession(scopeBadBonus, getSessionContext())
    badBonusSession.mount()
    await expect(badBonusSession.hydrate()).rejects.toMatchObject({ code: 'invalid_schema' })

    // Ignora operacoes de outras features (kind !== 'weekly-plan')
    const scopeOtherKind = { ...scopeA, accountId: 'acct-other-kind', epoch: 6 }
    await database.activateSession(scopeOtherKind)
    setSessionContext({ scope: scopeOtherKind, csrfToken: 'csrf-a' })
    await prepareOperation(scopeOtherKind, {
      ownerId: scopeOtherKind.accountId,
      kind: 'tutor-message',
      resourceKey: 'tutor:composer',
      operationId: 'tutor:1',
      requestBody: { client_message_id: 'tutor:1', content: 'ola' },
      fingerprint: 'x',
      state: 'unknown',
      createdAt: '2026-09-23T20:00:00.000Z',
    })
    const otherKindSession = new WeekPlanDraftSession(scopeOtherKind, getSessionContext())
    otherKindSession.mount()
    await otherKindSession.hydrate()
    expect(otherKindSession.allOperations()).toEqual([])
  })

  it('WeekPlanDraftSession ignora escrita antes de hidratar, propaga erro no flush e checa assertCurrent', async () => {
    const fresh = new WeekPlanDraftSession(scopeA, getSessionContext())
    fresh.mount()
    const notify = vi.fn()
    // Antes da hidratacao, save e discard nao escrevem
    fresh.save(
      { weekStart: '2026-09-21', days: emptyDraft().days, trial: emptyDraft().trial },
      notify,
    )
    fresh.discardComposerDraft(notify)
    expect(fresh.hasPendingDraftWrites()).toBe(false)

    await fresh.hydrate()
    // expectedEdit divergente nao descarta edicao mais nova
    fresh.save(
      { weekStart: '2026-09-21', days: filledDraft().days, trial: filledDraft().trial },
      notify,
    )
    fresh.discardComposerDraft(notify, 999)
    await fresh.flushDraftWrites()
    expect(fresh.draft).not.toBeNull()

    // Escrita que falha propaga erro no flushDraftWrites
    const failing = new WeekPlanDraftSession(scopeA, getSessionContext())
    failing.mount()
    await failing.hydrate()
    // Forca erro por troca de contexto antes do commit
    setSessionContext({ scope: { ...scopeA, epoch: 99 }, csrfToken: 'csrf-other' })
    expect(failing.current()).toBe(false)
    expect(() => failing.assertCurrent()).toThrow()
    // Reativa para testar falha durante enqueue e flushDraftWrites
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
    const unmounted = new WeekPlanDraftSession(scopeA, getSessionContext())
    unmounted.mount()
    await unmounted.hydrate()
    unmounted.save(
      { weekStart: '2026-09-21', days: filledDraft().days, trial: filledDraft().trial },
      notify,
    )
    unmounted.unmount()
    await expect(unmounted.flushDraftWrites()).rejects.toThrow()
    expect(unmounted.hasPendingDraftWrites()).toBe(true)

    // Descartar sem revisao salva anterior (quando storedRevision era null)
    const emptySession = new WeekPlanDraftSession(scopeA, getSessionContext())
    emptySession.mount()
    await database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', async (tx) => {
      tx.objectStore('drafts').delete([scopeA.accountId, WEEKLY_PLAN_DRAFT_KEY])
    })
    await emptySession.hydrate()
    emptySession.discardComposerDraft(notify)
    await emptySession.flushDraftWrites()
    expect(emptySession.writeState).toBe('idle')

    // Nova edicao durante descarte em voo preserva writeState da edicao mais nova
    emptySession.save(
      { weekStart: '2026-09-21', days: filledDraft().days, trial: filledDraft().trial },
      notify,
    )
    await emptySession.flushDraftWrites()
    emptySession.discardComposerDraft(notify)
    emptySession.save(
      { weekStart: '2026-09-28', days: filledDraft().days, trial: filledDraft().trial },
      notify,
    )
    await emptySession.flushDraftWrites()
    expect(emptySession.draft?.weekStart).toBe('2026-09-28')

    // latestOperation com preferredResourceKey inexistente cai no ultimo disponivel e chamadas concorrentes serializam
    const body = toPlanBody(filledDraft(), '2026-09-21')
    const fp = await creationFingerprint(body)
    await prepareOperation(scopeA, {
      ownerId: scopeA.accountId,
      kind: 'weekly-plan',
      resourceKey: 'weekly-plan:2026-09-21',
      operationId: `plan:2026-09-21:${fp}`,
      requestBody: body,
      fingerprint: fp,
      state: 'unknown',
      createdAt: '2026-09-23T15:00:00.000Z',
    })
    const concurrentSession = new WeekPlanDraftSession(scopeA, getSessionContext())
    concurrentSession.mount()
    await concurrentSession.hydrate()
    expect(concurrentSession.latestOperation('weekly-plan:2099-01-04')?.body.week_start).toBe(
      '2026-09-21',
    )
    const op = concurrentSession.latestOperation()!
    await Promise.all([
      concurrentSession.discardOperation(op.operation.operationId),
      concurrentSession.discardOperation(op.operation.operationId),
    ])
    expect(concurrentSession.allOperations()).toEqual([])
  })
})
