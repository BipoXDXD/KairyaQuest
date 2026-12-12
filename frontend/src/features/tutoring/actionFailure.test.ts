import { describe, expect, it } from 'vitest'
import { ApiError, ApiTimeoutError } from '../../shared/api/client'
import { ptBR } from '../../shared/i18n/messages/pt-BR'
import {
  ACTION_FAILURE_BY_CODE,
  describeActionFailure,
  failedActionText,
  recordedErrorCode,
} from './actionFailure'

const FAILED = {
  message: 'tutoring.actionFailure.failed.message',
  recovery: 'tutoring.actionFailure.askNewProposal',
}

const EXPIRED = {
  message: 'tutoring.actionFailure.expired.message',
  recovery: 'tutoring.actionFailure.askNewProposal',
}

const INVALIDATED = {
  message: 'tutoring.actionFailure.rescheduleInvalid.message',
  recovery: 'tutoring.actionFailure.askNewProposal',
}

const WEEK_ENDED = {
  message: 'tutoring.actionFailure.weekEnded.message',
  recovery: 'tutoring.actionFailure.askNewProposal',
}

const WEEK_TOO_FAR = {
  message: 'tutoring.actionFailure.weekTooFar.message',
  recovery: 'tutoring.actionFailure.askNewProposal',
}

const PLAN_NOT_REPLANNABLE = {
  message: 'tutoring.actionFailure.planNotReplannable.message',
  recovery: 'tutoring.actionFailure.askNewProposal',
}

const ESTIMATE_OUT_OF_BOUNDS = {
  message: 'tutoring.actionFailure.estimateOutOfBounds.message',
  recovery: 'tutoring.actionFailure.askNewProposal',
  vars: { min: 1, max: 1440 },
}

const DEADLINE_OUT_OF_BOUNDS = {
  message: 'tutoring.actionFailure.deadlineOutOfBounds.message',
  recovery: 'tutoring.actionFailure.askNewProposal',
  vars: { days: 365 },
}

const ALREADY_DECIDED = {
  message: 'tutoring.actionFailure.alreadyDecided.message',
  recovery: 'tutoring.actionFailure.refreshConversation',
  action: 'refresh',
}

const UNCONFIRMED_REJECT = {
  message: 'tutoring.actionFailure.unconfirmedReject.message',
  recovery: 'tutoring.actionFailure.unconfirmedReject.recovery',
  action: 'retry',
}

