import type { ReactElement } from 'react'
import { ART } from '../../shared/ui'
import { isEmblemCode } from './cosmeticsApi'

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

/**
 * Emblema do dojo: renderiza o render 3D PBR de `ART.emblems` para códigos
 * conhecidos e mantém o fallback geométrico em `currentColor` para códigos
 * futuros desconhecidos (`aria-hidden="true"`).
 */
export function CosmeticEmblem({ code, size = 'md' }: CosmeticEmblemProps): ReactElement {
  const px = SIZE_PX[size]
  if (isEmblemCode(code)) {
    return (
      <img
        src={ART.emblems[code]}
        alt=""
        aria-hidden="true"
        data-testid="cosmetic-emblem"
        data-emblem-code={code}
        width={px}
        height={px}
        className="shrink-0 rounded-ui object-cover"
      />
    )
  }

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
      <circle cx="16" cy="16" r="11" />
      <path d="M16 10l5 6-5 6-5-6z" />
    </svg>
  )
}
