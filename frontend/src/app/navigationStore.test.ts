import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/react'
import { getAppRouteSnapshot, navigate, subscribeAppRoute } from './navigationStore'

const subscriptions: (() => void)[] = []

beforeEach(() => {
  window.history.replaceState(null, '', '/headquarters')
})

afterEach(() => {
  subscriptions.splice(0).forEach((unsubscribe) => unsubscribe())
  window.history.replaceState(null, '', '/headquarters')
})

describe('navigationStore', () => {
  it('lê a rota da URL aberta diretamente e reutiliza o snapshot até o path mudar', () => {
    window.history.replaceState(null, '', '/flashcards/42')
    const snapshot = getAppRouteSnapshot()
    expect(snapshot).toEqual({ kind: 'flashcards', deckId: 42 })
    expect(getAppRouteSnapshot()).toBe(snapshot)

    window.history.replaceState(null, '', '/flashcards/42?view=study#card')
    expect(getAppRouteSnapshot()).toBe(snapshot)

    window.history.replaceState(null, '', '/campaigns')
    expect(getAppRouteSnapshot()).toEqual({ kind: 'campaigns' })
    expect(getAppRouteSnapshot()).not.toBe(snapshot)
  })

  it('redireciona a raiz com replace ao assinar, preservando o estado e sem entrada extra', () => {
    window.history.replaceState({ scrollPosition: 12 }, '', '/')
    const length = window.history.length
    subscriptions.push(subscribeAppRoute(() => {}))

    expect(window.location.pathname).toBe('/headquarters')
    expect(window.history.length).toBe(length)
    expect(window.history.state).toEqual({ scrollPosition: 12 })
    expect(getAppRouteSnapshot()).toEqual({ kind: 'headquarters' })
  })

  it('notifica cada assinatura com a URL e o snapshot já atualizados após push e replace', () => {
    const observed: unknown[] = []
    subscriptions.push(
      subscribeAppRoute(() => {
        observed.push([window.location.pathname, getAppRouteSnapshot()])
      }),
    )
    const length = window.history.length
    navigate('/campaigns')
    expect(window.history.length).toBe(length + 1)
    navigate('/flashcards/42', { replace: true })
    expect(window.history.length).toBe(length + 1)
    navigate('/account/login', { replace: false })

    expect(observed).toEqual([
      ['/campaigns', { kind: 'campaigns' }],
      ['/flashcards/42', { kind: 'flashcards', deckId: 42 }],
      ['/account/login', { kind: 'login' }],
    ])
  })

  it('converte navegação para a raiz em um path canônico', () => {
    navigate('/')
    expect(window.location.pathname).toBe('/headquarters')
  })

  it('acompanha voltar e avançar reais do navegador sem criar entradas novas', async () => {
    const observed: unknown[] = []
    subscriptions.push(subscribeAppRoute(() => observed.push(getAppRouteSnapshot())))
    navigate('/campaigns')
    navigate('/flashcards/7')
    const length = window.history.length

    window.history.back()
    await waitFor(() => {
      expect(observed.at(-1)).toEqual({ kind: 'campaigns' })
    })
    window.history.forward()
    await waitFor(() => {
      expect(observed.at(-1)).toEqual({ kind: 'flashcards', deckId: 7 })
    })
    expect(observed).toEqual([
      { kind: 'campaigns' },
      { kind: 'flashcards', deckId: 7 },
      { kind: 'campaigns' },
      { kind: 'flashcards', deckId: 7 },
    ])
    expect(window.history.length).toBe(length)
  })

  it('remove uma assinatura sem desligar as outras e aceita desinscrição repetida', () => {
    const first: unknown[] = []
    const second: unknown[] = []
    const unsubscribe = subscribeAppRoute(() => first.push(getAppRouteSnapshot()))
    subscriptions.push(unsubscribe)
    subscriptions.push(subscribeAppRoute(() => second.push(getAppRouteSnapshot())))

    navigate('/campaigns')
    unsubscribe()
    unsubscribe()
    navigate('/drafts')
    window.history.replaceState(null, '', '/flashcards')
    window.dispatchEvent(new PopStateEvent('popstate'))

    expect(first).toEqual([{ kind: 'campaigns' }])
    expect(second).toEqual([
      { kind: 'campaigns' },
      { kind: 'drafts' },
      { kind: 'flashcards', deckId: null },
    ])
  })

  it('compartilha um listener de popstate e o libera após a última assinatura', () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const unsubscribeFirst = subscribeAppRoute(() => {})
    const unsubscribeSecond = subscribeAppRoute(() => {})
    subscriptions.push(unsubscribeFirst, unsubscribeSecond)

    expect(add.mock.calls.filter(([name]) => name === 'popstate')).toHaveLength(1)
    unsubscribeFirst()
    expect(remove.mock.calls.filter(([name]) => name === 'popstate')).toHaveLength(0)
    unsubscribeSecond()
    unsubscribeSecond()
    expect(remove.mock.calls.filter(([name]) => name === 'popstate')).toHaveLength(1)

    subscriptions.push(subscribeAppRoute(() => {}))
    expect(add.mock.calls.filter(([name]) => name === 'popstate')).toHaveLength(2)
  })

  it.each([
    'https://example.com/campaigns',
    '//example.com/campaigns',
    '/\\example.com/campaigns',
    '/%63ampaigns',
    '/missing',
    '/campaigns?token=test-only',
    '/account/verify-email#token=test-only',
  ])('recusa destino de navegação inválido sem mudar URL, histórico ou assinaturas: %j', (path) => {
    const observed: unknown[] = []
    subscriptions.push(subscribeAppRoute(() => observed.push(getAppRouteSnapshot())))
    const length = window.history.length

    expect(() => navigate(path)).toThrow()
    expect(window.location.pathname).toBe('/headquarters')
    expect(window.history.length).toBe(length)
    expect(observed).toEqual([])
  })
})
