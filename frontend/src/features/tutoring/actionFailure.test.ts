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
