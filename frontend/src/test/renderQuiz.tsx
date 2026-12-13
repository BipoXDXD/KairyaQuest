import { act, fireEvent, screen } from '@testing-library/react'
import { createRef } from 'react'
import { vi, type Mock } from 'vitest'
import {
  QuizPanel,
  type Quiz,
  type QuizPanelHandle,
  type QuizPanelProps,
} from '../features/quizzes'
import type { Locale } from '../shared/i18n/locale'
import { setSessionContext } from '../shared/api/sessionContext'
import { fakeAudio, memoryStorage } from './audioDoubles'
import { routeFetch, type Route } from './fetchRoutes'
import { renderWithI18n } from './i18n'
import { OPTIONS, QUIZ_SCOPE } from './quizServer'

/** Deixa os pedidos falsos responderem, com ou sem relógio falso. */
export const settle = (ms = 0) =>
  act(() =>
    vi.isFakeTimers()
      ? vi.advanceTimersByTimeAsync(ms)
      : new Promise((resolve) => setTimeout(resolve, ms)),
  )

interface Options {
  routes?: Record<string, Route>
  props?: Partial<QuizPanelProps>
  locale?: Locale
  sfx?: boolean
}

/** A aba do simulado com a rede falsa. `played` junta os efeitos tocados. */
export async function renderPanel({ routes, props, locale, sfx = false }: Options = {}) {
  setSessionContext({ scope: QUIZ_SCOPE, csrfToken: 'csrf' })
  const fetchMock: Mock = routeFetch({
    'GET /api/quizzes/options': () => Response.json(OPTIONS),
    ...routes,
  })
  const ref = createRef<QuizPanelHandle>()
  const all: QuizPanelProps = {
    isOffline: false,
    readOnly: false,
    initialSubjectId: null,
    onBeforeRequeue: vi.fn(() => Promise.resolve(true)),
    onRequeued: vi.fn(() => Promise.resolve()),
    onReward: vi.fn(),
    onCreateCards: vi.fn(),
    onOpenSubjects: vi.fn(),
    ref,
    ...props,
  }
  const played: string[] = []
  const view = renderWithI18n(<QuizPanel {...all} />, {
    locale,
    audio: {
      storage: memoryStorage({
        'kairyaquest.soundInvite': '1',
        'kairyaquest.sound': JSON.stringify({ voice: false, sfx }),
      }),
      createElement: () => {
        const player = fakeAudio()
        player.play.mockImplementation(() => {
          played.push(player.src.replace(/^.*\/sfx\/|\.mp3$/g, ''))
          return Promise.resolve()
        })
        return player
      },
    },
  })
  await settle()
  return {
    ...view,
    ref,
    props: all,
    fetchMock,
    update: (next: Partial<QuizPanelProps>) => view.rerender(<QuizPanel {...all} {...next} />),
    played,
  }
}

/** Abre o simulado 7 pelo botão "Continuar". */
export async function renderQuiz(quiz: Quiz, options: Options = {}) {
  const panel = await renderPanel({
    ...options,
    routes: {
      'GET /api/quizzes/options': () =>
        Response.json({ ...OPTIONS, open: { ...OPTIONS.open, id: quiz.id } }),
      [`GET /api/quizzes/${String(quiz.id)}`]: () => Response.json(quiz),
      ...options.routes,
    },
  })
  fireEvent.click(
    screen.getByRole('button', { name: options.locale === 'en' ? 'Continue' : 'Continuar' }),
  )
  await settle()
  return panel
}