describe('describeActionFailure', () => {
  it.each([
    [
      'operacao_reutilizada',
      409,
      {
        message: 'tutoring.actionFailure.reusedOperation.message',
        recovery: 'tutoring.actionFailure.reusedOperation.recovery',
        action: 'retry-with-new-operation',
      },
    ],
    ['transicao_ilegal', 409, ALREADY_DECIDED],
    [
      'acao_nao_encontrada',
      404,
      {
        message: 'tutoring.actionFailure.notFound.message',
        recovery: 'tutoring.actionFailure.refreshConversation',
        action: 'refresh',
      },
    ],
    ['prazo_expirado', 422, { ...EXPIRED, action: 'expired' }],
    ['estimativa_fora_do_limite', 422, { ...ESTIMATE_OUT_OF_BOUNDS, action: 'out-of-bounds' }],
    ['prazo_fora_do_limite', 422, { ...DEADLINE_OUT_OF_BOUNDS, action: 'out-of-bounds' }],
    // Pendencia 47: a acao foi gravada falhou; o texto e o generico.
    ['proposta_invalida', 422, { ...FAILED, action: 'invalidated' }],
    ['semana_encerrada', 409, { ...WEEK_ENDED, action: 'invalidated' }],
    ['semana_distante', 409, { ...WEEK_TOO_FAR, action: 'invalidated' }],
    ['plano_nao_replanejavel', 409, { ...PLAN_NOT_REPLANNABLE, action: 'invalidated' }],
  ])('traduz %s', (code, status, esperado) => {
    for (const attempted of ['confirm', 'reject'] as const) {
      for (const kind of ['create_mission', 'reschedule_mission'] as const) {
        expect(describeActionFailure(new ApiError('x', status, code), attempted, kind)).toEqual(
          esperado,
        )
      }
    }
  })

  it.each(Object.entries(ACTION_FAILURE_BY_CODE))(
    'as chaves de %s existem no catalogo',
    (_code, failure) => {
      expect(Object.hasOwn(ptBR, failure.message)).toBe(true)
      expect(Object.hasOwn(ptBR, failure.recovery)).toBe(true)
    },
  )

  it.each([
    ['5xx sem code', new ApiError('x', 500, null)],
    ['422 sem code', new ApiError('x', 422, null)],
    ['code desconhecido', new ApiError('x', 409, 'code_novo')],
    ['herdado do prototipo', new ApiError('x', 409, 'hasOwnProperty')],
    ['erro que nao e ApiError', new Error('x')],
  ])('%s: confirmar diz que repetir nao cria duas missoes', (_caso, error) => {
    expect(describeActionFailure(error, 'confirm', 'create_mission')).toEqual({
      message: 'tutoring.actionFailure.unconfirmedCreate.message',
      recovery: 'tutoring.actionFailure.unconfirmedCreate.recovery',
      action: 'retry',
    })
  })

  it.each([
    [
      'rede fora',
      new ApiError('x', null, null),
      'tutoring.actionFailure.unconfirmedCreate.network',
      'Não foi possível confirmar a missão: sem conexão. Tentar de novo é seguro: nada será duplicado.',
    ],
    [
      'prazo',
      new ApiTimeoutError(),
      'tutoring.actionFailure.unconfirmedCreate.timeout',
      'Não foi possível confirmar a missão: o servidor demorou demais. Tentar de novo é seguro: nada será duplicado.',
    ],
  ])(
    '%s: confirmar abre com a acao e a causa e diz que repetir nao cria duas missoes',
    (_caso, error, message, textoPt) => {
      const failure = describeActionFailure(error, 'confirm', 'create_mission')
      expect(failure).toEqual({
        message,
        recovery: 'tutoring.actionFailure.unconfirmedCreate.recovery',
        action: 'retry',
      })
      expect(`${ptBR[failure.message]} ${ptBR[failure.recovery]}`).toBe(textoPt)
    },
  )

  it('recusar tem o proprio texto generico', () => {
    expect(describeActionFailure(new ApiError('x', 500, null), 'reject', 'create_mission')).toEqual(
      UNCONFIRMED_REJECT,
    )
  })

  it.each([
    [
      'rede fora',
      new ApiError('x', null, null),
      'tutoring.actionFailure.unconfirmedReject.network',
      'Não foi possível recusar a proposta: sem conexão. Tentar de novo é seguro.',
    ],
    [
      'prazo',
      new ApiTimeoutError(),
      'tutoring.actionFailure.unconfirmedReject.timeout',
      'Não foi possível recusar a proposta: o servidor demorou demais. Tentar de novo é seguro.',
    ],
  ])('%s: recusar abre com a acao e a causa', (_caso, error, message, textoPt) => {
    for (const kind of ['create_mission', 'reschedule_mission'] as const) {
      const failure = describeActionFailure(error, 'reject', kind)
      expect(failure).toEqual({
        ...UNCONFIRMED_REJECT,
        message,
      })
      expect(`${ptBR[failure.message]} ${ptBR[failure.recovery]}`).toBe(textoPt)
    }
  })

  it('reagendamento_invalido: a acao foi gravada falhou, e o cartao passa a esse estado', () => {
    for (const attempted of ['confirm', 'reject'] as const) {
      expect(
        describeActionFailure(
          new ApiError('x', 409, 'reagendamento_invalido'),
          attempted,
          'reschedule_mission',
        ),
      ).toEqual({ ...INVALIDATED, action: 'invalidated' })
    }
  })

  it('confirmar um reagendamento sem resposta diz que o prazo nao muda duas vezes', () => {
    expect(
      describeActionFailure(new ApiError('x', 500, null), 'confirm', 'reschedule_mission'),
    ).toEqual({
      message: 'tutoring.actionFailure.unconfirmedReschedule.message',
      recovery: 'tutoring.actionFailure.unconfirmedReschedule.recovery',
      action: 'retry',
    })
  })

  it.each([
    [
      'rede fora',
      new ApiError('x', null, null),
      'tutoring.actionFailure.unconfirmedReschedule.network',
      'Não foi possível confirmar o reagendamento: sem conexão. Tentar de novo é seguro: nada será duplicado.',
    ],
    [
      'prazo',
      new ApiTimeoutError(),
      'tutoring.actionFailure.unconfirmedReschedule.timeout',
      'Não foi possível confirmar o reagendamento: o servidor demorou demais. Tentar de novo é seguro: nada será duplicado.',
    ],
  ])(
    '%s: confirmar um reagendamento abre com a acao e a causa',
    (_caso, error, message, textoPt) => {
      const failure = describeActionFailure(error, 'confirm', 'reschedule_mission')
      expect(failure).toEqual({
        message,
        recovery: 'tutoring.actionFailure.unconfirmedReschedule.recovery',
        action: 'retry',
      })
      expect(`${ptBR[failure.message]} ${ptBR[failure.recovery]}`).toBe(textoPt)
    },
  )

  it('recusar um reagendamento tem o mesmo texto generico da criacao', () => {
    expect(
      describeActionFailure(new ApiError('x', 500, null), 'reject', 'reschedule_mission'),
    ).toEqual(UNCONFIRMED_REJECT)
  })

  it('confirmar um plano sem resposta diz que o plano nao muda duas vezes', () => {
    expect(describeActionFailure(new ApiError('x', 500, null), 'confirm', 'propose_plan')).toEqual({
      message: 'tutoring.actionFailure.unconfirmedPlan.message',
      recovery: 'tutoring.actionFailure.unconfirmedPlan.recovery',
      action: 'retry',
    })
  })

  it.each([
    [
      'rede fora',
      new ApiError('x', null, null),
      'tutoring.actionFailure.unconfirmedPlan.network',
      'Não foi possível confirmar o plano: sem conexão. Tentar de novo é seguro: nada será duplicado.',
    ],
    [
      'prazo',
      new ApiTimeoutError(),
      'tutoring.actionFailure.unconfirmedPlan.timeout',
      'Não foi possível confirmar o plano: o servidor demorou demais. Tentar de novo é seguro: nada será duplicado.',
    ],
  ])('%s: confirmar um plano abre com a acao e a causa', (_caso, error, message, textoPt) => {
    const failure = describeActionFailure(error, 'confirm', 'propose_plan')
    expect(failure).toEqual({
      message,
      recovery: 'tutoring.actionFailure.unconfirmedPlan.recovery',
      action: 'retry',
    })
    expect(`${ptBR[failure.message]} ${ptBR[failure.recovery]}`).toBe(textoPt)
  })

  it('o code conhecido vale para os dois tipos de acao', () => {
    expect(
      describeActionFailure(
        new ApiError('x', 409, 'transicao_ilegal'),
        'confirm',
        'reschedule_mission',
      ),
    ).toEqual(ALREADY_DECIDED)
  })
})

