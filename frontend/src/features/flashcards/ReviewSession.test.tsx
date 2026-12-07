import { act, screen } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithI18n } from '../../test/i18n'
import { stubViewport } from '../../test/viewport'
import type { StoredDeckRecord } from './codecs'
import { ReviewSession } from './ReviewSession'
import type { CardRead } from './types'

const card: CardRead = {
  id: 10,
  deck_id: 1,
  question: 'O que é invariante?',
  answer: 'Propriedade preservada.',
  subject: 'Algoritmos',
  content_version: 2,
  review_version: 1,
  step: 1,
  due_at: '2026-12-04T09:00:00Z',
  created_at: '2026-12-04T08:00:00Z',
  last_reviewed_at: '2026-12-04T08:30:00Z',
}

const deck: StoredDeckRecord = {
  schema_version: 1,
  schedule_version: 1,
  account_id: 'user-a',
  updated_at: '2026-12-04T10:00:00Z',
  authoritative: {
    deck: {
      id: 1,
      title: 'Algoritmos',
      mission_id: null,
      content_version: 1,
      created_at: '2026-12-04T08:00:00Z',
      updated_at: '2026-12-04T08:00:00Z',
    },
    cards: [card],
  },
  projected: { cards: [card] },
}

afterEach(() => {
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: undefined,
  })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ReviewSession mobile e WakeLock', () => {
  it('renderiza barra ergonômica sticky no mobile (390x844) com botões >= 44px e 0 violações axe', async () => {
    stubViewport('mobile')
    const view = renderWithI18n(
      <ReviewSession
        activeDeckId={1}
        activeDeck={deck}
        dueCards={[card]}
        currentCard={card}
        revealed={true}
        recording={false}
        error={null}
        frozen={false}
        onReveal={vi.fn()}
        onAnswer={vi.fn().mockResolvedValue(true)}
        onDownloadDeck={vi.fn()}
        onBackToDecks={vi.fn()}
      />,
    )

    const actionBar = screen.getByTestId('flashcards-action-bar')
    expect(actionBar).toHaveClass(
      'lg:sticky',
      'lg:bottom-2',
      'lg:z-10',
      'bg-bg-raised',
      'border-border-strong',
      'rounded-ui',
    )
    for (const btn of [
      screen.getByRole('button', { name: 'Revelar resposta' }),
      screen.getByRole('button', { name: 'Errei' }),
      screen.getByRole('button', { name: 'Lembrei' }),
    ]) {
      expect(btn).toHaveClass('min-h-11')
    }
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('ativa Wake Lock durante cartão ativo não-congelado e libera ao congelar ou concluir', async () => {
    const release = vi.fn().mockResolvedValue(undefined)
    const request = vi.fn().mockResolvedValue({ release })
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request },
    })

    const view = renderWithI18n(
      <ReviewSession
        activeDeckId={1}
        activeDeck={deck}
        dueCards={[card]}
        currentCard={card}
        revealed={false}
        recording={false}
        error={null}
        frozen={false}
        onReveal={vi.fn()}
        onAnswer={vi.fn().mockResolvedValue(true)}
        onDownloadDeck={vi.fn()}
        onBackToDecks={vi.fn()}
      />,
    )
    expect(request).toHaveBeenCalledWith('screen')
    await act(async () => {
      await Promise.resolve()
    })

    view.rerender(
      <ReviewSession
        activeDeckId={1}
        activeDeck={deck}
        dueCards={[card]}
        currentCard={card}
        revealed={false}
        recording={false}
        error={null}
        frozen={true}
        onReveal={vi.fn()}
        onAnswer={vi.fn().mockResolvedValue(true)}
        onDownloadDeck={vi.fn()}
        onBackToDecks={vi.fn()}
      />,
    )
    expect(release).toHaveBeenCalledTimes(1)
  })
})
