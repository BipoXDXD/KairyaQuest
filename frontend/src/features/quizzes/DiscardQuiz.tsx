import { useState } from 'react'
import { useT } from '../../shared/i18n/useT'
import { ConfirmDialog } from '../../shared/ui'
import { ActionButton } from './ActionButton'

interface DiscardQuizProps {
  blockedBy: string | null
  loading: boolean
  onDiscard: () => void
}

export function DiscardQuiz({ blockedBy, loading, onDiscard }: DiscardQuizProps) {
  const t = useT()
  const [asking, setAsking] = useState(false)
  return (
    <>
      <ActionButton
        variant="tertiary"
        blockedBy={blockedBy}
        loading={loading}
        onClick={() => setAsking(true)}
      >
        {t('quiz.discard')}
      </ActionButton>
      <ConfirmDialog
        open={asking}
        title={t('quiz.discard.title')}
        body={t('quiz.discard.body')}
        confirmLabel={t('quiz.discard.confirm')}
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          // Fecha antes: a etapa seguinte recebe o foco, e o diálogo não o puxa de volta.
          setAsking(false)
          onDiscard()
        }}
      />
    </>
  )
}
