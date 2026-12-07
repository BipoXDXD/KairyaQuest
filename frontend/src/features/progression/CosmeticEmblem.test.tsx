import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { EMBLEM_CODES } from './cosmeticsApi'
import { CosmeticEmblem } from './CosmeticEmblem'

describe('CosmeticEmblem', () => {
  it.each(EMBLEM_CODES)('renderiza %s como SVG decorativo em currentColor', (code) => {
    const { container } = render(<CosmeticEmblem code={code} />)
    const svg = screen.getByTestId('cosmetic-emblem')
    expect(svg.tagName.toLowerCase()).toBe('svg')
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg).toHaveAttribute('data-emblem-code', code)
    expect(svg).toHaveAttribute('stroke', 'currentColor')
    expect(container.innerHTML).not.toMatch(/#[0-9a-fA-F]{3,8}/)
  })

  it('aceita tamanhos sm, md e lg e codigo desconhecido como fallback seguro', () => {
    const { rerender } = render(<CosmeticEmblem code="emblem_lantern_seed" size="sm" />)
    expect(screen.getByTestId('cosmetic-emblem')).toHaveAttribute('width', '20')

    rerender(<CosmeticEmblem code="emblem_first_flame" size="lg" />)
    expect(screen.getByTestId('cosmetic-emblem')).toHaveAttribute('width', '40')

    rerender(<CosmeticEmblem code="emblem_futuro_desconhecido" />)
    expect(screen.getByTestId('cosmetic-emblem')).toHaveAttribute(
      'data-emblem-code',
      'emblem_futuro_desconhecido',
    )
  })
})
