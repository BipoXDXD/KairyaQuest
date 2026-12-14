import type { Messages } from '../catalog'
import { phase10EvolutionEn } from './phase10Evolution.en'
import { phase11LimitsEn } from './phase11Limits.en'
import { phase11RobustnessEn } from './phase11Robustness.en'
import { phase12IntegrationEn } from './phase12Integration.en'
import { phase12QuizEn } from './phase12Quiz.en'
import { phase3AnalyticsFlashcardsEn } from './phase3AnalyticsFlashcards.en'
import { phase3PrefsShellEn } from './phase3PrefsShell.en'
import { phase4CheckinEn } from './phase4Checkin.en'
import { phase4CosmeticsEn } from './phase4Cosmetics.en'
import { phase4JournalEn } from './phase4Journal.en'
import { phase4ShellEn } from './phase4Shell.en'
import { phase4SubjectsEn } from './phase4Subjects.en'
import { phase5PwaMobileEn } from './phase5PwaMobile.en'
import { phase5TutorToolsEn } from './phase5TutorTools.en'
import { phase6AuthDesktopEn } from './phase6AuthDesktop.en'
import { phase7AccountCampaignsEn } from './phase7AccountCampaigns.en'
import { phase7AreasEn } from './phase7Areas.en'
import { phase7LegalEn } from './phase7Legal.en'
import { phase7ShellHqEn } from './phase7ShellHq.en'
import { phase8PrivacyEn } from './phase8Privacy.en'
import { phase9RemindersEn } from './phase9Reminders.en'

/**
 * As mesmas chaves de `ptBR`; o `satisfies` reprova chave faltando ou sobrando.
 * Os nomes dos idiomas sao a sigla visivel seguida do endonimo, iguais nos
 * dois catalogos: o nome acessivel comeca pelo texto visivel (WCAG 2.5.3).
 */
