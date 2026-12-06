import { StrictMode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { navigate } from './navigationStore'
import { useAppRoute } from './useAppRoute'

beforeEach(() => {
  window.history.replaceState(null, '', '/headquarters')
})

afterEach(() => {
  window.history.replaceState(null, '', '/headquarters')
})

describe('useAppRoute', () => {
  it('abre um link profundo e acompanha navegação, voltar e avançar', async () => {
    window.history.replaceState(null, '', '/flashcards/42')
    const { result } = renderHook(useAppRoute)
    expect(result.current).toEqual({ kind: 'flashcards', deckId: 42 })

    act(() => navigate('/campaigns'))
    expect(result.current).toEqual({ kind: 'campaigns' })

    act(() => window.history.back())
    await waitFor(() => {
      expect(result.current).toEqual({ kind: 'flashcards', deckId: 42 })
    })
    act(() => window.history.forward())
    await waitFor(() => {
      expect(result.current).toEqual({ kind: 'campaigns' })
    })
  })

  it('normaliza a URL raiz sem perder a área inicial', () => {
    window.history.replaceState(null, '', '/')
    const { result } = renderHook(useAppRoute)
    expect(result.current).toEqual({ kind: 'headquarters' })
    expect(window.location.pathname).toBe('/headquarters')
  })

  it('mantém o snapshot estável em rerenders e compartilha a inscrição entre consumidores', () => {
    const first = renderHook(useAppRoute)
    const add = vi.spyOn(window, 'addEventListener')
    const second = renderHook(useAppRoute, { wrapper: StrictMode })
    const original = first.result.current

    first.rerender()
    second.rerender()
    expect(first.result.current).toBe(original)
    expect(second.result.current).toBe(original)
    expect(add.mock.calls.filter(([name]) => name === 'popstate')).toHaveLength(0)

    first.unmount()
    act(() => navigate('/drafts'))
    expect(second.result.current).toEqual({ kind: 'drafts' })

    second.unmount()
    act(() => navigate('/flashcards'))
    expect(second.result.current).toEqual({ kind: 'drafts' })
  })

  it('preserva o fragmento de verificação para o consumidor sem colocá-lo no snapshot', () => {
    window.history.replaceState(null, '', '/account/verify-email#token=test-only')
    const { result } = renderHook(useAppRoute)
    expect(result.current).toEqual({ kind: 'verify-email' })
    expect(window.location.hash).toBe('#token=test-only')
  })
})
