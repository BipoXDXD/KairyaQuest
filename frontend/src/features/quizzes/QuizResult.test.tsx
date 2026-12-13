import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { Reward } from '../../shared/types/reward'
import { requestsTo } from '../../test/fetchRoutes'
import { COMPLETED, COMPLETION, GRADING, OPTIONS, REQUEUE } from '../../test/quizServer'
import { renderQuiz, settle } from '../../test/renderQuiz'
import type { QuizCompleted, QuizRequeue } from './types'

const REQUEUE_ROUTE = 'POST /api/quizzes/7/requeue'
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const bring = () => screen.queryByRole('button', { name: /^Trazer/ })

/** Conclui de verdade: a recompensa só vem na resposta de concluir. */
async function conclude(reward: Reward | null, quiz: QuizCompleted = COMPLETED) {
  const items = GRADING.items.map((item) => ({ ...item, mark: 'wrong' as const }))
  const panel = await renderQuiz(
    { ...GRADING, items },
    { routes: { 'POST /api/quizzes/7/complete': () => Response.json({ quiz, reward }) } },
  )
  fireEvent.click(button('Concluir simulado'))
  await settle()
  return panel
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setSessionContext({ scope: null, csrfToken: null })
})

it('mostra as três contagens e o XP, sem percentual', async () => {
  const { container } = await conclude(COMPLETION.reward)
  expect(screen.getByRole('heading', { name: 'Simulado concluído' })).toHaveFocus()
  for (const text of ['Banco de dados', '2 certas', '1 parcial', '2 erradas', '+20 XP']) {
    expect(screen.getByText(text)).toBeVisible()
  }
  expect(container).not.toHaveTextContent('%')
  expect(screen.queryByText(/nível/)).toBeNull()
})

it('subida de nível aparece', async () => {
  await conclude({ ...COMPLETION.reward!, level_after: 4 })
  expect(screen.getByText('Você chegou ao nível 4.')).toBeVisible()
})

it('segundo simulado do dia: sem XP e sem explicação punitiva', async () => {
  await conclude(null)
  expect(screen.queryByText(/XP/)).toBeNull()
})

it('sem errados, não oferece trazer, e a ação principal é um novo simulado', async () => {
  await renderQuiz({ ...COMPLETED, counts: { correct: 4, partial: 1, wrong: 0 } })
  expect(bring()).toBeNull()
  expect(button('Novo simulado')).toHaveAttribute('data-variant', 'primary')
})

it('contagens zeradas usam plural em pt-BR e en', async () => {
  const zero = { ...COMPLETED, counts: { correct: 0, partial: 0, wrong: 0 } }
  await renderQuiz(zero)
  for (const text of ['0 certas', '0 parciais', '0 erradas']) {
    expect(screen.getByText(text)).toBeVisible()
  }
  await renderQuiz(zero, { locale: 'en' })
  for (const text of ['0 correct', '0 partial', '0 wrong']) {
    expect(screen.getByText(text)).toBeVisible()
  }
})

it('um errado só tem texto próprio', async () => {
  await renderQuiz({ ...COMPLETED, counts: { correct: 3, partial: 1, wrong: 1 } })
  expect(button('Trazer 1 errado para hoje')).toBeVisible()
})

it('já trazidos: diz isso e não oferece de novo', async () => {
  await renderQuiz({ ...COMPLETED, requeued_at: '2026-12-12T15:00:00Z' })
  expect(bring()).toBeNull()
  expect(screen.getByText('Os errados já voltaram para a revisão.')).toBeVisible()
})

