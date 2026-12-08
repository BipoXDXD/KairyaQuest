import { audioSrc, type AudioSrc } from './audioSrc'

/** Os 16 efeitos curtos, na ordem da spec §9 + M1.2 + Fase 7. */
export const SFX_NAMES = [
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
] as const

export type SfxName = (typeof SFX_NAMES)[number]

export function sfxSrc(name: SfxName): AudioSrc {
  return audioSrc(`/audio/sfx/${name}.mp3`)
}
