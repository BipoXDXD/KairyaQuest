import { Component, type ReactNode } from 'react'
import type { MessageKey } from '../i18n/catalog'
import { useT } from '../i18n/useT'
import { AreaLoadError } from './areaLoad'
import { Button } from './Button'
import { Panel } from './Panel'
import { useSafeReload } from './useSafeReload'

export interface ErrorBoundaryProps {
  resetKey?: string | number
  /** 2 quando a área fica dentro de uma página que já tem o seu título principal. */
  headingLevel?: 1 | 2
  children: ReactNode
}

interface ErrorBoundaryState {
  failure: 'render' | 'load' | null
}

function FallbackPanel({
  headingLevel,
  body,
  children,
}: {
  headingLevel: 1 | 2
  body: MessageKey
  children: ReactNode
}) {
  const t = useT()
  const Heading = headingLevel === 1 ? 'h1' : 'h2'
  return (
    <Panel elevation="surface" data-testid="app-error-boundary">
      <div role="alert" className="flex flex-col items-start gap-4">
        <div className="flex flex-col gap-1">
          <Heading className="text-xl text-text-primary">{t('ui.errorBoundary.title')}</Heading>
          <p className="text-sm text-text-muted">{t(body)}</p>
        </div>
        {children}
      </div>
    </Panel>
  )
}

function RenderFailure({ headingLevel, onReset }: { headingLevel: 1 | 2; onReset: () => void }) {
  const t = useT()
  return (
    <FallbackPanel headingLevel={headingLevel} body="ui.errorBoundary.body">
      <Button variant="secondary" data-testid="app-error-boundary-reset" onClick={onReset}>
        {t('ui.errorBoundary.retry')}
      </Button>
    </FallbackPanel>
  )
}

const reloadPage = () => window.location.reload()

const RELOAD_BODY = {
  idle: 'ui.errorBoundary.reloadPageBody',
  saving: 'pwa.update.saving',
  'save-failed': 'ui.errorBoundary.saveFailed',
} as const

function LoadFailure({ headingLevel }: { headingLevel: 1 | 2 }) {
  const t = useT()
  const { status, request } = useSafeReload(reloadPage)
  return (
    <FallbackPanel headingLevel={headingLevel} body={RELOAD_BODY[status]}>
      <div className="flex flex-wrap gap-3">
        <Button
          variant="secondary"
          data-testid="app-error-boundary-reset"
          loading={status === 'saving'}
          onClick={() => void request()}
        >
          {t('ui.errorBoundary.reloadPage')}
        </Button>
        {status === 'save-failed' && (
          <Button variant="tertiary" onClick={reloadPage}>
            {t('ui.errorBoundary.reloadAnyway')}
          </Button>
        )}
      </div>
    </FallbackPanel>
  )
}

/**
 * Isola falhas inesperadas de renderizacao de uma area dentro do shell sem
 * derrubar a navegacao nem o painel da Kairya. Arquivo que nao carregou so se
 * resolve recarregando a pagina: o `React.lazy` guarda a rejeicao para sempre.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { failure: null }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { failure: error instanceof AreaLoadError ? 'load' : 'render' }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.failure !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ failure: null })
    }
  }

  private readonly reset = (): void => {
    this.setState({ failure: null })
  }

  render(): ReactNode {
    const { headingLevel = 1, children } = this.props
    if (this.state.failure === 'load') return <LoadFailure headingLevel={headingLevel} />
    if (this.state.failure === 'render')
      return <RenderFailure headingLevel={headingLevel} onReset={this.reset} />
    return children
  }
}
