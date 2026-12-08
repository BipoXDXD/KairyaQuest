/// <reference types="node" />
import { describe, expect, it } from 'vitest'
import { sourceExists, sourceSize } from '../../test/readSource'
import { FOCUS_LANTERN_MEDIA } from './focusLantern'

const MAX_VIDEO_BYTES = 200 * 1024

describe('FOCUS_LANTERN_MEDIA', () => {
  it('aponta para o vídeo loop 3D e poster estático existentes e dentro do teto de 200 KB', () => {
    expect(FOCUS_LANTERN_MEDIA).toEqual({
      video: '/art/focus/lantern-loop.webm',
      poster: '/art/focus/lantern-still.webp',
      width: 480,
      height: 480,
    })
    const videoPath = `public${FOCUS_LANTERN_MEDIA.video}`
    const posterPath = `public${FOCUS_LANTERN_MEDIA.poster}`
    expect(sourceExists(videoPath)).toBe(true)
    expect(sourceExists(posterPath)).toBe(true)
    expect(sourceSize(videoPath)).toBeGreaterThan(10_000)
    expect(sourceSize(videoPath)).toBeLessThanOrEqual(MAX_VIDEO_BYTES)
  })
})
