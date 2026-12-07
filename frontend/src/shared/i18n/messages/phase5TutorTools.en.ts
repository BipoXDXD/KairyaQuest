export const phase5TutorToolsEn = {
  'tutoring.proposal.line.split': "I've left a proposal to split this mission into smaller parts.",
  'tutoring.proposal.line.submitActivity':
    "I've left an activity submission proposal for you to review.",
  'tutoring.proposal.line.requestEvaluation':
    "I've left a proposal to evaluate your evidence and unlock the bonus.",

  'tutoring.split.title': 'Mission split proposal',
  'tutoring.split.originalMission': 'Original mission:',
  'tutoring.split.target': 'splitting the mission: {mission}',
  'tutoring.split.partsTitle': 'Proposed parts ({count})',
  'tutoring.split.partHeading': 'Part {index}: {instructions}',
  'tutoring.split.done': 'Mission split',
  'tutoring.split.doneAnnouncement': 'Mission split: {mission}',
  'tutoring.split.rejectedAnnouncement': 'Mission split proposal declined: {mission}',

  'tutoring.submitActivity.title': 'Activity submission proposal',
  'tutoring.submitActivity.mission': 'Target mission:',
  'tutoring.submitActivity.evidenceLabel': 'Proposed evidence',
  'tutoring.submitActivity.target': 'submitting the activity: {mission}',
  'tutoring.submitActivity.done': 'Activity submitted',
  'tutoring.submitActivity.doneAnnouncement': 'Activity submitted: {mission}',
  'tutoring.submitActivity.rejectedAnnouncement':
    'Activity submission proposal declined: {mission}',

  'tutoring.requestEvaluation.title': 'Reward evaluation proposal',
  'tutoring.requestEvaluation.mission': 'Target mission:',
  'tutoring.requestEvaluation.description':
    'When confirmed, Kairya will evaluate the evidence already recorded for this mission.',
  'tutoring.requestEvaluation.target': 'evaluating the mission: {mission}',
  'tutoring.requestEvaluation.done': 'Evaluation completed',
  'tutoring.requestEvaluation.doneAnnouncement': 'Evaluation completed: {mission}',
  'tutoring.requestEvaluation.doneWithVerdictAnnouncement':
    'Evaluation completed ({verdict}): {mission}',
  'tutoring.requestEvaluation.doneWithBonusAnnouncement':
    'Evaluation completed ({verdict}), +{xp} bonus XP: {mission}',
  'tutoring.requestEvaluation.rejectedAnnouncement': 'Evaluation proposal declined: {mission}',
  'tutoring.requestEvaluation.bonusXp': '+{xp} bonus XP',
  'tutoring.requestEvaluation.levelUp': 'Level {level} reached',

  'tutoring.actionFailure.submitEvidenceFirst': 'Submit evidence for this mission first.',
  'tutoring.actionFailure.tryAgainMoment': 'Try again in a moment.',
  'tutoring.actionFailure.configureProvider': 'Configure the AI provider and try again.',
  'tutoring.actionFailure.targetMissionMissing.message':
    "Couldn't run this proposal. That mission no longer exists.",
  'tutoring.actionFailure.targetMissionExpired.message':
    "Couldn't run this proposal. The mission window has already expired.",
  'tutoring.actionFailure.splitInvalid.message':
    "Couldn't split this mission. Only open standalone missions can be split.",
  'tutoring.actionFailure.submitInvalid.message':
    "Couldn't submit activity. This mission already has recorded evidence.",
  'tutoring.actionFailure.evaluationAlreadyCompleted.message':
    "Couldn't evaluate this mission. It already has a completed evaluation.",
  'tutoring.actionFailure.noEvidence.message':
    "Kairya couldn't evaluate this mission. It has no evidence to review.",
  'tutoring.actionFailure.evaluationInProgress.message':
    "Couldn't evaluate right now. Kairya is already reviewing this mission.",
  'tutoring.actionFailure.providerNotConfigured.message':
    "Kairya is unavailable. The AI provider isn't configured.",
  'tutoring.actionFailure.providerUnavailable.message':
    "Kairya couldn't evaluate right now. The AI provider didn't respond.",
  'tutoring.actionFailure.evaluationTimeout.message':
    "The evaluation didn't finish. It took too long to complete.",
  'tutoring.actionFailure.invalidEvaluation.message':
    "The evaluation couldn't be used. Kairya answered outside the rubric.",
  'tutoring.actionFailure.aiUnavailable.message':
    "Kairya couldn't evaluate right now. The AI service is temporarily unavailable.",
  'tutoring.actionFailure.aiLimitExceeded.message':
    "Couldn't run the evaluation. The daily AI limit has been reached.",

  'tutoring.actionFailure.unconfirmedSplit.message':
    "Couldn't confirm the mission split. The server's answer was lost.",
  'tutoring.actionFailure.unconfirmedSplit.recovery':
    'Retrying is safe: nothing will change twice.',
  'tutoring.actionFailure.unconfirmedSplit.timeout':
    "Couldn't confirm the mission split: the server timed out.",
  'tutoring.actionFailure.unconfirmedSplit.network':
    "Couldn't confirm the mission split: the server is unreachable.",

  'tutoring.actionFailure.unconfirmedSubmit.message':
    "Couldn't confirm the activity submission. The server's answer was lost.",
  'tutoring.actionFailure.unconfirmedSubmit.recovery':
    'Retrying is safe: nothing will submit twice.',
  'tutoring.actionFailure.unconfirmedSubmit.timeout':
    "Couldn't confirm the activity submission: the server timed out.",
  'tutoring.actionFailure.unconfirmedSubmit.network':
    "Couldn't confirm the activity submission: the server is unreachable.",

  'tutoring.actionFailure.unconfirmedEvaluation.message':
    "Couldn't confirm the evaluation. The server's answer was lost.",
  'tutoring.actionFailure.unconfirmedEvaluation.recovery':
    'Retrying is safe: the bonus is never granted twice.',
  'tutoring.actionFailure.unconfirmedEvaluation.timeout':
    "Couldn't confirm the evaluation: the server timed out.",
  'tutoring.actionFailure.unconfirmedEvaluation.network':
    "Couldn't confirm the evaluation: the server is unreachable.",
} as const
