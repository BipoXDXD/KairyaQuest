import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MessageChannel } from 'node:worker_threads'
import { I18nProvider } from '../shared/i18n/I18nProvider'
import type { SessionScope } from '../shared/types/account'
import { ActivityCoordinator } from './activityCoordinator'
import type {
  UpdateContainerPort,
  UpdateRegistrationPort,
  UpdateWorkerPort,
} from './registerWorker'
import { UpdateController } from './updateController'
import { UpdateNotice } from './UpdateNotice'

class Worker extends EventTarget implements UpdateWorkerPort {
  state: ServiceWorkerState = 'installed'
  commands: unknown[] = []
  port: MessagePort | null = null
  buildPort: MessagePort | null = null
  buildReplies = true
  reply: 'activated' | 'busy' = 'activated'
  postMessage(message: unknown, transfer: Transferable[]): void {
    this.commands.push(message)
    const port = transfer[0] as MessagePort
    if ((message as { type: string }).type === 'KAIRYAQUEST_GET_BUILD') {
      this.buildPort = port
      if (this.buildReplies) port.postMessage({ type: 'KAIRYAQUEST_BUILD', buildId: 'ui-2' })
    } else {
      this.port = port
      port.postMessage({ type: 'KAIRYAQUEST_UPDATE_RESULT', buildId: 'ui-2', result: this.reply })
    }
  }
}
class Registration extends EventTarget implements UpdateRegistrationPort {
  waiting: UpdateWorkerPort | null = new Worker()
  installing: UpdateWorkerPort | null = null
}
class Container extends EventTarget implements UpdateContainerPort {
  controller: UpdateWorkerPort | null = null
}
const scope: SessionScope = {
  accountId: 'a',
  sessionId: 's',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const controllers: UpdateController[] = []
function harness() {
  const registration = new Registration(),
    container = new Container(),
    activity = new ActivityCoordinator()
  let currentScope: SessionScope | null = scope,
    reloads = 0
  const controller = new UpdateController({
    registration,
    container,
    activity,
    getScope: () => currentScope,
    channel: () => new MessageChannel() as unknown as globalThis.MessageChannel,
    reload: () => {
      reloads++
    },
  })
  controllers.push(controller)
  const worker = registration.waiting as Worker
  return {
    registration,
    container,
    activity,
    controller,
    worker,
    setScope(value: SessionScope | null) {
      currentScope = value
    },
    get reloads() {
      return reloads
    },
  }
}
afterEach(() => controllers.splice(0).forEach((controller) => controller.dispose()))

it('detecção passiva não rouba foco nem ativa; ação explícita mantém foco, aguarda gravação e recarrega uma vez', async () => {
  const h = harness()
  let finish!: () => void,
    flushes = 0
  const input = {
    scope,
    busy: false,
    flush: () => {
      flushes++
      return new Promise<void>((resolve) => {
        finish = resolve
      })
    },
  }
  render(
    <I18nProvider initialLocale="pt-BR">
      <input aria-label="Seu texto" />
      <UpdateNotice registration="registered" controller={h.controller} input={input} />
    </I18nProvider>,
  )
  screen.getByRole('textbox').focus()
  act(() => {
    h.registration.dispatchEvent(new Event('updatefound'))
    h.worker.dispatchEvent(new Event('statechange'))
  })
  expect(screen.getAllByRole('heading', { name: 'Atualização disponível' })).toHaveLength(1)
  expect(screen.getByRole('textbox')).toHaveFocus()
  expect(h.worker.commands).toEqual([])
  const button = screen.getByRole('button', { name: 'Atualizar agora' })
  button.focus()
  fireEvent.click(button)
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent(
      'Salvando seu trabalho antes de atualizar…',
    ),
  )
  expect(button).toHaveFocus()
  expect(button).toHaveAttribute('aria-busy', 'true')
  expect(button).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(button)
  expect(flushes).toBe(1)
  expect(h.worker.port).toBeNull()
  await act(async () => {
    finish()
  })
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('Atualizando o app. Aguarde…'),
  )
  expect(h.activity.tryStart()).toBeNull()
  await act(async () => {
    await waitFor(() => expect(h.worker.port).not.toBeNull())
    h.container.controller = h.worker
    h.container.dispatchEvent(new Event('controllerchange'))
  })
  expect(h.reloads).toBe(1)
  expect(screen.getByRole('status')).toHaveTextContent('Atualizando o app. Aguarde…')
})

