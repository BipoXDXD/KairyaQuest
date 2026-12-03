import type { Messages } from '../catalog'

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
  'kairya.face.neutral': 'Kairya, calm, hands joined in front',
  'kairya.face.listening': 'Kairya listens, head tilted, hand on her chin',
  'kairya.face.thinking': 'Kairya thinks, eyes up, fingers on her jade clip',
  'kairya.face.celebrating': 'Kairya celebrates, fist raised, wide smile',
  'kairya.face.concerned': 'Kairya looks on, attentive and concerned, with care',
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

  'headquarters.header.title': 'Headquarters — your study dashboard',
  'headquarters.header.subtitle': "What's open, with its deadline and reward.",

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
} as const satisfies Messages
