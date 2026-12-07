import { describe, expect, it } from 'vitest'
import { TURNTABLE } from './turntable'

describe('TURNTABLE', () => {
  it('aponta para o video e poster publicados do turntable 3D', () => {
    expect(TURNTABLE).toEqual({
      video: '/art/kairya/turntable.webm',
      poster: '/art/kairya/turntable.webp',
      width: 480,
      height: 600,
    })
  })
})
