/**
 * O mapa da arte servida em `public/art/` (versionada pela Fase 7). Todo
 * componente pega o caminho daqui, nunca de string solta; o `assets.test.ts`
 * reprova caminho sem arquivo e arquivo acima de 200 KB.
 */
export const ART = {
  kairya: {
    portrait: '/art/kairya/portrait.webp',
    neutral: '/art/kairya/neutral.webp',
    listening: '/art/kairya/listening.webp',
    thinking: '/art/kairya/thinking.webp',
    celebrating: '/art/kairya/celebrating.webp',
    concerned: '/art/kairya/concerned.webp',
    avatar: '/art/kairya/avatar.webp',
  },
  scenes: {
    hq: '/art/scenes/hq.webp',
    campaigns: '/art/scenes/campaigns.webp',
    flashcards: '/art/scenes/flashcards.webp',
    quiz: '/art/scenes/quiz.webp',
    subjects: '/art/scenes/subjects.webp',
    journal: '/art/scenes/journal.webp',
    drafts: '/art/scenes/drafts.webp',
    account: '/art/scenes/account.webp',
  },
  empty: {
    missions: '/art/empty/missions.webp',
    plan: '/art/empty/plan.webp',
    'campaign-new': '/art/empty/campaign-new.webp',
    flashcards: '/art/empty/flashcards.webp',
    subjects: '/art/empty/subjects.webp',
    journal: '/art/empty/journal.webp',
    drafts: '/art/empty/drafts.webp',
  },
  trial: { weeklyTrial: '/art/trial/weekly-trial.webp' },
  focus: { lanternStill: '/art/focus/lantern-still.webp' },
  emblems: {
    emblem_lantern_seed: '/art/emblems/lantern-seed.webp',
    emblem_first_flame: '/art/emblems/first-flame.webp',
    emblem_seven_moons: '/art/emblems/seven-moons.webp',
    emblem_steel_quill: '/art/emblems/steel-quill.webp',
    emblem_kairya_crest: '/art/emblems/kairya-crest.webp',
    emblem_star_seal: '/art/emblems/star-seal.webp',
  },
} as const satisfies Record<string, Record<string, `/art/${string}.webp`>>
