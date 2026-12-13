import { useEffect, useRef, type ReactNode } from 'react'

interface StageTitleProps {
  id: string
  /** Muda a cada pergunta ou etapa, e o foco vem para cá. `null`: a pessoa não pediu para vir. */
  focusKey: number | null
  children: ReactNode
}

/** O título da etapa. Recebe o foco quando a tela troca debaixo de quem está nela. */
export function StageTitle({ id, focusKey, children }: StageTitleProps) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focusKey !== null) title.current?.focus()
  }, [focusKey])
  return (
    <h2
      ref={title}
      id={id}
      tabIndex={-1}
      className="text-xl text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
    >
      {children}
    </h2>
  )
}
