import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FOCUS_LANTERN_MEDIA } from './focusLantern'
import { FocusLanternMedia } from './FocusLanternMedia'

function stubReducedMotion(initial: boolean) {
  let matches = initial
  const listeners = new Set<() => void>()
  const removeEventListener = vi.fn((_type: 'change', listener: () => void) => {
    listeners.delete(listener)
  })
  const queries: string[] = []
  vi.stubGlobal('matchMedia', (query: string) => {
    queries.push(query)
    return {
      media: query,
      get matches() {
        return matches
      },
      addEventListener: (_type: 'change', listener: () => void) => {
        listeners.add(listener)
      },
      removeEventListener,
    }
  })
  return {
    queries,
    listeners,
    removeEventListener,
    set: (value: boolean) => {
      matches = value
      for (const listener of listeners) listener()
    },
  }
}

describe('FocusLanternMedia', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renderiza <video> com source WebM e poster quando movimento reduzido está desligado', () => {
    const media = stubReducedMotion(false)
    const { container } = render(<FocusLanternMedia alt="Lanterna 3D" />)

    expect(media.queries).toContain('(prefers-reduced-motion: reduce)')
    const video = container.querySelector('video')
    expect(video).not.toBeNull()
    expect(video).toHaveAttribute('poster', FOCUS_LANTERN_MEDIA.poster)
    expect(video).toHaveAttribute('aria-label', 'Lanterna 3D')
    expect(video).not.toHaveAttribute('aria-hidden')
    expect(video?.autoplay).toBe(true)
    expect(video?.loop).toBe(true)
    expect(video?.muted).toBe(true)
    expect(video?.playsInline).toBe(true)
    expect(video).toHaveClass('size-full', 'object-cover')

    const source = video?.querySelector('source')
    expect(source).toHaveAttribute('src', FOCUS_LANTERN_MEDIA.video)
    expect(source).toHaveAttribute('type', 'video/webm')
  })

  it('marca o <video> como aria-hidden quando alt não é informado ou é vazio', () => {
    stubReducedMotion(false)
    const { container, rerender } = render(<FocusLanternMedia className="rounded-ui" />)

    let video = container.querySelector('video')
    expect(video).toHaveAttribute('aria-hidden', 'true')
    expect(video).not.toHaveAttribute('aria-label')
    expect(video).toHaveClass('rounded-ui')

    rerender(<FocusLanternMedia alt="" />)
    video = container.querySelector('video')
    expect(video).toHaveAttribute('aria-hidden', 'true')
    expect(video).not.toHaveAttribute('aria-label')
  })

  it('renderiza <img> estática com poster quando movimento reduzido está ativo', () => {
    stubReducedMotion(true)
    const { container, rerender } = render(<FocusLanternMedia />)

    let img = container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img).toHaveAttribute('src', FOCUS_LANTERN_MEDIA.poster)
    expect(img).toHaveAttribute('alt', '')
    expect(container.querySelector('video')).toBeNull()

    rerender(<FocusLanternMedia alt="Lanterna estática" />)
    img = container.querySelector('img')
    expect(img).toHaveAttribute('alt', 'Lanterna estática')
  })

  it('acompanha mudanças em prefers-reduced-motion e remove listener ao desmontar', () => {
    const media = stubReducedMotion(false)
    const { container, unmount } = render(<FocusLanternMedia alt="Lanterna" />)

    expect(container.querySelector('video')).not.toBeNull()
    expect(media.listeners.size).toBe(1)

    act(() => {
      media.set(true)
    })

    expect(container.querySelector('video')).toBeNull()
    expect(container.querySelector('img')).toHaveAttribute('src', FOCUS_LANTERN_MEDIA.poster)

    act(() => {
      media.set(false)
    })

    expect(container.querySelector('video')).not.toBeNull()

    unmount()
    expect(media.removeEventListener).toHaveBeenCalledTimes(1)
    expect(media.listeners.size).toBe(0)
  })

  it('funciona com fallback para vídeo quando window.matchMedia não existe no ambiente', () => {
    vi.stubGlobal('matchMedia', undefined)
    const { container, unmount } = render(<FocusLanternMedia />)

    expect(container.querySelector('video')).not.toBeNull()
    unmount()
  })
})
