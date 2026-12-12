import { Component, type ReactNode } from 'react'
import { translate, type MessageKey } from '../i18n/catalog'
import { Button } from './Button'
import { Panel } from './Panel'
import { useSafeReload } from './useSafeReload'

interface RootErrorBoundaryProps {
  children: ReactNode
  reload?: () => void
}

const BODY = {
  idle: 'rootError.body',
  saving: 'pwa.update.saving',
  'save-failed': 'ui.errorBoundary.saveFailed',
} as const

function BothLanguages({ message }: { message: MessageKey }) {
  return (
    <span>
      <span lang="pt-BR">{translate('pt-BR', message)}</span>
      {' / '}
      <span lang="en">{translate('en', message)}</span>
    </span>
  )
}

function RootFailure({ reload }: { reload: () => void }) {
  const { status, request } = useSafeReload(reload)
  return (
    <div className="min-h-screen bg-bg-canvas text-text-primary">
      <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 px-4 py-8">
        <h1 className="text-2xl">{translate('pt-BR', 'shell.brand.name')}</h1>
        <Panel>
          <div className="flex flex-col items-start gap-4">
            <div role="alert" className="flex flex-col gap-3">
              <p lang="pt-BR">{translate('pt-BR', BODY[status])}</p>
              <p lang="en">{translate('en', BODY[status])}</p>
            </div>
            <Button variant="primary" loading={status === 'saving'} onClick={() => void request()}>
              <BothLanguages message="rootError.reload" />
            </Button>
            {status === 'save-failed' && (
              <Button variant="tertiary" onClick={reload}>
                <BothLanguages message="ui.errorBoundary.reloadAnyway" />
              </Button>
            )}
          </div>
        </Panel>
      </main>
    </div>
  )
}

/**
 * A última tela: cobre a falha da própria moldura e dos provedores. Como o
 * provedor de idioma pode ser o que quebrou, não usa `useT` e fala os dois.
 */
export class RootErrorBoundary extends Component<RootErrorBoundaryProps, { hasError: boolean }> {
  state = { hasError: false }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true }
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children
    const reload = this.props.reload ?? (() => window.location.reload())
    return <RootFailure reload={reload} />
  }
}
