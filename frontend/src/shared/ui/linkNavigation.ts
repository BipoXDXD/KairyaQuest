import type { MouseEvent } from 'react'

/** Retorna true quando o clique primário sem modificadores deve navegar via SPA. */
export function shouldInterceptLinkClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}
