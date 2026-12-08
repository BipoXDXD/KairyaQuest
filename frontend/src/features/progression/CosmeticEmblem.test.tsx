import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ART } from '../../shared/ui'
import { EMBLEM_CODES } from './cosmeticsApi'
import { CosmeticEmblem } from './CosmeticEmblem'

describe('CosmeticEmblem', () => {
  it.each(EMBLEM_CODES)('renderiza %s como imagem 3D PBR decorativa de ART.emblems', (code) => {
    render(<CosmeticEmblem code={code} />)
    const img = screen.getByTestId('cosmetic-emblem')
    expect(img.tagName.toLowerCase()).toBe('img')
    expect(img).toHaveAttribute('src', ART.emblems[code])
    expect(img).toHaveAttribute('alt', '')
    expect(img).toHaveAttribute('aria-hidden', 'true')
    expect(img).toHaveAttribute('data-emblem-code', code)
    expect(img).toHaveAttribute('width', '28')
    expect(img).toHaveAttribute('height', '28')
    expect(img).toHaveClass('rounded-ui', 'object-cover')
  })

  it('aceita tamanhos sm, md e lg e codigo desconhecido como fallback SVG seguro', () => {
    const { rerender, container } = render(<CosmeticEmblem code="emblem_lantern_seed" size="sm" />)
    const sm = screen.getByTestId('cosmetic-emblem')
    expect(sm).toHaveAttribute('width', '20')
    expect(sm).toHaveAttribute('height', '20')

    rerender(<CosmeticEmblem code="emblem_first_flame" size="lg" />)
    const lg = screen.getByTestId('cosmetic-emblem')
    expect(lg).toHaveAttribute('width', '40')
    expect(lg).toHaveAttribute('height', '40')

    rerender(<CosmeticEmblem code="emblem_futuro_desconhecido" />)
    const fallback = screen.getByTestId('cosmetic-emblem')
    expect(fallback.tagName.toLowerCase()).toBe('svg')
    expect(fallback).toHaveAttribute('aria-hidden', 'true')
    expect(fallback).toHaveAttribute('data-emblem-code', 'emblem_futuro_desconhecido')
    expect(fallback).toHaveAttribute('stroke', 'currentColor')
    expect(container.innerHTML).not.toMatch(/#[0-9a-fA-F]{3,8}/)
  })
})
