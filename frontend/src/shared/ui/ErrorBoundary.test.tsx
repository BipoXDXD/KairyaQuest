import { act, fireEvent, screen } from '@testing-library/react'
import axe from 'axe-core'
import { lazy, Suspense } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithI18n } from '../../test/i18n'
import { setSessionContext } from '../api/sessionContext'
import { flushLocalWrites } from '../storage/localSessionBridge'
import type { SessionScope } from '../types/account'
import { loadArea } from './areaLoad'
import { ErrorBoundary } from './ErrorBoundary'

vi.mock('../storage/localSessionBridge', () => ({ flushLocalWrites: vi.fn() }))

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

function Bomb({ explode }: { explode: boolean }) {
  if (explode) {
    throw new Error('boom')
  }
  return <div data-testid="safe-child">conteúdo saudável</div>
}

afterEach(() => {
  vi.useRealTimers()
  vi.mocked(flushLocalWrites).mockReset()
  setSessionContext({ scope: null, csrfToken: null })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ErrorBoundary', () => {
  it('renderiza filhos normalmente, captura erro, recupera pelo botao e por mudanca de resetKey', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let shouldExplode = false

    function DynamicChild() {
      return <Bomb explode={shouldExplode} />
    }

    const view = renderWithI18n(
      <ErrorBoundary resetKey="headquarters">
        <DynamicChild />
      </ErrorBoundary>,
    )

    expect(screen.getByTestId('safe-child')).toBeVisible()

    // Atualizacao de resetKey sem erro mantem conteudo normal
    view.rerender(
      <ErrorBoundary resetKey="campaigns">
        <DynamicChild />
      </ErrorBoundary>,
    )
    expect(screen.getByTestId('safe-child')).toBeVisible()

    // Erro em renderizacao exibe fallback semantico com role="alert"
    shouldExplode = true
    view.rerender(
      <ErrorBoundary resetKey="campaigns">
        <Bomb explode={true} />
      </ErrorBoundary>,
    )
    expect(screen.getByTestId('app-error-boundary')).toBeVisible()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Algo deu errado nesta área',
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Algo deu errado nesta área')
    expect((await axe.run(view.container)).violations).toEqual([])

    // Clique no botao de recuperacao restaura quando o filho deixa de falhar
    shouldExplode = false
    view.rerender(
      <ErrorBoundary resetKey="campaigns">
        <DynamicChild />
      </ErrorBoundary>,
    )
    // Ainda em fallback ate clicar no reset ou mudar resetKey
    expect(screen.getByTestId('app-error-boundary')).toBeVisible()
    fireEvent.click(screen.getByTestId('app-error-boundary-reset'))
    expect(screen.getByTestId('safe-child')).toBeVisible()

    // Novo erro e recuperacao automatica ao trocar resetKey (ex: navegacao de rota)
    view.rerender(
      <ErrorBoundary resetKey="campaigns">
        <Bomb explode={true} />
      </ErrorBoundary>,
    )
    expect(screen.getByTestId('app-error-boundary')).toBeVisible()

    view.rerender(
      <ErrorBoundary resetKey="sessions">
        <Bomb explode={false} />
      </ErrorBoundary>,
    )
    expect(screen.getByTestId('safe-child')).toBeVisible()
  })

  it('dentro de uma página que já tem o título principal, o aviso usa o nível 2', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { container } = renderWithI18n(
      <ErrorBoundary headingLevel={2}>
        <Bomb explode />
      </ErrorBoundary>,
    )
    expect(
      screen.getByRole('heading', { level: 2, name: 'Algo deu errado nesta área' }),
    ).toBeVisible()
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    expect((await axe.run(container)).violations).toEqual([])
  })

  it.each([
    'Failed to fetch dynamically imported module: https://x/assets/a.js',
    'error loading dynamically imported module: https://x/assets/a.js',
    'Importing a module script failed.',
  ])('arquivo que não carregou (%s) pede para recarregar a página', async (message) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const Missing = lazy<typeof Bomb>(() => loadArea(Promise.reject(new TypeError(message))))
    renderWithI18n(
      <ErrorBoundary>
        <Suspense fallback={null}>
          <Missing explode={false} />
        </Suspense>
      </ErrorBoundary>,
      { locale: 'en' },
    )
    expect(await screen.findByRole('button', { name: 'Reload page' })).toBeVisible()
  })

  it('falha de renderização tenta a área de novo, sem recarregar a página', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    renderWithI18n(
      <ErrorBoundary>
        <Bomb explode />
      </ErrorBoundary>,
    )
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    fireEvent.click(screen.getByRole('button', { name: 'Recarregar área' }))
    expect(reload).not.toHaveBeenCalled()
  })

  describe('recarregar a página sem perder o que ainda não foi gravado', () => {
    async function openBroken() {
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      setSessionContext({ scope, csrfToken: 'csrf' })
      const Missing = lazy<typeof Bomb>(() => loadArea(Promise.reject(new Error('404'))))
      const view = renderWithI18n(
        <ErrorBoundary>
          <Suspense fallback={null}>
            <Missing explode={false} />
          </Suspense>
        </ErrorBoundary>,
      )
      const button = await screen.findByRole('button', { name: 'Recarregar página' })
      const reload = vi.fn()
      vi.stubGlobal('location', { reload })
      return { view, button, reload }
    }
    const SAVE_FAILED = /Não foi possível salvar seu trabalho/

    it('se a gravação falha, avisa, deixa tentar de novo e só então recarrega', async () => {
      vi.mocked(flushLocalWrites).mockRejectedValueOnce(new Error('sem espaço'))
      const { view, button, reload } = await openBroken()
      fireEvent.click(button)

      expect(await screen.findByText(SAVE_FAILED)).toBeVisible()
      expect(flushLocalWrites).toHaveBeenCalledWith(scope)
      expect(reload).not.toHaveBeenCalled()
      expect((await axe.run(view.container)).violations).toEqual([])

      vi.mocked(flushLocalWrites).mockResolvedValueOnce()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Recarregar página' }))
      })
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('depois do aviso, recarrega mesmo assim se a pessoa pedir', async () => {
      vi.mocked(flushLocalWrites).mockRejectedValueOnce(new Error('sem espaço'))
      const { button, reload } = await openBroken()
      expect(screen.queryByRole('button', { name: 'Recarregar mesmo assim' })).toBeNull()
      fireEvent.click(button)
      fireEvent.click(await screen.findByRole('button', { name: 'Recarregar mesmo assim' }))
      expect(reload).toHaveBeenCalledTimes(1)
      expect(flushLocalWrites).toHaveBeenCalledTimes(1)
    })

    it('gravação que nunca termina vira aviso, e não um botão preso', async () => {
      vi.mocked(flushLocalWrites).mockReturnValueOnce(new Promise(() => undefined))
      const { button, reload } = await openBroken()
      vi.useFakeTimers()
      fireEvent.click(button)
      await act(() => vi.advanceTimersByTimeAsync(10_000))
      expect(screen.getByText(SAVE_FAILED)).toBeVisible()
      expect(reload).not.toHaveBeenCalled()
    })

    it.each(['resolve', 'reject'] as const)(
      'quem saiu da área durante a gravação não tem a página recarregada (%s)',
      async (outcome) => {
        const settle = { resolve: () => {}, reject: () => {} }
        vi.mocked(flushLocalWrites).mockReturnValueOnce(
          new Promise<void>((resolve, reject) => {
            settle.resolve = resolve
            settle.reject = () => reject(new Error('sem espaço'))
          }),
        )
        const { view, button, reload } = await openBroken()
        fireEvent.click(button)
        view.unmount()
        await act(async () => settle[outcome]())
        expect(reload).not.toHaveBeenCalled()
      },
    )
  })
})
