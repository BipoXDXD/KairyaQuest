import { expect, test } from 'vitest'
import { audioSrc } from './audioSrc'
import { SFX_NAMES, sfxSrc } from './sfx'

test('há os 16 efeitos esperados, na ordem da spec, M1.2 e Fase 7', () =>
  expect(SFX_NAMES).toEqual([
    'mission_done',
    'xp_tick',
    'level_up',
    'achievement',
    'weekly_trial_unlocked',
    'lantern_lit',
    'proposal_arrived',
    'message_sent',
    'soft_error',
    'streak_kept',
    'trail_step',
    'panel_open',
    'card_flip',
    'focus_chime',
    'subject_unlock',
    'cosmetic_equip',
  ]))

test('sfxSrc aponta para /audio/sfx', () =>
  expect(sfxSrc('lantern_lit')).toBe('/audio/sfx/lantern_lit.mp3'))

test('audioSrc não aceita texto fora de /audio/*.mp3', () => {
  // @ts-expect-error -- caminho fora do padrão não compila
  audioSrc('Bom dia.')
  expect(audioSrc('/audio/sfx/x.mp3')).toBe('/audio/sfx/x.mp3')
})