describe('failedActionText', () => {
  it.each([
    ['prazo_expirado', EXPIRED],
    ['reagendamento_invalido', INVALIDATED],
    ['estimativa_fora_do_limite', ESTIMATE_OUT_OF_BOUNDS],
    ['prazo_fora_do_limite', DEADLINE_OUT_OF_BOUNDS],
    ['proposta_invalida', FAILED],
    ['semana_encerrada', WEEK_ENDED],
    ['semana_distante', WEEK_TOO_FAR],
    ['plano_nao_replanejavel', PLAN_NOT_REPLANNABLE],
    // Um code que existe no mapa mas nao e gravado na acao cai no generico.
    ['transicao_ilegal', FAILED],
    ['toString', FAILED],
    [null, FAILED],
  ])('a acao gravada falhou com %s', (code, text) => {
    expect(failedActionText(code)).toEqual(text)
  })

  it.each(['semana_encerrada', 'semana_distante', 'plano_nao_replanejavel'] as const)(
    'recordedErrorCode preserva %s como acao gravada',
    (code) => {
      expect(recordedErrorCode(new ApiError('x', 409, code))).toBe(code)
    },
  )

  it('o texto generico tem as chaves no catalogo', () => {
    expect(Object.hasOwn(ptBR, FAILED.message)).toBe(true)
    expect(Object.hasOwn(ptBR, FAILED.recovery)).toBe(true)
  })
})

