import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export type QuizMilestone = 'five' | 'one'

interface QuizClockInput {
  deadlineAt: string | null
  serverNow: string
  onExpire: () => void
}

interface QuizClock {
  remainingSeconds: number | null
  milestone: QuizMilestone | null
}

interface Reading extends QuizClock {
  /** A contagem a que esta leitura pertence. */
  of: string
}

const TICK_MS = 500
/** Do mais perto do fim para o mais longe: quem acorda tarde ouve só o que ainda vale. */
const MILESTONES = [
  ['one', 60],
  ['five', 300],
] as const

function crossed(before: number, now: number): QuizMilestone | null {
  return MILESTONES.find(([, seconds]) => before > seconds && now <= seconds)?.[0] ?? null
}

/**
 * Quanto falta, pela hora do servidor: do aparelho só se usa o tempo que passou
 * desde a leitura. `onExpire` é chamado uma vez, mesmo que o aparelho durma.
 */
export function useQuizClock({ deadlineAt, serverNow, onExpire }: QuizClockInput): QuizClock {
  const key = `${String(deadlineAt)} ${serverNow}`
  const totalMs = deadlineAt === null ? null : Date.parse(deadlineAt) - Date.parse(serverNow)
  const total = totalMs === null ? null : Math.max(0, Math.ceil(totalMs / 1000))
  const [reading, setReading] = useState<Reading | null>(null)
  const expireRef = useRef(onExpire)

  useLayoutEffect(() => {
    expireRef.current = onExpire
  })

  useEffect(() => {
    if (totalMs === null || total === null) return undefined
    const endsAt = Date.now() + totalMs
    let last = total
    let milestone: QuizMilestone | null = null
    let expired = false

    function tick(): void {
      if (expired) return
      const now = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))
      if (now !== last) {
        milestone = crossed(last, now) ?? milestone
        last = now
        setReading({ of: key, remainingSeconds: now, milestone })
      }
      if (now === 0) {
        expired = true
        expireRef.current()
      }
    }

    const timer = setInterval(tick, TICK_MS)
    document.addEventListener('visibilitychange', tick)
    window.addEventListener('focus', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
      window.removeEventListener('focus', tick)
    }
  }, [key, total, totalMs])

  if (reading?.of !== key) return { remainingSeconds: total, milestone: null }
  return { remainingSeconds: reading.remainingSeconds, milestone: reading.milestone }
}
