export interface InstallOptions {
  target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>
  navigator: {
    install?: () => Promise<unknown>
    standalone?: boolean
    userAgent?: string
    platform?: string
    maxTouchPoints?: number
  }
  media: Pick<MediaQueryList, 'matches' | 'addEventListener' | 'removeEventListener'>
}
export type InstallStatus = 'idle' | 'prompting' | 'accepted' | 'dismissed' | 'completed' | 'error'
export type InstallState = Readonly<{
  available: boolean
  installed: boolean
  status: InstallStatus
  iosSafari: boolean
}>
interface PromptEvent extends Event {
  prompt: () => Promise<unknown>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

/** iPhone, iPad ou iPod, em qualquer navegador. O iPad se apresenta como Mac, mas tem toque. */
export function isIosDevice(
  navigator: Pick<InstallOptions['navigator'], 'userAgent' | 'platform' | 'maxTouchPoints'>,
): boolean {
  return (
    /iP(?:hone|ad|od)/i.test(navigator.userAgent ?? '') ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1)
  )
}

function detectIosSafari(navigator: InstallOptions['navigator']): boolean {
  const ua = navigator.userAgent ?? ''
  return isIosDevice(navigator) && /Safari/i.test(ua) && !/(?:CriOS|FxiOS|EdgiOS|OPiOS)/i.test(ua)
}

/** Uma instância por documento, criada por P2 antes de oferecer a instalação. */
export class InstallController {
  private state: InstallState
  private listeners = new Set<() => void>()
  private pending: PromptEvent | null = null
  private busy = false
  private disposed = false
  private completed = false
  private readonly install: (() => Promise<unknown>) | null
  private readonly target: InstallOptions['target']
  private readonly media: InstallOptions['media']
  private readonly iosSafari: boolean

  constructor(options: InstallOptions) {
    this.target = options.target
    this.media = options.media
    const install = options.navigator.install
    this.install = typeof install === 'function' ? () => install.call(options.navigator) : null
    const installed = options.navigator.standalone === true || this.media.matches
    this.iosSafari = detectIosSafari(options.navigator)
    this.state = Object.freeze({
      available: !installed && this.install !== null,
      installed,
      status: 'idle',
      iosSafari: !installed && this.iosSafari,
    })
    this.target.addEventListener('beforeinstallprompt', this.onPrompt)
    this.target.addEventListener('appinstalled', this.onInstalled)
    this.media.addEventListener('change', this.onDisplayMode)
  }

  getSnapshot = (): InstallState => this.state
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private publish(status: InstallStatus) {
    if (this.disposed) return
    this.state = Object.freeze({
      installed: this.state.installed,
      available:
        !this.state.installed &&
        (this.busy || this.pending !== null || (this.install !== null && !this.completed)),
      status,
      iosSafari: !this.state.installed && this.iosSafari,
    })
    for (const listener of this.listeners) listener()
  }

  private onPrompt = (event: Event) => {
    const prompt = event as Partial<PromptEvent>
    if (
      this.state.installed ||
      typeof prompt.prompt !== 'function' ||
      prompt.userChoice === undefined
    )
      return
    event.preventDefault()
    this.pending = event as PromptEvent
    this.publish(this.busy ? 'prompting' : 'idle')
  }
  private onInstalled = () => {
    if (this.state.installed) return
    this.pending = null
    this.state = Object.freeze({ ...this.state, installed: true })
    this.publish('idle')
  }
  private onDisplayMode = () => {
    if (this.media.matches) this.onInstalled()
  }

  /** O comando nativo é chamado sincronamente no handler; só o resultado é aguardado. */
  requestInstall = async (): Promise<InstallStatus | 'unavailable'> => {
    if (this.disposed || this.busy || !this.state.available) return 'unavailable'
    this.busy = true
    const prompt = this.pending
    this.pending = null
    this.publish('prompting')
    if (this.disposed || this.state.installed) {
      this.busy = false
      return 'unavailable'
    }
    let result: InstallStatus
    try {
      if (this.install !== null) {
        await this.install()
        this.completed = true
        result = 'completed'
      } else {
        // available sem API nativa só é publicado com um evento capturado.
        await prompt!.prompt()
        const choice: unknown = await prompt!.userChoice
        if (
          typeof choice !== 'object' ||
          choice === null ||
          !('outcome' in choice) ||
          (choice.outcome !== 'accepted' && choice.outcome !== 'dismissed')
        ) {
          throw new Error('invalid install choice')
        }
        result = choice.outcome
      }
    } catch (error) {
      result =
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        error.name === 'AbortError'
          ? 'dismissed'
          : 'error'
    }
    this.busy = false
    this.publish(result)
    return result
  }

  dispose() {
    this.disposed = true
    this.pending = null
    this.listeners.clear()
    this.target.removeEventListener('beforeinstallprompt', this.onPrompt)
    this.target.removeEventListener('appinstalled', this.onInstalled)
    this.media.removeEventListener('change', this.onDisplayMode)
  }
}
