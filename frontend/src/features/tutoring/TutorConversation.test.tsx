import { fireEvent, screen, within } from '@testing-library/react'
import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ActivityProvider } from '../../shared/activity/useActivity'
import { renderWithI18n } from '../../test/i18n'
import { applyShortcut } from './shortcuts'
import { TutorConversation } from './TutorConversation'
import type { ActionRead } from './types'
import { describeQuestionLength } from './questionLimit'
import type { UseTutorConversationResult } from './useTutorConversation'

function makeConversation(
  overrides: Partial<UseTutorConversationResult> = {},
): UseTutorConversationResult {
  const draft = overrides.draft ?? ''
  return {
    history: { status: 'loaded', messages: [] },
    messages: [],
    send: { status: 'idle', answer: null },
    draft,
    setDraft: vi.fn(),
    length: describeQuestionLength(draft),
    canSubmit: draft.trim() !== '',
    submit: vi.fn(),
    retryTarget: null,
    retry: vi.fn(),
    reloadHistory: vi.fn(),
    updateAction: vi.fn(),
    cancelWaiting: vi.fn(),
    ...overrides,
  }
}

const SHORTCUTS_PT = [
  'Não entendi',
  'Quero uma pista',
  'Divida esta missão',
  'Estou sem tempo',
  'Replaneje minha semana',
] as const

const SHORTCUTS_EN = [
  "I didn't understand",
  'I want a hint',
  'Split this mission',
  "I'm short on time",
  'Replan my week',
] as const

describe('applyShortcut', () => {
  it('substitui quando o rascunho esta vazio ou so espacos', () => {
    expect(applyShortcut('', 'Quero uma pista', SHORTCUTS_PT)).toBe('Quero uma pista')
    expect(applyShortcut('   \n  ', 'Quero uma pista', SHORTCUTS_PT)).toBe('Quero uma pista')
  })

  it('substitui quando o rascunho atual e igual a outro atalho (com ou sem espacos)', () => {
    expect(applyShortcut('Não entendi', 'Estou sem tempo', SHORTCUTS_PT)).toBe('Estou sem tempo')
    expect(applyShortcut('  Divida esta missão  ', 'Replaneje minha semana', SHORTCUTS_PT)).toBe(
      'Replaneje minha semana',
    )
  })

  it('anexa em nova linha quando ha texto proprio do estudante', () => {
    expect(applyShortcut('Estou travado no exercicio 3   ', 'Quero uma pista', SHORTCUTS_PT)).toBe(
      'Estou travado no exercicio 3\nQuero uma pista',
    )
  })
})

