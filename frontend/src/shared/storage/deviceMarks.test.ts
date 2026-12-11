import { describe, expect, it } from 'vitest'
import { memoryStorage } from '../../test/audioDoubles'
import {
  clearDeviceMarks,
  GREETING_STORAGE_KEY,
  LANTERN_REVEAL_KEY,
  STREAK_STORAGE_KEY,
} from './deviceMarks'

describe('clearDeviceMarks', () => {
  it('apaga só as marcas de estudo e conserva idioma, som e painel', () => {
    const storage = memoryStorage({
      [GREETING_STORAGE_KEY]: '2026-12-11',
      [STREAK_STORAGE_KEY]: '5',
      [LANTERN_REVEAL_KEY]: '2026-12-11',
      'kairyaquest.locale': 'en',
      'kairyaquest.sound': '{"voice":true,"sfx":true}',
      'kairyaquest.soundInvite': '1',
      'kairyaquest.tutor-panel.open': 'true',
    })

    clearDeviceMarks(storage)

    expect(storage.getItem('kairyaquest.lastGreeting')).toBeNull()
    expect(storage.getItem('kairyaquest.lastStreak')).toBeNull()
    expect(storage.getItem('kairyaquest.lanternRevealSeen')).toBeNull()
    expect(storage.length).toBe(4)
  })

  it('sem storage, ou com o storage bloqueado, não lança', () => {
    const blocked = memoryStorage()
    blocked.removeItem = () => {
      throw new DOMException('bloqueado', 'SecurityError')
    }

    expect(() => clearDeviceMarks(null)).not.toThrow()
    expect(() => clearDeviceMarks(blocked)).not.toThrow()
  })
})
