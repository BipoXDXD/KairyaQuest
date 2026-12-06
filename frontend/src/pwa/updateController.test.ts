import { afterEach, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { MessageChannel as NativeMessageChannel } from 'node:worker_threads'
import type { SessionScope } from '../shared/types/account'
import { ActivityCoordinator } from './activityCoordinator'
import type {
  UpdateWorkerPort,
  UpdateRegistrationPort,
  UpdateContainerPort,
} from './registerWorker'
import { UpdateController, type UpdateControllerOptions } from './updateController'
import { openLocalDatabase } from '../shared/storage/localDatabase'
import { saveDraft, readDraft } from '../shared/storage/draftRepository'
import { prepareOperation, readOperation } from '../shared/storage/pendingOperations'
import { flushLocalWrites } from '../shared/storage/localSessionBridge'

class TestPort extends EventTarget {
  peer!: TestPort
  closed = false
  postMessage(data: unknown): void {
    void Promise.resolve().then(() => {
      if (!this.peer.closed) this.peer.dispatchEvent(new MessageEvent('message', { data }))
    })
  }
  start(): void {
    /* A fila é controlada pelas promises do teste. */
  }
  close(): void {
    this.closed = true
  }
}
const channel = (): MessageChannel => {
  const port1 = new TestPort(),
    port2 = new TestPort()
  port1.peer = port2
  port2.peer = port1
  return { port1, port2 } as unknown as MessageChannel
}
class Worker extends EventTarget implements UpdateWorkerPort {
  state: ServiceWorkerState = 'installed'
  buildReplies = true
  activationReplies = true
  activationPort: MessagePort | null = null
  buildPort: MessagePort | null = null
  requests: unknown[] = []
  postMessage(message: unknown, transfer: Transferable[]): void {
    if (transfer.length !== 1) throw new Error('Uma porta é obrigatória.')
    this.requests.push(message)
    const data = message as Record<string, unknown>
    const port = transfer[0] as MessagePort
    if (data.type === 'KAIRYAQUEST_GET_BUILD' && Object.keys(data).length === 1) {
      this.buildPort = port
      if (this.buildReplies) port.postMessage({ type: 'KAIRYAQUEST_BUILD', buildId: 'build-2' })
    } else if (
      data.type === 'KAIRYAQUEST_ACTIVATE_UPDATE' &&
      data.buildId === 'build-2' &&
      Object.keys(data).length === 2
    ) {
      this.activationPort = port
      if (this.activationReplies) this.replyActivation('activated')
    } else throw new Error('Contrato P4 inválido.')
  }
  replyActivation(result: 'activated' | 'busy'): void {
    this.activationPort!.postMessage({
      type: 'KAIRYAQUEST_UPDATE_RESULT',
      buildId: 'build-2',
      result,
    })
  }
}
class Registration extends EventTarget implements UpdateRegistrationPort {
  waiting: UpdateWorkerPort | null = null
  installing: UpdateWorkerPort | null = null
}
class Container extends EventTarget implements UpdateContainerPort {
  controller: UpdateWorkerPort | null = new Worker()
}
const scope: SessionScope = {
  accountId: 'a',
  sessionId: 's',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const controllers: UpdateController[] = []
function harness(overrides: Partial<UpdateControllerOptions> = {}) {
  const worker = new Worker(),
    registration = new Registration(),
    container = new Container()
  registration.waiting = worker
  const activity = new ActivityCoordinator()
  let currentScope: SessionScope | null = scope
  let reloads = 0
  const channels: MessageChannel[] = []
  const options = {
    registration,
    container,
    activity,
    getScope: () => currentScope,
    channel: () => {
      const value = channel()
      channels.push(value)
      return value
    },
    reload: () => {
      reloads++
    },
    timeoutMs: 1000,
    ...overrides,
  }
  const controller = new UpdateController(options)
  controllers.push(controller)
  return {
    worker,
    registration,
    container,
    activity,
    controller,
    channels,
    options,
    setScope(value: SessionScope | null) {
      currentScope = value
    },
    change(value: UpdateWorkerPort = worker) {
      container.controller = value
      container.dispatchEvent(new Event('controllerchange'))
    },
    get reloads() {
      return reloads
    },
  }
}
afterEach(() => {
  controllers.splice(0).forEach((controller) => controller.dispose())
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('sem waiting não atualiza; busy capturado e atividade atual impedem até identificação', async () => {
  const h = harness()
  h.registration.waiting = null
  expect(
    await h.controller.requestUpdate({ scope, busy: false, flush: async () => undefined }),
  ).toBe('no-update')
  h.registration.waiting = h.worker
  expect(
    await h.controller.requestUpdate({ scope, busy: true, flush: async () => undefined }),
  ).toBe('busy')
  const finish = h.activity.tryStart()!
  expect(
    await h.controller.requestUpdate({ scope, busy: false, flush: async () => undefined }),
  ).toBe('busy')
  finish()
  expect(h.worker.requests).toEqual([])
  expect(h.reloads).toBe(0)
})
it('falha de flush nunca envia ACTIVATE ou recarrega', async () => {
  const h = harness()
  expect(
    await h.controller.requestUpdate({
      scope,
      busy: false,
      flush: async () => {
        throw new Error('quota')
      },
    }),
  ).toBe('save-failed')
  expect(h.worker.requests).toEqual([{ type: 'KAIRYAQUEST_GET_BUILD' }])
  expect(h.activity.getSnapshot().frozen).toBe(false)
  expect(h.reloads).toBe(0)
})
it('início e fim de atividade durante flush continuam bloqueando ativação', async () => {
  const h = harness()
  expect(
    await h.controller.requestUpdate({
      scope,
      busy: false,
      flush: async () => {
        const finish = h.activity.tryStart()!
        finish()
      },
    }),
  ).toBe('busy')
  expect(h.activity.getSnapshot().busy).toBe(false)
  expect(h.worker.requests).toEqual([{ type: 'KAIRYAQUEST_GET_BUILD' }])
  expect(h.reloads).toBe(0)
})
it('só uma ação aprovada recarrega após controller esperado; clique e eventos duplicados não repetem flush/reload', async () => {
  const h = harness()
  h.change(new Worker())
  expect(h.reloads).toBe(0)
  let flushes = 0
  const input = {
    scope,
    busy: false,
    flush: async () => {
      flushes++
    },
  }
  const first = h.controller.requestUpdate(input)
  expect(h.controller.requestUpdate(input)).toBe(first)
  await vi.waitFor(() => expect(h.worker.activationPort).not.toBeNull())
  expect(h.activity.tryStart()).toBeNull()
  h.change(new Worker())
  expect(h.reloads).toBe(0)
  h.change()
  expect(await first).toBe('activated')
  h.change()
  h.change()
  expect(h.reloads).toBe(1)
  expect(flushes).toBe(1)
  expect(h.worker.requests).toEqual([
    { type: 'KAIRYAQUEST_GET_BUILD' },
    { type: 'KAIRYAQUEST_ACTIVATE_UPDATE', buildId: 'build-2' },
  ])
})
it('timeout desarma reload antes de liberar novos inícios e ignora ativação tardia', async () => {
  vi.useFakeTimers()
  const h = harness()
  h.worker.activationReplies = false
  const pending = h.controller.requestUpdate({ scope, busy: false, flush: async () => undefined })
  const rejection = pending.catch((error: unknown) => error)
  await vi.waitFor(() => expect(h.worker.activationPort).not.toBeNull())
  expect(h.activity.tryStart()).toBeNull()
  await vi.advanceTimersByTimeAsync(1000)
  expect(await rejection).toMatchObject({ code: 'message-timeout' })
  const finish = h.activity.tryStart()
  expect(finish).not.toBeNull()
  h.worker.replyActivation('activated')
  h.change()
  await Promise.resolve()
  expect(h.reloads).toBe(0)
  expect(h.activity.getSnapshot().busy).toBe(true)
  finish!()
})

it('edição admitida durante flush persiste; gesto após freeze é recusado sem perder texto nem unknown', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const db = await openLocalDatabase()
  await db.activateSession(scope)
  const unknown = {
    ownerId: 'a',
    kind: 'evidence' as const,
    resourceKey: 'm',
    operationId: 'unknown-id',
    requestBody: { evidence: 'literal preservado' },
    fingerprint: 'fp',
    state: 'unknown' as const,
    createdAt: '2026-12-05T00:00:00Z',
  }
  await prepareOperation(scope, unknown)
  const h = harness()
  const codec = { decode: (value: unknown) => value, encode: (value: unknown) => value }
  const input = {
    kind: 'tutor-message' as const,
    resourceKey: 'editor',
    payload: '',
    updatedAt: '2026-12-05T00:00:00Z',
    expiresAt: '2027-01-04T00:00:00Z',
  }
  let text = '',
    revision: number | null = null
  let pending: Promise<unknown> = Promise.resolve()
  const edit = (value: string): boolean => {
    const finish = h.activity.tryStart()
    if (finish === null) return false
    try {
      text = value
      pending = saveDraft(scope, { ...input, payload: value }, revision, codec).then((saved) => {
        revision = saved.revision
      })
      return true
    } finally {
      finish()
    }
  }
  try {
    expect(edit('antes')).toBe(true)
    await pending
    const result = await h.controller.requestUpdate({
      scope,
      busy: false,
      flush: async () => {
        const draining = flushLocalWrites(scope, db)
        expect(edit('texto aceito durante flush')).toBe(true)
        await draining
        await pending
      },
    })
    expect(result).toBe('busy')
    expect((await readDraft(scope, 'editor', codec))?.payload).toBe('texto aceito durante flush')
    expect(await readOperation(scope, 'unknown-id')).toEqual(unknown)
    expect(h.worker.requests).toEqual([{ type: 'KAIRYAQUEST_GET_BUILD' }])
    expect(h.reloads).toBe(0)
    const updating = h.controller
      .requestUpdate({ scope, busy: false, flush: () => flushLocalWrites(scope, db) })
      .catch((error: unknown) => error)
    await vi.waitFor(() => expect(h.worker.activationPort).not.toBeNull())
    expect(edit('gesto não admitido')).toBe(false)
    expect(text).toBe('texto aceito durante flush')
    expect((await readDraft(scope, 'editor', codec))?.payload).toBe('texto aceito durante flush')
    h.change()
    expect(await updating).toBe('activated')
    expect(h.reloads).toBe(1)
    expect(await readOperation(scope, 'unknown-id')).toEqual(unknown)
    expect(h.activity.tryStart()).toBeNull()
  } finally {
    db.close()
  }
})

it('controllerchange pode chegar antes do ACK sem antecipar ou duplicar reload', async () => {
  const h = harness()
  h.worker.activationReplies = false
  const pending = h.controller.requestUpdate({ scope, busy: false, flush: async () => undefined })
  await vi.waitFor(() => expect(h.worker.activationPort).not.toBeNull())
  h.change()
  expect(h.reloads).toBe(0)
  h.worker.replyActivation('activated')
  expect(await pending).toBe('activated')
  expect(h.reloads).toBe(1)
})

it('busy do worker libera admissão e mantém zero reload mesmo com controllerchange posterior', async () => {
  const h = harness()
  h.worker.activationReplies = false
  const pending = h.controller.requestUpdate({ scope, busy: false, flush: async () => undefined })
  await vi.waitFor(() => expect(h.worker.activationPort).not.toBeNull())
  h.worker.replyActivation('busy')
  expect(await pending).toBe('busy')
  expect(h.controller.getSnapshot()).toMatchObject({ status: 'busy', reason: 'other-windows' })
  const finish = h.activity.tryStart()
  expect(finish).not.toBeNull()
  h.change()
  expect(h.reloads).toBe(0)
  finish!()
})

it('captura as portas do construtor antes de await, sem transferir proteção a outro coordenador', async () => {
  const h = harness()
  h.options.activity = new ActivityCoordinator()
  const finish = h.activity.tryStart()!
  let complete = false
  const pending = h.controller
    .requestUpdate({ scope, busy: false, flush: async () => undefined })
    .then(
      (value) => {
        complete = true
        return value
      },
      (error) => {
        complete = true
        return error as unknown
      },
    )
  await vi.waitFor(() => expect(complete || h.worker.activationPort !== null).toBe(true))
  if (h.worker.activationPort !== null) h.change()
  expect(await pending).toBe('busy')
  expect(h.worker.requests).toEqual([])
  expect(h.reloads).toBe(0)
  finish()
})

it('mudança de scope no anúncio de ativação é recusada antes do comando', async () => {
  const h = harness()
  h.controller.subscribe(() => {
    if (h.controller.getSnapshot().status === 'activating') h.setScope(null)
  })
  let complete = false
  const pending = h.controller
    .requestUpdate({ scope, busy: false, flush: async () => undefined })
    .then(
      (value) => {
        complete = true
        return value
      },
      (error) => {
        complete = true
        return error as unknown
      },
    )
  await vi.waitFor(() => expect(complete || h.worker.activationPort !== null).toBe(true))
  if (h.worker.activationPort !== null) h.change()
  expect(await pending).toBe('busy')
  expect(h.worker.requests).toEqual([{ type: 'KAIRYAQUEST_GET_BUILD' }])
  expect(h.reloads).toBe(0)
  const finish = h.activity.tryStart()
  expect(finish).not.toBeNull()
  finish!()
})

it.each([
  0,
  null,
  [],
  { type: 'wrong', buildId: 'build-2' },
  { type: 'KAIRYAQUEST_BUILD', buildId: 2 },
  { type: 'KAIRYAQUEST_BUILD', buildId: '' },
  { type: 'KAIRYAQUEST_BUILD', buildId: 'Bad!' },
  { type: 'KAIRYAQUEST_BUILD', buildId: 'build-2', extra: true },
])('BUILD malformado é recusado sem ativação %#', async (value) => {
  const h = harness()
  h.worker.buildReplies = false
  const result = h.controller
    .requestUpdate({ scope, busy: false, flush: async () => undefined })
    .catch((error: unknown) => error)
  await vi.waitFor(() => expect(h.worker.buildPort).not.toBeNull())
  h.worker.buildPort!.postMessage(value)
  expect(await result).toMatchObject({ code: 'invalid-response' })
  expect(h.worker.activationPort).toBeNull()
  expect(h.reloads).toBe(0)
})

it.each([
  { type: 'wrong', buildId: 'build-2', result: 'activated' },
  { type: 'KAIRYAQUEST_UPDATE_RESULT', buildId: 'other', result: 'activated' },
  { type: 'KAIRYAQUEST_UPDATE_RESULT', buildId: 'build-2', result: 'unknown' },
  { type: 'KAIRYAQUEST_UPDATE_RESULT', buildId: 'build-2', result: 'activated', extra: true },
])('ACK malformado não anuncia sucesso e libera admissão %#', async (value) => {
  const h = harness()
  h.worker.activationReplies = false
  const result = h.controller
    .requestUpdate({ scope, busy: false, flush: async () => undefined })
    .catch((error: unknown) => error)
  await vi.waitFor(() => expect(h.worker.activationPort).not.toBeNull())
  h.worker.activationPort!.postMessage(value)
  expect(await result).toMatchObject({ code: 'invalid-response' })
  expect(h.activity.getSnapshot().frozen).toBe(false)
  h.change()
  expect(h.reloads).toBe(0)
})

it.each([
  null,
  { ...scope, accountId: 'b' },
  { ...scope, sessionId: 'other' },
  { ...scope, epoch: 2 },
  { ...scope, offlineUntil: '2034-01-01T00:00:00Z' },
])('scope atual divergente recusa antes da identificação %#', async (current) => {
  const h = harness()
  h.setScope(current)
  expect(
    await h.controller.requestUpdate({ scope, busy: false, flush: async () => undefined }),
  ).toBe('busy')
  expect(h.worker.requests).toEqual([])
  expect(h.reloads).toBe(0)
})

it('atualização anônima também exige ação e controller esperado', async () => {
  const h = harness()
  expect(
    await h.controller.requestUpdate({ scope: null, busy: false, flush: async () => undefined }),
  ).toBe('busy')
  h.setScope(null)
  const pending = h.controller.requestUpdate({
    scope: null,
    busy: false,
    flush: async () => undefined,
  })
  await vi.waitFor(() => expect(h.worker.activationPort).not.toBeNull())
  h.change()
  expect(await pending).toBe('activated')
  expect(h.reloads).toBe(1)
})

it.each(['activity', 'scope', 'worker'] as const)(
  'mudança durante GET_BUILD impede flush/ativação: %s',
  async (mode) => {
    const h = harness()
    h.worker.buildReplies = false
    let flushes = 0
    const result = h.controller.requestUpdate({
      scope,
      busy: false,
      flush: async () => {
        flushes++
      },
    })
    await vi.waitFor(() => expect(h.worker.buildPort).not.toBeNull())
    if (mode === 'activity') {
      const finish = h.activity.tryStart()!
      finish()
    }
    if (mode === 'scope') h.setScope(null)
    if (mode === 'worker') {
      h.registration.waiting = new Worker()
      h.registration.dispatchEvent(new Event('updatefound'))
    }
    h.worker.buildPort!.postMessage({ type: 'KAIRYAQUEST_BUILD', buildId: 'build-2' })
    expect(await result).toBe(mode === 'worker' ? 'no-update' : 'busy')
    expect(flushes).toBe(0)
    expect(h.worker.activationPort).toBeNull()
    expect(h.reloads).toBe(0)
  },
)

it.each(['scope', 'worker', 'freeze', 'freeze-scope'] as const)(
  'mudança após identificação e antes do comando recusa: %s',
  async (mode) => {
    const h = harness()
    let finish: (() => void) | null = null
    if (mode === 'freeze') {
      const freeze = h.activity.tryFreeze.bind(h.activity)
      vi.spyOn(h.activity, 'tryFreeze').mockImplementationOnce((revision) => {
        finish = h.activity.tryStart()
        return freeze(revision)
      })
    }
    if (mode === 'freeze-scope')
      h.activity.subscribe(() => {
        if (h.activity.getSnapshot().frozen) h.setScope(null)
      })
    const result = await h.controller.requestUpdate({
      scope,
      busy: false,
      flush: async () => {
        if (mode === 'scope') h.setScope(null)
        if (mode === 'worker') {
          h.registration.waiting = null
          h.registration.dispatchEvent(new Event('updatefound'))
        }
      },
    })
    expect(result).toBe(mode === 'worker' ? 'no-update' : 'busy')
    expect(h.worker.activationPort).toBeNull()
    expect(h.reloads).toBe(0)
    ;(finish as (() => void) | null)?.()
  },
)

it('controller que não chega causa erro explícito e evento tardio não recarrega', async () => {
  vi.useFakeTimers()
  const h = harness()
  const result = h.controller
    .requestUpdate({ scope, busy: false, flush: async () => undefined })
    .catch((error: unknown) => error)
  await vi.waitFor(() => expect(h.worker.activationPort).not.toBeNull())
  await vi.advanceTimersByTimeAsync(1000)
  expect(await result).toMatchObject({ code: 'controller-timeout' })
  expect(h.activity.getSnapshot().frozen).toBe(false)
  h.change()
  expect(h.reloads).toBe(0)
})

it.each(['post', 'decode'] as const)(
  'falha de comunicação não ativa nem bloqueia uso posterior: %s',
  async (mode) => {
    const h = harness()
    if (mode === 'post')
      vi.spyOn(h.worker, 'postMessage').mockImplementationOnce(() => {
        throw new Error('DataClone')
      })
    else h.worker.buildReplies = false
    const result = h.controller
      .requestUpdate({ scope, busy: false, flush: async () => undefined })
      .catch((error: unknown) => error)
    if (mode === 'decode') {
      await vi.waitFor(() => expect(h.worker.buildPort).not.toBeNull())
      h.channels[0].port1.dispatchEvent(new Event('messageerror'))
    }
    expect(await result).toMatchObject({ code: 'message-failed' })
    expect(h.reloads).toBe(0)
    expect(h.activity.getSnapshot().frozen).toBe(false)
  },
)

it.each(['identify', 'change'] as const)(
  'dispose cancela espera e nunca recarrega: %s',
  async (phase) => {
    const h = harness()
    if (phase === 'identify') h.worker.buildReplies = false
    const result = h.controller
      .requestUpdate({ scope, busy: false, flush: async () => undefined })
      .catch((error: unknown) => error)
    await vi.waitFor(() =>
      expect(phase === 'identify' ? h.worker.buildPort : h.worker.activationPort).not.toBeNull(),
    )
    await Promise.resolve()
    await Promise.resolve()
    h.controller.dispose()
    h.controller.dispose()
    expect(await result).toMatchObject({ code: 'disposed' })
    await expect(
      h.controller.requestUpdate({ scope, busy: false, flush: async () => undefined }),
    ).rejects.toMatchObject({ code: 'disposed' })
    h.change()
    expect(h.reloads).toBe(0)
    expect(h.activity.getSnapshot().frozen).toBe(false)
  },
)

it('falhas de scope e reload são explícitas; adaptadores nativos têm caminho sem dependência nova', async () => {
  const badScope = harness({
    getScope: () => {
      throw new Error('scope indisponível')
    },
  })
  await expect(
    badScope.controller.requestUpdate({ scope, busy: false, flush: async () => undefined }),
  ).rejects.toMatchObject({ code: 'update-failed' })
  const badReload = harness({
    reload: () => {
      throw new Error('reload bloqueado')
    },
  })
  const failed = badReload.controller
    .requestUpdate({ scope, busy: false, flush: async () => undefined })
    .catch((error: unknown) => error)
  await vi.waitFor(() => expect(badReload.worker.activationPort).not.toBeNull())
  badReload.change()
  expect(await failed).toMatchObject({ code: 'reload-failed' })
  expect(badReload.activity.getSnapshot().frozen).toBe(false)
  vi.stubGlobal('MessageChannel', NativeMessageChannel)
  let reloads = 0
  vi.stubGlobal('window', {
    location: {
      reload: () => {
        reloads++
      },
    },
  })
  const native = harness({ channel: undefined, reload: undefined, timeoutMs: undefined })
  const updated = native.controller.requestUpdate({
    scope,
    busy: false,
    flush: async () => undefined,
  })
  await vi.waitFor(() => expect(native.worker.activationPort).not.toBeNull())
  native.change()
  expect(await updated).toBe('activated')
  expect(reloads).toBe(1)
})

it('reentrada de assinante não duplica pedido; erro de assinante não enfraquece a barreira', async () => {
  const h = harness()
  const phases: string[] = []
  const initial = h.controller.getSnapshot()
  expect(h.controller.getSnapshot()).toBe(initial)
  let duplicate: Promise<unknown> | undefined
  const input = { scope, busy: false, flush: async () => undefined }
  h.controller.subscribe(() => {
    throw new Error('assinante')
  })
  const stop = h.controller.subscribe(() => {
    const status = h.controller.getSnapshot().status
    phases.push(status)
    if (status === 'checking') duplicate = h.controller.requestUpdate(input)
  })
  const first = h.controller.requestUpdate(input)
  await vi.waitFor(() => expect(h.worker.activationPort).not.toBeNull())
  expect(duplicate).toBe(first)
  h.change()
  expect(await first).toBe('activated')
  expect(phases).toEqual(['checking', 'saving', 'activating', 'activated'])
  stop()
  stop()
  expect(initial.status).toBe('available')
  expect(h.reloads).toBe(1)
})

it.each(['initial', 'identify', 'flush'] as const)(
  'worker redundante não é ativado: %s',
  async (phase) => {
    const h = harness()
    if (phase === 'initial') h.worker.state = 'redundant'
    if (phase === 'identify') h.worker.buildReplies = false
    const result = h.controller.requestUpdate({
      scope,
      busy: false,
      flush: async () => {
        if (phase === 'flush') h.worker.state = 'redundant'
      },
    })
    if (phase === 'identify') {
      await vi.waitFor(() => expect(h.worker.buildPort).not.toBeNull())
      h.worker.state = 'redundant'
      h.worker.buildPort!.postMessage({ type: 'KAIRYAQUEST_BUILD', buildId: 'build-2' })
    }
    expect(await result).toBe('no-update')
    expect(h.worker.activationPort).toBeNull()
    expect(h.reloads).toBe(0)
  },
)

it.each(['scope', 'released', 'busy', 'revision', 'controller'] as const)(
  'revalida autorização imediatamente antes do reload: %s',
  async (mode) => {
    const h = harness()
    const result = h.controller.requestUpdate({ scope, busy: false, flush: async () => undefined })
    await vi.waitFor(() => expect(h.worker.activationPort).not.toBeNull())
    if (mode === 'scope') h.setScope(null)
    if (mode === 'released' || mode === 'busy' || mode === 'revision') {
      const snapshot = h.activity.getSnapshot()
      vi.spyOn(h.activity, 'getSnapshot').mockReturnValue({
        ...snapshot,
        frozen: mode !== 'released',
        busy: mode === 'busy',
        revision: mode === 'revision' ? snapshot.revision + 1 : snapshot.revision,
      })
    }
    h.change()
    if (mode === 'controller') h.change(new Worker())
    expect(await result).toBe(mode === 'controller' ? 'no-update' : 'busy')
    expect(h.reloads).toBe(0)
  },
)

it('dispose reentrante na fábrica do canal impede até postMessage', async () => {
  const h = harness({
    channel: () => {
      h.controller.dispose()
      return channel()
    },
  })
  await expect(
    h.controller.requestUpdate({ scope, busy: false, flush: async () => undefined }),
  ).rejects.toMatchObject({ code: 'disposed' })
  expect(h.worker.requests).toEqual([])
  expect(h.reloads).toBe(0)
})

it('dispose durante leitura do controller não deixa promessa pendente nem permite reload', async () => {
  const h = harness()
  h.worker.activationReplies = false
  const result = h.controller
    .requestUpdate({ scope, busy: false, flush: async () => undefined })
    .catch((error: unknown) => error)
  await vi.waitFor(() => expect(h.worker.activationPort).not.toBeNull())
  Object.defineProperty(h.container, 'controller', {
    get: () => {
      h.controller.dispose()
      return null
    },
  })
  h.worker.replyActivation('activated')
  expect(await result).toMatchObject({ code: 'disposed' })
  expect(h.reloads).toBe(0)
})

it('dispose antes do primeiro await não inicia descoberta; dispose após reload mantém admissão fechada até unload', async () => {
  const canceled = harness()
  const result = canceled.controller
    .requestUpdate({ scope, busy: false, flush: async () => undefined })
    .catch((error: unknown) => error)
  canceled.controller.dispose()
  expect(await result).toMatchObject({ code: 'disposed' })
  expect(canceled.worker.requests).toEqual([])
  const success = harness()
  success.controller.subscribe(() => {
    if (success.controller.getSnapshot().status === 'activated') success.controller.dispose()
  })
  const updated = success.controller.requestUpdate({
    scope,
    busy: false,
    flush: async () => undefined,
  })
  await vi.waitFor(() => expect(success.worker.activationPort).not.toBeNull())
  success.change()
  expect(await updated).toBe('activated')
  expect(success.activity.tryStart()).toBeNull()
  expect(success.reloads).toBe(1)
})

it('descoberta durante uma tentativa não substitui seu progresso por aviso duplicado', async () => {
  const h = harness()
  h.worker.buildReplies = false
  const result = h.controller.requestUpdate({ scope, busy: false, flush: async () => undefined })
  await vi.waitFor(() => expect(h.worker.buildPort).not.toBeNull())
  h.registration.waiting = null
  h.registration.dispatchEvent(new Event('updatefound'))
  expect(h.controller.getSnapshot().status).toBe('checking')
  h.worker.buildPort!.postMessage({ type: 'KAIRYAQUEST_BUILD', buildId: 'build-2' })
  expect(await result).toBe('no-update')
  expect(h.reloads).toBe(0)
  expect(h.worker.activationPort).toBeNull()
})

it.each(['replaced', 'redundant'] as const)(
  'revalida candidato após anúncio síncrono, antes do comando: %s',
  async (change) => {
    const h = harness()
    h.controller.subscribe(() => {
      if (h.controller.getSnapshot().status !== 'activating') return
      if (change === 'replaced') h.registration.waiting = new Worker()
      else h.worker.state = 'redundant'
    })
    let done = false
    const pending = h.controller
      .requestUpdate({ scope, busy: false, flush: async () => undefined })
      .then((result) => {
        done = true
        return result
      })
    await vi.waitFor(() => expect(done || h.worker.activationPort !== null).toBe(true))
    if (h.worker.activationPort !== null) h.change()
    expect(await pending).toBe('no-update')
    expect(h.worker.activationPort).toBeNull()
    expect(h.activity.getSnapshot().frozen).toBe(false)
    expect(h.reloads).toBe(0)
  },
)
