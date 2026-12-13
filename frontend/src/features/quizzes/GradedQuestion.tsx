import type { ReactNode } from 'react'
import { useT } from '../../shared/i18n/useT'
import { isBlank } from './quizText'
import type { QuizGradedItem } from './types'

/** Texto do aluno: mantém as quebras de linha e quebra palavra sem espaço. */
export const PLAIN_TEXT = 'whitespace-pre-wrap wrap-anywhere'

/** Pergunta, resposta e gabarito. `children`: a marca, editável ou só lida. */
export function GradedQuestion({ item, children }: { item: QuizGradedItem; children: ReactNode }) {
  const t = useT()
  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <h3 className={`text-lg text-text-primary ${PLAIN_TEXT}`}>
        {`${String(item.position)}. ${item.question}`}
      </h3>
      <dl className="grid gap-4 lg:grid-cols-2 lg:gap-8">
        <div className="min-w-0">
          <dt className="text-sm text-text-muted">{t('quiz.grade.yours')}</dt>
          {isBlank(item.response) ? (
            <dd className="mt-1 text-text-muted">{t('quiz.grade.noResponse')}</dd>
          ) : (
            <dd className={`mt-1 text-text-primary ${PLAIN_TEXT}`}>{item.response}</dd>
          )}
        </div>
        <div className="min-w-0">
          <dt className="text-sm text-text-muted">{t('quiz.grade.answer')}</dt>
          <dd className={`mt-1 text-text-primary ${PLAIN_TEXT}`}>{item.answer}</dd>
        </div>
      </dl>
      {children}
    </div>
  )
}
