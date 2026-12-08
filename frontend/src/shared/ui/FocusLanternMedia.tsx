import { useSyncExternalStore, type ReactElement } from 'react'
import { FOCUS_LANTERN_MEDIA } from './focusLantern'

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

function subscribeReducedMotion(onChange: () => void): () => void {
  if (typeof window.matchMedia !== 'function') {
    return () => undefined
  }
  const media = window.matchMedia(REDUCED_MOTION_QUERY)
  media.addEventListener('change', onChange)
  return () => {
    media.removeEventListener('change', onChange)
  }
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches
}

export interface FocusLanternMediaProps {
  alt?: string
  className?: string
}

/**
 * Mídia da Lanterna de Foco do Dojo: exibe o loop WebM quando não há preferência
 * de movimento reduzido e o quadro estático WebP quando `prefers-reduced-motion: reduce`
 * está ativo (acompanhando mudanças em tempo real).
 */
export function FocusLanternMedia({
  alt,
  className = 'size-full object-cover',
}: FocusLanternMediaProps): ReactElement {
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, getReducedMotionSnapshot)

  if (reducedMotion) {
    return (
      <img
        src={FOCUS_LANTERN_MEDIA.poster}
        alt={alt ?? ''}
        width={FOCUS_LANTERN_MEDIA.width}
        height={FOCUS_LANTERN_MEDIA.height}
        loading="lazy"
        className={className}
      />
    )
  }

  return (
    <video
      autoPlay
      loop
      muted
      playsInline
      poster={FOCUS_LANTERN_MEDIA.poster}
      width={FOCUS_LANTERN_MEDIA.width}
      height={FOCUS_LANTERN_MEDIA.height}
      aria-label={alt || undefined}
      aria-hidden={alt ? undefined : true}
      className={className}
    >
      <source src={FOCUS_LANTERN_MEDIA.video} type="video/webm" />
    </video>
  )
}