describe('TutorConversation: 5 atalhos rapidos', () => {
  it('renderiza os 5 botoes em grupo acessivel acima do textarea com min-h-11', () => {
    renderWithI18n(
      <TutorConversation
        conversation={makeConversation()}
        status={{ status: 'available' }}
        onReloadStatus={vi.fn()}
        renderAction={() => <></>}
      />,
    )

    const group = screen.getByRole('group', { name: 'Atalhos de pedido' })
    const buttons = within(group).getAllByRole('button')
    expect(buttons).toHaveLength(5)
    expect(buttons.map((b) => b.textContent)).toEqual([...SHORTCUTS_PT])
    for (const button of buttons) {
      expect(button).toHaveAttribute('type', 'button')
      expect(button).toHaveClass('min-h-11', 'rounded-pill')
      expect(button).toBeEnabled()
    }
    const input = screen.getByTestId('tutor-input')
    expect(group.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('em ingles, exibe os 5 atalhos traduzidos', () => {
    renderWithI18n(
      <TutorConversation
        conversation={makeConversation()}
        status={{ status: 'available' }}
        onReloadStatus={vi.fn()}
        renderAction={() => <></>}
      />,
      { locale: 'en' },
    )

    const group = screen.getByRole('group', { name: 'Quick shortcuts' })
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([...SHORTCUTS_EN])
  })

  it('clique com campo vazio preenche, foca o textarea e nao envia', () => {
    const setDraft = vi.fn()
    const submit = vi.fn()
    const refObj = createRef<HTMLTextAreaElement>()
    renderWithI18n(
      <TutorConversation
        conversation={makeConversation({ draft: '', setDraft, submit })}
        status={{ status: 'available' }}
        onReloadStatus={vi.fn()}
        renderAction={() => <></>}
        inputRef={refObj}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Não entendi' }))
    expect(setDraft).toHaveBeenCalledWith('Não entendi')
    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByTestId('tutor-input')).toHaveFocus()
    expect(refObj.current).toBe(screen.getByTestId('tutor-input'))
  })

  it('clique com outro atalho substitui; com texto proprio anexa e move o cursor para o fim', () => {
    let currentDraft = 'Não entendi'
    const setDraft = vi.fn((value: string) => {
      currentDraft = value
    })
    const callbackRef = vi.fn()
    const base = makeConversation({ draft: currentDraft, setDraft })
    const { rerender } = renderWithI18n(
      <TutorConversation
        conversation={base}
        status={{ status: 'available' }}
        onReloadStatus={vi.fn()}
        renderAction={() => <></>}
        inputRef={callbackRef}
      />,
    )

    expect(callbackRef).toHaveBeenCalledWith(screen.getByTestId('tutor-input'))

    fireEvent.click(screen.getByRole('button', { name: 'Quero uma pista' }))
    expect(setDraft).toHaveBeenLastCalledWith('Quero uma pista')

    // Atualiza para texto proprio e clica no atalho: anexa e coloca cursor no fim.
    currentDraft = 'Meu rascunho'
    rerender(
      <TutorConversation
        conversation={makeConversation({ draft: currentDraft, setDraft })}
        status={{ status: 'available' }}
        onReloadStatus={vi.fn()}
        renderAction={() => <></>}
        inputRef={callbackRef}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Replaneje minha semana' }))
    const expected = 'Meu rascunho\nReplaneje minha semana'
    expect(setDraft).toHaveBeenLastCalledWith(expected)

    rerender(
      <TutorConversation
        conversation={makeConversation({ draft: expected, setDraft })}
        status={{ status: 'available' }}
        onReloadStatus={vi.fn()}
        renderAction={() => <></>}
        inputRef={callbackRef}
      />,
    )
    const textarea = screen.getByTestId('tutor-input') as HTMLTextAreaElement
    expect(textarea).toHaveFocus()
    expect(textarea.selectionStart).toBe(expected.length)
    expect(textarea.selectionEnd).toBe(expected.length)

    // Clicar novamente no mesmo campo ja preenchido nao altera a selecao de erro
    fireEvent.click(screen.getByRole('button', { name: 'Replaneje minha semana' }))
    expect(textarea).toHaveFocus()
  })

  it('clicar novamente no mesmo atalho mantem foco e cursor no fim', () => {
    const setDraft = vi.fn()
    renderWithI18n(
      <TutorConversation
        conversation={makeConversation({ draft: 'Estou sem tempo', setDraft })}
        status={{ status: 'available' }}
        onReloadStatus={vi.fn()}
        renderAction={() => <></>}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Estou sem tempo' }))
    expect(setDraft).not.toHaveBeenCalled()
    const textarea = screen.getByTestId('tutor-input') as HTMLTextAreaElement
    expect(textarea).toHaveFocus()
    expect(textarea.selectionStart).toBe('Estou sem tempo'.length)
  })

  it.each([
    ['unavailable', { status: 'unavailable' as const }, makeConversation()],
    [
      'status error',
      { status: 'error' as const, failure: { kind: 'unexpected' as const } },
      makeConversation(),
    ],
    [
      'dailyLimitReached',
      { status: 'available' as const },
      makeConversation({
        send: {
          status: 'failed',
          failure: {
            action: 'daily-limit',
            message: 'tutoring.messageFailure.dailyLimit.message',
            recovery: 'tutoring.messageFailure.dailyLimit.backTomorrow',
          },
          pending: { clientMessageId: 'c1', content: 'Oi' },
          question: null,
          partial: '',
        },
      }),
    ],
    [
      'sending',
      { status: 'available' as const },
      makeConversation({
        send: { status: 'sending', pending: { clientMessageId: 'c1', content: 'Oi' } },
      }),
    ],
    [
      'writing',
      { status: 'available' as const },
      makeConversation({
        send: {
          status: 'writing',
          pending: { clientMessageId: 'c1', content: 'Oi' },
          question: null,
          partial: 'Oi',
        },
      }),
    ],
  ])('desabilita os 5 atalhos quando %s', (_case, status, conversation) => {
    renderWithI18n(
      <TutorConversation
        conversation={conversation}
        status={status}
        onReloadStatus={vi.fn()}
        renderAction={() => <></>}
      />,
    )

    const group = screen.getByRole('group', { name: 'Atalhos de pedido' })
    for (const button of within(group).getAllByRole('button')) {
      expect(button).toBeDisabled()
    }
  })

  it('bloqueia envio e retry quando ActivityPort recusa tryStart sem estar congelado', () => {
    const busySnapshot = Object.freeze({ revision: 1, busy: true, frozen: false })
    const submit = vi.fn()
    const retry = vi.fn()
    renderWithI18n(
      <ActivityProvider
        value={{
          getSnapshot: () => busySnapshot,
          subscribe: () => () => undefined,
          tryStart: () => null,
          tryFreeze: () => null,
        }}
      >
        <TutorConversation
          conversation={makeConversation({
            draft: 'Pergunta valida',
            submit,
            retry,
            retryTarget: { clientMessageId: 'c1', content: 'Pergunta valida' },
            send: {
              status: 'failed',
              failure: {
                action: 'retry',
                message: 'tutoring.messageFailure.timeout.message',
                recovery: 'tutoring.messageFailure.tryAgain',
              },
              pending: { clientMessageId: 'c1', content: 'Pergunta valida' },
              question: null,
              partial: '',
            },
          })}
          status={{ status: 'available' }}
          onReloadStatus={vi.fn()}
          renderAction={() => <></>}
        />
      </ActivityProvider>,
    )
    fireEvent.click(screen.getByTestId('tutor-send'))
    fireEvent.click(screen.getByTestId('tutor-retry'))
    expect(submit).not.toHaveBeenCalled()
    expect(retry).not.toHaveBeenCalled()
  })

  it('atalho Divida esta missao preenche o pedido claramente no campo em pt-BR e en', () => {
    const setDraftPt = vi.fn()
    const ptView = renderWithI18n(
      <TutorConversation
        conversation={makeConversation({ draft: '', setDraft: setDraftPt })}
        status={{ status: 'available' }}
        onReloadStatus={vi.fn()}
        renderAction={() => <></>}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Divida esta missão' }))
    expect(setDraftPt).toHaveBeenCalledWith('Divida esta missão')
    expect(screen.getByTestId('tutor-input')).toHaveFocus()
    ptView.unmount()

    const setDraftEn = vi.fn()
    renderWithI18n(
      <TutorConversation
        conversation={makeConversation({ draft: '', setDraft: setDraftEn })}
        status={{ status: 'available' }}
        onReloadStatus={vi.fn()}
        renderAction={() => <></>}
      />,
      { locale: 'en' },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Split this mission' }))
    expect(setDraftEn).toHaveBeenCalledWith('Split this mission')
    expect(screen.getByTestId('tutor-input')).toHaveFocus()
  })

  it.each<[ActionRead['kind'], ActionRead, string]>([
    [
      'split_mission',
      {
        id: 71,
        kind: 'split_mission',
        state: 'proposta',
        payload: {
          mission_id: 1,
          parts: [
            {
              instructions: 'Parte 1',
              estimated_minutes: 15,
              difficulty: 2,
              deadline: '2027-02-15T21:00:00-03:00',
            },
            {
              instructions: 'Parte 2',
              estimated_minutes: 15,
              difficulty: 2,
              deadline: '2027-02-16T21:00:00-03:00',
            },
          ],
        },
        mission_id: null,
        error_code: null,
      },
      'Deixei uma proposta para dividir esta missão em partes menores.',
    ],
    [
      'submit_activity',
      {
        id: 72,
        kind: 'submit_activity',
        state: 'proposta',
        payload: {
          mission_id: 2,
          evidence_text: 'Resumo entregue.',
        },
        mission_id: null,
        error_code: null,
      },
      'Deixei uma proposta de envio de atividade para você revisar.',
    ],
    [
      'request_reward_evaluation',
      {
        id: 73,
        kind: 'request_reward_evaluation',
        state: 'proposta',
        payload: { mission_id: 3 },
        mission_id: null,
        error_code: null,
      },
      'Deixei uma proposta para avaliar sua evidência e liberar o bônus.',
    ],
  ])('proposalLine exibe frase padrao para %s sem texto', (_kind, action, expectedLine) => {
    renderWithI18n(
      <TutorConversation
        conversation={makeConversation({
          messages: [
            {
              id: 10,
              role: 'tutor',
              content: '   ',
              status: 'completa',
              client_message_id: null,
              reply_to_id: 9,
              error_code: null,
              fallback_model: null,
              created_at: '2027-02-10T12:00:00Z',
              actions: [action],
            },
          ],
        })}
        status={{ status: 'available' }}
        onReloadStatus={vi.fn()}
        renderAction={(a) => <div data-testid={`rendered-${a.kind}`} />}
      />,
    )

    expect(screen.getByTestId('tutor-message-content')).toHaveTextContent(expectedLine)
    expect(screen.getByTestId(`rendered-${action.kind}`)).toBeInTheDocument()
  })

  it('marca o campo como somente leitura quando canEdit e false', () => {
    renderWithI18n(
      <TutorConversation
        conversation={{ ...makeConversation(), canEdit: false }}
        status={{ status: 'available' }}
        onReloadStatus={vi.fn()}
        renderAction={() => <></>}
      />,
    )

    const input = screen.getByTestId('tutor-input')
    expect(input).toHaveAttribute('readonly')
    expect(input).toHaveAttribute('aria-readonly', 'true')
    expect(screen.getByTestId('tutor-send')).toBeDisabled()
  })
})
