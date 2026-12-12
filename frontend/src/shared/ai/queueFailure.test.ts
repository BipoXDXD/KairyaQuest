import { describe, expect, it } from 'vitest'
import { en } from '../i18n/messages/en'
import { ptBR } from '../i18n/messages/pt-BR'
import { AiQueueError } from './aiQueue'
import { queueFailureText } from './queueFailure'
import { AiQueueLeftError } from './useAiTurn'

describe('queueFailureText', () => {
  it.each([
    ['timeout', 'A Kairya está muito ocupada agora.', 'Kairya is very busy right now.'],
    ['full', 'A Kairya está muito ocupada agora.', 'Kairya is very busy right now.'],
    [
      'refused',
      'Os pedidos à Kairya acabaram por hoje. Voltam à meia-noite de Brasília.',
      'Kairya requests are over for today. They return at midnight, Brasília time.',
    ],
    [
      'lost',
      'A conexão caiu na espera pela vez.',
      'The connection dropped while you waited your turn.',
    ],
  ] as const)('%s diz a causa', (reason, pt, english) => {
    const failure = queueFailureText(new AiQueueError(reason), 'ai.queue.saved.source')!
    expect(ptBR[failure.message]).toBe(pt)
    expect(en[failure.message]).toBe(english)
    expect(failure.recovery).toBe('ai.queue.saved.source')
    expect(failure.left).toBeUndefined()
  })

  it('a saída por escolha não é erro', () => {
    expect(queueFailureText(new AiQueueLeftError(), 'ai.queue.saved.question')).toEqual({
      message: 'ai.queue.left',
      recovery: 'ai.queue.saved.question',
      left: true,
    })
  })

  it('o que não veio da fila fica para quem chamou', () => {
    expect(queueFailureText(new Error('x'), 'ai.queue.saved.source')).toBeNull()
  })
})