export const en = {
  'shell.locale.label': 'Language',
  'shell.locale.ptBR': 'PT, Português (Brasil)',
  'shell.locale.en': 'EN, English',
  'shell.locale.ptBR.endonym': 'Português (Brasil)',
  'shell.locale.en.endonym': 'English',
  'shell.locale.saveFailed':
    "Couldn't save {language} as your language. The server didn't confirm the change. Please try again.",
  // Falas gravadas da Kairya (F6): fonte da legenda e do roteiro da F8.
  // Sem número, nome nem placeholder: o específico vai só na legenda.
  'kairya.lines.greet_morning_1': "Good morning. What's today's first step?",
  'kairya.lines.greet_morning_2': 'Good morning. Start with the easy part and warm up.',
  'kairya.lines.greet_afternoon_1': 'Good afternoon. Good to see you. What fits right now?',
  'kairya.lines.greet_afternoon_2': 'Good afternoon. A short block still counts as training.',
  'kairya.lines.greet_evening_1': "Good evening. Good to see you. What's today's step?",
  'kairya.lines.greet_evening_2': 'Good evening. Short on time? Pick just one thing.',
  'kairya.lines.mission_done_1': "Done. That's real training.",
  'kairya.lines.mission_done_2': 'One more step taken. Training well done.',
  'kairya.lines.mission_done_3': 'Finished. Take a breath and pick the next one.',
  'kairya.lines.mission_done_4': "That's it. This is how consistency is built.",
  'kairya.lines.weekly_trial_done_1': 'Weekly trial cleared. You trained for this.',
  'kairya.lines.weekly_trial_done_2': 'Bigger challenge done. That was a whole week of training.',
  'kairya.lines.level_up_1': 'You built this, day by day.',
  'kairya.lines.level_up_2': 'Level up. Your foundation got stronger.',
  'kairya.lines.level_up_3': 'New level. That was training, not luck.',
  'kairya.lines.achievement_1': "Another mark on the path. It's yours.",
  'kairya.lines.achievement_2': 'New achievement. It shows what you did.',
  'kairya.lines.achievement_3': "That's worth marking. You made it happen.",
  'kairya.lines.eval_meets_1': 'That meets it. On to the next step.',
  'kairya.lines.eval_meets_2': 'That meets it. Your evidence shows what you learned.',
  'kairya.lines.eval_partial_1': "Almost there. Check what's missing and adjust.",
  'kairya.lines.eval_partial_2': 'Good base here. One piece is missing; want to finish it?',
  'kairya.lines.eval_not_meets_1': "Not there yet. Want to look at what's missing together?",
  'kairya.lines.eval_not_meets_2': 'Not yet. Start with the point the review flagged.',
  'kairya.lines.streak_kept_1': "One more day of training. That's how it builds.",
  'kairya.lines.streak_kept_2': 'Daily drill done. Your rhythm is showing.',
  'kairya.lines.comeback_1': "Your streak reset. What you learned didn't. Go again today?",
  'kairya.lines.comeback_2': 'Good to see you back. One small step restarts it.',
  'kairya.lines.week_plan_created_1': "Plan set. Now it's one day at a time.",
  'kairya.lines.week_plan_created_2': "Week planned. Start with today's drill.",
  'kairya.lines.proposal_accepted_1': "Deal. It's on your list.",
  'kairya.lines.proposal_accepted_2': "Agreed. Start on it whenever you're ready.",
  'kairya.lines.tutor_offline_1': "I lost the connection. Let's try again in a moment.",
  'kairya.lines.tutor_offline_2': "I couldn't answer just now. Try again in a moment.",
  'kairya.lines.farewell_1': 'Good training today. Rest is part of it too.',
  'kairya.lines.farewell_2': "That's enough for today. We'll pick it up tomorrow.",
  'kairya.lines.focus_paused_1': 'Paused cleanly. Your study block stays saved until you return.',
  'kairya.lines.focus_resumed_1': 'Back in focus. Pick up right where you paused.',
  'kairya.lines.flashcards_done_1': 'Review finished. What settled today will stay longer.',
  'kairya.lines.flashcards_done_2': 'Cards caught up. Tomorrow builds on what you reviewed.',
  'kairya.lines.deck_imported_1':
    'Deck is ready on the table. Start your first review round anytime.',
  'kairya.lines.prefs_saved_1': 'Preferences saved. I will respect your pace and your quiet hours.',
  'kairya.lines.subject_unlocked_1': 'New subject unlocked on the map. The path just opened.',
  'kairya.lines.subject_mastered_1': 'Subject mastered. You closed that cycle with steady work.',
  'kairya.lines.cosmetic_equipped_1': 'New dojo emblem equipped. Good choice.',
  'kairya.lines.checkin_prompt_1': 'How about one short step right now to pick up the pace?',
  'kairya.lines.journal_milestone_1':
    'Another milestone logged in the journal. You can see the progress.',
  'kairya.lines.quiz_start_1': 'Practice test open. Take it calmly, one question at a time.',
  'kairya.lines.quiz_time_up_1': "Time's up. Let's look at what you've already built.",
  'kairya.lines.quiz_grading_1':
    'Now compare with the answers. Mark yourself honestly, not harshly.',
  'kairya.lines.quiz_done_1': 'Practice test done. Now you know what already holds.',
  'kairya.lines.quiz_done_2': 'Done. Every answer today shows where to go next.',
  'kairya.lines.quiz_requeued_1': "Those cards are back today. One at a time, they'll settle.",
  'kairya.face.neutral': 'Kairya, calm, hands joined in front',
  'kairya.face.listening': 'Kairya listens, head tilted, hand on her chin',
  'kairya.face.thinking': 'Kairya thinks, eyes up, hand beneath her chin',
  'kairya.face.celebrating': 'Kairya celebrates, fist raised, wide smile',
  'kairya.face.concerned': 'Kairya looks on, attentive and concerned, offering an open hand',
  'kairya.turntable.alt': 'Kairya turns around, celebrating your new level',
  'kairya.turntable.placeholderAlt': 'Kairya celebrates your new level',
  'kairya.turntable.pause': 'Pause the animation',
  'kairya.turntable.resume': 'Resume the animation',
  'kairya.speaker': 'Kairya',
  'kairya.bubble.close': "Dismiss Kairya's message",

  'shell.nav.label': 'Areas',
  'shell.brand.name': 'KairyaQuest',
  'shell.brand.tagline': 'Your study journey',
  'shell.area.headquarters': 'Headquarters',
  'shell.area.campaigns': 'Campaigns',
  'shell.area.flashcards': 'Flashcards',
  'shell.area.drafts': 'Drafts',
  'shell.area.sessions': 'Account and sessions',
  'shell.nav.dueBadge': '{count} due',
  'shell.offlineNotice':
    'Offline mode active. Some remote actions stay unavailable until you reconnect.',
  'shell.frozenNotice': 'Update in progress. Editing is temporarily locked to preserve your work.',
  'shell.notFound.title': 'Page not found',
  'shell.notFound.body': 'This address does not match an area in KairyaQuest.',
  'shell.notFound.action': 'Go to Headquarters',

  'headquarters.header.title': 'Headquarters — your study dashboard',
  'headquarters.header.subtitle': "What's open, with its deadline and reward.",
  'headquarters.dojo.title': 'Evening dojo focus',
  'headquarters.dojo.subtitle':
    'One block at a time: track your progress, today’s training, and open missions.',

  'ui.dialog.cancel': 'Cancel',
  'ui.language.short.ptBR': 'PT',
  'ui.language.short.en': 'EN',
  'ui.loading': 'Loading…',
  'ui.sound.voice': "Kairya's voice",
  'ui.sound.sfx': 'Sound effects',

  'audio.controls.label': 'Sound',
  'audio.invite.title': 'Want to hear Kairya?',
  'audio.invite.body':
    'Voice and sound effects are optional, and captions always show. You can change this in the menu anytime.',
  'audio.invite.accept': 'Turn on voice and effects',
  'audio.invite.decline': 'Not now',

  'shared.apiError.network.message': "Couldn't reach the server. The connection failed.",
  'shared.apiError.network.recovery': 'Check your connection and try again.',
  'shared.apiError.timeout.message': "The server didn't respond. It took too long to answer.",
  'shared.apiError.timeout.recovery': 'Try again in a moment.',
  'shared.apiError.http.message': "The request didn't go through. The server returned an error.",
  'shared.apiError.http.recovery': 'Try again in a moment.',
  'shared.apiError.format.message':
    "The response couldn't be read. It arrived in an unexpected format.",
  'shared.apiError.format.recovery': 'Try again.',
  'shared.apiError.interrupted.message':
    "The response didn't arrive in full. The connection dropped midway.",
  'shared.apiError.interrupted.recovery': 'Try again.',
  'shared.apiError.serverBusy.message': 'The server is busy right now.',
  'shared.apiError.serverBusy.recovery': 'Try again in a few seconds.',

  'missions.state.pending': 'Pending',
  'missions.state.inProgress': 'In progress',
  'missions.state.completed': 'Completed',
  'missions.rescheduleReason.difficulty': 'Difficulty',
  'missions.rescheduleReason.lackOfTime': 'Lack of time',
  'missions.rescheduleReason.priorityChange': 'Change of priority',

  'missions.failure.refresh': 'Refresh to see the current state.',
  'missions.failure.tryAgain': 'Try again.',
  'missions.failure.notAvailable':
    "This mission isn't available anymore. It may have been removed.",
  'missions.failure.reusedOperation':
    "Couldn't record this attempt. Its request ID was already used.",

  'missions.completionFailure.notFound.message':
    "This mission isn't on the board anymore. It may have been removed.",
  'missions.completionFailure.notFound.recovery': 'Refresh to see the current missions.',
  'missions.completionFailure.alreadyCompleted.message':
    "Couldn't complete this mission. It was already completed.",
  'missions.completionFailure.alreadyCompleted.recovery':
    'Refresh the board to see the current state.',
  'missions.completionFailure.expired.message':
    "Couldn't complete this mission. Its deadline has already passed.",
  'missions.completionFailure.unconfirmed.message':
    "Couldn't confirm the completion. The server's answer was lost.",
  'missions.completionFailure.unconfirmed.recovery':
    "Retrying is safe: the mission won't be completed twice.",
  'missions.completionFailure.unconfirmed.timeout':
    "Couldn't confirm the completion: the server timed out.",
  'missions.completionFailure.unconfirmed.network':
    "Couldn't confirm the completion: the server is unreachable.",
  'missions.completionFailure.evidenceRejected.message':
    "The evidence wasn't accepted. The text or link is invalid.",
  'missions.completionFailure.evidenceRejected.recovery': 'Check both and send again.',

  'missions.startFailure.alreadyStarted.message':
    "Couldn't start this mission. It was already started or completed.",
  'missions.startFailure.expired.message':
    "Couldn't start this mission. Its deadline has already passed.",
  'missions.startFailure.unconfirmed.message':
    "Couldn't confirm the start. The server's answer was lost.",
  'missions.startFailure.unconfirmed.recovery': "Retrying is safe: the mission won't start twice.",
  'missions.startFailure.unconfirmed.timeout': "Couldn't confirm the start: the server timed out.",
  'missions.startFailure.unconfirmed.network':
    "Couldn't confirm the start: the server is unreachable.",

  'missions.rescheduleFailure.deadlinePassed.message':
    "Couldn't reschedule. The new deadline is in the past.",
  'missions.rescheduleFailure.deadlinePassed.recovery': 'Pick a future date and time.',
  'missions.rescheduleFailure.tooFar.message':
    "Couldn't reschedule. The new deadline is more than {days} days away.",
  'missions.rescheduleFailure.tooFar.recovery': 'Pick an earlier date.',
  'missions.rescheduleFailure.unchanged.message':
    "Couldn't reschedule. The new deadline matches the current one.",
  'missions.rescheduleFailure.unchanged.recovery': 'Pick a different time.',
  'missions.rescheduleFailure.alreadyCompleted.message':
    "Couldn't reschedule this mission. It's already completed.",
  'missions.rescheduleFailure.derivedDeadline.message':
    "Couldn't reschedule this mission. Its deadline comes from the weekly plan.",
  'missions.rescheduleFailure.unconfirmed.message':
    "Couldn't confirm the new deadline. The server's answer was lost.",
  'missions.rescheduleFailure.unconfirmed.recovery':
    "Retrying is safe: the deadline won't change twice.",
  'missions.rescheduleFailure.unconfirmed.timeout':
    "Couldn't confirm the new deadline: the server timed out.",
  'missions.rescheduleFailure.unconfirmed.network':
    "Couldn't confirm the new deadline: the server is unreachable.",
  'missions.rescheduleFailure.notAccepted.message':
    "The new deadline wasn't accepted. The date or reason is invalid.",
  'missions.rescheduleFailure.notAccepted.recovery': 'Check both and try again.',

  'missions.evaluationFailure.noEvidence.message':
    "Kairya couldn't evaluate this mission. It has no evidence to review.",
  'missions.evaluationFailure.inProgress.message':
    "Couldn't request a new evaluation. Kairya is already reviewing this submission.",
  'missions.evaluationFailure.inProgress.recovery': 'Try again in a moment.',
  'missions.evaluationFailure.providerNotConfigured.message':
    "Kairya is offline. The AI provider isn't configured.",
  'missions.evaluationFailure.providerNotConfigured.recovery':
    'Configure the provider and try again.',
  'missions.evaluationFailure.providerUnavailable.message':
    "Kairya couldn't evaluate this right now. The AI provider didn't respond.",
  'missions.evaluationFailure.timeout.message':
    "The evaluation didn't finish. It took too long to complete.",
  'missions.evaluationFailure.invalidEvaluation.message':
    "The evaluation couldn't be used. Kairya answered outside the rubric.",
  'missions.evaluationFailure.generic.message':
    "Couldn't request the evaluation. The server's answer was lost.",
  'missions.evaluationFailure.generic.recovery':
    'Retrying is safe: the bonus is never granted twice.',
  'missions.evaluationFailure.generic.timeout':
    "Couldn't request the evaluation: the server timed out.",
  'missions.evaluationFailure.generic.network':
    "Couldn't request the evaluation: the server is unreachable.",

  'tutoring.name': 'Kairya',
  'tutoring.panel.subtitle': 'your tutor',
  'tutoring.panel.collapse': "Collapse Kairya's panel",
  'tutoring.panel.expand': "Open Kairya's panel",
  'tutoring.panel.openSheet': 'Talk to Kairya',
  'tutoring.panel.closeSheet': 'Close the conversation',

  'tutoring.conversation.region': 'Conversation with Kairya',
  'tutoring.conversation.greeting':
    'This is where you talk with Kairya, your tutor. Ask for a study mission or bring a question.',
  'tutoring.history.loading': 'Loading the conversation…',
  'tutoring.history.loadFailed':
    "Couldn't load your conversation with Kairya. The request failed. Use the button to try again.",
  'tutoring.status.loadFailed':
    "Couldn't check whether Kairya is available. The request failed. Use the button to try again.",
  'tutoring.retryLoad': 'Try again',
  'tutoring.retry': 'Try again',
  'tutoring.writing': 'Kairya is writing…',
  'tutoring.message.author.user': 'You',
  'tutoring.message.mark.generating': 'Answer in progress',
  'tutoring.message.mark.interrupted': 'Answer interrupted',
  'tutoring.message.mark.failed': 'Answer failed',
  'tutoring.message.fallback':
    "Answered by a substitute model ({model}) because the main model couldn't answer this question.",
  'tutoring.input.label': 'Your message to Kairya',
  'tutoring.shortcuts.label': 'Quick shortcuts',
  'tutoring.shortcut.notUnderstood': "I didn't understand",
  'tutoring.shortcut.wantHint': 'I want a hint',
  'tutoring.shortcut.splitMission': 'Split this mission',
  'tutoring.shortcut.shortOnTime': "I'm short on time",
  'tutoring.shortcut.replanWeek': 'Replan my week',
  'tutoring.send.idle': 'Send',
  'tutoring.send.busy': 'Sending…',
  'tutoring.counter.remaining.zero': '0 characters left.',
  'tutoring.counter.remaining.one': '1 character left.',
  'tutoring.counter.remaining.other': '{count} characters left.',
  'tutoring.counter.over.one': '1 character over the {max} limit.',
  'tutoring.counter.over.other': '{count} characters over the {max} limit.',

  'tutoring.answer.announce.complete': 'Kairya finished answering.',
  'tutoring.answer.announce.cut':
    "Kairya's answer ran too long and was cut off. Try asking in parts.",
  'tutoring.answer.announce.incomplete': "Kairya's answer arrived incomplete.",
  'tutoring.answer.note.long':
    "Kairya's last answer was cut off for being too long. Ask in parts; retrying may cut again.",
  'tutoring.answer.note.refused':
    "Kairya couldn't answer your last question. Retrying will likely give the same result. Ask a different way.",
  'tutoring.answer.note.general':
    "Your last question has no complete answer. The result is unknown. Retrying is safe: your question won't repeat.",

  'tutoring.decision.confirm': 'Confirm',
  'tutoring.decision.confirming': 'Confirming…',
  'tutoring.decision.reject': 'Decline',
  'tutoring.decision.rejecting': 'Declining…',
  'tutoring.decision.refresh': 'Refresh the conversation',

  'tutoring.proposal.title': 'Mission proposal',
  'tutoring.proposal.target': 'the proposal: {instructions}',
  'tutoring.proposal.criterion': 'Completion criterion:',
  'tutoring.proposal.difficulty': 'Difficulty',
  'tutoring.proposal.difficultyValue': '{value} of {max}',
  'tutoring.proposal.estimate': 'Estimate',
  'tutoring.proposal.minutes': '{minutes} min',
  'tutoring.proposal.deadline': 'Deadline',
  'tutoring.proposal.created': 'Mission created',
  'tutoring.proposal.createdAnnouncement': 'Mission created: {instructions}',
  'tutoring.proposal.rejected': 'Proposal declined',
  'tutoring.proposal.rejectedAnnouncement': 'Proposal declined: {instructions}',
  'tutoring.proposal.boardLink': 'See it at Headquarters',
  'tutoring.proposal.unknown': "This version can't display this proposal.",
  'tutoring.proposal.line.create': "I've left a mission proposal for you to review.",
  'tutoring.proposal.line.reschedule': "I've left a new deadline proposal for you to review.",
  'tutoring.proposal.line.plan': "I've left a weekly plan proposal for you to review.",

  'tutoring.plan.title': 'Weekly plan proposal',
  'tutoring.plan.target': 'the weekly plan for {week}',
  'tutoring.plan.week': 'Week of {date}',
  'tutoring.plan.mode.create': 'New plan',
  'tutoring.plan.mode.replan': 'Partial replan',
  'tutoring.plan.special.title': 'Weekly trial',
  'tutoring.plan.special.preserved': 'Preserved',
  'tutoring.plan.days.title': 'Weekly drills',
  'tutoring.plan.day.number': 'Day {n}',
  'tutoring.plan.day.preserved': 'Preserved',
  'tutoring.plan.confirmed': 'Plan created',
  'tutoring.plan.confirmedAnnouncement': 'Weekly plan confirmed: {week}',
  'tutoring.plan.rejectedAnnouncement': 'Weekly plan proposal declined: {week}',
  'tutoring.plan.campaignsLink': 'See it in Campaigns',

  'tutoring.reschedule.title': 'Rescheduling proposal',
  'tutoring.reschedule.target': 'the rescheduling: {instructions}',
  'tutoring.reschedule.previousDeadline': 'Current deadline',
  'tutoring.reschedule.newDeadline': 'Proposed deadline',
  'tutoring.reschedule.reason': 'Reason:',
  'tutoring.reschedule.done': 'Deadline rescheduled',
  'tutoring.reschedule.doneAnnouncement': 'Deadline rescheduled: {instructions}',
  'missions.action.retry': 'Try again',
  'missions.action.retryLoad': 'Try again',
  'missions.reload.board': 'Refresh the board',
  'missions.reload.today': "Refresh today's mission",
  'missions.reload.lateDaily': "Refresh yesterday's daily",
  'missions.reload.special': 'Refresh the special mission',
  'missions.reload.waiting': 'Waiting for the current request…',

  'missions.card.whichMission': '(mission: {instructions})',
  'missions.card.completionCriterion': 'Completion criterion:',
  'missions.card.deadline': 'Deadline',
  'missions.card.difficulty': 'Difficulty',
  'missions.card.difficultyValue': '{difficulty} of {max}',
  'missions.card.estimate': 'Estimate',
  'missions.card.minutes': '{minutes} min',
  'missions.card.reward': 'Reward',
  'missions.card.xp': '{xp} XP',
  'missions.card.actualDuration': 'Actual time',
  'missions.card.startedAt': 'Started on',
  'missions.card.complete': 'Complete',
  'missions.card.completing': 'Completing…',
  'missions.card.completingStatus': 'Completing the mission…',
  'missions.card.completedStatus': 'Mission completed.',
  'missions.card.blocked.fixLink': 'Fix the evidence link to complete. {reason}',
  'missions.card.blocked.textMissing': 'Describe what you did to complete with the link.',
  'missions.card.blocked.textTooLong':
    'Shorten the evidence text to complete: the limit is {max} characters.',
  'missions.card.start': 'Start',
  'missions.card.starting': 'Starting…',
  'missions.card.startingStatus': 'Starting the mission…',
  'missions.card.startedStatus': 'Mission started.',
  'missions.card.reschedulingStatus': 'Saving the new deadline…',
  'missions.card.rescheduledStatus': 'Deadline rescheduled.',

  'missions.evidence.toggle': 'Submit with evidence (optional)',
  'missions.evidence.retryNotice':
    'Your previous submission may have arrived. Try again before editing the evidence.',
  'missions.evidence.textLabel': 'What you did',
  'missions.evidence.textMissing': 'To submit the link, also describe what you did.',
  'missions.evidence.linkLabel': 'Link (optional)',
  'missions.evidence.linkError.format':
    "The link can't be used. It must start with http:// or https:// and have no spaces.",
  'missions.evidence.linkError.tooLong':
    "The link can't be used. It's longer than {max} characters.",
  'missions.evidence.counter.remaining.zero': 'No characters left.',
  'missions.evidence.counter.remaining.one': '1 character left.',
  'missions.evidence.counter.remaining.other': '{count} characters left.',
  'missions.evidence.counter.over.one': '1 character over the {max} limit.',
  'missions.evidence.counter.over.other': '{count} characters over the {max} limit.',

  'missions.reward.xp': '+{xp} XP',
  'missions.reward.bonusXp': '+{xp} bonus XP',
  'missions.reward.levelUp': 'You reached level {level}!',
  'missions.reward.achievement': 'Achievement: {title}',

  'missions.history.count.one': 'Rescheduled once',
  'missions.history.count.other': 'Rescheduled {count} times',
  'missions.history.title': 'Deadline history',
  'missions.history.origin.user': 'by you',
  'missions.history.origin.kairya': 'proposed by Kairya',

  'missions.reschedule.toggle': 'Reschedule deadline',
  'missions.reschedule.deadlineLabel': 'New deadline (Brasília time)',
  'missions.reschedule.reasonLegend': 'Why reschedule?',
  'missions.reschedule.originalPending':
    'The previous request still needs confirmation. Your new edits have been kept.',
  'missions.reschedule.retryOriginal': 'Retry previous deadline',
  'missions.reschedule.discardDraft': 'Discard deadline draft',
  'missions.reschedule.submit': 'Save new deadline',
  'missions.reschedule.retryNotice':
    'Your previous request may have arrived. Without changes, “Try again” resends it safely.',
  'missions.reschedule.blocked.missingDeadline': 'Enter the date and time of the new deadline.',
  'missions.reschedule.blocked.nonexistentTime':
    "That time doesn't exist in Brasília time. Pick another.",
  'missions.reschedule.blocked.tooFar': 'The new deadline can be at most {days} days from now.',
  'missions.reschedule.blocked.missingReason': 'Pick a reason to save the new deadline.',

  'missions.evaluation.modelLabel':
    "Kairya's evaluation — the model's interpretation, not an automatic check",
  'missions.evaluation.verification.selfDeclared': 'Self-declared',
  'missions.evaluation.verification.withEvidence': 'With evidence',
  'missions.evaluation.verdict.meets': 'Criterion met',
  'missions.evaluation.verdict.partial': 'Partly met',
  'missions.evaluation.verdict.notMet': 'Criterion not met',
  'missions.evaluation.requesting': 'Kairya is evaluating…',
  'missions.evaluation.concluded': 'Evaluation complete: {verdict}.',
  'missions.evaluation.link': 'Link:',
  'missions.evaluation.opensInNewTab': '(opens in a new tab)',
  'missions.evaluation.bonusCredited': 'Bonus XP added to your balance.',
  'missions.evaluation.inProgress': 'Evaluation in progress',
  'missions.evaluation.request': 'Ask Kairya for an evaluation',

  'missions.list.title': 'Other missions — tasks with a deadline',
  'missions.list.loading': 'Summoning your missions…',
  'missions.list.empty':
    'No missions on the board yet. Ask Kairya for a new campaign to get started.',
  'missions.list.loadFailed': "Couldn't load your missions.",
  'missions.list.unexpectedFailure': 'Something unexpected went wrong while loading. Try again.',
  'missions.list.reloadWaiting': 'Waiting for the current request to refresh the board.',
  'missions.list.loadMore': 'Load more missions',
  'missions.list.loadingMore': 'Loading more missions…',
  'missions.list.loadMoreFailed':
    "Couldn't load more missions. The ones on the board are still here.",

  'missions.cycle.title': "Today's mission — your daily",
  'missions.cycle.loading': 'Checking your cycle…',
  'missions.cycle.loadFailed': "Couldn't load your cycle.",
  'missions.cycle.unexpectedFailure': 'Something unexpected went wrong while loading. Try again.',
  'missions.cycle.today': 'Today is {date}.',
  'missions.cycle.noPlan':
    "No plan this week: there's no daily for today. A day without a plan doesn't break your streak.",
  'missions.cycle.lateDaily.title': "Yesterday's daily — started in time",
  'missions.cycle.lateDaily.pending':
    'You started this daily on its day: you can still complete it by the end of today, and it counts toward your streak.',
  'missions.cycle.lateDaily.completed':
    'Completed late — you started it on its day, and it counted toward your streak.',
  'missions.cycle.lateSpecial.pending':
    'You started this mission within its window: you can still complete it by the end of today.',
  'missions.cycle.lateSpecial.completed':
    'Completed after its window closed — you started in time.',
  'missions.cycle.streak': 'Streak: {days}',
  'missions.cycle.streakDays.one': '1 day in a row',
  'missions.cycle.streakDays.other': '{count} days in a row',
  'missions.cycle.progress': 'Special mission: {progress} of {total} — {remaining}.',
  'missions.cycle.remainingDays.one': '1 day left',
  'missions.cycle.remainingDays.other': '{count} days left',
  'missions.cycle.special.title': 'Special mission — streak bonus',
  'missions.cycle.refreshFailed': "Couldn't update your streak. It may be out of date.",
  'missions.cycle.refresh': 'Refresh',

  'tutoring.messageFailure.safeRetry': "Retrying is safe: your question won't repeat.",
  'tutoring.messageFailure.tryAgain': 'Try again.',
  'tutoring.messageFailure.unknownResult.message':
    "Couldn't tell whether Kairya's answer arrived. The reply was cut off.",
  'tutoring.messageFailure.providerNotConfigured.message':
    "Kairya is offline. The AI provider isn't configured.",
  'tutoring.messageFailure.providerNotConfigured.recovery': 'Configure the provider and try again.',
  'tutoring.messageFailure.inProgress.message':
    "Couldn't send this question. Kairya is still answering the previous one.",
  'tutoring.messageFailure.inProgress.recovery': 'Wait a moment and try again.',
  'tutoring.messageFailure.reusedOperation.message':
    "Couldn't record this question. Its request ID was already used.",
  'tutoring.messageFailure.dailyLimit.message':
    "Kairya can't answer now. You've reached today's conversation limit.",
  'tutoring.messageFailure.dailyLimit.backAtMidnight':
    'Kairya is back at midnight (Brasília time).',
  'tutoring.messageFailure.dailyLimit.backTomorrow': 'Try again tomorrow.',
  'tutoring.messageFailure.providerUnavailable.message':
    "Kairya couldn't answer right now. The AI provider didn't respond.",
  'tutoring.messageFailure.timeout.message': "Kairya's answer didn't arrive. It took too long.",
  'tutoring.messageFailure.invalidProposal.message':
    "Kairya's mission proposal couldn't be used. It failed validation.",
  'tutoring.messageFailure.invalidProposal.recovery': 'Try again or ask a different way.',
  'tutoring.messageFailure.refused.message':
    "Kairya couldn't answer this question. Its content was declined.",
  'tutoring.messageFailure.refused.recovery': 'Ask it a different way.',
  'tutoring.messageFailure.unrecognizedFailure.message':
    "Kairya couldn't answer this question. The reply wasn't completed.",
  'tutoring.messageFailure.rejectedBody.message':
    "Your question wasn't accepted. The text is invalid.",
  'tutoring.messageFailure.rejectedBody.recovery': 'Check the text and send it again.',

  'tutoring.actionFailure.askNewProposal': 'Ask Kairya for a new proposal.',
  'tutoring.actionFailure.refreshConversation':
    'Refresh the conversation to see the current state.',
  'tutoring.actionFailure.reusedOperation.message':
    "Couldn't record this attempt. Its request ID was already used.",
  'tutoring.actionFailure.reusedOperation.recovery': 'Try again.',
  'tutoring.actionFailure.alreadyDecided.message':
    "Couldn't decide this proposal. It was already decided.",
  'tutoring.actionFailure.notFound.message': "Couldn't decide this proposal. It no longer exists.",
  'tutoring.actionFailure.expired.message':
    "Couldn't confirm this proposal. Its deadline has already passed.",
  'tutoring.actionFailure.rescheduleInvalid.message':
    "Couldn't reschedule the mission. It changed after the proposal.",
  'tutoring.actionFailure.estimateOutOfBounds.message':
    "Couldn't confirm this proposal. Its estimate must be {min} to {max} minutes.",
  'tutoring.actionFailure.deadlineOutOfBounds.message':
    "Couldn't confirm this proposal. Its deadline is over {days} days away.",
  'tutoring.actionFailure.weekEnded.message':
    "Couldn't confirm this plan. That week has already ended.",
  'tutoring.actionFailure.weekTooFar.message':
    "Couldn't confirm this plan. That week is too far ahead.",
  'tutoring.actionFailure.planNotReplannable.message':
    "Couldn't update this plan. No pending future drills remain editable.",
  'tutoring.actionFailure.unconfirmedCreate.message':
    "Couldn't confirm the mission. The server's answer was lost.",
  'tutoring.actionFailure.unconfirmedCreate.recovery':
    "Retrying is safe: the mission won't be created twice.",
  'tutoring.actionFailure.unconfirmedCreate.timeout':
    "Couldn't confirm the mission: the server timed out.",
  'tutoring.actionFailure.unconfirmedCreate.network':
    "Couldn't confirm the mission: the server is unreachable.",
  'tutoring.actionFailure.unconfirmedReschedule.message':
    "Couldn't confirm the new deadline. The server's answer was lost.",
  'tutoring.actionFailure.unconfirmedReschedule.recovery':
    "Retrying is safe: the deadline won't change twice.",
  'tutoring.actionFailure.unconfirmedReschedule.timeout':
    "Couldn't confirm the new deadline: the server timed out.",
  'tutoring.actionFailure.unconfirmedReschedule.network':
    "Couldn't confirm the new deadline: the server is unreachable.",
  'tutoring.actionFailure.unconfirmedPlan.message':
    "Couldn't confirm the plan. The server's answer was lost.",
  'tutoring.actionFailure.unconfirmedPlan.recovery':
    "Retrying is safe: the plan won't change twice.",
  'tutoring.actionFailure.unconfirmedPlan.timeout':
    "Couldn't confirm the plan: the server timed out.",
  'tutoring.actionFailure.unconfirmedPlan.network':
    "Couldn't confirm the plan: the server is unreachable.",
  'tutoring.actionFailure.unconfirmedReject.message':
    "Couldn't decline the proposal. The server's answer was lost.",
  'tutoring.actionFailure.unconfirmedReject.recovery': 'Retrying is safe: nothing changes twice.',
  'tutoring.actionFailure.unconfirmedReject.timeout':
    "Couldn't decline the proposal: the server timed out.",
  'tutoring.actionFailure.unconfirmedReject.network':
    "Couldn't decline the proposal: the server is unreachable.",
  'tutoring.actionFailure.failed.message':
    "This proposal couldn't be carried out. Something changed since it was made.",

  'progression.panel.title': 'Your progress — level and achievements',
  'progression.panel.loading': 'Checking your progress…',
  'progression.panel.unexpectedFailure':
    "Couldn't load your progress. Something unexpected went wrong. Try again.",
  'progression.panel.retry': 'Try again',
  'progression.panel.refreshFailed': "Couldn't update your progress. It may be out of date.",
  'progression.panel.refresh': 'Refresh',
  'progression.level': 'Level {level}',
  'progression.xpTotal': '{xp} XP total',
  'progression.rank.label': 'Rank: {name}',
  'progression.rank.rank_seed': 'Seed',
  'progression.rank.rank_sprout': 'Sprout',
  'progression.rank.rank_blade': 'Blade',
  'progression.rank.rank_flame': 'Flame',
  'progression.rank.rank_star': 'Star',
  'progression.bar.label': 'Progress to level {level}',
  'progression.bar.valueText': '{into} of {span} XP',
  'progression.bar.text': '{into} of {span} XP to level {level}',
  'progression.achievements.title': 'Achievements',
  'progression.achievement.unlockedOn': 'Unlocked on {date}',
  'progression.achievement.locked': 'Locked: {description}',
  'progression.achievement.first_steps.title': 'First Steps',
  'progression.achievement.first_steps.description': 'Complete your first mission.',
  'progression.achievement.streak_7.title': 'A Whole Week',
  'progression.achievement.streak_7.description': 'Complete your daily 7 days in a row.',
  'progression.achievement.streak_30.title': 'A Month-Long Habit',
  'progression.achievement.streak_30.description': 'Complete your daily 30 days in a row.',
  'progression.achievement.veteran_10.title': 'Veteran I',
  'progression.achievement.veteran_10.description': 'Complete 10 missions.',
  'progression.achievement.veteran_50.title': 'Veteran II',
  'progression.achievement.veteran_50.description': 'Complete 50 missions.',
  'progression.achievement.veteran_100.title': 'Veteran III',
  'progression.achievement.veteran_100.description': 'Complete 100 missions.',
  'progression.achievement.kairya_partnership.title': 'Partnership with Kairya',
  'progression.achievement.kairya_partnership.description': 'Complete a mission Kairya proposed.',
  'progression.achievement.first_pass.title': 'First Pass',
  'progression.achievement.first_pass.description':
    'Get a “meets” evaluation from Kairya on a delivery.',
  'progression.achievement.weekly_trial.title': 'Weekly Trial Cleared',
  'progression.achievement.weekly_trial.description': 'Complete your first special mission.',
  'progression.achievement.comeback.title': 'Comeback',
  'progression.achievement.comeback.description':
    'Complete a daily after 3 or more days without completing one.',

  'campaigns.page.title': 'Campaigns — study plans',
  'campaigns.page.subtitle': 'The whole week, day by day, and the special mission.',
  'campaigns.form.open': "Create this week's plan",
  'campaigns.form.title': 'Weekly plan',
  'campaigns.form.intro': 'Set up seven drills and one trial. Starting small is fine.',
  'campaigns.form.week.legend': 'Which week?',
  'campaigns.form.week.current': 'This week',
  'campaigns.form.week.next': 'Next week',
  'campaigns.form.daily.legend': 'Daily drills',
  'campaigns.form.daily.ready': 'Ready',
  'campaigns.form.daily.missing': 'Not filled in',
  'campaigns.form.field.instructions': 'Instructions',
  'campaigns.form.field.instructions.help': "What you'll study and how.",
  'campaigns.form.field.criterion': 'Done when',
  'campaigns.form.field.criterion.help': "How you'll know you're finished.",
  'campaigns.form.field.difficulty': 'Difficulty',
  'campaigns.form.field.difficulty.option': '{n} of 5',
  'campaigns.form.field.minutes': 'Minutes',
  'campaigns.form.counter': '{used} of {max} characters.',
  'campaigns.form.copyMonday': 'Copy Monday to the other days',
  'campaigns.form.copyMonday.done': 'Monday copied to the empty days.',
  'campaigns.form.trial.legend': 'Weekly trial',
  'campaigns.form.submit': 'Create plan',
  'campaigns.form.submitting': 'Creating the plan…',
  'campaigns.form.cancel': 'Cancel',
  'campaigns.form.error.required': 'Fill in this field.',
  'campaigns.form.error.tooLong': 'Use up to {max} characters.',
  'campaigns.form.error.minutesRange': 'Use {minMinutes} to {maxMinutes} minutes.',
  'campaigns.form.error.invalidChars': "This field has a character that can't be saved. Remove it.",
  'campaigns.form.error.summary.one': '1 field needs attention. It is highlighted.',
  'campaigns.form.error.summary.other': '{n} fields need attention. The first one is highlighted.',
  'campaigns.form.failure.plano_existente':
    'Plan not created. This week already has a plan. See it below.',
  'campaigns.form.failure.plano_existente_next': 'Plan not created. Next week already has a plan.',
  'campaigns.form.failure.semana_encerrada':
    'Plan not created. This week has already ended. Choose next week.',
  'campaigns.form.failure.semana_distante':
    'Plan not created. You can only plan this week or next week.',
  'campaigns.form.failure.invalid':
    "Plan not created. Some details didn't match what's expected. Review the fields and try again.",
  'campaigns.form.failure.transport.fallback':
    "Plan not created: the server couldn't handle the request.",
  'campaigns.form.failure.transport.timeout':
    'Plan not created: the server took too long to answer.',
  'campaigns.form.failure.transport.network': 'Plan not created: no connection.',
  'campaigns.form.failure.transport.recovery': 'Your entries are still here. Try again.',
  'campaigns.form.success': 'Plan created. Good training.',
  'campaigns.form.createdNext': "Next week's plan is created. It starts {date}.",
  'campaigns.form.loading': 'Loading draft…',
  'campaigns.form.draft.saving': 'Saving draft…',
  'campaigns.form.draft.saved': 'Saved on this device',
  'campaigns.form.draft.discard': 'Discard draft',
  'campaigns.form.draft.error.quota': 'Local storage is full. Your entries are still here.',
  'campaigns.form.draft.error.conflict': 'Another tab changed this draft. Your entries were kept.',
  'campaigns.form.draft.error.scope': 'This session changed. Sign in again to the right account.',
  'campaigns.form.draft.error.schema':
    'Saved draft format is incompatible. Your current entries were kept.',
  'campaigns.form.draft.error.generic':
    'Could not save on this device. Your entries are still here.',
  'campaigns.form.ended.notice':
    'This draft belongs to the ended week of {date}. Choose a new week to copy it before submitting.',
  'campaigns.form.ended.copyLegend': 'Copy to which week?',
  'campaigns.form.ended.copyWeekOption': '{label} ({date})',
  'campaigns.form.ended.copyAction': 'Copy to selected week',
  'campaigns.form.ended.copied':
    'Draft copied to {date}. Review and submit whenever you are ready.',
  'campaigns.form.pending.title': 'Pending submission for the week of {date}',
  'campaigns.form.pending.unknown':
    'Could not confirm yet whether this plan was created on the server.',
  'campaigns.form.pending.notFound':
    'No confirmed plan found for the week of {date}. The request may not have arrived or may still be in flight.',
  'campaigns.form.pending.missingFingerprint':
    'A plan exists for the week of {date} without a creation receipt. Could not confirm it matches your submission.',
  'campaigns.form.pending.mismatch':
    'The plan saved on the server for {date} differs from the pending request on this device.',
  'campaigns.form.pending.checkError':
    'Could not check the receipt right now. The pending request was kept.',
  'campaigns.form.pending.checking': 'Checking receipt…',
  'campaigns.form.pending.checkReceipt': 'Check receipt',
  'campaigns.form.pending.retryOriginal': 'Retry previous request',
  'campaigns.form.pending.discard': 'Discard pending request',
  'campaigns.form.receipt.confirmed':
    'Creation confirmed by server receipt for the week of {date}.',
  'campaigns.trail.loading': 'Checking your trail…',
  'campaigns.trail.loadFailed': "Couldn't load your trail.",
  'campaigns.trail.unexpectedFailure': 'Something unexpected went wrong while loading. Try again.',
  'campaigns.trail.retry': 'Try again',
  'campaigns.trail.noPlan':
    "No plan this week. A day without a plan doesn't break your streak, and the trail shows the days again once this week has a plan.",
  'campaigns.trail.week': 'Week of {date}.',
  'campaigns.trail.streak': 'Streak: {days}',
  'campaigns.trail.streakDays.zero': '0 days in a row',
  'campaigns.trail.streakDays.one': '1 day in a row',
  'campaigns.trail.streakDays.other': '{count} days in a row',
  'campaigns.trail.milestone': 'Next milestone: {remaining}',
  'campaigns.trail.milestoneDays.zero': 'milestone reached',
  'campaigns.trail.milestoneDays.one': '1 day left',
  'campaigns.trail.milestoneDays.other': '{count} days left',
  'campaigns.trail.today': 'Today',
  'campaigns.trail.refreshFailed': "Couldn't update your trail. It may be out of date.",
  'campaigns.trail.refresh': 'Refresh',
  'campaigns.trail.special.title': 'Special mission — streak bonus',
  'campaigns.trail.special.progress': 'Progress to the special: {progress} of {total}',
  'campaigns.lantern.title': 'This week’s lantern trail',
  'campaigns.lantern.list': 'This week’s lanterns',
  'campaigns.lantern.summary': '{lit} of {total} lanterns lit this week',
  'campaigns.lantern.day.concluida': 'Lit: daily completed',
  'campaigns.lantern.day.perdida': 'Unlit: no daily this day',
  'campaigns.lantern.day.expirada': 'Unlit: no daily this day',
  'campaigns.lantern.day.disponivel': 'Ready: there is time today',
  'campaigns.lantern.day.bloqueada': 'Still ahead',
  'campaigns.lantern.day.fora_do_plano': 'No plan this day',
  'campaigns.lantern.special.concluida': 'Great lantern lit: special completed',
  'campaigns.lantern.special.disponivel': 'Great lantern ready: the special is open',
  'campaigns.lantern.special.bloqueada': 'Great lantern: lights after 7 days in a row',
  'campaigns.lantern.special.expirada': 'Great lantern unlit: this week’s special has passed',
  'campaigns.lantern.special.perdida': 'Great lantern unlit: this week’s special has passed',
  'campaigns.lantern.special.fora_do_plano': 'Great lantern: lights after 7 days in a row',
  'campaigns.headquarters.hint': 'Complete this mission at Headquarters.',
  'campaigns.headquarters.go': 'Go to Headquarters',
  // Programa original de sete dias; conteúdo autoral, sem geração remota.
  'flashcards.template.day1.subject': 'Variables, types and operators',
  'flashcards.template.day1.objective':
    'Distinguish int, float, str and bool. Trace assignment, precedence, integer division, remainder and concatenation using a table of values and types.',
  'flashcards.template.day2.subject': 'Conditionals',
  'flashcards.template.day2.objective':
    'Combine and, or and not, enter nested decisions and test the 24/25 and 44/45 boundaries, separating an if/elif chain from an independent if.',
  'flashcards.template.day3.subject': 'Loops',
  'flashcards.template.day3.objective':
    'List iterations, test the condition and update the accumulator without including the upper bound.',
  'flashcards.template.day4.subject': 'Arrays',
  'flashcards.template.day4.objective':
    'Update one position and traverse zero based indices to find the first occurrence. Distinguish index 0 from absence and explain stopping at the first match.',
  'flashcards.template.day5.subject': 'Functions',
  'flashcards.template.day5.objective':
    'Decompose a calculation into functions with one responsibility. Trace parameters, local variables, calls and returns, including an input of zero.',
  'flashcards.template.day6.subject': 'Integrated code tracing',
  'flashcards.template.day6.objective':
    'Combine an array, loop, condition and function in one trace, in execution order.',
  'flashcards.template.day7.subject': 'Mock exam and error log',
  'flashcards.template.day7.objective':
    'Solve three questions without notes, correct your reasoning and record each error, cause and a new example.',
  'flashcards.template.block.review.instruction':
    'Without notes, write what you already know about the topic. Revisit mistakes from previous days too.',
  'flashcards.template.block.theory.instruction':
    'Study the daily objective, explain the rule in your own words and create a minimal example.',
  'flashcards.template.block.practice.instruction':
    'Predict the output and justify each step. Then change one input and trace it again.',
  'flashcards.template.block.cards.instruction':
    'Review the two candidates, rewrite anything you need and select only the cards you want to save.',
  'flashcards.template.block.mock_exam.instruction':
    'Spend 15 minutes on each question without checking the answers. Record the output and reasoning.',
  'flashcards.template.block.correction.instruction':
    'Compare each answer with the trace. For each mistake, record the cause and solve a variation.',
  'flashcards.template.ex1.prompt':
    'Classify the types of pontos, bonus, razao, nome and revisado and predict the output. Change razao to 2, keeping revisado true, and nome to Sol; explain the changes in values and types.',
  'flashcards.template.ex1.explanation':
    'pontos and bonus are int; razao is float; nome is str; revisado is bool. Multiplication precedes addition: pontos becomes 11. // and % produce the integer quotient and remainder; float × int stays float, + concatenates strings and the boolean remains true.',
  'flashcards.template.ex1.trace':
    'pontos = 4 × 2 + 3 = 11; 11 // 3 = 3 and 11 % 3 = 2. razao × 2 = 5.0 (float); nome + ! = Lia! (str); revisado = True (bool). Variation with razao = 2 and nome = Sol: the output becomes 3 2 4 Sol! True. Now razao and the product 4 are int; text and boolean keep their types.',
  'flashcards.template.ex2.prompt':
    'Predict the output and make a table of the outer test, inner branch and final if. Restart the code for 24, 25, 44 and 45 minutes. With 25 minutes, separately test tem_material false and bloqueado true; justify each output.',
  'flashcards.template.ex2.explanation':
    'and requires both conditions to be true, not inverts the boolean and or accepts at least one true condition. The inner if/elif runs only if tem_material and not bloqueado allows entry. The final if is independent, but its own condition prevents appending ! during pausa. Parentheses group the two boundaries accepted by or.',
  'flashcards.template.ex2.trace':
    'Initially, True and not False = True: the inner block is reached. 25 >= 45 is false and 25 >= 25 is true, so faixa = regular. In the final if, regular differs from pausa and (25 == 25 or 25 == 45) is true: output regular!. Restarting with material and no block: 24 → curto; 25 → regular!; 44 → regular; 45 → longo!. With 25 minutes, tem_material = False or bloqueado = True → pausa; the inner block does not run and the final if does not append !.',
  'flashcards.template.ex3.prompt':
    'What is the final total? Write one row per iteration, including those that add nothing.',
  'flashcards.template.ex3.explanation':
    'The accumulator changes only for even numbers. Its sequence of totals is 0, 2, 2, 6.',
  'flashcards.template.ex3.trace':
    'range(1, 5) visits 1, 2, 3 and 4; the upper bound 5 is excluded. Only 2 + 4 = 6 are added.',
  'flashcards.template.ex4.prompt':
    'Show the array after assignment and trace each visited index while searching for 5. Why is the second 5 not visited? Restart the code searching for 2, 7 and 9; give the index or absence and the stopping condition.',
  'flashcards.template.ex4.explanation':
    'The assignment evaluates the right side before writing. Linear search compares one element at a time in index order. encontrado starts at -1 and changes only on a match; break stops at the first match without changing the array. No match visits all four positions and keeps -1; finding index 0 is success.',
  'flashcards.template.ex4.trace':
    'Index 1 receives 4 + 2 + 1 = 7; the array becomes [2, 7, 5, 5]. Search for 5: 0: 2 ≠ 5; 1: 7 ≠ 5; 2: 5 = 5, so encontrado = 2 and break ends the search. Index 3 is not visited. Restarting: target 2 → index 0; target 7 → index 1; target 9 → -1 after comparing indices 0, 1, 2 and 3. Index 1 no longer holds the old value 4.',
  'flashcards.template.ex5.prompt':
    'Split the calculation into dobrar, somar_bonus and preparar. Explain each function responsibility and draw the calls and returns for preparar(3) and preparar(0). Predict the output; then restart with pontos = 5 and compare the caller state.',
  'flashcards.template.ex5.explanation':
    'Decomposition separates responsibilities: dobrar only multiplies; somar_bonus only adds; preparar coordinates both steps. Each call receives its own parameters and returns a value. Reassigning valor inside preparar does not reassign the caller variable pontos; the result is explicitly received in resultado. The smaller functions can be checked separately: dobrar(3) = 6 and somar_bonus(6, 1) = 7.',
  'flashcards.template.ex5.trace':
    'preparar(3) calls dobrar(3), which returns 6, and somar_bonus(6, 1), which returns 7. resultado receives 7 and pontos stays 3. preparar(0): dobrar returns 0 and somar_bonus returns 1. The output is 7 3 1. Variation with pontos = 5 → output 11 5 1: dobrar(5) returns 10, somar_bonus(10, 1) returns 11 and the second call with zero still returns 1.',
  'flashcards.template.ex6.prompt':
    'Which array is printed? For each value, note whether the function runs and what gets appended.',
  'flashcards.template.ex6.explanation':
    'Filtering happens before the call. append keeps the order of inputs that passed the condition.',
  'flashcards.template.ex6.trace':
    '1 fails; 3 passes; 2 fails; 4 passes. Only 3 and 4 pass; dobro returns 6 and 8.',
  'flashcards.template.ex7.prompt':
    'Mock exam 1: what is the total? Explain the initial value, upper bound and parity test.',
  'flashcards.template.ex7.explanation':
    'The total starts at 5, not zero. The condition accepts odd numbers, not even ones.',
  'flashcards.template.ex7.trace':
    'The loop visits 2, 3 and 4; only 3 is odd and adds 3 to the initial total 5. The result is 8.',
  'flashcards.template.ex8.prompt':
    'Mock exam 2: which value is printed? Show the final array and the index read.',
  'flashcards.template.ex8.explanation':
    'The assignment writes index 1; printing reads index 0, which was already 4.',
  'flashcards.template.ex8.trace':
    'The array becomes [4, 4]; changing one element does not change the other. valores[0] remains 4.',
  'flashcards.template.ex9.prompt':
    'Mock exam 3: what is returned? Remember that > excludes equality.',
  'flashcards.template.ex9.explanation':
    '4 > 4 is false. The first return does not run; the return after the if is used.',
  'flashcards.template.ex9.trace':
    'The first condition is false, so the function returns 4 + 1 = 5.',
  'flashcards.template.day1.card1.question': 'How do // and % differ for positive integers?',
  'flashcards.template.day1.card1.answer':
    '// is the integer quotient; % is the remainder. For example, 11 // 3 = 3 and 11 % 3 = 2.',
  'flashcards.template.day1.card2.question':
    'In x = x * 2 + 3, with x initially 4, what is the new x?',
  'flashcards.template.day1.card2.answer':
    '11, of type int. Multiplication comes before addition: 4 * 2 = 8 and 8 + 3 = 11. The right side uses the old x; only then does the assignment replace its value.',
  'flashcards.template.day2.card1.question': 'When is an elif tested?',
  'flashcards.template.day2.card1.answer':
    'When earlier branches in the same chain were false. If the chain is inside another if, its outer condition must allow entry first. After the first true branch, the remaining branches do not run.',
  'flashcards.template.day2.card2.question':
    'How do and, or and not decide whether a nested block can run?',
  'flashcards.template.day2.card2.answer':
    'and requires both conditions to be true; or accepts at least one; not inverts true/false. With tem_material True and bloqueado False, tem_material and not bloqueado is True, allowing the inner decision to be tested. A later if is independent.',
  'flashcards.template.day3.card1.question': 'Which values does range(1, 5) produce?',
  'flashcards.template.day3.card1.answer':
    '1, 2, 3 and 4. The start is included and the upper bound 5 is excluded.',
  'flashcards.template.day3.card2.question': 'What does accumulating only even numbers mean?',
  'flashcards.template.day3.card2.answer':
    'Initialize a total and, on each iteration, add only if numero % 2 == 0. For [1, 2, 3, 4], add 2 and 4.',
  'flashcards.template.day4.card1.question':
    'What is the index of the first element in a Python array?',
  'flashcards.template.day4.card1.answer': '0. In [2, 4, 5], indices 0, 1 and 2 hold 2, 4 and 5.',
  'flashcards.template.day4.card2.question':
    'How does linear search distinguish the first occurrence from a missing value?',
  'flashcards.template.day4.card2.answer':
    'Visit indices in order, compare each element with the target and stop at the first match. With encontrado = -1, -1 means absence; 0 is a valid index. In [2, 7, 5, 5], searching for 5 returns 2 and searching for 9 keeps -1.',
  'flashcards.template.day5.card1.question': 'How does an argument differ from a return value?',
  'flashcards.template.day5.card1.answer':
    'An argument is passed into a function; a return value is sent back to the caller by return.',
  'flashcards.template.day5.card2.question':
    'How can you decompose and check a function that doubles a number and adds a bonus?',
  'flashcards.template.day5.card2.answer':
    'Define each function responsibility: dobrar multiplies, somar_bonus adds and preparar chains the return values. Check each step and the composition: preparar(3) uses 6 and returns 7 with bonus 1. The local parameter does not reassign the original variable.',
  'flashcards.template.day6.card1.question':
    'How do you trace a loop containing an if and a function call?',
  'flashcards.template.day6.card1.answer':
    'Read the element, test the condition and, if true, run the function and use its return value. Repeat for the next element.',
  'flashcards.template.day6.card2.question':
    'What does filtering [1, 3, 2, 4] by value >= 3 and doubling produce?',
  'flashcards.template.day6.card2.answer':
    '[6, 8]. Values 3 and 4 pass, in that order; the function returns twice each value.',
  'flashcards.template.day7.card1.question': 'How can you correct a loop boundary mistake?',
  'flashcards.template.day7.card1.answer':
    'List the actual first and last iterations, compare with the intended interval and test a boundary input.',
  'flashcards.template.day7.card2.question': 'What belongs in a useful error log?',
  'flashcards.template.day7.card2.answer':
    'Your answer, the rule you used incorrectly, the correct trace and a new question testing the same difficulty.',
  'flashcards.template.block.review': 'Review',
  'flashcards.template.block.theory': 'Theory',
  'flashcards.template.block.practice': 'Practice',
  'flashcards.template.block.cards': 'Cards',
  'flashcards.template.block.mock_exam': 'Mock exam',
  'flashcards.template.block.correction': 'Correction',
  'flashcards.template.preview.title': 'Seven day program',
  'flashcards.template.preview.summary': '7 days · {minutes} minutes · 14 card candidates',
  'flashcards.template.preview.notice':
    'Review the schedule and cards. Opening this preview creates no plans or cards and grants no XP.',
  'flashcards.template.preview.day': 'Day {number} — {date}',
  'flashcards.template.preview.minutes': '{minutes} min',
  'flashcards.template.preview.exercise': 'Exercise {number}',
  'flashcards.template.preview.solution': 'Show explained answer',
  'flashcards.template.preview.answer': 'Expected output: {answer}',
  'flashcards.template.preview.candidates': 'Editable candidates',
  'flashcards.template.preview.card': 'Card {number}',
  'flashcards.template.preview.select': 'Select card {number} from day {day}',
  'flashcards.template.preview.question': 'Question',
  'flashcards.template.preview.cardAnswer': 'Answer',
  'flashcards.template.preview.subject': 'Subject',
  'flashcards.template.preview.useCards': 'Review selected cards',
  'flashcards.template.preview.selectionError':
    'Select at least one card and fill in question, answer and subject. Remove invalid characters and review the indicated fields.',
  'flashcards.template.preview.week': 'Week of {date}',
  'flashcards.template.preview.propose': 'Prepare proposal for week of {date}',
  'flashcards.template.preview.weekNotice':
    'Each week needs a complete proposal and your confirmation. Preserved days stay unchanged.',
  'flashcards.template.preview.outside':
    'This week remains a preview. Planning allows the current week and the next one.',
  'flashcards.template.preview.preserved': 'No day from this schedule can be changed in this week.',
  'flashcards.template.preview.protected': '{count} day(s) preserved.',
  'pwa.update.title': 'Update available',
  'pwa.update.available':
    'A new version is ready. Updating will save your work and reopen the app.',
  'pwa.update.action': 'Update now',
  'pwa.update.checking': 'Preparing the update…',
  'pwa.update.saving': 'Saving your work before updating…',
  'pwa.update.activating': 'Updating the app. Please wait…',
  'pwa.update.busy': 'Finish the current activity and try updating again.',
  'pwa.update.otherWindows': 'Close the other KairyaQuest tabs or windows and try updating again.',
  'pwa.update.saveFailed':
    'Your work could not be saved. Stay on this page and try updating again.',
  'pwa.update.error': 'The app could not be updated. Your work is still on this page. Try again.',
  'pwa.update.unavailableTitle': 'App update unavailable',
  'pwa.update.registrationFailed':
    'You can keep using KairyaQuest in this browser. New versions could not be checked.',
  'pwa.update.unsupported':
    'You can keep using KairyaQuest in this browser. App updates are unavailable here.',
  'drafts.title': 'Drafts on this device',
  'drafts.intro': 'Resume what you left on this device. Opening an item does not send requests.',
  'drafts.expiry':
    'Drafts remain available for 30 days after editing. Pending requests and reviews never expire automatically.',
  'drafts.offline':
    'You are offline. Editor context is the last information received; check it when you reconnect.',
  'drafts.readOnly': 'Wait for the current operation to finish before opening or discarding items.',
  'drafts.refresh': 'Refresh local list',
  'drafts.loading': 'Loading data from this device…',
  'drafts.available': 'Available drafts',
  'drafts.emptyTitle': 'No saved drafts',
  'drafts.empty': 'No drafts are available for this account.',
  'drafts.filter.label': 'Filter drafts by type',
  'drafts.filter.all': 'All ({count})',
  'drafts.filter.empty': 'No drafts of this type on this device.',
  'drafts.filter.clear': 'Show all',
  'drafts.updated': 'Edited on {date}',
  'drafts.expires': 'Available until {date}',
  'drafts.saved': 'Saved on this device',
  'drafts.open': 'Open {kind} draft {number}',
  'drafts.discard': 'Discard {kind} draft {number}',
  'drafts.kind.tutor': 'Kairya conversation',
  'drafts.kind.evidence': 'Mission evidence',
  'drafts.kind.reschedule': 'Rescheduling',
  'drafts.kind.weekly': 'Weekly plan',
  'drafts.kind.card': 'Study card',
  'drafts.kind.suggestion': 'Card suggestion',
  'drafts.kind.createMission': 'New manual mission',
  'drafts.operations': 'Requests to resume',
  'drafts.operationsHelp':
    'Each request keeps its identity and content. The editor resumes the latest first; earlier requests remain available after reconciliation. Nothing is resent automatically.',
  'drafts.noOperations': 'No pending requests on this device.',
  'drafts.operation': 'Request {number} for {kind}',
  'drafts.unknown': 'Unknown outcome',
  'drafts.prepared': 'Prepared, sending unconfirmed',
  'drafts.created': 'Prepared on {date}',
  'drafts.openOperation': 'Resume {kind} requests {number}',
  'drafts.downloads': 'Downloads and reviews',
  'drafts.downloadSummary':
    '{downloads} download(s) and {reviews} local review(s) for this account.',
  'drafts.removeDownloads': 'Remove all downloads',
  'drafts.confirmDownloadsTitle': 'Remove downloads from this device?',
  'drafts.confirmDownloadsBody':
    'All downloaded decks for this account will be removed from this device. Server cards and drafts will be preserved. Removal is blocked if local reviews exist; explicitly sync them before trying again.',
  'drafts.confirmDownloads': 'Remove downloads',
  'drafts.downloadsRemoved': 'Downloads removed from this device.',
  'drafts.confirmTitle': 'Discard this draft?',
  'drafts.confirmBody':
    'The saved text of this draft will be removed from this device. Prepared requests and requests with unknown outcomes will be preserved, along with reviews and server data. This action cannot be undone.',
  'drafts.confirm': 'Discard draft',
  'drafts.discarded': 'Draft discarded from this device.',
  'drafts.error.busy': 'Wait for the current operation and try again.',
  'drafts.error.quota':
    'Local storage is full. Keep your text and only remove downloads after syncing reviews.',
  'drafts.error.schema':
    'Local data uses an incompatible format. Nothing was removed. Update the app before trying again.',
  'drafts.error.blocked':
    'Another tab blocked local storage. Close old tabs and refresh this list.',
  'drafts.error.scope':
    'This session cannot access local data. Sign in again to the correct account.',
  'drafts.error.conflict':
    'Another tab changed the data. The latest content was preserved. Refresh the list before trying again.',
  'drafts.error.access':
    'The browser did not allow access to device data. Check storage permissions and try again.',
  'drafts.error.reviews':
    'Local reviews need to be preserved. Open study cards and explicitly sync before removing downloads.',
  'drafts.error.generic':
    'The local operation could not finish. Nothing was reported as saved or removed. Refresh the list and try again.',
  'drafts.openAction': 'Open draft',
  'drafts.resumeAction': 'Resume requests',

  'flashcards.page.title': 'Flashcards — study and review',
  'flashcards.page.subtitle':
    'Create cards, study offline, and sync your reviews whenever you choose.',
  'flashcards.page.tabs.label': 'Flashcards sections',
  'flashcards.page.tabs.library': 'Decks',
  'flashcards.page.tabs.study': 'Study',
  'flashcards.page.tabs.editor': 'Create and edit',
  'flashcards.page.tabs.suggestions': 'AI suggestions',
  'flashcards.page.frozen': 'Update in progress: editing and sending are temporarily locked.',
  'flashcards.page.loading': 'Loading your decks…',

  'flashcards.sync.title': 'Local state and sync',
  'flashcards.sync.network.online': 'Online',
  'flashcards.sync.network.offline': 'Offline',
  'flashcards.sync.offlineHint':
    'You are offline. Your reviews stay saved on this device until you sync.',
  'flashcards.sync.pending.zero': 'No pending reviews',
  'flashcards.sync.pending.one': '1 pending review',
  'flashcards.sync.pending.other': '{count} pending reviews',
  'flashcards.sync.conflicts.zero': 'No conflicts',
  'flashcards.sync.conflicts.one': '1 local conflict',
  'flashcards.sync.conflicts.other': '{count} local conflicts',
  'flashcards.sync.receipts.other': '{count} confirmed receipt(s)',
  'flashcards.sync.action': 'Sync reviews',
  'flashcards.sync.syncing': 'Syncing…',
  'flashcards.sync.result':
    'Sync finished: {confirmed} confirmed, {conflicts} conflict(s), {pending} pending.',
  'flashcards.sync.error.frozen': 'Sync is locked while the app updates.',
  'flashcards.sync.error.failed':
    'Could not sync right now. Your reviews remain saved on this device.',
  'flashcards.sync.conflictsTitle': 'Local conflicts to resolve',
  'flashcards.sync.conflictItem': 'Card #{cardId} ({reason})',
  'flashcards.sync.conflictReason.content_changed': 'content changed on server',
  'flashcards.sync.conflictReason.review_changed': 'newer review on server',
  'flashcards.sync.conflictReason.card_missing': 'card missing from snapshot',
  'flashcards.sync.discardConflict': 'Discard local conflict',

  'flashcards.decks.title': 'Your decks',
  'flashcards.decks.emptyTitle': 'No decks found',
  'flashcards.decks.emptyBody':
    'Create your first deck manually or generate suggestions from study notes.',
  'flashcards.decks.emptyAction': 'Create first deck',
  'flashcards.decks.create': 'New deck',
  'flashcards.decks.refresh': 'Refresh decks',
  'flashcards.decks.loadMore': 'Load more decks',
  'flashcards.decks.counts': '{total} card(s) · {due} due',
  'flashcards.decks.status.offline': 'Available offline',
  'flashcards.decks.status.onlineOnly': 'Online only',
  'flashcards.decks.study': 'Study',
  'flashcards.decks.studyDeck': 'Study: {title}',
  'flashcards.decks.newCard': 'Add card',
  'flashcards.decks.download': 'Download offline',
  'flashcards.decks.refreshOffline': 'Update offline copy',
  'flashcards.decks.downloading': 'Downloading…',
  'flashcards.decks.downloaded': 'Deck saved on this device for offline study.',
  'flashcards.decks.removeOffline': 'Remove offline copy',
  'flashcards.decks.editCards': 'Edit cards ({count})',
  'flashcards.decks.editCardAction': 'Edit: {question}',
  'flashcards.decks.error.pendingReviews':
    'This deck has pending local reviews. Sync before removing the offline copy.',
  'flashcards.decks.error.downloadFailed': 'Could not download the deck right now. Try again.',
  'flashcards.decks.error.loadFailed': 'Could not refresh the deck list.',

  'flashcards.study.title': 'Study session',
  'flashcards.study.noDeckTitle': 'No deck selected',
  'flashcards.study.noDeck': 'Choose a downloaded deck to study offline.',
  'flashcards.study.needDownloadTitle': 'Deck not downloaded',
  'flashcards.study.needDownload': 'Download this deck to study offline.',
  'flashcards.study.downloadNow': 'Download to study',
  'flashcards.study.remaining': '{count} remaining in this session',
  'flashcards.study.progressLabel': 'Review session progress',
  'flashcards.study.progressValue': '{done} of {total} cards reviewed',
  'flashcards.study.allDoneTitle': 'All caught up for now',
  'flashcards.study.allDoneBody':
    'No reviews are due right now in this deck. Come back when the next interval is due or sync your reviews.',
  'flashcards.study.sessionCompleted': '{count} card(s) reviewed in this session',
  'flashcards.study.question': 'Question',
  'flashcards.study.answer': 'Answer',
  'flashcards.study.step': 'Step {step} of 5',
  'flashcards.study.reveal': 'Reveal answer',
  'flashcards.study.again': 'Again',
  'flashcards.study.remembered': 'Remembered',
  'flashcards.study.shortcutsHint':
    'Shortcuts: Space to reveal · 1–2 for Again · 3–4 for Remembered',
  'flashcards.study.savedLocal': 'Review saved on this device.',
  'flashcards.study.error.failed': 'Could not save the review locally.',

  'flashcards.editor.titleCreateDeck': 'New deck',
  'flashcards.editor.titleCreateCard': 'New card',
  'flashcards.editor.titleEditCard': 'Edit card',
  'flashcards.editor.modeCreateDeck': 'Create deck',
  'flashcards.editor.modeCreateCard': 'Create card',
  'flashcards.editor.deckSelect': 'Deck',
  'flashcards.editor.deckTitle': 'Deck title',
  'flashcards.editor.deckTitleHelp': '1 to 120 characters.',
  'flashcards.editor.question': 'Question',
  'flashcards.editor.questionHelp': 'Plain text, 1 to 500 characters.',
  'flashcards.editor.answer': 'Answer',
  'flashcards.editor.answerHelp': 'Plain text, 1 to 4000 characters.',
  'flashcards.editor.subject': 'Subject',
  'flashcards.editor.subjectHelp': '1 to 120 characters.',
  'flashcards.editor.submitCreateDeck': 'Save deck',
  'flashcards.editor.submitCreateCard': 'Save card',
  'flashcards.editor.submitEditCard': 'Save changes',
  'flashcards.editor.submitting': 'Saving…',
  'flashcards.editor.draft.saving': 'Saving draft…',
  'flashcards.editor.draft.saved': 'Draft saved on this device',
  'flashcards.editor.draft.error':
    'Could not save draft on this device. Your text remains on screen.',
  'flashcards.editor.success.deckCreated': 'Deck created.',
  'flashcards.editor.success.cardCreated': 'Card saved to deck.',
  'flashcards.editor.success.cardUpdated': 'Card updated.',
  'flashcards.editor.error.required': 'Fill in this field.',
  'flashcards.editor.error.tooLong': 'Exceeds the character limit.',
  'flashcards.editor.error.invalidChars': 'Remove invalid characters from this field.',
  'flashcards.editor.error.noDeck': 'Choose or create a deck first.',
  'flashcards.editor.error.contentConflict':
    'This card changed elsewhere. Refresh the deck copy before saving; your draft was preserved.',
  'flashcards.editor.error.saveFailed':
    'Could not save to the server. Your draft remains saved on this device.',

  'flashcards.suggestions.title': 'Suggest cards with AI',
  'flashcards.suggestions.notice':
    'Generated candidates stay in preview only until you select and save them manually.',
  'flashcards.suggestions.deck': 'Target deck',
  'flashcards.suggestions.subject': 'Subject',
  'flashcards.suggestions.sourceText': 'Source text to generate cards',
  'flashcards.suggestions.sourceHelp': 'Paste study notes or summary (1 to 4000 characters).',
  'flashcards.suggestions.count': 'Number of candidates (1 to 10)',
  'flashcards.suggestions.generate': 'Generate candidates',
  'flashcards.suggestions.generating': 'Generating candidates…',
  'flashcards.suggestions.candidatesTitle': 'Candidates to review',
  'flashcards.suggestions.candidateLabel': 'Candidate {number}',
  'flashcards.suggestions.selectCandidate': 'Include candidate {number}',
  'flashcards.suggestions.removeCandidate': 'Delete candidate {number}',
  'flashcards.suggestions.saveSelected': 'Save selected to deck',
  'flashcards.suggestions.saving': 'Saving selected…',
  'flashcards.suggestions.savedCount': '{count} card(s) saved to deck.',
  'flashcards.suggestions.error.generateFailed':
    'Could not generate suggestions right now. Your source text was preserved.',
  'flashcards.suggestions.error.dailyLimit':
    'Daily AI limit reached. Your source text was preserved.',
  'flashcards.suggestions.error.unavailable':
    'Suggestion service unavailable right now. Your source text was preserved.',
  'flashcards.suggestions.error.saveFailed':
    'Could not save the selected cards. Your edits remain preserved.',
  'flashcards.suggestions.error.selection':
    'Choose a deck and select at least one valid candidate.',
  'pwa.install.title': 'Add to your home screen',
  'pwa.install.description':
    'Add a shortcut to open KairyaQuest from your home screen. You can also keep using this page.',
  'pwa.install.action': 'Install app',
  'pwa.install.helpTitle': 'How to add to your home screen',
  'pwa.install.android':
    'On Android: open the browser menu and look for Install or Add to home screen, if available. Names may vary by browser.',
  'pwa.install.ios':
    'On iPhone with Safari: use Share and Add to Home Screen. Turn on Open as Web App if that option appears.',
  'pwa.install.prompting': 'Confirm installation in your browser. Your study stays open.',
  'pwa.install.accepted': 'Installation request accepted. Wait for your browser to confirm.',
  'pwa.install.dismissed': 'Installation canceled. You can keep using this page.',
  'pwa.install.completed': 'The browser completed installing or opening the app.',
  'pwa.install.error': 'Installation could not start. Try again or use your browser menu.',
  'drafts.page.title': 'Local drafts and pending items',
  'drafts.page.subtitle': 'Manage work saved on this device and resume pending submissions.',
  'missions.drafts.loading': 'Loading mission drafts…',
  'missions.drafts.error':
    'Could not load local mission drafts. Current edits remain in memory only.',
  'auth.field.email': 'Email',
  'auth.field.password': 'Password',
  'auth.field.newPassword': 'New password',
  'auth.field.displayName': 'Display name',
  'auth.validation.emailRequired': 'Enter your email.',
  'auth.validation.passwordRequired': 'Enter your password.',
  'auth.validation.passwordTooShort': 'Password must be at least 8 characters.',
  'auth.validation.passwordTooLong': 'Password must be at most 128 characters.',
  'auth.validation.displayNameRequired': 'Enter your display name.',
  'auth.error.invalidCredentials': 'Invalid email or password.',
  'auth.error.rateLimited': 'Too many attempts. Wait a moment before trying again.',
  'auth.error.offline': 'Could not reach the server. Check your connection and try again.',
  'auth.error.emailNotVerified': 'Verify your email before signing in.',
  'auth.error.invalidToken': 'This link expired or was already used. Request a new one.',
  'auth.error.turnstileFailed': 'Could not confirm the security check. Please try again.',
  'auth.error.generic': 'Could not complete the request right now. Try again.',
  'auth.gate.checking': 'Checking your session…',
  'auth.gate.offlineExpired':
    'Your offline session expired. Reconnect and sign in again to continue.',
  'auth.gate.bootstrapError': 'Could not verify your session right now. Try again or sign in.',
  'auth.gate.retry': 'Try again',
  'auth.gate.goToLogin': 'Go to sign in',
  'auth.login.title': 'Sign in to KairyaQuest',
  'auth.login.subtitle': 'Access your missions, study plans, and flashcards.',
  'auth.login.submit': 'Sign in',
  'auth.login.submitting': 'Signing in…',
  'auth.login.toRegister': 'Create account',
  'auth.login.toForgot': 'Forgot password',
  'auth.login.toVerify': 'Resend verification email',
  'auth.register.title': 'Create account',
  'auth.register.subtitle': 'Your registration completes after verifying your email.',
  'auth.register.submit': 'Create account',
  'auth.register.submitting': 'Creating account…',
  'auth.register.accepted':
    'If the details are available, we will send a confirmation link to the provided email.',
  'auth.register.turnstileLabel': 'Security check',
  'auth.register.turnstileLoading': 'Loading security check…',
  'auth.register.turnstileRequired': 'Complete the security check before creating your account.',
  'auth.register.turnstileExpired': 'The security check expired. Complete it again to continue.',
  'auth.register.turnstileLoadError': 'Could not load the security check.',
  'auth.register.turnstileRetry': 'Reload check',
  'auth.register.toLogin': 'Already have an account — sign in',
  'auth.verify.title': 'Verify email',
  'auth.verify.confirmPrompt': 'Confirm your email address to enable access.',
  'auth.verify.confirmAction': 'Verify email',
  'auth.verify.confirming': 'Verifying…',
  'auth.verify.confirmed': 'Email verified. You can now sign in with your account.',
  'auth.verify.requestSubtitle': 'Enter your email to receive a new verification link.',
  'auth.verify.requestAction': 'Send verification link',
  'auth.verify.requesting': 'Sending…',
  'auth.verify.requested': 'If the account exists and needs verification, we will send a new link.',
  'auth.verify.toLogin': 'Go to sign in',
  'auth.reset.requestTitle': 'Reset password',
  'auth.reset.requestSubtitle': 'Enter your email to receive reset instructions.',
  'auth.reset.requestAction': 'Send instructions',
  'auth.reset.requesting': 'Sending…',
  'auth.reset.requested': 'If the email is registered, we will send password reset instructions.',
  'auth.reset.confirmTitle': 'Set new password',
  'auth.reset.confirmSubtitle': 'Choose a new password to access your account.',
  'auth.reset.confirmAction': 'Save new password',
  'auth.reset.confirming': 'Saving…',
  'auth.reset.confirmed': 'Password updated. Sign in with your new password.',
  'auth.reset.missingToken': 'Open the full link sent to your email or request a new one.',
  'auth.reset.toLogin': 'Back to sign in',
  'auth.reset.toRequest': 'Request new link',
  'auth.sessions.pageTitle': 'Account and sessions',
  'auth.sessions.pageSubtitle': 'Manage your connected devices and safe sign-out.',
  'auth.sessions.title': 'Active sessions',
  'auth.sessions.loading': 'Loading sessions…',
  'auth.sessions.loadFailed': 'Could not load sessions right now.',
  'auth.sessions.offline':
    'Remote list unavailable offline. You can still sign out from this device.',
  'auth.sessions.retry': 'Refresh sessions',
  'auth.sessions.empty': 'No sessions found.',
  'auth.sessions.currentBadge': 'Current session',
  'auth.sessions.createdAt': 'Created',
  'auth.sessions.lastSeenAt': 'Last active',
  'auth.sessions.expiresAt': 'Expires',
  'auth.sessions.revoke': 'End session',
  'auth.sessions.revoking': 'Ending…',
  'auth.sessions.revoked': 'Session ended.',
  'auth.sessions.revokeError': 'Could not end this session.',
  'auth.sessions.logout': 'Sign out of this device',
  'auth.sessions.logoutAll': 'Sign out of all devices',
  'auth.sessions.confirmTitle': 'Discard local items on sign out?',
  'auth.sessions.confirmBody':
    'There are {drafts} draft(s), {pending} pending operation(s), {downloads} downloaded deck(s), and {reviews} unconfirmed local review(s) on this device. They will be removed when signing out.',
  'auth.sessions.confirmAction': 'Confirm sign out',
  'auth.sessions.logoutError': 'Could not complete sign out. Try again.',
  'auth.sessions.offlineCapability': 'Offline access active on this device until {date}.',
  'auth.sessions.noOfflineCapability': 'Sign in online to enable offline mode on this device.',

  'missions.create.open': 'New mission',
  'missions.create.close': 'Close form',
  'missions.create.title': 'Create manual mission',
  'missions.create.subtitle':
    'Set task, completion criterion, estimate, and deadline in Brasília time.',
  'missions.create.field.instructions': 'What you will study',
  'missions.create.field.instructionsHelp': 'Describe the task clearly, in up to {max} characters.',
  'missions.create.field.criterion': 'Done when',
  'missions.create.field.criterionHelp': "How you'll know it's done, in up to {max} characters.",
  'missions.create.field.difficulty': 'Difficulty',
  'missions.create.field.difficultyOption': '{n} of {max}',
  'missions.create.field.estimatedMinutes': 'Estimated duration (minutes)',
  'missions.create.field.estimatedMinutesHelp': 'From {min} to {max} minutes.',
  'missions.create.presets.label': 'Quick duration presets',
  'missions.create.presets.minutes': '{minutes}m',
  'missions.create.field.deadline': 'Deadline (Brasília time)',
  'missions.create.field.deadlineHelp': 'In the future, up to {days} days ahead.',
  'missions.create.error.required': 'Fill in this field.',
  'missions.create.error.invalidChars': 'Remove invalid characters from this field.',
  'missions.create.error.tooLong': 'Use up to {max} characters.',
  'missions.create.error.tooLong.one': '1 character over the {max} limit.',
  'missions.create.error.tooLong.other': '{count} characters over the {max} limit.',
  'missions.create.error.minutesRange': 'Enter a whole number between {min} and {max} minutes.',
  'missions.create.error.missingDeadline': 'Enter the deadline date and time.',
  'missions.create.error.nonexistentTime':
    "That time doesn't exist in Brasília time. Pick another.",
  'missions.create.error.deadlinePast': 'The deadline must be in the future.',
  'missions.create.error.deadlineTooFar': 'The deadline can be at most {days} days from now.',
  'missions.create.draft.loading': 'Loading draft…',
  'missions.create.draft.saved': 'Draft saved on this device',
  'missions.create.draft.discard': 'Discard draft',
  'missions.create.draft.error': 'Could not save the draft locally. Your entries remain on screen.',
  'missions.create.submit': 'Create mission',
  'missions.create.submitting': 'Creating mission…',
  'missions.create.retry': 'Try again',
  'missions.create.success': 'Mission created and added to the board.',
  'missions.create.failure.estimateOutOfBounds':
    'Duration must be between {min} and {max} minutes.',
  'missions.create.failure.deadlineOutOfBounds':
    'Deadline must be in the future and within {days} days.',
  'missions.create.failure.reusedKey':
    'This request key was already used for another mission. Try again with a fresh key.',
  'missions.create.failure.offline': 'Could not reach the server. Your draft was preserved.',
  'missions.create.failure.unconfirmed':
    'Could not confirm whether the mission was created. Retrying is safe.',
  'missions.create.failure.invalid':
    'The mission details were not accepted. Review the fields and try again.',

  'missions.focus.label': 'Focus timer',
  'missions.focus.state.running': 'Focusing',
  'missions.focus.state.paused': 'Paused',
  'missions.focus.state.completed': 'Focus logged',
  'missions.focus.pause': 'Pause focus',
  'missions.focus.pausing': 'Pausing…',
  'missions.focus.resume': 'Resume focus',
  'missions.focus.resuming': 'Resuming…',
  'missions.focus.pausedStatus': 'Focus timer paused.',
  'missions.focus.resumedStatus': 'Focus timer resumed.',
  'missions.focus.retry': 'Try again',
  'missions.focus.failure.conflict':
    'The focus state changed on the server. Refresh to see the current version.',
  'missions.focus.failure.unconfirmed': 'Could not confirm the focus update. Retrying is safe.',

  'progression.summary.title': 'Study summary',
  'progression.summary.windowLabel': 'Summary period',
  'progression.summary.window7d': '7 days',
  'progression.summary.window30d': '30 days',
  'progression.summary.loading': 'Loading study summary…',
  'progression.summary.emptyTitle': 'Your summary starts with your first study session',
  'progression.summary.emptyBody':
    'Start a mission or review flashcards to track focus time, streak, and retention.',
  'progression.summary.unexpectedFailure':
    'Something unexpected went wrong while loading the study summary.',
  'progression.summary.retry': 'Try again',
  'progression.summary.stale': 'Could not update your study summary right now.',
  'progression.summary.refresh': 'Refresh',
  'progression.summary.focusTime': 'Focus time',
  'progression.summary.durationZero': '0 min',
  'progression.summary.durationMinutes': '{minutes} min',
  'progression.summary.durationHours': '{hours}h',
  'progression.summary.durationHoursMinutes': '{hours}h {minutes}min',
  'progression.summary.missionsCompleted': 'Completed missions',
  'progression.summary.streak': 'Current streak',
  'progression.summary.streakDays.zero': '0 days in a row',
  'progression.summary.streakDays.one': '1 day in a row',
  'progression.summary.streakDays.other': '{count} days in a row',
  'progression.summary.flashcardsTitle': 'Flashcards',
  'progression.summary.flashcardsDue': '{count} due',
  'progression.summary.flashcardsReviewed7d': '{count} reviewed in 7d',
  'progression.summary.flashcardsRetention': 'Retention (30d): {value}',
  'progression.summary.retentionPercent': '{percent}%',
  'progression.summary.retentionEmpty': '—',

  'auth.field.currentPassword': 'Current password',
  'auth.validation.displayNameTooLong': 'Display name must be at most 80 characters.',
  'auth.validation.displayNameInvalidChars': 'Remove invalid characters from display name.',
  'auth.validation.currentPasswordRequired': 'Enter your current password.',
  'auth.validation.passwordSameAsCurrent':
    'The new password must differ from your current password.',
  'auth.profile.title': 'Account profile',
  'auth.profile.subtitle': 'Update how your name appears during study.',
  'auth.profile.emailLabel': 'Account email',
  'auth.profile.submit': 'Save profile',
  'auth.profile.submitting': 'Saving profile…',
  'auth.profile.saved': 'Display name updated.',
  'auth.profile.error.invalid': 'Could not validate the display name. Check it and try again.',
  'auth.security.title': 'Password security',
  'auth.security.revocationWarning':
    'Warning: changing your password immediately signs out all other active sessions on other devices.',
  'auth.security.submit': 'Change password',
  'auth.security.submitting': 'Changing password…',
  'auth.security.changed.zero': 'Password updated. No other sessions needed to be signed out.',
  'auth.security.changed.one': 'Password updated and 1 other session signed out.',
  'auth.security.changed.other': 'Password updated and {count} other sessions signed out.',
  'auth.security.error.wrongCurrentPassword': 'Your current password is incorrect.',
  'auth.security.error.rejected':
    'The new password was rejected. Use 8 to 128 ASCII characters with a capital letter, number, and symbol, different from your current one.',
  ...phase3AnalyticsFlashcardsEn,
  ...phase3PrefsShellEn,
  ...phase4ShellEn,
  ...phase4SubjectsEn,
  ...phase4JournalEn,
  ...phase4CheckinEn,
  ...phase4CosmeticsEn,
  ...phase5PwaMobileEn,
  ...phase5TutorToolsEn,
  ...phase6AuthDesktopEn,
  ...phase7LegalEn,
  ...phase7ShellHqEn,
  ...phase7AccountCampaignsEn,
  ...phase7AreasEn,
  ...phase8PrivacyEn,
  ...phase9RemindersEn,
  ...phase10EvolutionEn,
  ...phase11LimitsEn,
  ...phase11RobustnessEn,
  ...phase12QuizEn,
  ...phase12IntegrationEn,
} as const satisfies Messages