// 503 `banco_ocupado` (issue #176): o banco cortou uma espera e a transacao foi
// revertida. Chaves escritas por extenso, e nao importadas do modulo.
const BUSY_ERROR = new ApiError('O servidor respondeu 503.', 503, 'banco_ocupado', {
  retryAfterSeconds: 2,
})
const SERVER_BUSY = {
  message: 'shared.apiError.serverBusy.message',
  recovery: 'shared.apiError.serverBusy.recovery',
}

describe('describeActionFailure com a conta no teto', () => {
  it.each([
    ['limite_de_missoes', 'create_mission', 'limits.missions'],
    ['limite_de_missoes', 'split_mission', 'limits.missions'],
    ['limite_de_baralhos', 'create_mission', 'limits.decks'],
    ['limite_de_cartoes', 'create_mission', 'limits.cards'],
  ] as const)('%s em %s diz o teto e que a proposta continua', (code, kind, message) => {
    const error = new ApiError('x', 422, code)

    expect(describeActionFailure(error, 'confirm', kind)).toEqual({
      message,
      recovery: 'limits.proposalKept',
      action: 'retry',
    })
    // O servidor não gravou a ação como falhou: o cartão segue aberto.
    expect(recordedErrorCode(error)).toBeNull()
  })
})

describe('describeActionFailure com 503 banco_ocupado', () => {
  it.each([
    ['confirm', 'create_mission'],
    ['confirm', 'reschedule_mission'],
    ['reject', 'create_mission'],
  ] as const)(
    '%s de %s diz que o servidor esta ocupado e oferece tentar de novo',
    (attempted, kind) => {
      expect(describeActionFailure(BUSY_ERROR, attempted, kind)).toEqual({
        ...SERVER_BUSY,
        action: 'retry',
      })
    },
  )
})

