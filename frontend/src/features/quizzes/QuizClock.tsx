import { useState } from 'react'
import { useT } from '../../shared/i18n/useT'
import { Button } from '../../shared/ui'
import { useQuizClock } from './useQuizClock'

interface QuizClockProps {
  deadlineAt: string
  serverNow: string
  onExpire: () => void
}

const MILESTONE_TEXT = { five: 'quiz.clock.five', one: 'quiz.clock.one' } as const

function clockText(seconds: number): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`
}

/** O tempo não fala a cada segundo: só os marcos são anunciados, mesmo com ele oculto. */
export function QuizClock({ deadlineAt, serverNow, onExpire }: QuizClockProps) {
  const t = useT()
  const [hidden, setHidden] = useState(false)
  const { remainingSeconds, milestone } = useQuizClock({ deadlineAt, serverNow, onExpire })
  return (
    <div>
      <div className="flex min-h-11 flex-wrap items-center gap-x-4">
        {!hidden && (
          <div
            role="timer"
            aria-live="off"
            aria-label={t('quiz.clock.label')}
            className="text-2xl text-text-primary tabular-nums"
          >
            {clockText(Number(remainingSeconds))}
          </div>
        )}
        <Button variant="tertiary" onClick={() => setHidden(!hidden)}>
          {t(hidden ? 'quiz.clock.show' : 'quiz.clock.hide')}
        </Button>
      </div>
      <p role="status" className="text-sm text-text-primary">
        {milestone !== null && t(MILESTONE_TEXT[milestone])}
      </p>
    </div>
  )
}
