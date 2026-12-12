import { lazy, Suspense } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSessionContext } from '../api/sessionContext'
import { flushLocalWrites } from '../storage/localSessionBridge'
import type { SessionScope } from '../types/account'
import { RootErrorBoundary } from './RootErrorBoundary'

vi.mock('../storage/localSessionBridge', () => ({ flushLocalWrites: vi.fn() }))

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

function Bomb(): never {
  throw new Error('segredo do erro')
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.mocked(flushLocalWrites).mockReset()
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('sem falha, mostra só os filhos', () => {
  render(
    <RootErrorBoundary>
      <p>tudo bem</p>
    </RootErrorBoundary>,
  )
  expect(screen.getByText('tudo bem')).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('avisa nos dois idiomas, cada um com o seu lang, sem provedor nenhum em volta', async () => {
  const { container } = render(
    <RootErrorBoundary>
      <Bomb />
    </RootErrorBoundary>,
  )

  expect(screen.getByRole('main')).toBeVisible()
  expect(screen.getByRole('heading', { level: 1, name: 'KairyaQuest' })).toBeVisible()
  const alert = screen.getByRole('alert')
  expect(alert).not.toHaveTextContent('segredo do erro')
  expect(alert.querySelector('[lang="pt-BR"]')).toHaveTextContent(
    'O app encontrou um erro e parou. O que você já enviou continua salvo.',
  )
  expect(alert.querySelector('[lang="en"]')).toHaveTextContent(
    'The app hit an error and stopped. Anything you already sent is saved.',
  )
  expect((await axe.run(container)).violations).toEqual([])
})

it('sem sessão nem armazenamento, o botão recarrega na hora, uma vez', () => {
  const reload = vi.fn()
  render(
    <RootErrorBoundary reload={reload}>
      <Bomb />
    </RootErrorBoundary>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Recarregar / Reload' }))
  expect(reload).toHaveBeenCalledTimes(1)
  expect(flushLocalWrites).not.toHaveBeenCalled()
})

it('sem reload próprio, recarrega a página', () => {
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  render(
    <RootErrorBoundary>
      <Bomb />
    </RootErrorBoundary>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Recarregar / Reload' }))
  expect(reload).toHaveBeenCalledTimes(1)
})

it('cobre o componente lazy cujo arquivo não baixou', async () => {
  const Broken = lazy<typeof Bomb>(() => Promise.reject(new Error('chunk ausente')))
  render(
    <RootErrorBoundary>
      <Suspense fallback={null}>
        <Broken />
      </Suspense>
    </RootErrorBoundary>,
  )
  expect(await screen.findByRole('alert')).toHaveTextContent('O app encontrou um erro e parou.')
})

it('com sessão, grava antes; se falhar, avisa nos dois idiomas e recarrega só se pedirem', async () => {
  vi.mocked(flushLocalWrites).mockRejectedValueOnce(new Error('sem espaço'))
  setSessionContext({ scope, csrfToken: 'csrf' })
  const reload = vi.fn()
  const { container } = render(
    <RootErrorBoundary reload={reload}>
      <Bomb />
    </RootErrorBoundary>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Recarregar / Reload' }))

  const anyway = await screen.findByRole('button', {
    name: 'Recarregar mesmo assim / Reload anyway',
  })
  const alert = screen.getByRole('alert')
  expect(alert.querySelector('[lang="pt-BR"]')).toHaveTextContent('Não foi possível salvar')
  expect(alert.querySelector('[lang="en"]')).toHaveTextContent('could not be saved')
  expect(reload).not.toHaveBeenCalled()
  expect((await axe.run(container)).violations).toEqual([])

  fireEvent.click(anyway)
  expect(reload).toHaveBeenCalledTimes(1)
})
