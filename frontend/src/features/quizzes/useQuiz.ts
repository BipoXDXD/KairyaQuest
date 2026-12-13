import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { getSessionContext } from '../../shared/api/sessionContext'
import {
  createQuizSession,
  type QuizHooks,
  type QuizSession,
  type QuizSessionState,
} from './quizSession'

export type UseQuizResult = QuizSessionState &
  Omit<QuizSession, 'getState' | 'subscribe' | 'configure' | 'connect'>

/** O simulado desta aba ligado ao React. As regras moram em `quizSession.ts`. */
export function useQuiz(hooks: QuizHooks): UseQuizResult {
  const [session] = useState(() => createQuizSession(getSessionContext().scope ?? undefined, hooks))
  const state = useSyncExternalStore(session.subscribe, session.getState)

  useLayoutEffect(() => {
    session.configure(hooks)
  })
  useEffect(() => session.connect(), [session])

  // Durante a entrega por tempo, a tela se comporta como no "Terminar".
  return { ...session, ...state, action: state.expiring ? 'finish' : state.action }
}