it('erro de gravação preserva tela e permite tentar novamente sem ativação', async () => {
  const h = harness()
  render(
    <I18nProvider initialLocale="pt-BR">
      <UpdateNotice
        registration="registered"
        controller={h.controller}
        input={{
          scope,
          busy: false,
          flush: async () => {
            throw new Error('quota')
          },
        }}
      />
    </I18nProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar agora' }))
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent(
      'Não foi possível salvar seu trabalho. Continue nesta página e tente atualizar novamente.',
    ),
  )
  expect(screen.getByRole('button', { name: 'Atualizar agora' })).not.toHaveAttribute(
    'aria-disabled',
  )
  expect(h.worker.port).toBeNull()
  expect(h.reloads).toBe(0)
})

it.each(['failed', 'unsupported'] as const)(
  'registro %s informa continuação no navegador sem botão de ativação',
  (registration) => {
    render(
      <I18nProvider initialLocale="pt-BR">
        <UpdateNotice registration={registration} />
      </I18nProvider>,
    )
    expect(screen.getByRole('heading', { name: 'Atualização do app indisponível' })).toBeVisible()
    expect(
      screen.getByText(/Você pode continuar usando o KairyaQuest neste navegador\./),
    ).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
  },
)

it.each(['activity', 'scope', 'other-windows'] as const)(
  'bloqueio %s conserva o aviso e não recarrega',
  async (reason) => {
    const h = harness()
    if (reason === 'scope') h.setScope(null)
    if (reason === 'other-windows') h.worker.reply = 'busy'
    render(
      <I18nProvider initialLocale="pt-BR">
        <UpdateNotice
          registration="registered"
          controller={h.controller}
          input={{ scope, busy: reason === 'activity', flush: async () => undefined }}
        />
      </I18nProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar agora' }))
    const message =
      reason === 'other-windows'
        ? 'Feche as outras abas ou janelas do KairyaQuest e tente atualizar novamente.'
        : 'Conclua a atividade em andamento e tente atualizar novamente.'
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(message))
    expect(h.reloads).toBe(0)
    expect(h.activity.getSnapshot().frozen).toBe(false)
    expect(screen.getByRole('button')).not.toHaveAttribute('aria-disabled')
  },
)

it('falha de ponte aparece na página, sem rejeição não tratada nem remoção do trabalho', async () => {
  const h = harness()
  vi.spyOn(h.worker, 'postMessage').mockImplementation(() => {
    throw new Error('channel')
  })
  render(
    <I18nProvider initialLocale="pt-BR">
      <textarea aria-label="Seu texto" defaultValue="Texto preservado" />
      <UpdateNotice
        registration="registered"
        controller={h.controller}
        input={{ scope, busy: false, flush: async () => undefined }}
      />
    </I18nProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar agora' }))
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent(
      'Não foi possível atualizar o app. Seu trabalho continua nesta página. Tente novamente.',
    ),
  )
  expect(screen.getByRole('textbox')).toHaveValue('Texto preservado')
  expect(h.reloads).toBe(0)
})

it('live region permanece montada quando não há atualização; descoberta duplicada só mostra um aviso', async () => {
  const h = harness()
  h.registration.waiting = null
  h.registration.dispatchEvent(new Event('updatefound'))
  render(
    <I18nProvider initialLocale="en">
      <UpdateNotice
        registration="registered"
        controller={h.controller}
        input={{ scope, busy: false, flush: async () => undefined }}
      />
    </I18nProvider>,
  )
  const live = screen.getByRole('status')
  expect(live).toBeEmptyDOMElement()
  expect(screen.queryByRole('region')).toBeNull()
  expect(h.worker.commands).toEqual([])
  act(() => {
    h.registration.waiting = h.worker
    h.registration.dispatchEvent(new Event('updatefound'))
    h.registration.dispatchEvent(new Event('updatefound'))
  })
  expect(screen.getAllByRole('region', { name: 'Update available' })).toHaveLength(1)
  expect(screen.getByRole('status')).toBe(live)
  expect(live).toHaveTextContent(
    'A new version is ready. Updating will save your work and reopen the app.',
  )
  h.worker.buildReplies = false
  fireEvent.click(screen.getByRole('button', { name: 'Update now' }))
  await waitFor(() => expect(live).toHaveTextContent('Preparing the update…'))
  await waitFor(() => expect(h.worker.buildPort).not.toBeNull())
  await act(async () => {
    h.registration.waiting = null
    h.registration.dispatchEvent(new Event('updatefound'))
    h.worker.buildPort!.postMessage({ type: 'KAIRYAQUEST_BUILD', buildId: 'ui-2' })
  })
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull())
  expect(screen.getByRole('status')).toBe(live)
  expect(live).toBeEmptyDOMElement()
  expect(h.reloads).toBe(0)
})
