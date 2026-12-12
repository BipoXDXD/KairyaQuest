import { useRef } from 'react'
import { act, fireEvent, screen } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithI18n } from '../../test/i18n'
import { QueueNotice } from './QueueNotice'
import { QuotaLine } from './QuotaLine'
import fixture from './quota.fixture.json'

const quota = (changes: Partial<typeof fixture>) => ({ ...fixture, ...changes })

describe('QuotaLine', () => {
  it.each([
    ['pt-BR', 4, 'Restam 4 de 6 pedidos à Kairya hoje'],
    ['pt-BR', 1, 'Resta 1 de 6 pedidos à Kairya hoje'],
    ['en', 4, '4 of 6 Kairya requests left today'],
    ['en', 1, '1 of 6 Kairya requests left today'],
  ] as const)('%s com %i restantes', (locale, remaining, text) => {
    renderWithI18n(<QuotaLine quota={quota({ remaining })} />, { locale })
    expect(screen.getByTestId('ai-quota')).toHaveTextContent(text)
    expect(screen.getByTestId('ai-quota')).toHaveTextContent(
      locale === 'en'
        ? 'Questions, reviews and card suggestions count.'
        : 'Perguntas, avaliações e sugestões de cartões contam.',
    )
  })

  it.each([
    [
      'pt-BR',
      { remaining: 0 },
      'Seus 6 pedidos de hoje acabaram. Voltam à meia-noite de Brasília.',
    ],
    [
      'en',
      { remaining: 0 },
      'You’ve used today’s 6 requests. They return at midnight, Brasília time.',
    ],
    [
      'pt-BR',
      { service_exhausted: true },
      'A Kairya chegou ao limite de hoje para todos. Ela volta à meia-noite de Brasília.',
    ],
    [
      'en',
      { service_exhausted: true },
      'Kairya reached today’s limit for everyone. She’s back at midnight, Brasília time.',
    ],
  ] as const)('%s esgotado: %j', (locale, changes, text) => {
    renderWithI18n(<QuotaLine quota={quota(changes)} />, { locale })
    expect(screen.getByTestId('ai-quota')).toHaveTextContent(text)
    expect(screen.getByTestId('ai-quota').textContent).toBe(text)
  })

  it('os dois esgotados: vale o aviso da própria cota', () => {
    renderWithI18n(<QuotaLine quota={quota({ remaining: 0, service_exhausted: true })} />)
    expect(screen.getByTestId('ai-quota')).toHaveTextContent(/^Seus 6 pedidos/)
  })

  it.each([null, quota({ limit: 0, remaining: 0 })])('sem contador, nada aparece', (value) => {
    renderWithI18n(<QuotaLine quota={value} />)
    expect(screen.queryByTestId('ai-quota')).toBeNull()
  })

  it('não é região viva: cartões repetidos não podem falar todos juntos', async () => {
    const { container } = renderWithI18n(<QuotaLine quota={fixture} id="cota" />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(container.querySelector('#cota')).not.toBeNull()
    expect((await axe.run(container)).violations).toEqual([])
  })
})

const nowhere = { current: null }

describe('o foco ao sair da fila', () => {
  function Screen({ waiting }: { waiting: boolean }) {
    const origin = useRef<HTMLButtonElement>(null)
    return (
      <>
        {waiting && <QueueNotice ahead={0} onCancel={vi.fn()} returnFocusTo={origin} />}
        <button ref={origin}>Pedir</button>
        <button>Outro</button>
      </>
    )
  }
  const button = (name: string) => screen.getByRole('button', { name })

  it('estava no Cancelar: volta a quem iniciou', () => {
    const view = renderWithI18n(<Screen waiting />)
    button('Cancelar').focus()
    view.rerender(<Screen waiting={false} />)
    expect(button('Pedir')).toHaveFocus()
  })

  it('estava em outro lugar: fica onde está', () => {
    const view = renderWithI18n(<Screen waiting />)
    button('Outro').focus()
    view.rerender(<Screen waiting={false} />)
    expect(button('Outro')).toHaveFocus()
  })

  it('a tela inteira saiu: não há a quem devolver', () => {
    const view = renderWithI18n(
      <QueueNotice ahead={0} onCancel={vi.fn()} returnFocusTo={nowhere} />,
    )
    button('Cancelar').focus()
    view.unmount()
    expect(document.body).toHaveFocus()
  })
})

describe('QueueNotice', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it.each([
    ['pt-BR', 0, 'Você é o próximo. Espera até 1 min.', 'Cancelar'],
    ['pt-BR', 1, '1 pessoa na sua frente. Espera até 1 min.', 'Cancelar'],
    ['pt-BR', 2, '2 pessoas na sua frente. Espera até 1 min.', 'Cancelar'],
    ['en', 0, 'You’re next. Wait up to 1 min.', 'Cancel'],
    ['en', 2, '2 people ahead of you. Wait up to 1 min.', 'Cancel'],
  ] as const)('%s com %i na frente', (locale, ahead, text, cancel) => {
    const onCancel = vi.fn()
    renderWithI18n(<QueueNotice ahead={ahead} onCancel={onCancel} returnFocusTo={nowhere} />, {
      locale,
    })
    expect(screen.getByTestId('ai-queue')).toHaveTextContent(text)
    const button = screen.getByRole('button', { name: cancel })
    expect(button).toHaveClass('min-h-11')
    fireEvent.click(button)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('o texto entra na região viva depois dela, e só muda com a posição', () => {
    const view = renderWithI18n(
      <QueueNotice ahead={1} onCancel={vi.fn()} returnFocusTo={nowhere} />,
    )
    // Uma região viva que nasce com texto fica muda em vários leitores de tela.
    const content = view.container.querySelector('[role="status"] > div')!
    expect(content).toHaveClass('invisible')
    act(() => void vi.advanceTimersByTime(100))
    expect(content).not.toHaveClass('invisible')
    const status = screen.getByRole('status')
    const before = status.innerHTML
    act(() => void vi.advanceTimersByTime(30_000))
    expect(status.innerHTML).toBe(before)
    view.rerender(<QueueNotice ahead={0} onCancel={vi.fn()} returnFocusTo={nowhere} />)
    expect(screen.getByRole('status')).toBe(status)
    expect(status).toHaveTextContent('Você é o próximo.')
    // Quem reentra na fila pode ir para trás.
    view.rerender(<QueueNotice ahead={2} onCancel={vi.fn()} returnFocusTo={nowhere} />)
    expect(status).toHaveTextContent('2 pessoas na sua frente.')
  })

  it('passa no axe', async () => {
    vi.useRealTimers()
    const { container } = renderWithI18n(
      <QueueNotice ahead={1} onCancel={vi.fn()} returnFocusTo={nowhere} />,
    )
    expect((await axe.run(container)).violations).toEqual([])
  })
})
