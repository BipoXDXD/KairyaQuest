// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { installPushNotifications, type PushEvents, type PushPort } from './pushNotifications'

const origin = 'https://study.test'

function harness(language = 'pt-BR') {
  const handlers: Partial<{ [K in keyof PushEvents]: (event: PushEvents[K]) => void }> = {}
  const shown: { title: string; body: string }[] = []
  const extras: { icon: string; tag: string; renotify: boolean; data: unknown }[] = []
  const tabs: { url: string; focus: () => Promise<unknown> }[] = []
  const windowQueries: unknown[] = []
  const openWindow = vi.fn(async (): Promise<unknown> => null)
  const close = vi.fn()
  const port: PushPort = {
    location: { origin },
    navigator: { language },
    registration: {
      showNotification: async (title, { body, ...rest }) => {
        shown.push({ title, body })
        extras.push(rest)
      },
    },
    clients: {
      matchAll: async (options) => {
        windowQueries.push(options)
        return tabs
      },
      openWindow,
    },
    addEventListener: (type, listener) => {
      Object.assign(handlers, { [type]: listener })
    },
  }
  installPushNotifications(port)

  async function settled(dispatch: (waitUntil: (promise: Promise<unknown>) => void) => void) {
    const pending: Promise<unknown>[] = []
    dispatch((promise) => pending.push(promise))
    // Sem `waitUntil`, o navegador pode encerrar o worker antes do fim.
    expect(pending).toHaveLength(1)
    await Promise.all(pending)
  }
  return {
    shown,
    extras,
    windowQueries,
    openWindow,
    close,
    openTab(path: string, tabOrigin = origin) {
      const tab = { url: tabOrigin + path, focus: vi.fn(async (): Promise<unknown> => undefined) }
      tabs.push(tab)
      return tab
    },
    push: (text: string | null) =>
      settled((waitUntil) =>
        handlers.push!({ data: text === null ? null : { text: () => text }, waitUntil }),
      ),
    click: (data: unknown) =>
      settled((waitUntil) =>
        handlers.notificationclick!({ notification: { data, close }, waitUntil }),
      ),
  }
}

const GENERIC = { title: 'Kairya', body: 'Há algo esperando por você no KairyaQuest.' }

describe('push', () => {
  it('mostra o texto recebido, com o ícone do app e o destino do toque', async () => {
    const worker = harness()
    await worker.push('{"body":"3 cartões para revisar hoje.","target":"flashcards"}')
    expect(worker.shown).toEqual([{ title: 'Kairya', body: '3 cartões para revisar hoje.' }])
    expect(worker.extras).toEqual([
      {
        icon: '/icons/icon-192.png',
        tag: 'kairya-reminder',
        renotify: true,
        data: { target: 'flashcards' },
      },
    ])
  })

  it.each([null, 'não é json', 'null', '[]', '{}', '{"body":7}', '{"body":""}', '{"body":"  "}'])(
    'mostra o texto genérico para %s',
    async (data) => {
      const worker = harness()
      await worker.push(data)
      expect(worker.shown).toEqual([GENERIC])
    },
  )

  it('usa o texto genérico em inglês quando o navegador não está em português', async () => {
    const worker = harness('es-ES')
    await worker.push(null)
    expect(worker.shown).toEqual([
      { title: 'Kairya', body: 'Something is waiting for you in KairyaQuest.' },
    ])
  })

  it.each([
    ['o teste', '{"body":"Teste","kind":"test"}', 'kairya-test'],
    ['o lembrete', '{"body":"Oi","kind":"reminder"}', 'kairya-reminder'],
    ['sem o campo', '{"body":"Oi"}', 'kairya-reminder'],
    ['um valor fora da lista', '{"body":"Oi","kind":"promo"}', 'kairya-reminder'],
    ['um nome herdado de objeto', '{"body":"Oi","kind":"constructor"}', 'kairya-reminder'],
    ['ilegível', 'não é json', 'kairya-reminder'],
  ])('%s troca só o aviso da mesma etiqueta', async (_name, data, tag) => {
    const worker = harness()
    await worker.push(data)
    expect(worker.extras[0].tag).toBe(tag)
  })

  it('corta o corpo em 200 caracteres sem partir um emoji', async () => {
    const worker = harness()
    await worker.push(JSON.stringify({ body: '🏮'.repeat(201) }))
    expect(worker.shown[0].body).toBe('🏮'.repeat(200))
  })
})

describe('notificationclick', () => {
  it('com o app aberto só foca, sem navegar', async () => {
    const worker = harness()
    const tab = worker.openTab('/campaigns')
    await worker.click({ target: 'flashcards' })
    expect(tab.focus).toHaveBeenCalledOnce()
    expect(worker.openWindow).not.toHaveBeenCalled()
    expect(worker.windowQueries).toEqual([{ type: 'window', includeUncontrolled: true }])
  })

  it.each([
    [{ target: 'flashcards' }, '/flashcards'],
    [{ target: 'headquarters' }, '/headquarters'],
    [{ target: 'https://evil.test/' }, '/headquarters'],
    [{ target: 'constructor' }, '/headquarters'],
    [{}, '/headquarters'],
    [null, '/headquarters'],
  ])('sem janela, %j abre %s', async (data, path) => {
    const worker = harness()
    await worker.click(data)
    expect(worker.openWindow).toHaveBeenCalledExactlyOnceWith(path)
  })

  it('ignora a janela de outra origem', async () => {
    const worker = harness()
    const foreign = worker.openTab('/headquarters', 'https://study.test.evil.test')
    await worker.click({ target: 'headquarters' })
    expect(foreign.focus).not.toHaveBeenCalled()
    expect(worker.openWindow).toHaveBeenCalledOnce()
  })

  it('fecha o aviso tocado', async () => {
    const worker = harness()
    await worker.click({ target: 'headquarters' })
    expect(worker.close).toHaveBeenCalledOnce()
  })
})
