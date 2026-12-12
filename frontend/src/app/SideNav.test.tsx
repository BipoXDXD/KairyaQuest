import { fireEvent, screen, within } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithI18n } from '../test/i18n'
import { stubViewport } from '../test/viewport'
import { APP_PATHS } from './routes'
import type { Area } from './areas'
import { SideNav } from './SideNav'

describe('SideNav', () => {
  it('e um landmark de navegacao chamado Areas, com 7 links reais na ordem correta', () => {
    renderWithI18n(<SideNav active="headquarters" onNavigate={vi.fn()} />)

    const nav = screen.getByRole('navigation', { name: 'Áreas' })
    const links = within(nav).getAllByRole('link')
    expect(links).toHaveLength(7)
    expect(links.map((el) => el.getAttribute('href'))).toEqual([
      APP_PATHS.headquarters,
      APP_PATHS.campaigns,
      APP_PATHS.subjects,
      APP_PATHS.flashcards,
      APP_PATHS.journal,
      APP_PATHS.drafts,
      APP_PATHS.sessions,
    ])
    expect(links[0]).toHaveAccessibleName('Quartel-General')
    expect(links[1]).toHaveAccessibleName('Campanhas')
    expect(links[2]).toHaveAccessibleName('Matérias')
    expect(links[3]).toHaveAccessibleName('Flashcards')
    expect(links[4]).toHaveAccessibleName('Diário')
    expect(links[5]).toHaveAccessibleName('Rascunhos')
    expect(links[6]).toHaveAccessibleName('Conta e sessões')
  })

  it('em ingles, o landmark, a marca e as areas vem do catalogo', () => {
    renderWithI18n(<SideNav active="headquarters" onNavigate={vi.fn()} />, { locale: 'en' })

    const nav = screen.getByRole('navigation', { name: 'Areas' })
    const links = within(nav).getAllByRole('link')
    expect(links.map((el) => el.textContent)).toEqual([
      'Headquarters',
      'Campaigns',
      'Subjects',
      'Flashcards',
      'Journal',
      'Drafts',
      'Account and sessions',
    ])
    expect(within(nav).getByText('KairyaQuest')).toHaveClass('font-display')
    expect(within(nav).getByText('Your study journey')).toHaveClass('text-text-muted')
  })

  it.each<[Area, string, string]>([
    ['headquarters', 'Quartel-General', 'Campanhas'],
    ['campaigns', 'Campanhas', 'Quartel-General'],
    ['subjects', 'Matérias', 'Campanhas'],
    ['flashcards', 'Flashcards', 'Quartel-General'],
    ['journal', 'Diário', 'Flashcards'],
    ['drafts', 'Rascunhos', 'Flashcards'],
    ['sessions', 'Conta e sessões', 'Rascunhos'],
  ])('com %s ativa, so ela tem aria-current=page', (active, current, other) => {
    renderWithI18n(<SideNav active={active} onNavigate={vi.fn()} />)

    expect(screen.getByRole('link', { name: current })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: other })).not.toHaveAttribute('aria-current')
  })

  it('quando active e null, nenhum link recebe aria-current nem marcador', () => {
    renderWithI18n(<SideNav active={null} onNavigate={vi.fn()} />)

    expect(screen.queryByTestId('nav-current-marker')).toBeNull()
    for (const link of within(screen.getByRole('navigation')).getAllByRole('link')) {
      expect(link).not.toHaveAttribute('aria-current')
    }
  })

  it('o marcador visivel fica so na area ativa, e o leitor de tela nao o le', () => {
    renderWithI18n(<SideNav active="campaigns" onNavigate={vi.fn()} />)

    const marker = screen.getByTestId('nav-current-marker')
    expect(marker.querySelector('svg')).not.toBeNull()
    expect(marker).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByTestId('nav-campaigns')).toContainElement(marker)
  })

  it('o nav Areas e o unico landmark de navegacao', () => {
    renderWithI18n(<SideNav active="headquarters" onNavigate={vi.fn()} />)

    expect(screen.getAllByRole('navigation')).toHaveLength(1)
  })

  it('clicar numa area chama onNavigate, mas cliques modificados preservam comportamento de aba', () => {
    const onNavigate = vi.fn()
    renderWithI18n(<SideNav active="headquarters" onNavigate={onNavigate} />)

    fireEvent.click(screen.getByRole('link', { name: 'Campanhas' }))
    fireEvent.click(screen.getByRole('link', { name: 'Matérias' }))
    fireEvent.click(screen.getByRole('link', { name: 'Flashcards' }))
    fireEvent.click(screen.getByRole('link', { name: 'Diário' }))
    fireEvent.click(screen.getByRole('link', { name: 'Rascunhos' }), { ctrlKey: true })
    fireEvent.click(screen.getByRole('link', { name: 'Conta e sessões' }), { metaKey: true })

    expect(onNavigate.mock.calls).toEqual([
      ['campaigns'],
      ['subjects'],
      ['flashcards'],
      ['journal'],
    ])
  })

  it('o seletor de idioma e os controles de som ficam dentro do bloco da marca', () => {
    renderWithI18n(<SideNav active="headquarters" onNavigate={vi.fn()} />)

    const nav = screen.getByRole('navigation', { name: 'Áreas' })
    const switcher = within(nav).getByRole('group', { name: 'Idioma' })
    expect(within(switcher).getAllByRole('button')).toHaveLength(2)
    for (const list of within(nav).getAllByRole('list')) {
      expect(list).not.toContainElement(switcher)
    }

    const controls = screen.getByTestId('sound-controls')
    expect(
      switcher.compareDocumentPosition(controls) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('exibe badge de cartoes devidos em Flashcards apenas quando dueFlashcardsCount > 0 e passa axe', async () => {
    const view = renderWithI18n(
      <SideNav active="headquarters" onNavigate={vi.fn()} dueFlashcardsCount={0} />,
    )
    expect(screen.queryByTestId('nav-flashcards-due')).toBeNull()

    view.rerender(<SideNav active="flashcards" onNavigate={vi.fn()} dueFlashcardsCount={4} />)
    const badge = screen.getByTestId('nav-flashcards-due')
    expect(badge).toHaveTextContent('4')
    expect(screen.getByTestId('nav-flashcards')).toHaveAccessibleName('Flashcards, 4 para revisar')
    expect(within(screen.getByRole('navigation')).getAllByRole('list')[0]).toHaveClass(
      'mobile-bottom-nav',
    )
    for (const link of screen.getAllByRole('link')) {
      expect(link).toHaveClass('min-h-11')
    }
    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('no mobile (390x844), usa cabecalho compacto, atalhos de utilidade e barra inferior de 5 colunas com alvos >= 44px', async () => {
    stubViewport('mobile')
    const view = renderWithI18n(
      <SideNav active="drafts" onNavigate={vi.fn()} dueFlashcardsCount={2} />,
    )

    const nav = screen.getByTestId('side-nav')
    expect(nav).toHaveClass('lg:w-64', 'lg:sticky', 'px-3', 'py-2')
    expect(within(nav).getByText('Sua jornada de estudos')).toHaveClass('hidden', 'lg:block')

    const lists = within(nav).getAllByRole('list')
    expect(lists).toHaveLength(2)
    expect(lists[0]).toHaveClass('mobile-bottom-nav', 'grid-cols-5')
    expect(within(lists[0]!).getAllByRole('link')).toHaveLength(5)
    expect(lists[1]).toHaveClass('grid-cols-2')
    expect(within(lists[1]!).getAllByRole('link')).toHaveLength(2)

    for (const link of within(nav).getAllByRole('link')) {
      expect(link).toHaveClass('min-h-11')
    }
    expect(screen.getByTestId('nav-drafts')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('nav-flashcards-due')).toHaveTextContent('2')

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })
})

describe('SideNav: Enviar opinião', () => {
  it('o trilho rola quando a janela é baixa, para o último item não ficar cortado', () => {
    renderWithI18n(<SideNav active="headquarters" onNavigate={vi.fn()} onFeedback={vi.fn()} />)
    expect(screen.getByTestId('side-nav')).toHaveClass('lg:h-screen', 'lg:overflow-y-auto')
  })

  it('é um botão no fim dos atalhos, sem virar área, com alvo >= 44px', async () => {
    stubViewport('mobile')
    const onFeedback = vi.fn()
    const view = renderWithI18n(
      <SideNav active="headquarters" onNavigate={vi.fn()} onFeedback={onFeedback} />,
    )
    const nav = screen.getByRole('navigation')
    expect(within(nav).getAllByRole('link')).toHaveLength(7)
    const button = within(nav).getByRole('button', { name: 'Enviar opinião' })
    const utilities = within(nav).getAllByRole('list')[1]!
    // Os três na mesma linha: outra linha empurraria o conteúdo no celular.
    expect(utilities).toHaveClass('grid-cols-3')
    expect(utilities.lastElementChild).toContainElement(button)
    expect(button).toHaveClass('min-h-11')
    fireEvent.click(button)
    expect(onFeedback).toHaveBeenCalledTimes(1)
    expect((await axe.run(view.container)).violations).toEqual([])
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})
