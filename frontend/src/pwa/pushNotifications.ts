import { APP_PATHS } from '../app/routes'
import { detectLocale, type Locale } from '../shared/i18n/locale'

export interface PushEvents {
  push: {
    readonly data: { text(): string } | null
    waitUntil(promise: Promise<unknown>): void
  }
  notificationclick: {
    readonly notification: { readonly data: unknown; close(): void }
    waitUntil(promise: Promise<unknown>): void
  }
}

/** O que o aviso usa do global do worker. */
export interface PushPort {
  readonly location: { readonly origin: string }
  readonly navigator: { readonly language: string }
  readonly registration: {
    showNotification(
      title: string,
      options: { body: string; icon: string; tag: string; renotify: boolean; data: unknown },
    ): Promise<unknown>
  }
  readonly clients: {
    matchAll(options: {
      type: 'window'
      includeUncontrolled: boolean
    }): Promise<readonly { readonly url: string; focus(): Promise<unknown> }[]>
    openWindow(path: string): Promise<unknown>
  }
  addEventListener<K extends keyof PushEvents>(
    type: K,
    listener: (event: PushEvents[K]) => void,
  ): void
}

const TITLE = 'Kairya'
const ICON = '/icons/icon-192.png'
const REMINDER_TAG = 'kairya-reminder'
const TEST_TAG = 'kairya-test'
const MAX_BODY_LENGTH = 200
const GENERIC_BODY: Record<Locale, string> = {
  'pt-BR': 'Há algo esperando por você no KairyaQuest.',
  en: 'Something is waiting for you in KairyaQuest.',
}

/** O campo de um valor sem formato garantido; `undefined` se ele não for objeto. */
function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[name]
    : undefined
}

function parseMessage(data: PushEvents['push']['data']): unknown {
  try {
    return JSON.parse(data?.text() ?? 'null') as unknown
  } catch {
    // Todo push mostra um aviso, mesmo ilegível: o WebKit revoga a inscrição de quem não mostra.
    return null
  }
}

/** O destino sai desta lista fixa: nada do que veio no push vira URL. */
function pathFor(target: unknown): string {
  return target === 'flashcards' ? APP_PATHS.flashcards : APP_PATHS.headquarters
}

/** Lista fechada, como o destino: o que veio no push só escolhe entre as duas. */
function tagFor(kind: unknown): string {
  return kind === 'test' ? TEST_TAG : REMINDER_TAG
}

/** Mostra o lembrete recebido e trata o toque nele. Não grava nada em cache. */
export function installPushNotifications(port: PushPort): void {
  function show(data: PushEvents['push']['data']): Promise<unknown> {
    const message = parseMessage(data)
    const body = field(message, 'body')
    return port.registration.showNotification(TITLE, {
      body:
        typeof body === 'string' && body.trim() !== ''
          ? Array.from(body).slice(0, MAX_BODY_LENGTH).join('')
          : GENERIC_BODY[detectLocale(port.navigator.language)],
      icon: ICON,
      // O servidor repete o envio quando a resposta se perde: o segundo substitui o
      // primeiro. `renotify` faz o lembrete de hoje avisar mesmo se o de ontem ficou lá.
      tag: tagFor(field(message, 'kind')),
      renotify: true,
      data: { target: field(message, 'target') },
    })
  }

  async function open(target: unknown): Promise<void> {
    const windows = await port.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const current = windows.find((client) => new URL(client.url).origin === port.location.origin)
    // Com o app aberto só traz a janela: navegar perderia o que o aluno estava fazendo.
    if (current) await current.focus()
    else await port.clients.openWindow(pathFor(target))
  }

  port.addEventListener('push', (event) => event.waitUntil(show(event.data)))
  port.addEventListener('notificationclick', (event) => {
    event.notification.close()
    event.waitUntil(open(field(event.notification.data, 'target')))
  })
}
