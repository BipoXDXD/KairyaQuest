import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import {
  setSessionContext,
  subscribeSessionInvalidation,
  type SessionInvalidation,
} from '../../shared/api/sessionContext'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { flushLocalWrites, getLocalLogoutSummary } from '../../shared/storage/localSessionBridge'
import { readDraft, saveDraft } from '../../shared/storage/draftRepository'
import { listOperations, prepareOperation } from '../../shared/storage/pendingOperations'
import * as draftStorage from '../../shared/storage/draftRepository'
import * as operationStorage from '../../shared/storage/pendingOperations'
import { LocalStorageError } from '../../shared/storage/types'
import type { ActivityPort } from '../../shared/types/activity'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { creationFingerprint } from './planCreationFingerprint'
import {
  WEEKLY_PLAN_DRAFT_KEY,
  WeekPlanForm,
  weekPlanDraftCodec,
  type StoredWeekPlanDraft,
} from './index'
import { emptyDraft, toPlanBody } from './weekPlanDraft'

const POST_PLANS = 'POST /api/plans'
const NOW_WEDNESDAY = new Date('2026-09-23T15:00:00Z')
const AFTER_SUNDAY = new Date('2026-09-28T15:00:00Z')

const scopeA = {
  accountId: '11111111-1111-1111-1111-111111111111',
  sessionId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const scopeB = {
  accountId: '22222222-2222-2222-2222-222222222222',
  sessionId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  epoch: 2,
  offlineUntil: '2035-01-01T00:00:00Z',
}

function receiptUrl(weekStart: string): string {
  return `GET /api/plans/receipt?week_start=${weekStart}`
}

function change(testId: string, value: string) {
  fireEvent.change(screen.getByTestId(testId), { target: { value } })
}

function fillEverything() {
  for (let day = 0; day < 7; day += 1) {
    change(`week-plan-day-${day}-instructions`, `Estudar tema ${day}`)
    change(`week-plan-day-${day}-criterion`, `Resumo ${day}`)
  }
  change('week-plan-trial-instructions', 'Prova simulada')
  change('week-plan-trial-criterion', 'Nota 7')
}

function sampleStoredDraft(weekStart = '2026-09-21'): StoredWeekPlanDraft {
  const base = emptyDraft()
  return {
    weekStart,
    days: base.days.map((day, index) => ({
      ...day,
      instructions: `Estudar tema ${index}`,
      criterion: `Resumo ${index}`,
    })),
    trial: {
      instructions: 'Prova simulada',
      criterion: 'Nota 7',
      minutes: '25',
    },
  }
}

async function seedPendingPlan(
  scope = scopeA,
  weekStart = '2026-09-21',
  state: 'prepared' | 'unknown' = 'unknown',
) {
  const stored = sampleStoredDraft(weekStart)
  const body = toPlanBody({ week: 'current', days: stored.days, trial: stored.trial }, weekStart)
  const fingerprint = await creationFingerprint(body)
  await prepareOperation(scope, {
    ownerId: scope.accountId,
    kind: 'weekly-plan',
    resourceKey: `weekly-plan:${weekStart}`,
    operationId: `plan:${weekStart}:${fingerprint}`,
    requestBody: body,
    fingerprint,
    state,
    createdAt: '2026-09-23T15:00:00.000Z',
  })
  return { body, fingerprint }
}

describe('WeekPlanForm: persistencia, recibo absoluto e virada de domingo', () => {
  let database: LocalDatabase

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW_WEDNESDAY)
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    database = await openLocalDatabase()
    await database.activateSession(scopeA)
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
  })

  afterEach(() => {
    database.close()
    setSessionContext({ scope: null, csrfToken: null })
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('mostra "Salvo neste dispositivo" somente apos o commit da transacao IDB', async () => {
    let releaseSave!: () => void
    const realSave = draftStorage.saveDraft
    const saveSpy = vi.spyOn(draftStorage, 'saveDraft').mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        releaseSave = resolve
      })
      return realSave(...args)
    })
    routeFetch({})

    renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    const field = await screen.findByTestId('week-plan-day-0-instructions')
    fireEvent.change(field, { target: { value: 'Algebra linear' } })

    expect(screen.getByTestId('week-plan-draft-status')).toHaveTextContent('Salvando rascunho…')
    expect(screen.getByTestId('week-plan-draft-status')).not.toHaveTextContent(
      'Salvo neste dispositivo',
    )
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1))

    await act(async () => {
      releaseSave()
    })

    await waitFor(() => {
      expect(screen.getByTestId('week-plan-draft-status')).toHaveTextContent(
        'Salvo neste dispositivo',
      )
    })
    const persisted = await readDraft(scopeA, WEEKLY_PLAN_DRAFT_KEY, weekPlanDraftCodec)
    expect(persisted?.payload.weekStart).toBe('2026-09-21')
    expect(persisted?.payload.days[0]?.instructions).toBe('Algebra linear')
  })

  it('guarda corpo absoluto sem operation_id no IndexedDB antes do POST /api/plans', async () => {
    const events: string[] = []
    const realPrepare = operationStorage.prepareOperation
    vi.spyOn(operationStorage, 'prepareOperation').mockImplementation(async (scope, op) => {
      events.push(`prepare:${op.resourceKey}:${op.state}`)
      return realPrepare(scope, op)
    })
    const fetchMock = routeFetch({
      [POST_PLANS]: () => {
        events.push('post')
        return Response.json({ week_start: '2026-09-21', days: [], special: {} }, { status: 201 })
      },
    })
    const onCreated = vi.fn()

    renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={onCreated} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    await screen.findByTestId('week-plan-day-0-instructions')
    fillEverything()
    fireEvent.click(screen.getByTestId('week-plan-submit'))

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith('current', '2026-09-21')
    })
    expect(events).toEqual(['prepare:weekly-plan:2026-09-21:unknown', 'post'])
    const [request] = requestsTo(fetchMock, POST_PLANS)
    const sent = jsonBody(request!) as Record<string, unknown>
    expect('operation_id' in sent).toBe(false)
    expect(Object.keys(sent).sort()).toEqual(['bonus', 'days', 'week_start'])
    expect(await listOperations(scopeA)).toEqual([])
  })

  it('falha ao preparar operacao no IndexedDB nao envia POST e preserva texto', async () => {
    vi.spyOn(operationStorage, 'prepareOperation').mockRejectedValueOnce(
      new LocalStorageError('quota_exceeded', 'Sem espaco'),
    )
    const fetchMock = routeFetch({
      [POST_PLANS]: () => Response.json({}, { status: 201 }),
    })

    renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    await screen.findByTestId('week-plan-day-0-instructions')
    fillEverything()
    fireEvent.click(screen.getByTestId('week-plan-submit'))

    await waitFor(() => {
      expect(screen.getByTestId('week-plan-draft-error')).toBeInTheDocument()
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('week-plan-day-0-instructions')).toHaveValue('Estudar tema 0')
  })

  it('unknown_plan_requires_matching_creation_receipt: 200 com fingerprint identico confirma sem POST', async () => {
    const { body, fingerprint } = await seedPendingPlan(scopeA, '2026-09-21')
    const fetchMock = routeFetch({
      [receiptUrl('2026-09-21')]: () =>
        Response.json({
          plan_id: 91,
          week_start: '2026-09-21',
          creation_fingerprint: fingerprint,
        }),
    })
    const onCreated = vi.fn()

    renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={onCreated} onExists={vi.fn()} onCancel={vi.fn()} />,
    )

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith('current', '2026-09-21')
    })
    expect(requestsTo(fetchMock, POST_PLANS)).toHaveLength(0)
    const [receiptRequest] = requestsTo(fetchMock, receiptUrl('2026-09-21'))
    expect(new Headers(receiptRequest?.headers).get('X-Session-ID')).toBe(scopeA.sessionId)
    expect(await listOperations(scopeA)).toEqual([])
    expect(body.week_start).toBe('2026-09-21')
  })

  it.each([
    [
      '404 missao_nao_encontrada',
      () =>
        Response.json(
          { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
          { status: 404 },
        ),
    ],
    [
      'creation_fingerprint null (legado)',
      () =>
        Response.json({
          plan_id: 91,
          week_start: '2026-09-21',
          creation_fingerprint: null,
        }),
    ],
    [
      'creation_fingerprint divergente',
      () =>
        Response.json({
          plan_id: 91,
          week_start: '2026-09-21',
          creation_fingerprint: '0'.repeat(64),
        }),
    ],
  ])(
    'unknown_plan_requires_matching_creation_receipt: %s mantem estado desconhecido sem confirmar',
    async (_label, handler) => {
      await seedPendingPlan(scopeA, '2026-09-21')
      const fetchMock = routeFetch({
        [receiptUrl('2026-09-21')]: handler,
      })
      const onCreated = vi.fn()
      const onExists = vi.fn()

      renderWithI18n(
        <WeekPlanForm
          scope={scopeA}
          onCreated={onCreated}
          onExists={onExists}
          onCancel={vi.fn()}
        />,
      )

      const pendingPanel = await screen.findByTestId('week-plan-pending-panel')
      await waitFor(() => {
        expect(requestsTo(fetchMock, receiptUrl('2026-09-21'))).toHaveLength(1)
      })
      expect(pendingPanel).toBeInTheDocument()
      expect(onCreated).not.toHaveBeenCalled()
      expect(onExists).not.toHaveBeenCalled()
      expect(requestsTo(fetchMock, POST_PLANS)).toHaveLength(0)
      expect(await listOperations(scopeA)).toHaveLength(1)
      expect(document.body).not.toHaveTextContent('missao nao encontrada')
    },
  )

  it('401 e 409 session_changed no recibo acionam guarda de sessao R2 sem confirmar', async () => {
    for (const status of [401, 409] as const) {
      const currentScope = { ...scopeA, epoch: status === 401 ? 1 : 3 }
      await database.activateSession(currentScope)
      setSessionContext({ scope: currentScope, csrfToken: 'csrf-a' })
      const invalidations: SessionInvalidation[] = []
      const stop = subscribeSessionInvalidation(
        async (event) => {
          invalidations.push(event)
          await database.invalidateSession(event.scope)
        },
        { requiredForBlocking: true },
      )
      await seedPendingPlan(currentScope, '2026-09-21')
      const fetchMock = routeFetch({
        [receiptUrl('2026-09-21')]: () =>
          Response.json(
            {
              detail: 'changed',
              code: status === 409 ? 'session_changed' : 'unauthorized',
            },
            { status },
          ),
      })
      const onCreated = vi.fn()
      const view = renderWithI18n(
        <WeekPlanForm
          scope={currentScope}
          onCreated={onCreated}
          onExists={vi.fn()}
          onCancel={vi.fn()}
        />,
      )

      await waitFor(() => {
        expect(requestsTo(fetchMock, receiptUrl('2026-09-21'))).toHaveLength(1)
      })
      await waitFor(() => {
        expect(invalidations).toEqual([
          {
            scope: currentScope,
            reason: status === 409 ? 'session_changed' : 'unauthorized',
          },
        ])
      })
      expect(await database.readActiveSession()).toBeNull()
      expect(onCreated).not.toHaveBeenCalled()
      const nextScopeA = { ...scopeA, epoch: status === 401 ? 2 : 4 }
      await database.activateSession(nextScopeA)
      expect(await listOperations(nextScopeA)).toHaveLength(1)
      stop()
      view.unmount()
    }
  })

  it('atravessar domingo conserva week_start original e exige escolher nova semana para copiar sem reenviar sozinho', async () => {
    const stored = sampleStoredDraft('2026-09-21')
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        kind: 'weekly-plan',
        resourceKey: WEEKLY_PLAN_DRAFT_KEY,
        payload: stored,
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      null,
      weekPlanDraftCodec,
    )
    const { fingerprint } = await seedPendingPlan(scopeA, '2026-09-21')

    vi.setSystemTime(AFTER_SUNDAY)
    const fetchMock = routeFetch({
      [receiptUrl('2026-09-21')]: () =>
        Response.json(
          { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
          { status: 404 },
        ),
      [POST_PLANS]: () =>
        Response.json({ week_start: '2026-10-05', days: [], special: {} }, { status: 201 }),
    })

    renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )

    expect(await screen.findByTestId('week-plan-ended-week')).toHaveTextContent('21/09')
    await waitFor(() => {
      expect(requestsTo(fetchMock, receiptUrl('2026-09-21'))).toHaveLength(1)
      expect(screen.getByTestId('week-plan-copy-to-week')).toBeDisabled()
    })
    expect(screen.getByTestId('week-plan-day-0-summary')).toHaveTextContent('segunda-feira, 21/09')
    expect(screen.getByTestId('week-plan-day-6-summary')).toHaveTextContent('domingo, 27/09')
    expect(screen.getByTestId('week-plan-submit')).toBeDisabled()
    expect(screen.queryByTestId('week-plan-retry-pending')).not.toBeInTheDocument()
    expect(requestsTo(fetchMock, POST_PLANS)).toHaveLength(0)

    const copyButton = screen.getByTestId('week-plan-copy-to-week')
    expect(copyButton).toBeDisabled()
    fireEvent.click(screen.getByTestId('week-plan-copy-target-next'))
    expect(copyButton).toBeEnabled()
    fireEvent.click(copyButton)

    await waitFor(() => {
      expect(screen.getByTestId('week-plan-day-0-summary')).toHaveTextContent(
        'segunda-feira, 05/10',
      )
    })
    expect(screen.getByTestId('week-plan-week-next')).toBeChecked()
    // Nunca envia automaticamente ao copiar!
    expect(requestsTo(fetchMock, POST_PLANS)).toHaveLength(0)
    // Conserva operacao pendente da semana original 2026-09-21!
    const ops = await listOperations(scopeA)
    expect(ops).toHaveLength(1)
    expect(ops[0]?.fingerprint).toBe(fingerprint)
    expect((ops[0]?.requestBody as { week_start: string }).week_start).toBe('2026-09-21')
  })

  it('retry explicito usa corpo original mesmo apos nova edicao e consulta recibo antes e em 409', async () => {
    const { body: originalBody, fingerprint } = await seedPendingPlan(scopeA, '2026-09-21')
    const now = Date.now()
    const editedDraft = sampleStoredDraft('2026-09-21')
    editedDraft.days[0] = {
      ...editedDraft.days[0]!,
      instructions: 'Edicao mais nova ainda em rascunho',
    }
    await saveDraft(
      scopeA,
      {
        kind: 'weekly-plan',
        resourceKey: WEEKLY_PLAN_DRAFT_KEY,
        payload: editedDraft,
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      null,
      weekPlanDraftCodec,
    )

    let receiptCalls = 0
    const fetchMock = routeFetch({
      [receiptUrl('2026-09-21')]: () => {
        receiptCalls += 1
        if (receiptCalls <= 2) {
          return Response.json(
            { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
            { status: 404 },
          )
        }
        return Response.json({
          plan_id: 44,
          week_start: '2026-09-21',
          creation_fingerprint: fingerprint,
        })
      },
      [POST_PLANS]: () =>
        Response.json({ detail: 'plano existente', code: 'plano_existente' }, { status: 409 }),
    })
    const onCreated = vi.fn()

    renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={onCreated} onExists={vi.fn()} onCancel={vi.fn()} />,
    )

    await screen.findByTestId('week-plan-retry-pending')
    await waitFor(() => expect(receiptCalls).toBe(1))
    expect(screen.getByTestId('week-plan-submit')).toBeDisabled()

    fireEvent.click(screen.getByTestId('week-plan-retry-pending'))

    await waitFor(() => {
      expect(receiptCalls).toBe(3)
    })
    const postRequests = requestsTo(fetchMock, POST_PLANS)
    expect(postRequests).toHaveLength(1)
    expect(jsonBody(postRequests[0]!)).toEqual(originalBody)
    await waitFor(async () => {
      expect(await listOperations(scopeA)).toEqual([])
    })
    // Rascunho editado mais novo e preservado!
    expect(
      (await readDraft(scopeA, WEEKLY_PLAN_DRAFT_KEY, weekPlanDraftCodec))?.payload.days[0]
        ?.instructions,
    ).toBe('Edicao mais nova ainda em rascunho')
  })

  it('troca de conta A -> B durante await ignora resposta tardia de A e isola escopo', async () => {
    let releasePost!: (response: Response) => void
    const fetchMock = routeFetch({
      [POST_PLANS]: () =>
        new Promise<Response>((resolve) => {
          releasePost = resolve
        }),
    })
    const onCreated = vi.fn()
    const view = renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={onCreated} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    await screen.findByTestId('week-plan-day-0-instructions')
    fillEverything()
    fireEvent.click(screen.getByTestId('week-plan-submit'))

    await waitFor(() => expect(requestsTo(fetchMock, POST_PLANS)).toHaveLength(1))
    expect(new Headers(requestsTo(fetchMock, POST_PLANS)[0]?.headers).get('X-Session-ID')).toBe(
      scopeA.sessionId,
    )

    await database.activateSession(scopeB)
    setSessionContext({ scope: scopeB, csrfToken: 'csrf-b' })
    view.rerender(
      <WeekPlanForm scope={scopeB} onCreated={onCreated} onExists={vi.fn()} onCancel={vi.fn()} />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('week-plan-day-0-instructions')).toHaveValue('')
    })

    await act(async () => {
      releasePost(
        Response.json({ week_start: '2026-09-21', days: [], special: {} }, { status: 201 }),
      )
    })
    expect(onCreated).not.toHaveBeenCalled()
    expect(await getLocalLogoutSummary(scopeB)).toMatchObject({ drafts: 0, pendingOperations: 0 })
    // Operacao de A continua intacta em A (pois troca ocorreu antes do settle).
    const nextScopeA = { ...scopeA, epoch: 3 }
    await database.activateSession(nextScopeA)
    expect(await listOperations(nextScopeA)).toHaveLength(1)
  })

  it('replay de StrictMode nao sobrescreve edicao ja commitada nem gera conflito CAS', async () => {
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        kind: 'weekly-plan',
        resourceKey: WEEKLY_PLAN_DRAFT_KEY,
        payload: sampleStoredDraft('2026-09-21'),
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      null,
      weekPlanDraftCodec,
    )
    routeFetch({})

    renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
      { strict: true },
    )
    const field = await screen.findByTestId('week-plan-day-0-instructions')
    expect(field).toHaveValue('Estudar tema 0')
    fireEvent.change(field, { target: { value: 'Edicao StrictMode' } })
    await act(async () => {
      await flushLocalWrites(scopeA)
    })
    const saved = await readDraft(scopeA, WEEKLY_PLAN_DRAFT_KEY, weekPlanDraftCodec)
    expect(saved?.revision).toBe(2)
    expect(saved?.payload.days[0]?.instructions).toBe('Edicao StrictMode')
  })

  it('descarte explicito remove somente o rascunho e preserva operacao pendente', async () => {
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        kind: 'weekly-plan',
        resourceKey: WEEKLY_PLAN_DRAFT_KEY,
        payload: sampleStoredDraft('2026-09-21'),
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      null,
      weekPlanDraftCodec,
    )
    await seedPendingPlan(scopeA, '2026-09-21')
    routeFetch({
      [receiptUrl('2026-09-21')]: () =>
        Response.json(
          { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
          { status: 404 },
        ),
    })

    renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    await screen.findByTestId('week-plan-discard-draft')
    fireEvent.click(screen.getByTestId('week-plan-discard-draft'))

    await waitFor(async () => {
      expect(await readDraft(scopeA, WEEKLY_PLAN_DRAFT_KEY, weekPlanDraftCodec)).toBeNull()
    })
    expect(await listOperations(scopeA)).toHaveLength(1)
  })

  it('erros de hidratacao e de escrita local preservam memoria e traduzem codigo seguro', async () => {
    await database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', async (tx) => {
      tx.objectStore('drafts').put(
        {
          ownerId: scopeA.accountId,
          kind: 'weekly-plan',
          resourceKey: WEEKLY_PLAN_DRAFT_KEY,
          schemaVersion: 1,
          revision: 1,
          updatedAt: '2026-09-23T15:00:00.000Z',
          expiresAt: '2026-10-23T15:00:00.000Z',
          payload: { weekStart: 'invalid-date', days: [], trial: {} },
        },
        [scopeA.accountId, WEEKLY_PLAN_DRAFT_KEY],
      )
    })
    routeFetch({})
    const onCancel = vi.fn()
    const badView = renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={onCancel} />,
    )
    expect(await screen.findByTestId('week-plan-hydration-error')).toHaveTextContent(
      'O rascunho salvo não é compatível. Seu texto em memória foi preservado.',
    )
    fireEvent.click(screen.getByTestId('week-plan-cancel'))
    expect(onCancel).toHaveBeenCalledTimes(1)
    badView.unmount()

    await database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', async (tx) => {
      tx.objectStore('drafts').delete([scopeA.accountId, WEEKLY_PLAN_DRAFT_KEY])
    })

    vi.spyOn(draftStorage, 'saveDraft')
      .mockRejectedValueOnce(new LocalStorageError('revision_conflict', 'raw secret'))
      .mockRejectedValueOnce(new Error('raw exception detail'))
    renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    const field = await screen.findByTestId('week-plan-day-0-instructions')
    fireEvent.change(field, { target: { value: 'Texto preservado' } })
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-draft-error')).toHaveTextContent(
        'Outra aba alterou este rascunho. Seu texto foi preservado.',
      )
    })
    expect(document.body).not.toHaveTextContent('raw secret')

    fireEvent.change(field, { target: { value: 'Texto preservado 2' } })
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-draft-error')).toHaveTextContent(
        'Não foi possível salvar no dispositivo. Seu texto continua na tela.',
      )
    })
    expect(document.body).not.toHaveTextContent('raw exception detail')
    expect(field).toHaveValue('Texto preservado 2')
  })

  it('Verificar recibo manual confirma plano sem POST e trata erro de rede mantendo pendencia', async () => {
    const { fingerprint } = await seedPendingPlan(scopeA, '2026-09-21')
    let mode: 'error' | '404' | '200' = 'error'
    const fetchMock = routeFetch({
      [receiptUrl('2026-09-21')]: () => {
        if (mode === 'error') return Promise.reject(new TypeError('offline'))
        if (mode === '404') {
          return Response.json(
            { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
            { status: 404 },
          )
        }
        return Response.json({
          plan_id: 77,
          week_start: '2026-09-21',
          creation_fingerprint: fingerprint,
        })
      },
    })
    const onCreated = vi.fn()
    renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={onCreated} onExists={vi.fn()} onCancel={vi.fn()} />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('week-plan-pending-panel')).toHaveTextContent(
        'Não foi possível consultar o recibo agora. O pedido pendente foi mantido.',
      )
    })
    mode = '404'
    fireEvent.click(screen.getByTestId('week-plan-check-receipt'))
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-pending-panel')).toHaveTextContent(
        'Nenhum plano confirmado encontrado para a semana de',
      )
    })
    mode = '200'
    fireEvent.click(screen.getByTestId('week-plan-check-receipt'))
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith('current', '2026-09-21')
    })
    expect(requestsTo(fetchMock, POST_PLANS)).toHaveLength(0)
  })

  it('recibo confirma semana encerrada apos domingo e confirma semana atual quando rascunho esta na proxima', async () => {
    const { fingerprint: endedFp } = await seedPendingPlan(scopeA, '2026-09-21')
    vi.setSystemTime(AFTER_SUNDAY)
    routeFetch({
      [receiptUrl('2026-09-21')]: () =>
        Response.json({
          plan_id: 55,
          week_start: '2026-09-21',
          creation_fingerprint: endedFp,
        }),
    })
    const onCreated = vi.fn()
    const onExists = vi.fn()
    const endedView = renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={onCreated} onExists={onExists} onCancel={vi.fn()} />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-status')).toHaveTextContent(
        'Criação confirmada pelo recibo do servidor para a semana de',
      )
    })
    expect(onCreated).not.toHaveBeenCalled()
    expect(onExists).not.toHaveBeenCalled()
    expect(await listOperations(scopeA)).toEqual([])
    endedView.unmount()

    vi.setSystemTime(NOW_WEDNESDAY)
    const { fingerprint: currentFp } = await seedPendingPlan(scopeA, '2026-09-21')
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        kind: 'weekly-plan',
        resourceKey: WEEKLY_PLAN_DRAFT_KEY,
        payload: sampleStoredDraft('2026-09-28'),
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      null,
      weekPlanDraftCodec,
    )
    routeFetch({
      [receiptUrl('2026-09-21')]: () =>
        Response.json({
          plan_id: 56,
          week_start: '2026-09-21',
          creation_fingerprint: currentFp,
        }),
    })
    renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={onCreated} onExists={onExists} onCancel={vi.fn()} />,
    )
    await waitFor(() => {
      expect(onExists).toHaveBeenCalledTimes(1)
    })
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('retry explicito trata 200 no pre-check, 201 no POST, falha 503 e descarte manual', async () => {
    const { body, fingerprint } = await seedPendingPlan(scopeA, '2026-09-21')
    let step: '404' | '503' | '201' | 'match' = '404'
    const fetchMock = routeFetch({
      [receiptUrl('2026-09-21')]: () => {
        if (step === 'match') {
          return Response.json({
            plan_id: 88,
            week_start: '2026-09-21',
            creation_fingerprint: fingerprint,
          })
        }
        return Response.json(
          { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
          { status: 404 },
        )
      },
      [POST_PLANS]: () =>
        step === '503'
          ? new Response(null, { status: 503 })
          : Response.json({ week_start: '2026-09-21', days: [], special: {} }, { status: 201 }),
    })
    const onCreated = vi.fn()
    const view = renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={onCreated} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    const retryButton = await screen.findByTestId('week-plan-retry-pending')
    await waitFor(() => expect(retryButton).toBeEnabled())

    // Retry quando POST devolve 503 mantem pendencia
    step = '503'
    fireEvent.click(retryButton)
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-status')).toHaveTextContent(
        'o servidor não conseguiu atender o pedido',
      )
    })
    expect(await listOperations(scopeA)).toHaveLength(1)

    // Retry quando pre-check ja devolve 200 matching confirma sem novo POST
    step = 'match'
    fireEvent.click(screen.getByTestId('week-plan-retry-pending'))
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith('current', '2026-09-21')
    })
    expect(requestsTo(fetchMock, POST_PLANS)).toHaveLength(1)
    view.unmount()

    // Retry quando pre-check e 404 e POST devolve 201
    await seedPendingPlan(scopeA, '2026-09-21', 'prepared')
    step = '201'
    const onCreated2 = vi.fn()
    const view2 = renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={onCreated2} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    const retryButton2 = await screen.findByTestId('week-plan-retry-pending')
    await waitFor(() => expect(retryButton2).toBeEnabled())
    fireEvent.click(retryButton2)
    await waitFor(() => {
      expect(onCreated2).toHaveBeenCalledWith('current', '2026-09-21')
    })
    expect(await listOperations(scopeA)).toEqual([])
    view2.unmount()

    // Descartar pendencia manualmente e usar initialResourceKey
    await seedPendingPlan(scopeA, '2026-09-21')
    await seedPendingPlan(scopeA, '2026-09-28')
    step = '404'
    routeFetch({
      [receiptUrl('2026-09-21')]: () =>
        Response.json(
          { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
          { status: 404 },
        ),
    })
    renderWithI18n(
      <WeekPlanForm
        scope={scopeA}
        initialResourceKey="weekly-plan:2026-09-21"
        onCreated={vi.fn()}
        onExists={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    const panel = await screen.findByTestId('week-plan-pending-panel')
    expect(panel).toHaveTextContent('21/09')
    const discardButton = screen.getByTestId('week-plan-discard-pending')
    await waitFor(() => expect(discardButton).toBeEnabled())
    fireEvent.click(discardButton)
    await waitFor(async () => {
      const remaining = await listOperations(scopeA)
      expect(remaining.map((op) => op.resourceKey)).toEqual(['weekly-plan:2026-09-28'])
    })
    expect(body.week_start).toBe('2026-09-21')
  })

  it('recusa definitiva no submitNew (422, banco_ocupado, semana_encerrada) liquida pendencia; copiar segunda persiste', async () => {
    let reply = () => new Response(null, { status: 422 })
    routeFetch({
      [POST_PLANS]: () => reply(),
    })
    renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    await screen.findByTestId('week-plan-day-0-instructions')
    change('week-plan-day-0-instructions', 'Estudar')
    change('week-plan-day-0-criterion', 'Resumo')
    fireEvent.click(screen.getByTestId('week-plan-copy-monday'))
    change('week-plan-trial-instructions', 'Prova')
    change('week-plan-trial-criterion', 'Nota 7')

    // 422 liquida pendencia
    fireEvent.click(screen.getByTestId('week-plan-submit'))
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-status')).toHaveTextContent('Algum dado ficou fora')
    })
    expect(await listOperations(scopeA)).toEqual([])

    // 503 banco_ocupado liquida pendencia
    reply = () => Response.json({ detail: 'busy', code: 'banco_ocupado' }, { status: 503 })
    fireEvent.click(screen.getByTestId('week-plan-submit'))
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-status')).toHaveTextContent('ocupado')
    })
    expect(await listOperations(scopeA)).toEqual([])

    // 409 semana_encerrada marca proxima semana e liquida pendencia
    reply = () => Response.json({ detail: 'ended', code: 'semana_encerrada' }, { status: 409 })
    fireEvent.click(screen.getByTestId('week-plan-submit'))
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-week-next')).toBeChecked()
    })
    expect(await listOperations(scopeA)).toEqual([])

    // Erro de rede (nao HTTP) conserva pendencia em unknown
    routeFetch({
      [POST_PLANS]: () => Promise.reject(new TypeError('offline')),
    })
    fireEvent.click(screen.getByTestId('week-plan-submit'))
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-status')).toHaveTextContent('sem conexão')
    })
    expect(await listOperations(scopeA)).toHaveLength(1)
  })

  it('cobre caminhos adicionais de verificacao, retry com divergencia, copia de segunda em semana encerrada e desmontagem', async () => {
    // 1. Verificar recibo manual com falha de rede + LocalStorageError('unavailable')
    await seedPendingPlan(scopeA, '2026-09-21')
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        kind: 'weekly-plan',
        resourceKey: WEEKLY_PLAN_DRAFT_KEY,
        payload: sampleStoredDraft('2026-09-21'),
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      null,
      weekPlanDraftCodec,
    )
    let receiptMode: '404' | 'err' | 'null' | 'match' = '404'
    routeFetch({
      [receiptUrl('2026-09-21')]: () => {
        if (receiptMode === 'err') return Promise.reject(new TypeError('offline'))
        if (receiptMode === 'null') {
          return Response.json({
            plan_id: 1,
            week_start: '2026-09-21',
            creation_fingerprint: null,
          })
        }
        return Response.json(
          { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
          { status: 404 },
        )
      },
      [POST_PLANS]: () =>
        Response.json({ detail: 'plano existente', code: 'plano_existente' }, { status: 409 }),
    })

    vi.spyOn(draftStorage, 'saveDraft').mockRejectedValueOnce(
      new LocalStorageError('unavailable', 'Indisponivel'),
    )
    const view1 = renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    const checkBtn = await screen.findByTestId('week-plan-check-receipt')
    await waitFor(() => expect(checkBtn).toBeEnabled())

    // Trigger generic LocalStorageError fallback
    fireEvent.change(screen.getByTestId('week-plan-day-0-instructions'), {
      target: { value: 'Alteracao invalida no storage' },
    })
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-draft-error')).toHaveTextContent(
        'Não foi possível salvar no dispositivo',
      )
    })

    // Manual check receipt network error
    receiptMode = 'err'
    fireEvent.click(checkBtn)
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-pending-panel')).toHaveTextContent(
        'Não foi possível consultar o recibo agora',
      )
    })

    // Retry when pre-check returns creation_fingerprint: null -> stays unknown without POST
    receiptMode = 'null'
    fireEvent.click(screen.getByTestId('week-plan-retry-pending'))
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-pending-panel')).toHaveTextContent(
        'sem recibo de criação',
      )
    })

    // Retry when 404 then POST 409 then receipt null -> stays unknown
    receiptMode = '404'
    await waitFor(() => expect(screen.getByTestId('week-plan-retry-pending')).toBeEnabled())
    let conflictPhase = false
    routeFetch({
      [receiptUrl('2026-09-21')]: () => {
        if (conflictPhase) {
          return Response.json({
            plan_id: 1,
            week_start: '2026-09-21',
            creation_fingerprint: null,
          })
        }
        return Response.json(
          { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
          { status: 404 },
        )
      },
      [POST_PLANS]: () => {
        conflictPhase = true
        return Response.json(
          { detail: 'plano existente', code: 'plano_existente' },
          { status: 409 },
        )
      },
    })
    fireEvent.click(screen.getByTestId('week-plan-retry-pending'))
    await waitFor(() => {
      expect(screen.getByTestId('week-plan-pending-panel')).toHaveTextContent(
        'sem recibo de criação',
      )
    })

    // Retry when 404 then POST 409 semana_distante -> definitive refusal settles op
    routeFetch({
      [receiptUrl('2026-09-21')]: () =>
        Response.json(
          { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
          { status: 404 },
        ),
      [POST_PLANS]: () =>
        Response.json({ detail: 'distante', code: 'semana_distante' }, { status: 409 }),
    })
    fireEvent.click(screen.getByTestId('week-plan-retry-pending'))
    await waitFor(async () => {
      expect(await listOperations(scopeA)).toEqual([])
    })
    view1.unmount()

    // 2. Confirmacao por recibo descarta rascunho identico automaticamente e week-plan-copy-monday funciona em semana encerrada
    const { fingerprint } = await seedPendingPlan(scopeA, '2026-09-21')
    const currentRev =
      (await readDraft(scopeA, WEEKLY_PLAN_DRAFT_KEY, weekPlanDraftCodec))?.revision ?? null
    await saveDraft(
      scopeA,
      {
        kind: 'weekly-plan',
        resourceKey: WEEKLY_PLAN_DRAFT_KEY,
        payload: sampleStoredDraft('2026-09-21'),
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      currentRev,
      weekPlanDraftCodec,
    )
    routeFetch({
      [receiptUrl('2026-09-21')]: () =>
        Response.json({
          plan_id: 99,
          week_start: '2026-09-21',
          creation_fingerprint: fingerprint,
        }),
    })
    const onCreatedMatch = vi.fn()
    const view2 = renderWithI18n(
      <WeekPlanForm
        scope={scopeA}
        onCreated={onCreatedMatch}
        onExists={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    await waitFor(() => {
      expect(onCreatedMatch).toHaveBeenCalledWith('current', '2026-09-21')
    })
    expect(await readDraft(scopeA, WEEKLY_PLAN_DRAFT_KEY, weekPlanDraftCodec)).toBeNull()
    view2.unmount()

    // copyMonday em semana encerrada
    vi.setSystemTime(AFTER_SUNDAY)
    await saveDraft(
      scopeA,
      {
        kind: 'weekly-plan',
        resourceKey: WEEKLY_PLAN_DRAFT_KEY,
        payload: sampleStoredDraft('2026-09-21'),
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      null,
      weekPlanDraftCodec,
    )
    const view3 = renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    await screen.findByTestId('week-plan-ended-week')
    fireEvent.click(screen.getByTestId('week-plan-copy-monday'))
    expect(screen.getByTestId('week-plan-status')).toHaveTextContent(
      'Segunda copiada para os dias vazios.',
    )
    view3.unmount()

    // Desmontagem durante hidratacao (sucesso e falha) e durante checkReceipt/discardOperation pendentes
    let releaseRead!: () => void
    const realRead = draftStorage.readDraft
    vi.spyOn(draftStorage, 'readDraft').mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        releaseRead = resolve
      })
      return realRead(...args)
    })
    const viewUnmountSuccessHydrate = renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    await waitFor(() => expect(draftStorage.readDraft).toHaveBeenCalled())
    viewUnmountSuccessHydrate.unmount()
    await act(async () => {
      releaseRead()
    })

    vi.spyOn(draftStorage, 'readDraft').mockRejectedValueOnce(new Error('late error'))
    const viewUnmountHydrate = renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    viewUnmountHydrate.unmount()

    // Confirmacao com rascunho invalido (nao completo) para mesma semana nao descarta rascunho em andamento
    const { fingerprint: fpInvalidDraft } = await seedPendingPlan(scopeA, '2026-09-21')
    const invalidDraft = sampleStoredDraft('2026-09-21')
    invalidDraft.days[0] = { ...invalidDraft.days[0]!, instructions: '' }
    const revInvalid =
      (await readDraft(scopeA, WEEKLY_PLAN_DRAFT_KEY, weekPlanDraftCodec))?.revision ?? null
    await saveDraft(
      scopeA,
      {
        kind: 'weekly-plan',
        resourceKey: WEEKLY_PLAN_DRAFT_KEY,
        payload: invalidDraft,
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      revInvalid,
      weekPlanDraftCodec,
    )
    routeFetch({
      [receiptUrl('2026-09-21')]: () =>
        Response.json({
          plan_id: 101,
          week_start: '2026-09-21',
          creation_fingerprint: fpInvalidDraft,
        }),
    })
    const viewInvalidDraftConfirm = renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    await waitFor(async () => {
      expect(await listOperations(scopeA)).toEqual([])
    })
    expect(
      (await readDraft(scopeA, WEEKLY_PLAN_DRAFT_KEY, weekPlanDraftCodec))?.payload.days[0]
        ?.instructions,
    ).toBe('')
    viewInvalidDraftConfirm.unmount()

    // Desmontagem durante checkReceipt (resolvendo na fase settleOperation e rejeitando)
    await seedPendingPlan(scopeA, '2026-09-28')
    const { fingerprint: fpSettleUnmount } = await seedPendingPlan(scopeA, '2026-09-28')
    let releaseSettleInReceipt!: () => void
    const realSettleReceipt = operationStorage.settleOperation
    vi.spyOn(operationStorage, 'settleOperation').mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        releaseSettleInReceipt = resolve
      })
      return realSettleReceipt(...args)
    })
    let rejectReceipt!: (err: unknown) => void
    routeFetch({
      [receiptUrl('2026-09-28')]: () =>
        Response.json({
          plan_id: 102,
          week_start: '2026-09-28',
          creation_fingerprint: fpSettleUnmount,
        }),
    })
    const onCreatedAfterUnmount = vi.fn()
    const viewReceiptResolveUnmount = renderWithI18n(
      <WeekPlanForm
        scope={scopeA}
        onCreated={onCreatedAfterUnmount}
        onExists={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    await waitFor(() => expect(releaseSettleInReceipt).toBeTypeOf('function'))
    viewReceiptResolveUnmount.unmount()
    await act(async () => {
      releaseSettleInReceipt()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(onCreatedAfterUnmount).not.toHaveBeenCalled()

    // Segundo caso: rejeita apos desmontar
    await seedPendingPlan(scopeA, '2026-09-28')
    routeFetch({
      [receiptUrl('2026-09-28')]: () =>
        new Promise((_resolve, reject) => {
          rejectReceipt = reject
        }),
    })
    const viewReceiptRejectUnmount = renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    await waitFor(() => expect(rejectReceipt).toBeTypeOf('function'))
    viewReceiptRejectUnmount.unmount()
    await act(async () => {
      rejectReceipt(new TypeError('offline'))
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    let releaseSettle!: () => void
    const realSettle = operationStorage.settleOperation
    vi.spyOn(operationStorage, 'settleOperation').mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        releaseSettle = resolve
      })
      return realSettle(...args)
    })
    routeFetch({
      [receiptUrl('2026-09-28')]: () =>
        Response.json(
          { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
          { status: 404 },
        ),
    })
    const viewDiscardUnmount = renderWithI18n(
      <WeekPlanForm scope={scopeA} onCreated={vi.fn()} onExists={vi.fn()} onCancel={vi.fn()} />,
    )
    const discardOpBtn = await screen.findByTestId('week-plan-discard-pending')
    await waitFor(() => expect(discardOpBtn).toBeEnabled())
    fireEvent.click(discardOpBtn)
    await waitFor(() => expect(releaseSettle).toBeTypeOf('function'))
    viewDiscardUnmount.unmount()
    await act(async () => {
      releaseSettle()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  })

  it('ignora verificacao de recibo e descarte de pendencia quando ActivityPort recusa tryStart', async () => {
    await seedPendingPlan(scopeA, '2026-09-28', 'unknown')

    const allow = false
    const snapshot = Object.freeze({ revision: 0, busy: false, frozen: false })
    const port: ActivityPort = {
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
      tryStart: () => (allow ? () => undefined : null),
      tryFreeze: () => () => undefined,
    }
    const fetchMock = routeFetch({
      [receiptUrl('2026-09-28')]: () =>
        Response.json(
          { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
          { status: 404 },
        ),
    })

    renderWithI18n(
      <WeekPlanForm
        scope={scopeA}
        activity={port}
        onCreated={vi.fn()}
        onExists={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    const checkBtn = await screen.findByTestId('week-plan-check-receipt')
    const discardBtn = await screen.findByTestId('week-plan-discard-pending')
    fireEvent.click(checkBtn)
    fireEvent.click(discardBtn)
    expect(requestsTo(fetchMock, receiptUrl('2026-09-28'))).toHaveLength(0)
  })
})
