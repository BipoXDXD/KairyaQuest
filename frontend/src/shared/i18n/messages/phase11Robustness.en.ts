/** Phase 11 copy: quota, queue, feedback and app-wide failure. */
export const phase11RobustnessEn = {
  'ai.quota.remaining.one': '{count} of {limit} Kairya requests left today',
  'ai.quota.remaining.other': '{count} of {limit} Kairya requests left today',
  'ai.quota.help': 'Questions, reviews and card suggestions count.',
  'ai.quota.exhausted':
    'You’ve used today’s {limit} requests. They return at midnight, Brasília time.',
  'ai.quota.serviceExhausted':
    'Kairya reached today’s limit for everyone. She’s back at midnight, Brasília time.',

  'ai.queue.title': 'Kairya is helping someone else.',
  'ai.queue.next': 'You’re next.',
  'ai.queue.ahead.one': '{count} person ahead of you.',
  'ai.queue.ahead.other': '{count} people ahead of you.',
  'ai.queue.wait': 'Wait up to 1 min.',
  'ai.queue.cancel': 'Cancel',
  'ai.queue.busy': 'Kairya is very busy right now.',
  'ai.queue.refused': 'Kairya requests are over for today. They return at midnight, Brasília time.',
  'ai.queue.lost': 'The connection dropped while you waited your turn.',
  'ai.queue.left': 'You left the queue.',
  'ai.queue.saved.question': 'Your question is saved.',
  'ai.queue.saved.evidence': 'Your submission is saved.',
  'ai.queue.saved.source': 'Your text is saved.',
  'ai.queue.waitingQuestion': 'Saved question:',

  'ai.tooLarge.message': 'This text is too long for Kairya.',
  'ai.tooLarge.recovery': 'Shorten it and try again.',
  'ai.tooLarge.evidence.message': 'This submission is too long for Kairya to review.',
  'ai.tooLarge.evidence.recovery': 'The mission stays completed.',

  'flashcards.suggestions.error.tooLarge':
    'This text is too long for Kairya. Shorten it and try again.',
  'flashcards.suggestions.error.rateLimited':
    'Too many requests at once. Wait a moment and try again. Your text is saved.',

  'feedback.open': 'Send feedback',
  'feedback.title': 'Send feedback',
  'feedback.label': 'What did you think, or what was missing?',
  'feedback.notice':
    'Sent along: the {screen} screen and your account number. Your chat with Kairya is not.',
  'feedback.counter': '{count}/{max}',
  'feedback.tooLong.one': '{count} character over the {max} limit. Shorten it to send.',
  'feedback.tooLong.other': '{count} characters over the {max} limit. Shorten it to send.',
  'feedback.send': 'Send',
  'feedback.sending': 'Sending…',
  'feedback.close': 'Close',
  'feedback.sent': 'Feedback sent. Thank you for helping improve the app.',
  'feedback.error.offline':
    'You’re offline. Your text stays here: send it when you’re back online.',
  'feedback.error.hourly':
    'You’ve sent a lot of feedback this hour. Your text stays here: try again later.',
  'feedback.error.rate': 'Too many requests at once. Wait a moment and try again.',
  'feedback.error.rejected':
    'This text couldn’t be saved. Remove unusual symbols and send it again.',
  'feedback.error.generic':
    'Couldn’t send it right now. Trying again is safe: it won’t be sent twice.',
} as const
