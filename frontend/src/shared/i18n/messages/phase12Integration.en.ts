/** Phase 12 copy: the quiz in Flashcards, Subjects, Journal and rewards. */
export const phase12IntegrationEn = {
  'subjects.actions.startQuiz': 'Take practice test',
  'subjects.actions.startQuizOf': 'Take practice test for {title}',

  'flashcards.page.tabs.quiz': 'Practice test',
  'flashcards.page.quiz.leave.saving': 'Saving your answer before you leave…',
  'flashcards.page.quiz.leave.failed':
    'Your answer isn’t saved yet. If you leave now, the last part is lost.',
  'flashcards.page.quiz.leave.stay': 'Stay in the practice test',
  'flashcards.page.quiz.leave.discard': 'Leave without saving',
  'flashcards.page.quiz.requeueBlocked':
    'Your reviews haven’t been sent yet. Sync them and try again.',

  'progression.week.quizzes': '{quizzes}: {correct}, {partial} and {wrong}',
  'progression.week.quizzes.one': '{count} practice test',
  'progression.week.quizzes.other': '{count} practice tests',
  'progression.week.quizCorrect.one': '{count} correct',
  'progression.week.quizCorrect.other': '{count} correct',
  'progression.week.quizPartial.one': '{count} partial',
  'progression.week.quizPartial.other': '{count} partial',
  'progression.week.quizWrong.one': '{count} wrong',
  'progression.week.quizWrong.other': '{count} wrong',

  'legal.privacy.section.data.quizzes':
    'For practice tests, we keep a copy of the questions and answers, the responses you wrote and your marks. The texts are deleted 30 days after you complete the test, or right away if you discard it; only the numbers remain. Groq receives just the subject name, the date and the counts, when you chat with Kairya.',
} as const