describe('describeActionFailure — novas tools da Fase 5', () => {
  it.each([
    [
      'missao_nao_encontrada',
      404,
      'refresh',
      'tutoring.actionFailure.targetMissionMissing.message',
    ],
    ['missao_expirada', 409, 'invalidated', 'tutoring.actionFailure.targetMissionExpired.message'],
    ['divisao_invalida', 409, 'invalidated', 'tutoring.actionFailure.splitInvalid.message'],
    ['envio_invalido', 409, 'invalidated', 'tutoring.actionFailure.submitInvalid.message'],
    [
      'avaliacao_ja_concluida',
      409,
      'invalidated',
      'tutoring.actionFailure.evaluationAlreadyCompleted.message',
    ],
    ['sem_evidencia', 409, 'invalidated', 'tutoring.actionFailure.noEvidence.message'],
    ['avaliacao_em_andamento', 409, 'retry', 'tutoring.actionFailure.evaluationInProgress.message'],
    [
      'provedor_nao_configurado',
      503,
      'retry',
      'tutoring.actionFailure.providerNotConfigured.message',
    ],
    [
      'provedor_indisponivel',
      502,
      'invalidated',
      'tutoring.actionFailure.providerUnavailable.message',
    ],
    ['tempo_esgotado', 504, 'invalidated', 'tutoring.actionFailure.evaluationTimeout.message'],
    ['avaliacao_invalida', 502, 'invalidated', 'tutoring.actionFailure.invalidEvaluation.message'],
    ['ai_unavailable', 503, 'retry', 'tutoring.actionFailure.aiUnavailable.message'],
    ['ai_limit_exceeded', 429, 'retry', 'tutoring.messageFailure.aiLimit.unknown'],
    ['ai_request_too_large', 422, 'retry', 'ai.tooLarge.evidence.message'],
  ] as const)('mapeia %s para action=%s', (code, status, expectedAction, expectedMessage) => {
    const failure = describeActionFailure(
      new ApiError('x', status, code),
      'confirm',
      'split_mission',
    )
    expect(failure.action).toBe(expectedAction)
    expect(failure.message).toBe(expectedMessage)
  })

  it('o limite de uso nunca foi gravado na proposta', () => {
    expect(recordedErrorCode(new ApiError('x', 429, 'ai_limit_exceeded'))).toBeNull()
    expect(failedActionText('ai_limit_exceeded')).toEqual(FAILED)
  })

  it.each([
    [20, 'tutoring.messageFailure.aiLimit.now'],
    [3600, 'tutoring.messageFailure.aiLimit.today'],
  ])('limite de uso com espera de %i s diz qual limite', (retryAfterSeconds, message) => {
    const error = new ApiError('x', 429, 'ai_limit_exceeded', { retryAfterSeconds })
    expect(describeActionFailure(error, 'confirm', 'request_reward_evaluation')).toMatchObject({
      message,
      action: 'retry',
    })
  })

  it.each([
    ['missao_expirada', true],
    ['divisao_invalida', true],
    ['envio_invalido', true],
    ['avaliacao_ja_concluida', true],
    ['sem_evidencia', true],
    ['provedor_indisponivel', true],
    ['tempo_esgotado', true],
    ['avaliacao_invalida', true],
    ['missao_nao_encontrada', false],
    ['avaliacao_em_andamento', false],
    ['provedor_nao_configurado', false],
    ['ai_unavailable', false],
  ] as const)('recordedErrorCode(%s) => gravado=%s', (code, recorded) => {
    const err = new ApiError('x', 409, code)
    expect(recordedErrorCode(err)).toBe(recorded ? code : null)
    if (recorded) {
      expect(failedActionText(code)).toEqual({
        message: ACTION_FAILURE_BY_CODE[code].message,
        recovery: ACTION_FAILURE_BY_CODE[code].recovery,
        ...(ACTION_FAILURE_BY_CODE[code].vars ? { vars: ACTION_FAILURE_BY_CODE[code].vars } : {}),
      })
    } else {
      expect(failedActionText(code)).toEqual(FAILED)
    }
  })

  it.each([
    [
      'split_mission',
      'Não foi possível confirmar a divisão: sem conexão. Tentar de novo é seguro: nada será duplicado.',
      'Não foi possível confirmar a divisão: o servidor demorou demais. Tentar de novo é seguro: nada será duplicado.',
      'Não foi possível confirmar a divisão. Tentar de novo é seguro: nada será duplicado.',
    ],
    [
      'submit_activity',
      'Não foi possível confirmar o envio: sem conexão. Tentar de novo é seguro: nada será duplicado.',
      'Não foi possível confirmar o envio: o servidor demorou demais. Tentar de novo é seguro: nada será duplicado.',
      'Não foi possível confirmar o envio. Tentar de novo é seguro: nada será duplicado.',
    ],
    [
      'request_reward_evaluation',
      'Não foi possível confirmar a avaliação: sem conexão. Tentar de novo é seguro: nada será duplicado.',
      'Não foi possível confirmar a avaliação: o servidor demorou demais. Tentar de novo é seguro: nada será duplicado.',
      'Não foi possível confirmar a avaliação. Tentar de novo é seguro: nada será duplicado.',
    ],
  ] as const)(
    'falha sem resposta em confirm para %s',
    (kind, netText, timeoutText, fallbackText) => {
      const net = describeActionFailure(new ApiError('x', null, null), 'confirm', kind)
      const timeout = describeActionFailure(new ApiTimeoutError(), 'confirm', kind)
      const fallback = describeActionFailure(new ApiError('x', 500, null), 'confirm', kind)
      expect(`${ptBR[net.message]} ${ptBR[net.recovery]}`).toBe(netText)
      expect(`${ptBR[timeout.message]} ${ptBR[timeout.recovery]}`).toBe(timeoutText)
      expect(`${ptBR[fallback.message]} ${ptBR[fallback.recovery]}`).toBe(fallbackText)
      for (const transportText of [netText, timeoutText]) {
        const words = transportText.trim().split(/\s+/).length
        expect(words).toBeGreaterThanOrEqual(12)
        expect(words).toBeLessThanOrEqual(18)
        expect(transportText).toMatch(/^Não foi possível .+: .+\. Tentar de novo é seguro/)
      }
    },
  )
})
