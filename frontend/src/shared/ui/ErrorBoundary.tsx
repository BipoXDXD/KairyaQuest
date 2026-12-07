import { Component, type ReactNode } from 'react'
import { useT } from '../i18n/useT'
import { Button } from './Button'
import { Panel } from './Panel'

export interface ErrorBoundaryProps {
  resetKey?: string | number
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
}

function ErrorBoundaryFallback({ onReset }: { onReset: () => void }) {
  const t = useT()
  return (
    <Panel elevation="surface" data-testid="app-error-boundary">
      <div role="alert" className="flex flex-col items-start gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl text-text-primary">{t('ui.errorBoundary.title')}</h1>
          <p className="text-sm text-text-muted">{t('ui.errorBoundary.body')}</p>
        </div>
        <Button variant="secondary" data-testid="app-error-boundary-reset" onClick={onReset}>
          {t('ui.errorBoundary.retry')}
        </Button>
      </div>
    </Panel>
  )
}

/**
 * Isola falhas inesperadas de renderizacao de uma area dentro do shell sem
 * derrubar a navegacao nem o painel da Kairya.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false })
    }
  }

  private readonly reset = (): void => {
    this.setState({ hasError: false })
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return <ErrorBoundaryFallback onReset={this.reset} />
    }
    return this.props.children
  }
}
