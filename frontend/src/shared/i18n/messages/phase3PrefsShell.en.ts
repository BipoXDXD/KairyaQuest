import type { phase3PrefsShellPtBR } from './phase3PrefsShell.pt-BR'

export const phase3PrefsShellEn = {
  'auth.prefs.title': "Kairya's coaching preferences",
  'auth.prefs.subtitle': 'Adjust coaching intensity, pauses, and quiet hours.',
  'auth.prefs.loading': 'Loading preferences…',
  'auth.prefs.loadFailed': 'Could not load your preferences right now.',
  'auth.prefs.retry': 'Try again',
  'auth.prefs.quiet.activeNow': 'Quiet hours active',
  'auth.prefs.intensity.legend': 'Coaching intensity',
  'auth.prefs.intensity.gentle': 'Gentle',
  'auth.prefs.intensity.gentleDesc': 'Spaced, low-pressure nudges on busy days.',
  'auth.prefs.intensity.balanced': 'Balanced',
  'auth.prefs.intensity.balancedDesc': 'Steady check-ins to keep your weekly pace.',
  'auth.prefs.intensity.firm': 'Firm',
  'auth.prefs.intensity.firmDesc': 'More frequent, direct nudges when tasks fall behind.',
  'auth.prefs.intensity.item': '{label}: {description}',
  'auth.prefs.intensity.help': 'Sets how Kairya nudges and reminds you throughout the week.',
  'auth.prefs.pause.label': 'Pause Kairya reminders',
  'auth.prefs.pause.reassurance':
    'Pausing reminders never removes your XP, achievements, streak, or progress.',
  'auth.prefs.quiet.legend': 'Quiet hours (Brasília time)',
  'auth.prefs.quiet.toggle': 'Enable quiet hours',
  'auth.prefs.quiet.help': 'During this window in America/Sao_Paulo, Kairya avoids active nudges.',
  'auth.prefs.quiet.startLabel': 'Start',
  'auth.prefs.quiet.endLabel': 'End',
  'auth.prefs.quiet.equalError': 'Choose an end hour different from the start hour.',
  'auth.prefs.save': 'Save preferences',
  'auth.prefs.saving': 'Saving preferences…',
  'auth.prefs.saved': 'Kairya coaching preferences saved.',
  'auth.prefs.saveError': 'Could not save your preferences. Please try again.',
  'ui.errorBoundary.title': 'Something went wrong in this section',
  'ui.errorBoundary.body':
    'The rest of KairyaQuest is still working. Reload this section to try again.',
  'ui.errorBoundary.retry': 'Reload section',
  'shell.offlineBanner.pending.one': '1 local review waiting to sync.',
  'shell.offlineBanner.pending.other': '{count} local reviews waiting to sync.',
  'shell.offlineBanner.offlineWithPending.one':
    'Offline mode active. 1 local review waiting to sync.',
  'shell.offlineBanner.offlineWithPending.other':
    'Offline mode active. {count} local reviews waiting to sync.',
} as const satisfies Readonly<Record<keyof typeof phase3PrefsShellPtBR, string>>
