import { screen } from '@testing-library/react'
import axe from 'axe-core'
import { describe, expect, it } from 'vitest'
import { renderWithI18n } from '../test/i18n'
import { OfflineStatusBanner } from './OfflineStatusBanner'

describe('OfflineStatusBanner', () => {
  it('nao renderiza quando online e sem pendencias de sincronizacao', () => {
    const view = renderWithI18n(<OfflineStatusBanner offline={false} />)
    expect(screen.queryByTestId('offline-status-banner')).toBeNull()
    expect(view.container).toBeEmptyDOMElement()
  })

  it('renderiza banner discreto offline sem pendencias e passa axe', async () => {
    const view = renderWithI18n(<OfflineStatusBanner offline={true} pendingSyncCount={0} />)
    const banner = screen.getByTestId('offline-status-banner')
    expect(banner).toHaveAttribute('role', 'status')
    expect(banner).toHaveTextContent('Modo offline ativo.')
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('renderiza contagem singular e plural quando offline com pendencias', () => {
    const single = renderWithI18n(<OfflineStatusBanner offline={true} pendingSyncCount={1} />)
    expect(screen.getByTestId('offline-status-banner')).toHaveTextContent(
      'Modo offline ativo. 1 revisão local aguardando sincronização.',
    )
    single.unmount()

    renderWithI18n(<OfflineStatusBanner offline={true} pendingSyncCount={3} />, { locale: 'en' })
    expect(screen.getByTestId('offline-status-banner')).toHaveTextContent(
      'Offline mode active. 3 local reviews waiting to sync.',
    )
  })

  it('renderiza contagem singular e plural quando online com pendencias aguardando sync', () => {
    const single = renderWithI18n(<OfflineStatusBanner offline={false} pendingSyncCount={1} />)
    expect(screen.getByTestId('offline-status-banner')).toHaveTextContent(
      '1 revisão local aguardando sincronização.',
    )
    single.unmount()

    renderWithI18n(<OfflineStatusBanner offline={false} pendingSyncCount={2} />)
    expect(screen.getByTestId('offline-status-banner')).toHaveTextContent(
      '2 revisões locais aguardando sincronização.',
    )
  })
})
