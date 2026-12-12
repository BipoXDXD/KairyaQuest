import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { getSessionContext, setSessionContext } from '../../shared/api/sessionContext'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { listOperations, prepareOperation } from '../../shared/storage/pendingOperations'
import type { PendingOperation } from '../../shared/storage/pendingOperations'
import { readDraft, saveDraft } from '../../shared/storage/draftRepository'
import * as operationStorage from '../../shared/storage/pendingOperations'
import * as draftStorage from '../../shared/storage/draftRepository'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import type { Mission } from '../../shared/types/mission'
import { useCompletionRegistry } from './useCompletionRegistry'
import { useCompleteMission } from './useCompleteMission'
import { useRescheduleMission } from './useRescheduleMission'
import { useStartMission } from './useStartMission'
import { evidenceDraftCodec, MissionDraftSession, rescheduleDraftCodec } from './missionDrafts'
import { renderWithI18n } from '../../test/i18n'
import { MissionCard } from './MissionCard'

const scopeA = { accountId: 'a', sessionId: 'sa', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' }
const scopeB = { ...scopeA, accountId: 'b', sessionId: 'sb', epoch: 2 }
const COMPLETE = 'POST /api/missions/7/complete'
const START = 'POST /api/missions/7/start'
const RESCHEDULE = 'POST /api/missions/7/reschedule'
const mission: Mission = {
  id: 7,
  instructions: 'Estudar',
  completion_criterion: 'Resumo',
  difficulty: 1,
  estimated_minutes: 10,
  mission_type: 'avulsa',
  day: null,
  deadline: '2026-12-09T21:00:00Z',
  state: 'concluida',
  availability: 'concluida',
  started_at: null,
  completed_at: '2026-12-05T12:00:00Z',
  xp: 40,
  actual_duration_minutes: null,
  verification: 'com_evidencia',
  evidence: { text: 'Entreguei', link: null },
  evaluation: null,
  reschedules: [],
}
const open = {
  openedFor: '2026-12-08T21:00:59.123456Z',
  openedAtMs: 1796472000000,
  draft: {
    civil: '2026-12-09T18:00',
    reason: 'falta_de_tempo' as const,
    originalDeadline: '2026-12-08T21:00:59.123456Z',
  },
}
const evidenceCodec = {
  decode: (value: unknown) => value as { text: string; link: string },
  encode: (value: { text: string; link: string }) => value,
}

function editor(scope = scopeA) {
  return renderHook(
    ({ currentScope }) => {
      const result = useCompletionRegistry(vi.fn(), currentScope)
      return {
        ...result,
        completion: useCompleteMission(7, result.registry),
        rescheduling: useRescheduleMission(7, result.registry),
        starting: useStartMission(7, result.registry),
      }
    },
    { initialProps: { currentScope: scope } },
  )
}

describe('missões: recuperação e operações privadas', () => {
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

  async function seedOperation(
    key: string,
    body: unknown,
    kind: PendingOperation['kind'] = 'evidence',
    fingerprint = JSON.stringify(body),
  ) {
    await prepareOperation(scopeA, {
      ownerId: 'a',
      resourceKey: key,
      kind,
      operationId: 'stored',
      requestBody: body,
      fingerprint,
      state: 'prepared',
      createdAt: '2026-01-01T00:00:00Z',
    })
  }

  it('R4-I1: replay real de StrictMode não reidrata por cima de edição commitada nem regride CAS', async () => {
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        resourceKey: 'mission:7:evidence',
        kind: 'evidence',
        payload: { text: 'Snapshot inicial', link: '' },
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 2592000000).toISOString(),
      },
      null,
      evidenceDraftCodec,
    )
    const realRead = draftStorage.readDraft
    const realHydrate = MissionDraftSession.prototype.hydrate
    const hydrations: Promise<void>[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let reads = 0
    vi.spyOn(draftStorage, 'readDraft').mockImplementation(async (...args) => {
      const snapshot = await realRead(...args)
      reads += 1
      if (reads > 1) await gate
      return snapshot
    })
    vi.spyOn(MissionDraftSession.prototype, 'hydrate').mockImplementation(function (
      this: MissionDraftSession,
    ) {
      const pending = realHydrate.call(this)
      hydrations.push(pending)
      return pending
    })
    const hook = renderHook(() => useCompletionRegistry(vi.fn(), scopeA), { wrapper: StrictMode })
    try {
      await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
      act(() =>
        hook.result.current.registry.saveDraft(7, { text: 'Edição nova commitada', link: '' }),
      )
      await act(() => hook.result.current.flushDraftWrites())
      expect((await realRead(scopeA, 'mission:7:evidence', evidenceDraftCodec))?.revision).toBe(2)
      await act(async () => {
        release()
        await Promise.all(hydrations)
      })
      expect(hook.result.current.registry.draftFor(7).text).toBe('Edição nova commitada')
      act(() => hook.result.current.registry.saveDraft(7, { text: 'Terceira edição', link: '' }))
      await act(() => hook.result.current.flushDraftWrites())
      expect(await realRead(scopeA, 'mission:7:evidence', evidenceDraftCodec)).toMatchObject({
        revision: 3,
        payload: { text: 'Terceira edição', link: '' },
      })
      expect(hook.result.current.draftError).toBeNull()
    } finally {
      release()
      await Promise.allSettled(hydrations)
      hook.unmount()
    }
  })

  it('R4-I2: retry explícito de complete usa corpo retido mesmo com draft novo inválido', async () => {
    const original = { operation_id: 'stored', evidence: { text: 'Entreguei' } }
    await seedOperation('mission:7:complete', original)
    const invalid = { text: '', link: 'não é uma URL' }
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        resourceKey: 'mission:7:evidence',
        kind: 'evidence',
        payload: invalid,
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 2592000000).toISOString(),
      },
      null,
      evidenceDraftCodec,
    )
    const fetchMock = routeFetch({ [COMPLETE]: () => Response.json(mission) })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    expect(fetchMock).not.toHaveBeenCalled()
    act(() => hook.result.current.completion.complete(invalid))
    await waitFor(() => expect(requestsTo(fetchMock, COMPLETE)).toHaveLength(1))
    await waitFor(() => expect(hook.result.current.completion.state.status).toBe('completed'))
    expect(jsonBody(requestsTo(fetchMock, COMPLETE)[0]!)).toEqual(original)
    expect(hook.result.current.registry.draftFor(7)).toEqual(invalid)
    expect((await readDraft(scopeA, 'mission:7:evidence', evidenceDraftCodec))?.payload).toEqual(
      invalid,
    )
    expect(await listOperations(scopeA)).toEqual([])
  })

  it('R4-I2 UI: campos novos continuam editáveis e Try again confirma só a entrega original', async () => {
    const original = { operation_id: 'stored', evidence: { text: 'Entreguei' } }
    await seedOperation('mission:7:complete', original)
    const invalid = { text: '', link: 'não é uma URL' }
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        resourceKey: 'mission:7:evidence',
        kind: 'evidence',
        payload: invalid,
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 2592000000).toISOString(),
      },
      null,
      evidenceDraftCodec,
    )
    const fetchMock = routeFetch({ [COMPLETE]: () => Response.json(mission) })
    function PrivateCard() {
      const drafts = useCompletionRegistry(vi.fn(), scopeA)
      return drafts.draftReady ? (
        <ul>
          <MissionCard
            mission={{
              ...mission,
              state: 'pendente',
              availability: 'disponivel',
              completed_at: null,
              evidence: null,
              verification: null,
            }}
            registry={drafts.registry}
            onReload={drafts.reload}
            reloadWaiting={drafts.waitingForCompletion}
          />
        </ul>
      ) : null
    }
    renderWithI18n(<PrivateCard />)
    const text = await screen.findByLabelText('O que você fez')
    expect(text).not.toHaveAttribute('readonly')
    expect(screen.getByLabelText('Link (opcional)')).not.toHaveAttribute('readonly')
    fireEvent.change(text, { target: { value: '  ' } })
    await waitFor(async () =>
      expect(
        (await readDraft(scopeA, 'mission:7:evidence', evidenceDraftCodec))?.payload.text,
      ).toBe('  '),
    )
    expect(fetchMock).not.toHaveBeenCalled()
    const retry = screen.getByTestId('mission-complete')
    expect(retry).toBeEnabled()
    fireEvent.click(retry)
    await waitFor(async () => expect(await listOperations(scopeA)).toEqual([]))
    expect(requestsTo(fetchMock, COMPLETE).map(jsonBody)).toEqual([original])
    expect((await readDraft(scopeA, 'mission:7:evidence', evidenceDraftCodec))?.payload).toEqual({
      text: '  ',
      link: 'não é uma URL',
    })
  })

  it('R4-I3: confirmar latest mantém older recuperável sem reservar ID novo ou reenviar sozinho', async () => {
    const older = {
      operation_id: 'z-old',
      new_deadline: '2026-12-08T21:00:00Z',
      reason: 'dificuldade',
    }
    const latest = {
      operation_id: 'a-new',
      new_deadline: '2026-12-09T21:00:00Z',
      reason: 'falta_de_tempo',
    }
    for (const [body, createdAt] of [
      [older, '2025-01-01T00:00:00Z'],
      [latest, '2026-01-01T00:00:00Z'],
    ] as const) {
      await prepareOperation(scopeA, {
        ownerId: 'a',
        resourceKey: 'mission:7:reschedule',
        kind: 'reschedule',
        operationId: body.operation_id,
        requestBody: body,
        fingerprint: JSON.stringify(body),
        state: 'unknown',
        createdAt,
      })
    }
    const fetchMock = routeFetch({
      [RESCHEDULE]: (init) =>
        Response.json({
          ...mission,
          state: 'pendente',
          availability: 'disponivel',
          completed_at: null,
          deadline: (jsonBody(init!) as typeof latest).new_deadline,
        }),
    })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    expect(hook.result.current.registry.actionKeyFor(7, 'reschedule')).toBe('a-new')
    act(() => hook.result.current.rescheduling.reschedule(open.draft))
    await waitFor(() => expect(hook.result.current.rescheduling.state.status).toBe('rescheduled'))
    expect(hook.result.current.registry.hasActionKey(7, 'reschedule')).toBe(true)
    expect(hook.result.current.registry.actionKeyFor(7, 'reschedule')).toBe('z-old')
    expect(hook.result.current.registry.sentRescheduleFor(7)).toEqual({
      civil: '2026-12-08T18:00',
      reason: 'dificuldade',
      originalDeadline: '2026-12-08T21:00:00Z',
    })
    expect((await listOperations(scopeA)).map((operation) => operation.operationId)).toEqual([
      'z-old',
    ])
    expect(requestsTo(fetchMock, RESCHEDULE).map(jsonBody)).toEqual([latest])
    act(() =>
      hook.result.current.rescheduling.reschedule({
        civil: '2026-12-10T18:00',
        reason: 'mudanca_de_prioridade',
      }),
    )
    await waitFor(() => expect(requestsTo(fetchMock, RESCHEDULE)).toHaveLength(2))
    await waitFor(async () => expect(await listOperations(scopeA)).toEqual([]))
    expect(requestsTo(fetchMock, RESCHEDULE).map(jsonBody)).toEqual([latest, older])
  })

  it.each(['complete', 'start', 'reschedule'] as const)(
    'R4-I3 UI: próximo %s unknown continua com retry explícito na mesma montagem',
    async (action) => {
      const pending: Mission = {
        ...mission,
        state: 'pendente',
        availability: 'disponivel',
        completed_at: null,
        evidence: null,
        verification: null,
      }
      const older =
        action === 'complete'
          ? { operation_id: 'z-old', evidence: { text: 'Primeira entrega' } }
          : action === 'start'
            ? { operation_id: 'z-old' }
            : { operation_id: 'z-old', new_deadline: '2026-12-08T21:00:00Z', reason: 'dificuldade' }
      const latest =
        action === 'complete'
          ? { operation_id: 'a-new', evidence: { text: 'Segunda entrega' } }
          : action === 'start'
            ? { operation_id: 'a-new' }
            : {
                operation_id: 'a-new',
                new_deadline: '2026-12-09T21:00:00Z',
                reason: 'falta_de_tempo',
              }
      for (const [body, createdAt] of [
        [older, '2025-01-01T00:00:00Z'],
        [latest, '2026-01-01T00:00:00Z'],
      ] as const) {
        await prepareOperation(scopeA, {
          ownerId: 'a',
          resourceKey: `mission:7:${action}`,
          kind: action === 'reschedule' ? 'reschedule' : 'evidence',
          operationId: body.operation_id,
          requestBody: body,
          fingerprint: JSON.stringify(body),
          state: 'unknown',
          createdAt,
        })
      }
      const route = action === 'complete' ? COMPLETE : action === 'start' ? START : RESCHEDULE
      const fetchMock = routeFetch({
        [route]: (init) => {
          const body = jsonBody(init!) as { evidence?: { text: string }; new_deadline?: string }
          return Response.json(
            action === 'complete'
              ? { ...mission, evidence: { text: body.evidence!.text, link: null } }
              : action === 'start'
                ? { ...pending, state: 'em_andamento', started_at: '2026-12-05T12:00:00Z' }
                : { ...pending, deadline: body.new_deadline },
          )
        },
      })
      function PrivateCard() {
        const drafts = useCompletionRegistry(vi.fn(), scopeA)
        return drafts.draftReady ? (
          <ul>
            <MissionCard
              mission={pending}
              registry={drafts.registry}
              onReload={drafts.reload}
              reloadWaiting={drafts.waitingForCompletion}
            />
          </ul>
        ) : null
      }
      renderWithI18n(<PrivateCard />)
      const buttonId =
        action === 'complete'
          ? 'mission-complete'
          : action === 'start'
            ? 'mission-start'
            : 'reschedule-retry-original'
      const first = await screen.findByTestId(buttonId)
      expect(requestsTo(fetchMock, route)).toHaveLength(0)
      fireEvent.click(first)
      await waitFor(async () =>
        expect((await listOperations(scopeA)).map((operation) => operation.operationId)).toEqual([
          'z-old',
        ]),
      )
      expect(requestsTo(fetchMock, route).map(jsonBody)).toEqual([latest])
      const next = await screen.findByTestId(buttonId)
      expect(next).toBeEnabled()
      fireEvent.click(next)
      await waitFor(async () => expect(await listOperations(scopeA)).toEqual([]))
      expect(requestsTo(fetchMock, route).map(jsonBody)).toEqual([latest, older])
    },
  )

  it.each([
    ['mission:7:invalid', { operation_id: 'stored' }, 'evidence'],
    ['mission:7:start', { operation_id: 'different' }, 'evidence'],
    ['mission:7:start', { operation_id: 'stored' }, 'tutor-message'],
    ['mission:7:start', { operation_id: 'stored', extra: true }, 'evidence'],
    ['mission:7:complete', { operation_id: 'stored', evidence: { text: 0 } }, 'evidence'],
    [
      'mission:7:complete',
      { operation_id: 'stored', evidence: { text: 'x', link: 0 } },
      'evidence',
    ],
    [
      'mission:7:complete',
      { operation_id: 'stored', evidence: { text: 'x', link: null, extra: true } },
      'evidence',
    ],
    ['mission:7:reschedule', { operation_id: 'stored', reason: 'dificuldade' }, 'reschedule'],
    [
      'mission:7:reschedule',
      { operation_id: 'stored', new_deadline: 'inválido', reason: 'dificuldade' },
      'reschedule',
    ],
    [
      'mission:7:reschedule',
      { operation_id: 'stored', new_deadline: '2026-12-09T21:00:00Z', reason: 'outro' },
      'reschedule',
    ],
    [
      'mission:7:reschedule',
      { operation_id: 'stored', new_deadline: '2026-12-09T21:00:00Z', reason: 'dificuldade' },
      'evidence',
    ],
  ] as const)('não abre editor nem envia operação incompatível %s/%j', async (key, body, kind) => {
    await seedOperation(key, body, kind)
    const fetchMock = routeFetch({})
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftError).toBe('invalid_schema'))
    expect(hook.result.current.draftReady).toBe(false)
    act(() => {
      hook.result.current.starting.start()
      hook.result.current.completion.complete()
      hook.result.current.rescheduling.reschedule(open.draft)
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['conclusão', COMPLETE, 'completion'],
    ['início', START, 'starting'],
    ['reagendamento', RESCHEDULE, 'rescheduling'],
  ] as const)(
    '%s com resposta inválida continua pendente e reenvia o mesmo operation_id',
    async (_name, route, part) => {
      const fetchMock = routeFetch({
        [route]: (_init, call) =>
          Response.json(call === 1 ? { ...mission, deadline: undefined } : mission),
      })
      const hook = editor()
      await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
      const send = () =>
        act(() => {
          const { completion, starting, rescheduling } = hook.result.current
          if (part === 'completion') completion.complete()
          else if (part === 'starting') starting.start()
          else rescheduling.reschedule(open.draft)
        })

      send()
      await waitFor(() => expect(hook.result.current[part].state.status).toBe('failed'))
      const [pending] = await listOperations(scopeA)
      expect(pending?.state).toBe('unknown')

      send()
      await waitFor(async () => expect(await listOperations(scopeA)).toEqual([]))
      const ids = requestsTo(fetchMock, route).map(
        (init) => (jsonBody(init) as { operation_id: string }).operation_id,
      )
      expect(ids).toEqual([pending?.operationId, pending?.operationId])
    },
  )

  it('fingerprint divergente bloqueia recuperação sem substituir o corpo persistido', async () => {
    await seedOperation(
      'mission:7:start',
      { operation_id: 'stored' },
      'evidence',
      '{"operation_id":"different"}',
    )
    const fetchMock = routeFetch({})
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftError).toBe('invalid_schema'))
    expect((await listOperations(scopeA))[0]?.requestBody).toEqual({ operation_id: 'stored' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([undefined, null, 'https://example.com'])(
    'recupera evidência enviada com link %s, promovendo prepared antes do retry',
    async (link) => {
      const body = {
        operation_id: 'stored',
        evidence: { text: 'Entreguei', ...(link === undefined ? {} : { link }) },
      }
      await seedOperation('mission:7:complete', body)
      let release!: (value: Response) => void
      const fetchMock = routeFetch({
        [COMPLETE]: () =>
          new Promise((resolve) => {
            release = resolve
          }),
      })
      const hook = editor()
      await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
      expect(hook.result.current.registry.operationIdFor(7)).toBe('stored')
      act(() => hook.result.current.completion.complete())
      await waitFor(() => expect(requestsTo(fetchMock, COMPLETE)).toHaveLength(1))
      expect(jsonBody(requestsTo(fetchMock, COMPLETE)[0]!)).toEqual(body)
      expect((await listOperations(scopeA))[0]?.state).toBe('unknown')
      await act(async () => release(Response.json(mission)))
      await waitFor(() => expect(hook.result.current.completion.state.status).toBe('completed'))
    },
  )

  it('hidratação ignora recursos de outra feature e não descarta dados ao reconciliar missão concluída', async () => {
    await seedOperation(
      'tutor:composer',
      { client_message_id: 'stored', content: 'x' },
      'tutor-message',
    )
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        resourceKey: 'tutor:composer',
        kind: 'tutor-message',
        payload: { text: 'Outro editor', link: '' },
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 2592000000).toISOString(),
      },
      null,
      evidenceCodec,
    )
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    act(() => {
      hook.result.current.registry.saveDraft(7, { text: 'Nova edição', link: '' })
      hook.result.current.registry.reconcileCompleted([7])
    })
    await act(() => hook.result.current.flushDraftWrites())
    expect(hook.result.current.registry.draftFor(7).text).toBe('Nova edição')
    expect(await listOperations(scopeA)).toHaveLength(1)
  })

  it('não aceita envelope de outra espécie para a chave do editor', async () => {
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        resourceKey: 'mission:7:evidence',
        kind: 'tutor-message',
        payload: { text: 'x', link: '' },
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 2592000000).toISOString(),
      },
      null,
      evidenceCodec,
    )
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftError).toBe('invalid_schema'))
    expect(hook.result.current.draftReady).toBe(false)
  })

  it('um rascunho que expira entre listar e ler não é reintroduzido no editor', async () => {
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        resourceKey: 'mission:7:evidence',
        kind: 'evidence',
        payload: { text: 'x', link: '' },
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 2592000000).toISOString(),
      },
      null,
      evidenceCodec,
    )
    vi.spyOn(draftStorage, 'readDraft').mockResolvedValueOnce(null)
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    expect(hook.result.current.registry.draftFor(7)).toEqual({ text: '', link: '' })
  })

  it('recarga e espera pertencem à sessão do gesto, sem bloquear ou recarregar B', async () => {
    const reload = vi.fn()
    const hook = renderHook(({ scope }) => useCompletionRegistry(reload, scope), {
      initialProps: { scope: scopeA },
    })
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    const oldRegistry = hook.result.current.registry
    const oldReload = hook.result.current.reload
    act(() => {
      oldRegistry.started()
      oldReload()
    })
    expect(hook.result.current.waitingForCompletion).toBe(true)
    await database.activateSession(scopeB)
    setSessionContext({ scope: scopeB, csrfToken: 'csrf-b' })
    hook.rerender({ scope: scopeB })
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    expect(hook.result.current.waitingForCompletion).toBe(false)
    act(() => hook.result.current.reload())
    expect(reload).toHaveBeenCalledTimes(1)
    act(() => {
      oldRegistry.settled()
      oldReload()
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('descarte explícito usa a revisão conhecida e não apaga a operação desconhecida', async () => {
    routeFetch({ [RESCHEDULE]: () => Promise.reject(new TypeError('offline')) })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    act(() => {
      hook.result.current.registry.saveDraft(7, { text: 'Meu resumo', link: '' })
      hook.result.current.registry.saveRescheduleDraft(7, open)
    })
    await act(() => hook.result.current.flushDraftWrites())
    act(() => hook.result.current.rescheduling.reschedule(open.draft))
    await waitFor(() => expect(hook.result.current.rescheduling.state.status).toBe('failed'))
    act(() => {
      hook.result.current.registry.discardDraft(7)
      hook.result.current.registry.discardRescheduleDraft(7)
    })
    await act(() => hook.result.current.flushDraftWrites())
    expect(await readDraft(scopeA, 'mission:7:evidence', evidenceDraftCodec)).toBeNull()
    expect(await readDraft(scopeA, 'mission:7:reschedule', rescheduleDraftCodec)).toBeNull()
    expect(hook.result.current.registry.rescheduleDraftFor(7)).toBeNull()
    expect(hook.result.current.registry.sentRescheduleFor(7)).toEqual({
      civil: '2026-12-09T18:00',
      reason: 'falta_de_tempo',
      originalDeadline: '2026-12-09T21:00:00.000Z',
    })
    expect(await listOperations(scopeA)).toHaveLength(1)
  })

  it.each(['complete', 'start'] as const)(
    'callback de sucesso que lança não transforma %s em falha',
    async (action) => {
      const effects: string[] = []
      const callback = () => {
        effects.push('confirmado')
        throw new Error('callback')
      }
      vi.spyOn(console, 'error').mockImplementation(() => {})
      routeFetch({
        [COMPLETE]: () => Response.json(mission),
        [START]: () => Response.json(mission),
      })
      const hook = renderHook(() => {
        const registry = useCompletionRegistry(vi.fn(), scopeA)
        return {
          ...registry,
          complete: useCompleteMission(7, registry.registry, callback),
          start: useStartMission(7, registry.registry, callback),
        }
      })
      await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
      act(() => {
        if (action === 'complete') hook.result.current.complete.complete()
        else hook.result.current.start.start()
      })
      await waitFor(() =>
        expect(
          (action === 'complete'
            ? hook.result.current.complete.state
            : hook.result.current.start.state
          ).status,
        ).toBe(action === 'complete' ? 'completed' : 'started'),
      )
      expect(effects).toEqual(['confirmado'])
      expect(await listOperations(scopeA)).toEqual([])
    },
  )

  it.each(['complete', 'start', 'reschedule'] as const)(
    'resposta de %s após desmontar só o cartão não chama consumidores antigos',
    async (action) => {
      let release!: (value: Response) => void
      const effects: string[] = []
      const route = action === 'complete' ? COMPLETE : action === 'start' ? START : RESCHEDULE
      const fetchMock = routeFetch({
        [route]: () =>
          new Promise((resolve) => {
            release = resolve
          }),
      })
      const holder = renderHook(() => useCompletionRegistry(vi.fn(), scopeA))
      await waitFor(() => expect(holder.result.current.draftReady).toBe(true))
      const card = renderHook(() => ({
        complete: useCompleteMission(7, holder.result.current.registry, () => {
          effects.push('complete')
        }),
        start: useStartMission(7, holder.result.current.registry, () => {
          effects.push('start')
        }),
        reschedule: useRescheduleMission(7, holder.result.current.registry),
      }))
      act(() => {
        if (action === 'complete') card.result.current.complete.complete()
        else if (action === 'start') card.result.current.start.start()
        else card.result.current.reschedule.reschedule(open.draft)
      })
      await waitFor(() => expect(requestsTo(fetchMock, route)).toHaveLength(1))
      card.unmount()
      await act(async () => release(Response.json(mission)))
      await waitFor(async () => expect(await listOperations(scopeA)).toEqual([]))
      expect(effects).toEqual([])
    },
  )

  it.each(['complete', 'start', 'reschedule'] as const)(
    'legado captura contexto e ignora resposta/falha de %s depois de desmontar',
    async (action) => {
      let release!: (value: Response) => void
      let reject!: (error: unknown) => void
      const route = action === 'complete' ? COMPLETE : action === 'start' ? START : RESCHEDULE
      const fetchMock = routeFetch({
        [route]: () =>
          new Promise((resolve, fail) => {
            release = resolve
            reject = fail
          }),
      })
      const effects: string[] = []
      const mount = () =>
        renderHook(() => {
          const { registry } = useCompletionRegistry(vi.fn())
          return {
            complete: useCompleteMission(7, registry, () => {
              effects.push('complete')
            }),
            start: useStartMission(7, registry, () => {
              effects.push('start')
            }),
            reschedule: useRescheduleMission(7, registry),
          }
        })
      const run = (hook: ReturnType<typeof mount>) =>
        act(() => {
          if (action === 'complete') hook.result.current.complete.complete()
          else if (action === 'start') hook.result.current.start.start()
          else hook.result.current.reschedule.reschedule(open.draft)
        })
      const first = mount()
      run(first)
      await waitFor(() => expect(requestsTo(fetchMock, route)).toHaveLength(1))
      first.unmount()
      await act(async () => release(Response.json(mission)))
      const second = mount()
      run(second)
      await waitFor(() => expect(requestsTo(fetchMock, route)).toHaveLength(2))
      second.unmount()
      await act(async () => reject(new TypeError('offline')))
      expect(effects).toEqual([])
    },
  )

  it('hidrata antes de editar e conserva texto/link literais depois de recarregar', async () => {
    const now = Date.now()
    await saveDraft(
      scopeA,
      {
        kind: 'evidence',
        resourceKey: 'mission:7:evidence',
        payload: { text: '  Entreguei\nmeu resumo  ', link: ' https://example.com/a ' },
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 2592000000).toISOString(),
      },
      null,
      evidenceCodec,
    )
    const hook = editor()
    expect(hook.result.current.draftReady).toBe(false)
    act(() => hook.result.current.registry.saveDraft(7, { text: 'cedo demais', link: '' }))
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    expect(hook.result.current.registry.draftFor(7)).toEqual({
      text: '  Entreguei\nmeu resumo  ',
      link: ' https://example.com/a ',
    })
    act(() =>
      hook.result.current.registry.saveDraft(7, { text: 'Novo texto', link: 'https://x.test' }),
    )
    await act(() => hook.result.current.flushDraftWrites())
    hook.unmount()
    const reopened = editor()
    await waitFor(() => expect(reopened.result.current.draftReady).toBe(true))
    expect(reopened.result.current.registry.draftFor(7)).toEqual({
      text: 'Novo texto',
      link: 'https://x.test',
    })
  })

  it('reopen_preserves_unknown_reschedule e retry explícito usa corpo original após nova edição', async () => {
    const fetchMock = routeFetch({ [RESCHEDULE]: () => Promise.reject(new TypeError('offline')) })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    act(() => hook.result.current.registry.saveRescheduleDraft(7, open))
    await act(() => hook.result.current.flushDraftWrites())
    act(() => hook.result.current.rescheduling.reschedule(open.draft))
    await waitFor(() => expect(hook.result.current.rescheduling.state.status).toBe('failed'))
    const original = jsonBody(requestsTo(fetchMock, RESCHEDULE)[0]!)
    hook.unmount()
    const reopened = editor()
    await waitFor(() => expect(reopened.result.current.draftReady).toBe(true))
    expect(reopened.result.current.registry.rescheduleDraftFor(7)).toEqual(open)
    expect(requestsTo(fetchMock, RESCHEDULE)).toHaveLength(1)
    act(() =>
      reopened.result.current.rescheduling.reschedule({
        civil: '2026-12-10T20:00',
        reason: 'dificuldade',
      }),
    )
    await waitFor(() => expect(requestsTo(fetchMock, RESCHEDULE)).toHaveLength(2))
    expect(jsonBody(requestsTo(fetchMock, RESCHEDULE)[1]!)).toEqual(original)
    expect(await listOperations(scopeA)).toHaveLength(1)
  })

  it('recusa do retry não resolve unknown original', async () => {
    const fetchMock = routeFetch({
      [START]: (_init, call) =>
        call === 1
          ? Promise.reject(new TypeError('offline'))
          : Response.json({ code: 'transicao_ilegal' }, { status: 409 }),
    })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    act(() => hook.result.current.starting.start())
    await waitFor(() => expect(hook.result.current.starting.state.status).toBe('failed'))
    const before = await listOperations(scopeA)
    act(() => hook.result.current.starting.start())
    await waitFor(() => expect(requestsTo(fetchMock, START)).toHaveLength(2))
    await waitFor(() => expect(hook.result.current.starting.state.status).toBe('failed'))
    expect(await listOperations(scopeA)).toEqual(before)
  })

  it('completion_cleans_only_confirmed_records e preserva edições feitas durante envio', async () => {
    let release!: (value: Response) => void
    const fetchMock = routeFetch({
      [COMPLETE]: () =>
        new Promise((resolve) => {
          release = resolve
        }),
    })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    act(() => {
      hook.result.current.registry.saveDraft(7, { text: 'Entreguei', link: '' })
      hook.result.current.registry.saveRescheduleDraft(7, open)
    })
    await act(() => hook.result.current.flushDraftWrites())
    act(() => hook.result.current.completion.complete({ text: 'Entreguei', link: '' }))
    await waitFor(() => expect(requestsTo(fetchMock, COMPLETE)).toHaveLength(1))
    expect((await listOperations(scopeA))[0]?.state).toBe('unknown')
    act(() => hook.result.current.registry.saveDraft(7, { text: 'Nova edição', link: '' }))
    await act(async () => {
      release(Response.json(mission))
      await hook.result.current.flushDraftWrites()
    })
    await waitFor(() => expect(hook.result.current.completion.state.status).toBe('completed'))
    expect(await listOperations(scopeA)).toEqual([])
    expect(hook.result.current.registry.draftFor(7).text).toBe('Nova edição')
    expect(hook.result.current.registry.rescheduleDraftFor(7)).toEqual(open)
    expect((await readDraft(scopeA, 'mission:7:evidence', evidenceCodec))?.payload.text).toBe(
      'Nova edição',
    )
  })

  it('falha no prepare causa zero POST e conserva campos em memória', async () => {
    const fetchMock = routeFetch({ [COMPLETE]: () => Response.json(mission) })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    act(() => hook.result.current.registry.saveDraft(7, { text: 'Entreguei', link: '' }))
    await act(() => hook.result.current.flushDraftWrites())
    vi.spyOn(operationStorage, 'prepareOperation').mockRejectedValueOnce(new Error('quota'))
    act(() => hook.result.current.completion.complete({ text: 'Entreguei', link: '' }))
    await waitFor(() => expect(hook.result.current.completion.state.status).toBe('failed'))
    expect(requestsTo(fetchMock, COMPLETE)).toHaveLength(0)
    expect(hook.result.current.registry.draftFor(7).text).toBe('Entreguei')
    expect(await listOperations(scopeA)).toEqual([])
  })

  it('captura scope antes do prepare e recusa callbacks antigos em outra conta', async () => {
    const realPrepare = operationStorage.prepareOperation
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let prepared = false
    vi.spyOn(operationStorage, 'prepareOperation').mockImplementationOnce(
      async (scope, operation) => {
        await realPrepare(scope, operation)
        prepared = true
        await gate
      },
    )
    const fetchMock = routeFetch({ [START]: () => Response.json(mission) })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    const oldStart = hook.result.current.starting.start
    act(() => oldStart())
    await waitFor(() => expect(prepared).toBe(true))
    await database.activateSession(scopeB)
    setSessionContext({ scope: scopeB, csrfToken: 'csrf-b' })
    hook.rerender({ currentScope: scopeB })
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    await act(async () => {
      release()
      oldStart()
    })
    expect(requestsTo(fetchMock, START)).toHaveLength(0)
    expect(hook.result.current.starting.state.status).toBe('idle')
  })

  it('flush drena novas edições, propaga erro original e não aguarda rede', async () => {
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    const realSave = draftStorage.saveDraft
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(draftStorage, 'saveDraft').mockImplementationOnce(async (...args) => {
      await gate
      return realSave(...args)
    })
    act(() => hook.result.current.registry.saveDraft(7, { text: 'Um', link: '' }))
    let flushed = false
    const pending = hook.result.current.flushDraftWrites().then(() => {
      flushed = true
    })
    act(() => hook.result.current.registry.saveDraft(7, { text: 'Dois', link: '' }))
    expect(hook.result.current.hasPendingDraftWrites()).toBe(true)
    expect(flushed).toBe(false)
    await act(async () => {
      release()
      await pending
    })
    expect((await readDraft(scopeA, 'mission:7:evidence', evidenceCodec))?.payload.text).toBe(
      'Dois',
    )
    const quota = new Error('quota')
    vi.spyOn(draftStorage, 'saveDraft').mockRejectedValueOnce(quota)
    act(() => hook.result.current.registry.saveDraft(7, { text: 'Em memória', link: '' }))
    await act(async () => {
      await expect(hook.result.current.flushDraftWrites()).rejects.toBe(quota)
    })
    expect(hook.result.current.hasPendingDraftWrites()).toBe(true)
    expect(hook.result.current.registry.draftFor(7).text).toBe('Em memória')
  })

  it('flush confirma a nova edição com POST pendente, sem esperar resposta nem alterar a operação preparada', async () => {
    let releaseResponse!: (response: Response) => void
    let responded = false
    const fetchMock = routeFetch({
      [COMPLETE]: () =>
        new Promise((resolve) => {
          releaseResponse = (response) => {
            responded = true
            resolve(response)
          }
        }),
    })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    act(() => hook.result.current.registry.saveDraft(7, { text: 'Entreguei', link: '' }))
    await act(() => hook.result.current.flushDraftWrites())
    act(() => hook.result.current.completion.complete({ text: 'Entreguei', link: '' }))
    await waitFor(() => expect(requestsTo(fetchMock, COMPLETE)).toHaveLength(1))
    const originalBody = jsonBody(requestsTo(fetchMock, COMPLETE)[0]!)
    const originalOperations = await listOperations(scopeA)
    expect(originalOperations).toHaveLength(1)
    expect(originalOperations[0]?.state).toBe('unknown')

    const realSave = draftStorage.saveDraft
    let releaseWrite!: () => void
    let writeStarted = false
    let committed = false
    const gate = new Promise<void>((resolve) => {
      releaseWrite = resolve
    })
    vi.spyOn(draftStorage, 'saveDraft').mockImplementationOnce(async (...args) => {
      writeStarted = true
      await gate
      const saved = await realSave(...args)
      committed = true
      return saved
    })
    act(() =>
      hook.result.current.registry.saveDraft(7, {
        text: 'Texto novo durante o envio',
        link: 'https://example.com/new',
      }),
    )
    let flushed = false
    const flush = hook.result.current.flushDraftWrites().then(() => {
      flushed = true
    })
    try {
      await waitFor(() => expect(writeStarted).toBe(true))
      expect(flushed).toBe(false)
      expect(committed).toBe(false)
      await act(async () => releaseWrite())
      await waitFor(() => expect(flushed).toBe(true))
      await flush
      expect(committed).toBe(true)
      expect(responded).toBe(false)
      expect(hook.result.current.completion.state.status).toBe('submitting')
      expect(hook.result.current.hasPendingDraftWrites()).toBe(false)
      expect((await readDraft(scopeA, 'mission:7:evidence', evidenceDraftCodec))?.payload).toEqual({
        text: 'Texto novo durante o envio',
        link: 'https://example.com/new',
      })
      expect(await listOperations(scopeA)).toEqual(originalOperations)
      expect(originalOperations[0]?.requestBody).toEqual(originalBody)
      expect(requestsTo(fetchMock, COMPLETE).map(jsonBody)).toEqual([originalBody])
    } finally {
      releaseWrite()
      await act(async () => releaseResponse(Response.json(mission)))
    }
    await waitFor(() => expect(hook.result.current.completion.state.status).toBe('completed'))
    expect(hook.result.current.registry.draftFor(7)).toEqual({
      text: 'Texto novo durante o envio',
      link: 'https://example.com/new',
    })
    expect(await listOperations(scopeA)).toEqual([])
    expect(requestsTo(fetchMock, COMPLETE)).toHaveLength(1)
  })

  it('unknown não expira nem dispara envio ao carregar mesmo com rascunho expirado', async () => {
    const body = {
      operation_id: 'ancient',
      new_deadline: '2026-12-09T21:00:00Z',
      reason: 'dificuldade',
    }
    await prepareOperation(scopeA, {
      ownerId: 'a',
      kind: 'reschedule',
      resourceKey: 'mission:7:reschedule',
      operationId: 'ancient',
      requestBody: body,
      fingerprint: JSON.stringify(body),
      state: 'unknown',
      createdAt: '2020-01-01T00:00:00Z',
    })
    const fetchMock = routeFetch({})
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    expect(hook.result.current.registry.hasActionKey(7, 'reschedule')).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await listOperations(scopeA)).toHaveLength(1)
  })

  it('uma gravação de outra missão não encobre a falha de salvamento anterior', async () => {
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    const quota = new Error('quota da primeira edição')
    vi.spyOn(draftStorage, 'saveDraft').mockRejectedValueOnce(quota)
    act(() => {
      hook.result.current.registry.saveDraft(7, { text: 'Ainda não salvo', link: '' })
      hook.result.current.registry.saveRescheduleDraft(8, open)
    })
    await act(async () => {
      await expect(hook.result.current.flushDraftWrites()).rejects.toBe(quota)
    })
    expect(hook.result.current.hasPendingDraftWrites()).toBe(true)
    expect(hook.result.current.registry.draftFor(7).text).toBe('Ainda não salvo')
    act(() => hook.result.current.registry.saveDraft(7, { text: 'Recuperado', link: '' }))
    await act(() => hook.result.current.flushDraftWrites())
    expect(hook.result.current.hasPendingDraftWrites()).toBe(false)
  })

  it('último reagendamento de A não aparece em B e callback antigo não repete envio', async () => {
    const fetchMock = routeFetch({
      [RESCHEDULE]: () => Response.json({ ...mission, state: 'pendente' }),
    })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    act(() => hook.result.current.rescheduling.reschedule(open.draft))
    await waitFor(() => expect(hook.result.current.rescheduling.lastRescheduled?.id).toBe(7))
    const oldReschedule = hook.result.current.rescheduling.reschedule
    await database.activateSession(scopeB)
    setSessionContext({ scope: scopeB, csrfToken: 'csrf-b' })
    hook.rerender({ currentScope: scopeB })
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    act(() => oldReschedule(open.draft))
    expect(hook.result.current.rescheduling.lastRescheduled).toBeNull()
    expect(requestsTo(fetchMock, RESCHEDULE)).toHaveLength(1)
  })

  it('settle antigo termina antes de preparar retry reaberto da mesma linha', async () => {
    const realSettle = operationStorage.settleOperation
    let releaseSettle!: () => void
    let releaseRetry!: (value: Response) => void
    const gate = new Promise<void>((resolve) => {
      releaseSettle = resolve
    })
    let settling = false
    vi.spyOn(operationStorage, 'settleOperation').mockImplementationOnce(async (...args) => {
      settling = true
      await gate
      await realSettle(...args)
    })
    const fetchMock = routeFetch({
      [START]: (_init, call) =>
        call === 1
          ? Response.json(mission)
          : new Promise((resolve) => {
              releaseRetry = resolve
            }),
    })
    const first = editor()
    await waitFor(() => expect(first.result.current.draftReady).toBe(true))
    act(() => first.result.current.starting.start())
    await waitFor(() => expect(settling).toBe(true))
    first.unmount()
    const reopened = editor()
    await waitFor(() => expect(reopened.result.current.draftReady).toBe(true))
    act(() => reopened.result.current.starting.start())
    try {
      expect(requestsTo(fetchMock, START)).toHaveLength(1)
    } finally {
      await act(async () => releaseSettle())
    }
    await waitFor(() => expect(requestsTo(fetchMock, START)).toHaveLength(2))
    expect(await listOperations(scopeA)).toHaveLength(1)
    expect(jsonBody(requestsTo(fetchMock, START)[1]!)).toEqual(
      jsonBody(requestsTo(fetchMock, START)[0]!),
    )
    await act(async () => releaseRetry(Response.json(mission)))
    await waitFor(() => expect(reopened.result.current.starting.state.status).toBe('started'))
    expect(await listOperations(scopeA)).toEqual([])
  })

  it('falha ao gerar identificador conserva campos e libera o formulário sem POST', async () => {
    const fetchMock = routeFetch({})
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    act(() => hook.result.current.registry.saveDraft(7, { text: 'Texto em memória', link: '' }))
    await act(() => hook.result.current.flushDraftWrites())
    vi.spyOn(crypto, 'randomUUID').mockImplementationOnce(() => {
      throw new Error('crypto indisponível')
    })
    act(() => hook.result.current.completion.complete({ text: 'Texto em memória', link: '' }))
    await waitFor(() => expect(hook.result.current.completion.state.status).toBe('failed'))
    expect(hook.result.current.registry.draftFor(7).text).toBe('Texto em memória')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['complete', 'start', 'reschedule'] as const)(
    'o ID reservado para %s é o ID que o POST prepara e envia',
    async (action) => {
      const route = action === 'complete' ? COMPLETE : action === 'start' ? START : RESCHEDULE
      const fetchMock = routeFetch({ [route]: () => Promise.reject(new TypeError('offline')) })
      const hook = editor()
      await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
      const id =
        action === 'complete'
          ? hook.result.current.registry.operationIdFor(7)
          : action === 'start'
            ? hook.result.current.registry.actionKeyFor(7, 'start')
            : hook.result.current.registry.rescheduleKeyFor(7, open.draft)
      act(() => {
        if (action === 'complete') hook.result.current.completion.complete()
        else if (action === 'start') hook.result.current.starting.start()
        else hook.result.current.rescheduling.reschedule(open.draft)
      })
      await waitFor(() =>
        expect(
          (action === 'complete'
            ? hook.result.current.completion.state
            : action === 'start'
              ? hook.result.current.starting.state
              : hook.result.current.rescheduling.state
          ).status,
        ).toBe('failed'),
      )
      expect(
        (jsonBody(requestsTo(fetchMock, route)[0]!) as { operation_id: string }).operation_id,
      ).toBe(id)
      expect((await listOperations(scopeA))[0]?.operationId).toBe(id)
    },
  )

  it('scope antigo recusa edição e gestos mesmo antes do próximo render, inclusive no caminho legado', async () => {
    const fetchMock = routeFetch({})
    const hook = editor()
    const legacy = renderHook(() => useCompletionRegistry(vi.fn()))
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    await database.activateSession(scopeB)
    setSessionContext({ scope: scopeB, csrfToken: 'csrf-b' })
    act(() => {
      hook.result.current.completion.complete()
      hook.result.current.starting.start()
      hook.result.current.rescheduling.reschedule(open.draft)
      hook.result.current.registry.saveDraft(7, { text: 'tardio', link: '' })
      legacy.result.current.reload()
    })
    expect(hook.result.current.registry.draftFor(7).text).toBe('')
    expect(legacy.result.current.registry.isCurrent()).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['resolve', 'reject'] as const)(
    'hidratação %s após desmontagem não publica resultado',
    async (outcome) => {
      const realHydrate = MissionDraftSession.prototype.hydrate
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let loaded = false
      vi.spyOn(MissionDraftSession.prototype, 'hydrate').mockImplementationOnce(async function (
        this: MissionDraftSession,
      ) {
        await realHydrate.call(this)
        loaded = true
        await gate
        if (outcome === 'reject') throw new Error('indisponível depois de desmontar')
      })
      const hook = editor()
      await waitFor(() => expect(loaded).toBe(true))
      hook.unmount()
      await act(async () => release())
      expect(await listOperations(scopeA)).toEqual([])
    },
  )

  it('a classe recusa operação antes da hidratação e depois de desmontar', async () => {
    const session = new MissionDraftSession(scopeA, getSessionContext())
    const effects: string[] = []
    const send = async () => {
      effects.push('POST')
      return mission
    }
    const accepted = () => {
      effects.push('accepted')
    }
    const rejected = () => {
      effects.push('rejected')
      return false
    }
    const notify = () => {
      effects.push('notify')
    }
    await session.run(7, 'start', {}, send, accepted, rejected, notify)
    await session.hydrate()
    session.unmount()
    await session.run(7, 'start', {}, send, accepted, rejected, notify)
    expect(effects).toEqual([])
    expect(await listOperations(scopeA)).toEqual([])
  })

  it('múltiplos registros são recuperados por data de criação, sem perder os anteriores', async () => {
    for (const [id, createdAt] of [
      ['z-old', '2025-01-01T00:00:00Z'],
      ['a-new', '2026-01-01T00:00:00Z'],
    ]) {
      const body = { operation_id: id }
      await prepareOperation(scopeA, {
        ownerId: 'a',
        resourceKey: 'mission:7:complete',
        kind: 'evidence',
        operationId: id!,
        requestBody: body,
        fingerprint: JSON.stringify(body),
        state: 'unknown',
        createdAt: createdAt!,
      })
    }
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    expect(hook.result.current.registry.operationIdFor(7)).toBe('a-new')
    expect(hook.result.current.registry.sentRescheduleFor(7)).toBeNull()
    expect(await listOperations(scopeA)).toHaveLength(2)
  })

  it('uma gravação que termina após desmontar não publica estado na montagem antiga', async () => {
    const realSave = draftStorage.saveDraft
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let started = false
    vi.spyOn(draftStorage, 'saveDraft').mockImplementationOnce(async (...args) => {
      started = true
      await gate
      return realSave(...args)
    })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    const flush = hook.result.current.flushDraftWrites
    act(() => hook.result.current.registry.saveDraft(7, { text: 'Última edição', link: '' }))
    await waitFor(() => expect(started).toBe(true))
    hook.unmount()
    await act(async () => {
      release()
      await flush()
    })
    expect((await readDraft(scopeA, 'mission:7:evidence', evidenceDraftCodec))?.payload.text).toBe(
      'Última edição',
    )
  })

  it('uma falha de conclusão depois de desmontar só o cartão conserva unknown sem callback', async () => {
    let reject!: (value: unknown) => void
    const fetchMock = routeFetch({
      [COMPLETE]: () =>
        new Promise((_resolve, fail) => {
          reject = fail
        }),
    })
    const holder = renderHook(() => useCompletionRegistry(vi.fn(), scopeA))
    await waitFor(() => expect(holder.result.current.draftReady).toBe(true))
    const effects: string[] = []
    const card = renderHook(() =>
      useCompleteMission(7, holder.result.current.registry, () => {
        effects.push('completed')
      }),
    )
    const oldComplete = card.result.current.complete
    act(() => oldComplete())
    await waitFor(() => expect(requestsTo(fetchMock, COMPLETE)).toHaveLength(1))
    card.unmount()
    await act(async () => {
      reject(new TypeError('offline'))
      oldComplete()
    })
    expect(await listOperations(scopeA)).toHaveLength(1)
    expect(requestsTo(fetchMock, COMPLETE)).toHaveLength(1)
    expect(effects).toEqual([])
  })

  it('fechar durante POST que não coopera não bloqueia retry, e resposta antiga não remove nova pendência', async () => {
    let releaseOld!: (value: Response) => void
    const fetchMock = routeFetch({
      [START]: (_init, call) =>
        call === 1
          ? new Promise((resolve) => {
              releaseOld = resolve
            })
          : Promise.reject(new TypeError('ainda offline')),
    })
    const first = editor()
    await waitFor(() => expect(first.result.current.draftReady).toBe(true))
    act(() => first.result.current.starting.start())
    await waitFor(() => expect(requestsTo(fetchMock, START)).toHaveLength(1))
    first.unmount()
    const reopened = editor()
    await waitFor(() => expect(reopened.result.current.draftReady).toBe(true))
    act(() => reopened.result.current.starting.start())
    await waitFor(() => expect(reopened.result.current.starting.state.status).toBe('failed'))
    await act(async () => releaseOld(Response.json(mission)))
    expect(await listOperations(scopeA)).toHaveLength(1)
    expect(requestsTo(fetchMock, START)).toHaveLength(2)
  })

  it.each(['start', 'complete', 'reschedule'] as const)(
    'recusa conhecida no primeiro %s limpa somente sua operação',
    async (action) => {
      const route = action === 'start' ? START : action === 'complete' ? COMPLETE : RESCHEDULE
      routeFetch({
        [route]: () => Response.json({ code: 'operacao_reutilizada' }, { status: 409 }),
      })
      const hook = editor()
      await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
      act(() => {
        if (action === 'start') hook.result.current.starting.start()
        else if (action === 'complete') hook.result.current.completion.complete()
        else hook.result.current.rescheduling.reschedule(open.draft)
      })
      await waitFor(async () => {
        const state =
          action === 'start'
            ? hook.result.current.starting.state
            : action === 'complete'
              ? hook.result.current.completion.state
              : hook.result.current.rescheduling.state
        expect(state.status).toBe('failed')
        expect(await listOperations(scopeA)).toEqual([])
      })
    },
  )

  it('sucesso na conclusão não encerra o início desconhecido da mesma missão', async () => {
    const fetchMock = routeFetch({
      [START]: () => Promise.reject(new TypeError('offline')),
      [COMPLETE]: () => Response.json(mission),
    })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    act(() => hook.result.current.starting.start())
    await waitFor(() => expect(hook.result.current.starting.state.status).toBe('failed'))
    const original = await listOperations(scopeA)
    act(() => hook.result.current.completion.complete())
    await waitFor(() => expect(hook.result.current.completion.state.status).toBe('completed'))
    expect(await listOperations(scopeA)).toEqual(original)
    expect(new Headers(requestsTo(fetchMock, COMPLETE)[0]?.headers).get('X-Session-ID')).toBe('sa')
  })

  it('falha no settle conserva operação e retry mesmo após reabrir', async () => {
    routeFetch({ [COMPLETE]: () => Response.json(mission) })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    vi.spyOn(operationStorage, 'settleOperation').mockRejectedValueOnce(
      new Error('commit recusado'),
    )
    act(() => hook.result.current.completion.complete())
    await waitFor(() => expect(hook.result.current.completion.state.status).toBe('failed'))
    expect(await listOperations(scopeA)).toHaveLength(1)
    hook.unmount()
    const reopened = editor()
    await waitFor(() => expect(reopened.result.current.draftReady).toBe(true))
    expect(reopened.result.current.registry.isRetryPending(7)).toBe(true)
    act(() => reopened.result.current.completion.complete())
    await waitFor(() => expect(reopened.result.current.completion.state.status).toBe('completed'))
    expect(await listOperations(scopeA)).toEqual([])
  })

  it('falha no settle de uma recusa conhecida continua visível para recuperação local', async () => {
    routeFetch({ [START]: () => Response.json({ code: 'transicao_ilegal' }, { status: 409 }) })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    vi.spyOn(operationStorage, 'settleOperation').mockRejectedValueOnce(
      new Error('commit recusado'),
    )
    act(() => hook.result.current.starting.start())
    await waitFor(() => expect(hook.result.current.draftError).toBe('unavailable'))
    expect(await listOperations(scopeA)).toHaveLength(1)
  })

  it('reuso do mesmo ID entre ações da conta é recusado antes do segundo POST', async () => {
    vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000001')
    const fetchMock = routeFetch({
      [START]: () => Promise.reject(new TypeError('offline')),
      [COMPLETE]: () => Response.json(mission),
    })
    const hook = editor()
    await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
    act(() => hook.result.current.starting.start())
    await waitFor(() => expect(hook.result.current.starting.state.status).toBe('failed'))
    act(() => hook.result.current.completion.complete())
    await waitFor(() => expect(hook.result.current.draftError).toBe('operation_conflict'))
    expect(requestsTo(fetchMock, COMPLETE)).toHaveLength(0)
    expect(await listOperations(scopeA)).toHaveLength(1)
  })

  it.each(['complete', 'reschedule'] as const)(
    'retry recuperado de %s não limpa uma edição diferente já salva antes da recarga',
    async (action) => {
      const route = action === 'complete' ? COMPLETE : RESCHEDULE
      const fetchMock = routeFetch({
        [route]: (_init, call) =>
          call === 1 ? Promise.reject(new TypeError('offline')) : Response.json(mission),
      })
      const hook = editor()
      await waitFor(() => expect(hook.result.current.draftReady).toBe(true))
      act(() => {
        hook.result.current.registry.saveDraft(7, { text: 'Entreguei', link: '' })
        hook.result.current.registry.saveRescheduleDraft(7, open)
      })
      await act(() => hook.result.current.flushDraftWrites())
      act(() => {
        if (action === 'complete')
          hook.result.current.completion.complete({ text: 'Entreguei', link: '' })
        else hook.result.current.rescheduling.reschedule(open.draft)
      })
      await waitFor(() =>
        expect(
          (action === 'complete'
            ? hook.result.current.completion.state
            : hook.result.current.rescheduling.state
          ).status,
        ).toBe('failed'),
      )
      const newOpen = {
        ...open,
        draft: { civil: '2026-12-12T09:00', reason: 'dificuldade' as const },
      }
      act(() => {
        hook.result.current.registry.saveDraft(7, { text: 'Outra entrega em edição', link: '' })
        hook.result.current.registry.saveRescheduleDraft(7, newOpen)
      })
      await act(() => hook.result.current.flushDraftWrites())
      hook.unmount()
      const reopened = editor()
      await waitFor(() => expect(reopened.result.current.draftReady).toBe(true))
      act(() => {
        if (action === 'complete')
          reopened.result.current.completion.complete({ text: 'Outra entrega em edição', link: '' })
        else reopened.result.current.rescheduling.reschedule(newOpen.draft)
      })
      await waitFor(() =>
        expect(
          (action === 'complete'
            ? reopened.result.current.completion.state
            : reopened.result.current.rescheduling.state
          ).status,
        ).toBe(action === 'complete' ? 'completed' : 'rescheduled'),
      )
      expect(reopened.result.current.registry.draftFor(7).text).toBe('Outra entrega em edição')
      expect(reopened.result.current.registry.rescheduleDraftFor(7)).toEqual(newOpen)
      expect(jsonBody(requestsTo(fetchMock, route)[1]!)).toEqual(
        jsonBody(requestsTo(fetchMock, route)[0]!),
      )
    },
  )
})
