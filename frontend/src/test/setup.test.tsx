import { render } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

const LEAK_KEY = 'kairyaquest.test.setupLeak'

function DelayedEffectWriter() {
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 0)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!ready) return
    localStorage.setItem(LEAK_KEY, 'vazado')
    document.documentElement.setAttribute('lang', 'en')
  }, [ready])

  return ready ? <span data-testid="ready">ok</span> : null
}

function waitForDomCommit(container: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (container.querySelector('[data-testid="ready"]')) {
        observer.disconnect()
        resolve()
      }
    })
    observer.observe(container, { childList: true, subtree: true })
  })
}

describe('setup afterEach ordem de limpeza', { shuffle: false, concurrent: false }, () => {
  it('encerra com efeito passivo pendente apos commit no DOM', async () => {
    const { container } = render(<DelayedEffectWriter />)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
    try {
      await waitForDomCommit(container)
    } finally {
      vi.unstubAllGlobals()
    }
    expect(localStorage.getItem(LEAK_KEY)).toBeNull()
  })

  it('o teste seguinte recebe localStorage e <html lang> limpos', () => {
    expect(localStorage.getItem(LEAK_KEY)).toBeNull()
    expect(document.documentElement.hasAttribute('lang')).toBe(false)
  })
})