describe('trazer', () => {
  it.each<[QuizRequeue, string]>([
    [{ ...REQUEUE, requeued: 2, skipped: 0 }, 'Pronto: 2 na revisão de hoje.'],
    [
      { ...REQUEUE, requeued: 1, skipped: 1 },
      'Pronto: 1 na revisão de hoje. 1 cartão arquivado ficou de fora.',
    ],
    [
      { ...REQUEUE, requeued: 0, skipped: 2, cards: [] },
      'Nenhum cartão voltou: eles foram arquivados.',
    ],
  ])('%#: diz o que voltou e leva o foco à resposta', async (body, text) => {
    const { props } = await renderQuiz(COMPLETED, {
      routes: { [REQUEUE_ROUTE]: () => Response.json(body) },
    })
    fireEvent.click(button('Trazer 2 errados para hoje'))
    expect(bring()).toHaveAttribute('aria-busy', 'true')
    await settle()
    expect(bring()).toBeNull()
    expect(screen.getByText(text)).toHaveFocus()
    expect(props.onRequeued).toHaveBeenCalledWith(body)
  })

  it('se este aparelho não grava, avisa e repete só isso', async () => {
    const onRequeued = vi
      .fn<(result: QuizRequeue) => Promise<void>>()
      .mockRejectedValueOnce(new Error('banco local'))
      .mockRejectedValueOnce(new Error('ainda sem espaço'))
      .mockResolvedValue(undefined)
    const { fetchMock } = await renderQuiz(COMPLETED, {
      props: { onRequeued },
      routes: { [REQUEUE_ROUTE]: () => Response.json(REQUEUE) },
    })
    fireEvent.click(button('Trazer 2 errados para hoje'))
    await settle()
    const done = screen.getByText(/^Pronto: 1 na revisão de hoje/)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Os cartões já voltaram para hoje, mas este aparelho não conseguiu se atualizar.',
    )
    const again = button('Atualizar este aparelho')
    again.focus()
    fireEvent.click(again)
    expect(again).toHaveAttribute('aria-busy', 'true')
    await settle()
    expect(again).not.toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Os cartões já voltaram para hoje, mas este aparelho não conseguiu se atualizar.',
    )
    fireEvent.click(again)
    expect(again).toHaveAttribute('aria-busy', 'true')
    await settle()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Atualizar este aparelho' })).toBeNull()
    expect(done).toHaveFocus()
    expect(requestsTo(fetchMock, REQUEUE_ROUTE)).toHaveLength(1)
  })

  it('sem internet, o botão diz o motivo', async () => {
    const { update } = await renderQuiz(COMPLETED)
    update({ isOffline: true })
    expect(bring()).toHaveAccessibleDescription(/O simulado precisa de internet\./)
  })
})

it('"Ver respostas" abre e fecha a lista com as marcas em texto', async () => {
  await renderQuiz(COMPLETED)
  const toggle = button('Ver respostas')
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByText('Deixa o INSERT mais rápido')).toBeNull()
  fireEvent.click(toggle)
  expect(screen.getByText('Deixa o INSERT mais rápido')).toBeVisible()
  expect(screen.getAllByText('Errado')).toHaveLength(2)
  fireEvent.click(button('Ocultar respostas'))
  expect(screen.queryByText('Deixa o INSERT mais rápido')).toBeNull()
})

it('textos vencidos: ficam as contagens, sem respostas nem trazer', async () => {
  await renderQuiz({ ...COMPLETED, items: [] })
  expect(screen.getByText(/apagadas depois de 30 dias/)).toBeVisible()
  expect(screen.getByText('2 certas')).toBeVisible()
  expect(bring()).toBeNull()
  expect(screen.queryByRole('button', { name: 'Ver respostas' })).toBeNull()
})

it('"Novo simulado" volta às opções com o foco no título', async () => {
  await renderQuiz(COMPLETED, {
    routes: {
      'GET /api/quizzes/options': (_init, call) =>
        Response.json({ ...OPTIONS, open: call === 1 ? { ...OPTIONS.open, id: 7 } : null }),
    },
  })
  fireEvent.click(button('Novo simulado'))
  await settle()
  expect(screen.getByRole('heading', { name: 'Simulado' })).toHaveFocus()
})

it('em inglês', async () => {
  const onRequeued = vi
    .fn<(result: QuizRequeue) => Promise<void>>()
    .mockRejectedValueOnce(new Error('local db'))
    .mockResolvedValue(undefined)
  await renderQuiz(COMPLETED, {
    locale: 'en',
    props: { onRequeued },
    routes: { [REQUEUE_ROUTE]: () => Response.json(REQUEUE) },
  })
  expect(screen.getByRole('heading', { name: 'Practice test complete' })).toBeVisible()
  fireEvent.click(button('Bring 2 missed cards to today'))
  await settle()
  expect(screen.getByRole('alert')).toHaveTextContent(
    "The cards are back in today's review, but this device couldn't update.",
  )
  fireEvent.click(button('Update this device'))
  await settle()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText(/^Done: 1 in today's review\./)).toHaveFocus()
})
