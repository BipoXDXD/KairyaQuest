import { ART } from './art'

/** Mídia 3D da Lanterna de Foco do Dojo: loop VP9 leve com fallback estático WebP. */
export interface FocusLanternMediaSpec {
  video: '/art/focus/lantern-loop.webm'
  poster: typeof ART.focus.lanternStill
  width: 480
  height: 480
}

export const FOCUS_LANTERN_MEDIA: FocusLanternMediaSpec = {
  video: '/art/focus/lantern-loop.webm',
  poster: ART.focus.lanternStill,
  width: 480,
  height: 480,
}
