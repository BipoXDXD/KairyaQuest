import { fireEvent, screen } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithI18n } from '../../test/i18n'
import { ErrorBoundary } from './ErrorBoundary'

function Bomb({ explode }: { explode: boolean }) {
  if (explode) {
    throw new Error('boom')
  }
  return <div data-testid="safe-child">conteúdo saudável</div>
}

afterEach(() => {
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
})
