import { describe, expect, it } from 'vitest'
import { InstallController, type InstallOptions } from './installController'

class PromptEvent extends Event {
  calls = 0
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
  choose!: (choice: { outcome: 'accepted' | 'dismissed' }) => void
  constructor() {
    super('beforeinstallprompt', { cancelable: true })
    this.userChoice = new Promise((resolve) => {
      this.choose = resolve
    })
  }
  prompt = () => {
    this.calls++
    return Promise.resolve()
  }
}

function setup(navigator: InstallOptions['navigator'] = {}) {
  const target = new EventTarget()
  const media = Object.assign(new EventTarget(), { matches: false })
  const controller = new InstallController({ target, navigator, media })
  return { controller, target, media }
}

describe('instalação por consentimento do navegador', () => {
  it('publica snapshots estáveis e permite retirar assinatura sem instalar', () => {
    const { controller, target } = setup()
    const initial = controller.getSnapshot()
    expect(controller.getSnapshot()).toBe(initial)
    const states: boolean[] = []
    const unsubscribe = controller.subscribe(() => states.push(controller.getSnapshot().available))
    target.dispatchEvent(new Event('beforeinstallprompt'))
    expect(controller.getSnapshot()).toBe(initial)
    target.dispatchEvent(new PromptEvent())
    expect(states).toEqual([true])
    unsubscribe()
    target.dispatchEvent(new Event('appinstalled'))
    expect(states).toEqual([true])
    expect(controller.getSnapshot().installed).toBe(true)
    controller.dispose()
  })

  it.each(['standalone', 'safari'] as const)(
    'já aberto como app não oferece instalar (%s)',
    async (mode) => {
      let calls = 0
      const target = new EventTarget()
      const media = Object.assign(new EventTarget(), { matches: mode === 'standalone' })
      const controller = new InstallController({
        target,
        media,
        navigator: {
          standalone: mode === 'safari',
          install: async () => {
            calls++
          },
        },
      })
      expect(controller.getSnapshot()).toMatchObject({ installed: true, available: false })
      target.dispatchEvent(new PromptEvent())
      expect(await controller.requestInstall()).toBe('unavailable')
      expect(calls).toBe(0)
      controller.dispose()
    },
  )

  it('acompanha modo standalone sem depender do nome do navegador', () => {
    const { controller, media } = setup()
    const before = controller.getSnapshot()
    media.dispatchEvent(new Event('change'))
    expect(controller.getSnapshot()).toBe(before)
    media.matches = true
    media.dispatchEvent(new Event('change'))
    expect(controller.getSnapshot()).toMatchObject({ installed: true, available: false })
    controller.dispose()
  })

  it('evento appinstalled duplicado não publica uma instalação nova', () => {
    const { controller, target } = setup()
    const states: boolean[] = []
    controller.subscribe(() => states.push(controller.getSnapshot().installed))
    target.dispatchEvent(new Event('appinstalled'))
    const installed = controller.getSnapshot()
    target.dispatchEvent(new Event('appinstalled'))
    expect(controller.getSnapshot()).toBe(installed)
    expect(states).toEqual([true])
    controller.dispose()
  })

  it.each(['AbortError', 'DataError'])(
    'expõe %s sem anunciar sucesso e permite tentar API moderna de novo',
    async (name) => {
      const { controller } = setup({
        install: async () => {
          throw new DOMException('synthetic', name)
        },
      })
      expect(await controller.requestInstall()).toBe(name === 'AbortError' ? 'dismissed' : 'error')
      expect(controller.getSnapshot()).toMatchObject({
        installed: false,
        available: true,
        status: name === 'AbortError' ? 'dismissed' : 'error',
      })
      controller.dispose()
    },
  )

  it('falha síncrona de prompt consome evento e oferece instruções sem botão inoperante', async () => {
    const { controller, target } = setup()
    const event = new PromptEvent()
    event.prompt = () => {
      throw new Error('synthetic')
    }
    target.dispatchEvent(event)
    expect(await controller.requestInstall()).toBe('error')
    expect(controller.getSnapshot()).toMatchObject({
      installed: false,
      available: false,
      status: 'error',
    })
    controller.dispose()
  })

  it('evento novo recebido durante o prompt fica disponível após a escolha anterior', async () => {
    const { controller, target } = setup()
    const first = new PromptEvent()
    const next = new PromptEvent()
    target.dispatchEvent(first)
    const result = controller.requestInstall()
    target.dispatchEvent(next)
    first.choose({ outcome: 'dismissed' })
    expect(await result).toBe('dismissed')
    expect(controller.getSnapshot().available).toBe(true)
    const result2 = controller.requestInstall()
    next.choose({ outcome: 'accepted' })
    expect(await result2).toBe('accepted')
    expect(next.calls).toBe(1)
    controller.dispose()
  })

  it('dispose remove listeners e resposta tardia não publica nem inicia outra ação', async () => {
    let finish!: () => void
    const { controller, target, media } = setup({
      install: () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    })
    let updates = 0
    controller.subscribe(() => {
      updates++
    })
    const result = controller.requestInstall()
    controller.dispose()
    controller.dispose()
    const after = controller.getSnapshot()
    const count = updates
    expect(typeof finish).toBe('function')
    finish()
    await result
    target.dispatchEvent(new PromptEvent())
    target.dispatchEvent(new Event('appinstalled'))
    media.matches = true
    media.dispatchEvent(new Event('change'))
    expect(controller.getSnapshot()).toBe(after)
    expect(updates).toBe(count)
    expect(await controller.requestInstall()).toBe('unavailable')
  })

  it.each(['dispose', 'installed'] as const)(
    'observador %s durante preparação impede abertura de prompt obsoleto',
    async (effect) => {
      let calls = 0
      const { controller, target } = setup({
        install: async () => {
          calls++
        },
      })
      controller.subscribe(() => {
        if (controller.getSnapshot().status === 'prompting') {
          if (effect === 'dispose') controller.dispose()
          else target.dispatchEvent(new Event('appinstalled'))
        }
      })
      expect(await controller.requestInstall()).toBe('unavailable')
      expect(calls).toBe(0)
      controller.dispose()
    },
  )

  it('escolha fora do contrato nunca anuncia aceitação', async () => {
    const { controller, target } = setup()
    const event = new PromptEvent()
    target.dispatchEvent(event)
    const result = controller.requestInstall()
    event.choose({ outcome: 'invalid' as 'accepted' })
    expect(await result).toBe('error')
    expect(controller.getSnapshot()).toMatchObject({
      status: 'error',
      installed: false,
      available: false,
    })
    controller.dispose()
  })
  it('não oferece botão nem dispara instalação sem mecanismo disponível', async () => {
    const { controller } = setup()
    expect(controller.getSnapshot()).toMatchObject({
      available: false,
      installed: false,
      status: 'idle',
    })
    expect(await controller.requestInstall()).toBe('unavailable')
    controller.dispose()
  })

  it('captura evento single-use sem prompt automático e chama somente no gesto explícito', async () => {
    const { controller, target } = setup()
    const event = new PromptEvent()
    target.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(event.calls).toBe(0)
    expect(controller.getSnapshot().available).toBe(true)
    const result = controller.requestInstall()
    expect(event.calls).toBe(1)
    expect(controller.getSnapshot().status).toBe('prompting')
    expect(await controller.requestInstall()).toBe('unavailable')
    event.choose({ outcome: 'accepted' })
    expect(await result).toBe('accepted')
    expect(controller.getSnapshot()).toMatchObject({
      available: false,
      installed: false,
      status: 'accepted',
    })
    expect(await controller.requestInstall()).toBe('unavailable')
    expect(event.calls).toBe(1)
    target.dispatchEvent(new Event('appinstalled'))
    expect(controller.getSnapshot().installed).toBe(true)
    controller.dispose()
  })

  it('prefere a API moderna e a invoca antes de ceder a microtask', async () => {
    let calls = 0
    let finish!: () => void
    const platform = {
      install() {
        expect(this).toBe(platform)
        calls++
        return new Promise<void>((resolve) => {
          finish = resolve
        })
      },
    }
    const { controller, target } = setup(platform)
    const fallback = new PromptEvent()
    target.dispatchEvent(fallback)
    expect(controller.getSnapshot().available).toBe(true)
    const result = controller.requestInstall()
    expect(calls).toBe(1)
    expect(fallback.calls).toBe(0)
    finish()
    expect(await result).toBe('completed')
    expect(controller.getSnapshot()).toMatchObject({
      available: false,
      installed: false,
      status: 'completed',
    })
    controller.dispose()
  })

  it('cancelar o prompt não anuncia instalação e requer outro evento para nova tentativa', async () => {
    const { controller, target } = setup()
    const event = new PromptEvent()
    target.dispatchEvent(event)
    const result = controller.requestInstall()
    event.choose({ outcome: 'dismissed' })
    expect(await result).toBe('dismissed')
    expect(controller.getSnapshot()).toMatchObject({
      installed: false,
      available: false,
      status: 'dismissed',
    })
    target.dispatchEvent(new PromptEvent())
    expect(controller.getSnapshot().available).toBe(true)
    controller.dispose()
  })

  it('detecta iOS Safari não-standalone e exclui standalone ou outros navegadores iOS', () => {
    const iosSafari = setup({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    })
    expect(iosSafari.controller.getSnapshot().iosSafari).toBe(true)
    iosSafari.target.dispatchEvent(new Event('appinstalled'))
    expect(iosSafari.controller.getSnapshot().iosSafari).toBe(false)
    iosSafari.controller.dispose()

    const ipadDesktopUa = setup({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    })
    expect(ipadDesktopUa.controller.getSnapshot().iosSafari).toBe(true)
    ipadDesktopUa.controller.dispose()

    const macDesktop = setup({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      platform: 'MacIntel',
    })
    expect(macDesktop.controller.getSnapshot().iosSafari).toBe(false)
    macDesktop.controller.dispose()

    const iosChrome = setup({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.0.0 Mobile/15E148 Safari/604.1',
    })
    expect(iosChrome.controller.getSnapshot().iosSafari).toBe(false)
    iosChrome.controller.dispose()

    const iosStandalone = setup({
      standalone: true,
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    })
    expect(iosStandalone.controller.getSnapshot().iosSafari).toBe(false)
    iosStandalone.controller.dispose()
  })
})
