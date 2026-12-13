import { useState } from 'react'
import { KairyaPresenceProvider } from '../../features/kairya'
import { QuizPanel, type Quiz, type QuizOptions } from '../../features/quizzes'
import { setSessionContext } from '../../shared/api/sessionContext'
import { AudioProvider } from '../../shared/audio/AudioProvider'
import { useT } from '../../shared/i18n/useT'
import {
  ANSWERING,
  COMPLETED,
  COMPLETION,
  GRADING,
  OPTIONS,
  QUIZ_SCOPE,
  REQUEUE,
} from '../quizServer'

export type QuizCaseState =
  | 'loading'
  | 'load-failed'
  | 'setup'
  | 'setup-few-cards'
  | 'setup-no-deck'
  | 'setup-no-subject'
  | 'open'
  | 'offline'
  | 'answering'
  | 'answering-retrying'
  | 'time-up'
  | 'grading'
  | 'grading-missing'
  | 'grading-long-text'
  | 'result'
  | 'result-requeued'
  | 'result-device-failed'
  | 'result-expired'

const TEN = Array.from({ length: 10 }, (_, n) => ({
  ...ANSWERING.items[n % 5],
  position: n + 1,
}))
const LONG = `<b>negrito</b>\nsegunda linha\n${'palavrasemespaco'.repeat(250)}`

/** O simulado que o botão "Continuar" abre em cada caso. */
function quizFor(state: QuizCaseState): Quiz {
  if (state.startsWith('result')) {
    return { ...COMPLETED, items: state === 'result-expired' ? [] : COMPLETED.items }
  }
  if (state === 'grading-long-text') {
    const items = GRADING.items.map((item) => ({
      ...item,
      question: LONG.slice(0, 500),
      response: LONG.slice(0, 2000),
      answer: LONG,
    }))
    return { ...GRADING, items }
  }
  if (state.startsWith('grading')) return GRADING
  const seconds = state === 'time-up' ? 1 : 462
  return {
    ...ANSWERING,
    question_count: TEN.length,
    items: TEN,
    deadline_at: new Date(Date.parse(ANSWERING.server_now) + seconds * 1000).toISOString(),
  }
}

function optionsFor(state: QuizCaseState): QuizOptions {
  const [subject, few, noDeck] = OPTIONS.subjects
  const free = { ...OPTIONS, open: null }
  switch (state) {
    case 'setup':
    case 'offline':
      return { ...free, subjects: [{ ...subject, available_cards: 24 }, few, noDeck] }
    case 'setup-few-cards':
      return { ...free, subjects: [few] }
    case 'setup-no-deck':
      return { ...free, subjects: [noDeck] }
    case 'setup-no-subject':
      return { subjects: [], open: null, latest: null }
    default:
      return OPTIONS
  }
}

/** Só a API do simulado é trocada; o resto do `fetch` segue. */
function install(state: QuizCaseState): void {
  const network = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const [, path] = String(input).split('/api/quizzes')
    if (path === undefined) return network(input, init)
    if (path === '/options') {
      if (state === 'loading') return new Promise<Response>(() => undefined)
      if (state === 'load-failed') return new Response('', { status: 503 })
      return Response.json(optionsFor(state))
    }
    if (path.includes('/responses/')) {
      if (state === 'answering-retrying') return new Response('', { status: 503 })
      return Response.json({ position: 1, saved_at: ANSWERING.server_now })
    }
    if (path.endsWith('/complete')) return Response.json(COMPLETION)
    if (path.endsWith('/requeue')) return Response.json(REQUEUE)
    if (path.endsWith('/close') || path.endsWith('/marks')) return Response.json(GRADING)
    return Response.json(quizFor(state))
  }
  setSessionContext({ scope: QUIZ_SCOPE, csrfToken: 'csrf-galeria' })
}

const nothing = () => undefined

/** A aba em cada estado. Depois das opções, o spec entra no simulado por "Continuar". */
export function QuizCase({ state }: { state: QuizCaseState }) {
  useState(() => install(state))
  const t = useT()
  const [offline, setOffline] = useState(false)
  return (
    <AudioProvider storage={null}>
      <KairyaPresenceProvider greeting={false}>
        <QuizPanel
          isOffline={offline}
          readOnly={false}
          initialSubjectId={null}
          onBeforeRequeue={() => Promise.resolve(true)}
          onRequeued={() =>
            state === 'result-device-failed'
              ? Promise.reject(new Error('galeria'))
              : Promise.resolve()
          }
          onReward={nothing}
          onCreateCards={nothing}
          onOpenSubjects={nothing}
        />
        {/* O caso sem internet carrega antes e cai depois, como no app. */}
        {state === 'offline' && !offline && (
          <button type="button" data-testid="quiz-go-offline" onClick={() => setOffline(true)}>
            {t('quiz.offline')}
          </button>
        )}
      </KairyaPresenceProvider>
    </AudioProvider>
  )
}
