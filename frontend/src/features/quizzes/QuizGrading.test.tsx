import { createEvent, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import { jsonBody, requestsTo } from '../../test/fetchRoutes'
import { COMPLETION, GRADING, OPTIONS, quizError } from '../../test/quizServer'
import { renderQuiz, settle } from '../../test/renderQuiz'

const MARKS = 'PUT /api/quizzes/7/marks'
const COMPLETE = 'POST /api/quizzes/7/complete'
const routes = {
  [MARKS]: () => Response.json(GRADING),
  [COMPLETE]: () => Response.json(COMPLETION),
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const group = (position: number) =>
  screen.getByRole('group', { name: `Como você foi na pergunta ${String(position)}?` })
const radio = (position: number, name: string) =>
  within(group(position)).getByRole('radio', { name })

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setSessionContext({ scope: null, csrfToken: null })
})

it('mostra pergunta, resposta e gabarito, e diz quando não houve resposta', async () => {
  await renderQuiz(GRADING)
  expect(screen.getByRole('heading', { name: 'Corrigir: 2 de 5 marcadas' })).toHaveFocus()
  const items = screen.getAllByRole('listitem')
  expect(items).toHaveLength(5)
  expect(items[0]).toHaveTextContent('Identifica cada linha')
  expect(items[0]).toHaveTextContent('A coluna, ou o conjunto de colunas')
  expect(items[2]).toHaveTextContent('Você não escreveu uma resposta')
  expect(radio(1, 'Certo')).toBeChecked()
  expect(within(group(3)).queryByRole('radio', { checked: true })).toBeNull()
})

it('marcar conta no título e salva', async () => {
  const { fetchMock } = await renderQuiz(GRADING, { routes })
  fireEvent.click(radio(3, 'Parcial'))
  expect(screen.getByRole('heading', { name: 'Corrigir: 3 de 5 marcadas' })).toBeVisible()
  await settle()
  expect(requestsTo(fetchMock, MARKS).map(jsonBody)).toEqual([
    { marks: [{ position: 3, mark: 'partial' }] },
  ])
  expect(screen.getByText('Salvo')).toBeVisible()
})

it('marca que não salva avisa', async () => {
  await renderQuiz(GRADING, { routes: { [MARKS]: () => quizError(503) } })
  fireEvent.click(radio(3, 'Parcial'))
  await settle()
  expect(screen.getByText(/suas marcas continuam aqui/)).toBeVisible()
})

describe('teclado', () => {
  it.each([
    ['1', 'Certo'],
    ['2', 'Parcial'],
    ['3', 'Errado'],
  ])('%s marca a pergunta em foco como %s', async (key, name) => {
    await renderQuiz(GRADING, { routes })
    const first = radio(4, 'Certo')
    first.focus()
    fireEvent.keyDown(first, { key })
    expect(radio(4, name)).toBeChecked()
    expect(radio(4, name)).toHaveFocus()
    await settle()
  })

  it.each([
    { key: '1', ctrlKey: true },
    { key: '1', altKey: true },
    { key: '1', metaKey: true },
    { key: '4' },
  ])('%j não marca nem engole a tecla', async (init) => {
    await renderQuiz(GRADING, { routes })
    const target = radio(4, 'Certo')
    const event = createEvent.keyDown(target, init)
    fireEvent(target, event)
    expect(event.defaultPrevented).toBe(false)
    expect(within(group(4)).queryByRole('radio', { checked: true })).toBeNull()
  })

  it('num campo de texto da página, 1 não marca nada', async () => {
    await renderQuiz(GRADING, { routes })
    const field = document.body.appendChild(document.createElement('textarea'))
    field.focus()
    fireEvent.keyDown(field, { key: '1' })
    expect(screen.getByRole('heading', { name: 'Corrigir: 2 de 5 marcadas' })).toBeVisible()
    field.remove()
  })
})

it('concluir faltando marca leva à primeira que falta e diz quantas', async () => {
  const { fetchMock } = await renderQuiz(GRADING, { routes })
  fireEvent.click(button('Concluir simulado'))
  expect(radio(3, 'Certo')).toHaveFocus()
  expect(screen.getByRole('alert')).toHaveTextContent('Falta marcar 3 perguntas.')
  for (const position of [3, 4, 5]) fireEvent.click(radio(position, 'Certo'))
  expect(screen.queryByRole('alert')).toBeNull()
  await settle()
  expect(requestsTo(fetchMock, COMPLETE)).toEqual([])
})

it('marcar as que faltam resolve de uma vez, e concluir mostra o resultado', async () => {
  await renderQuiz(GRADING, { routes })
  fireEvent.click(button('Marcar as que faltam como erradas'))
  expect(screen.queryByRole('button', { name: /Marcar as que faltam/ })).toBeNull()
  expect(button('Concluir simulado')).toHaveFocus()
  fireEvent.click(button('Concluir simulado'))
  await settle()
  expect(screen.getByRole('heading', { name: 'Simulado concluído' })).toHaveFocus()
})

it('descartar também vale aqui', async () => {
  const { fetchMock } = await renderQuiz(GRADING, {
    routes: {
      'GET /api/quizzes/options': (_init, call) =>
        Response.json({ ...OPTIONS, open: call === 1 ? { ...OPTIONS.open, id: 7 } : null }),
      'POST /api/quizzes/7/discard': () => Response.json({ id: 7, state: 'abandoned' }),
    },
  })
  fireEvent.click(button('Descartar simulado'))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Descartar' }))
  await settle()
  expect(requestsTo(fetchMock, 'POST /api/quizzes/7/discard')).toHaveLength(1)
})

it('só leitura não marca e desativa o botão de marcar as que faltam', async () => {
  const { update } = await renderQuiz(GRADING)
  update({ readOnly: true })
  expect(radio(3, 'Certo')).toBeDisabled()
  expect(button('Marcar as que faltam como erradas')).toBeDisabled()
  expect(button('Concluir simulado')).toHaveAttribute('aria-disabled', 'true')
})

it('desativa o botão de marcar as que faltam enquanto outra ação está em curso', async () => {
  await renderQuiz(GRADING, {
    routes: { 'POST /api/quizzes/7/discard': () => new Promise(() => undefined) },
  })
  fireEvent.click(button('Descartar simulado'))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Descartar' }))
  expect(radio(3, 'Certo')).toBeDisabled()
  expect(button('Marcar as que faltam como erradas')).toBeDisabled()
})

it('gabarito longo com HTML aparece como texto e quebra', async () => {
  const answer = `<b>negrito</b>\n${'x'.repeat(3900)}`
  const items = GRADING.items.map((item) => ({ ...item, answer }))
  const { container } = await renderQuiz({ ...GRADING, items })
  expect(container.querySelector('b')).toBeNull()
  expect(screen.getAllByText(/<b>negrito<\/b>/)[0]).toHaveClass(
    'wrap-anywhere',
    'whitespace-pre-wrap',
  )
})

it('"Errado" não usa a cor de perigo', async () => {
  const { container } = await renderQuiz(GRADING)
  expect(container.innerHTML).not.toContain('feedback-danger')
})
