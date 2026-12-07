import type { ReactElement } from 'react'
import { isEmblemCode, type EmblemCode } from './cosmeticsApi'

export type EmblemSize = 'sm' | 'md' | 'lg'

export interface CosmeticEmblemProps {
  code: string
  size?: EmblemSize
}

const SIZE_PX: Record<EmblemSize, number> = {
  sm: 20,
  md: 28,
  lg: 40,
}

function EmblemArtwork({ code }: { code: EmblemCode }): ReactElement {
  switch (code) {
    case 'emblem_lantern_seed':
      return (
        <>
          <path d="M16 3v3" />
          <path d="M10 6h12l2 4H8z" />
          <rect x="8" y="10" width="16" height="16" rx="3" />
          <path d="M10 26h12v3H10z" />
          <path d="M16 23v-7" />
          <path d="M16 17c-3 0-4-2-4-4 2 0 4 1 4 4z" />
          <path d="M16 19c3 0 4-2 4-4-2 0-4 1-4 4z" />
        </>
      )
    case 'emblem_first_flame':
      return (
        <>
          <path d="M16 4c4 5 7 8 7 13a7 7 0 0 1-14 0c0-3 1.5-5.5 3.5-8 .5 2 1.5 3 2.5 3.5C15 9.5 15 6.5 16 4z" />
          <path d="M16 14c1.8 2 2.5 3.5 2.5 5a2.5 2.5 0 0 1-5 0c0-1.5.7-3 2.5-5z" />
          <path d="M8 27h16" />
          <path d="M11 24h10" />
        </>
      )
    case 'emblem_seven_moons':
      return (
        <>
          <path d="M20.5 10.5a7.5 7.5 0 1 0 0 11 6 6 0 0 1 0-11z" />
          <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
          <circle cx="14" cy="5" r="1" fill="currentColor" stroke="none" />
          <circle cx="21" cy="6" r="1" fill="currentColor" stroke="none" />
          <circle cx="26" cy="11" r="1" fill="currentColor" stroke="none" />
          <circle cx="26" cy="21" r="1" fill="currentColor" stroke="none" />
          <circle cx="21" cy="26" r="1" fill="currentColor" stroke="none" />
          <circle cx="14" cy="27" r="1" fill="currentColor" stroke="none" />
        </>
      )
    case 'emblem_steel_quill':
      return (
        <>
          <path d="M25 5c-7 1-13 6-16 14l4 4c8-3 13-9 12-18z" />
          <path d="M13 23l-4 4" />
          <path d="M15 17l5-5" />
          <circle cx="19" cy="13" r="1" fill="currentColor" stroke="none" />
          <path d="M6 28h14" />
        </>
      )
    case 'emblem_kairya_crest':
      return (
        <>
          <circle cx="16" cy="16" r="12" />
          <path d="M16 7l4 9-4 9-4-9z" />
          <path d="M7 16l9-4 9 4-9 4z" />
          <circle cx="16" cy="16" r="2" fill="currentColor" stroke="none" />
        </>
      )
    case 'emblem_star_seal':
      return (
        <>
          <circle cx="16" cy="16" r="12" />
          <circle cx="16" cy="16" r="9" />
          <path d="M16 7l2.2 6.8L25 16l-6.8 2.2L16 25l-2.2-6.8L7 16l6.8-2.2z" />
          <path d="M10.5 10.5l3 3M21.5 10.5l-3 3M21.5 21.5l-3-3M10.5 21.5l3-3" />
        </>
      )
  }
}

/**
 * Ícone vetorial original de emblema do dojo, em `currentColor` (zero hex
 * literal) e decorativo (`aria-hidden="true"`).
 */
export function CosmeticEmblem({ code, size = 'md' }: CosmeticEmblemProps): ReactElement {
  const px = SIZE_PX[size]
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-testid="cosmetic-emblem"
      data-emblem-code={code}
      viewBox="0 0 32 32"
      width={px}
      height={px}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {isEmblemCode(code) ? (
        <EmblemArtwork code={code} />
      ) : (
        <>
          <circle cx="16" cy="16" r="11" />
          <path d="M16 10l5 6-5 6-5-6z" />
        </>
      )}
    </svg>
  )
}
