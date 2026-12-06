import { describe, expect, it } from 'vitest'
import { previewStudyTemplate } from './studyTemplate'

describe('programa original de sete dias', () => {
  it('entrega 735 minutos, com revisão, teoria, prática e cartões nos seis primeiros dias', () => {
    const preview = previewStudyTemplate('2026-12-06')
    expect(preview.days.map((day) => day.number)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(preview.totalMinutes).toBe(735)
    for (const day of preview.days.slice(0, 6)) {
      expect(day.blocks.map(({ kind, minutes }) => [kind, minutes])).toEqual([
        ['review', 15],
        ['theory', 30],
        ['practice', 45],
        ['cards', 15],
      ])
    }
    expect(preview.days[6].blocks.map(({ kind, minutes }) => [kind, minutes])).toEqual([
      ['review', 15],
      ['mock_exam', 45],
      ['correction', 30],
      ['cards', 15],
    ])
    expect(preview.days.map((day) => day.subject)).toEqual([
      'Variáveis, tipos e operadores',
      'Condicionais',
      'Laços',
      'Vetores',
      'Funções',
      'Interpretação integrada',
      'Simulado e caderno de erros',
    ])
    expect(preview.days.every((day) => day.candidates.length === 2)).toBe(true)
  })

  it('explica os resultados rastreados, incluindo limites de laço, índices e retorno', () => {
    const exercises = previewStudyTemplate('2026-12-06').days.flatMap((day) => day.exercises)
    expect(exercises.map((exercise) => exercise.answer)).toEqual([
      '3 2 5.0 Lia! True',
      'regular!',
      '6',
      '[2, 7, 5, 5] 2',
      '7 3 1',
      '[6, 8]',
      '8',
      '4',
      '5',
    ])
    expect(exercises[0].trace).toContain('pontos = 4 × 2 + 3 = 11; 11 // 3 = 3 e 11 % 3 = 2.')
    expect(exercises[2].trace).toContain(
      'range(1, 5) percorre 1, 2, 3 e 4; o limite 5 fica de fora.',
    )
    expect(exercises[3].trace).toContain(
      'O índice 1 recebe 4 + 2 + 1 = 7; o vetor fica [2, 7, 5, 5].',
    )
    expect(exercises[4].trace).toContain(
      'preparar(3) chama dobrar(3), que devolve 6, e somar_bonus(6, 1), que devolve 7.',
    )
    expect(exercises[5].trace).toContain('Só 3 e 4 passam pelo teste; dobro devolve 6 e 8.')
    expect(exercises[6].trace).toContain(
      'O laço usa 2, 3 e 4; apenas 3 é ímpar e acrescenta 3 ao total 5.',
    )
    expect(exercises[7].trace).toContain(
      'O vetor muda para [4, 4]; alterar um elemento não muda o outro.',
    )
    expect(exercises[8].trace).toContain(
      'A primeira condição é falsa, então a função devolve 4 + 1 = 5.',
    )
  })

  it('cada preview produz candidatos independentes, sem compartilhar edições', () => {
    const first = previewStudyTemplate('2026-12-06')
    const second = previewStudyTemplate('2026-12-06')
    first.days[0].candidates[0].question = 'Pergunta editada'
    expect(second.days[0].candidates[0].question).toBe(
      'Qual é a diferença entre // e % em inteiros positivos?',
    )
    expect(first.provenance).toBe('kairyaquest-original-v1')
  })

  it('entrega conteúdo em inglês sem mudar datas, minutos ou respostas do código', () => {
    const preview = previewStudyTemplate('2026-12-06', 'en')
    expect(preview.days[0].subject).toBe('Variables, types and operators')
    expect(preview.days[0].candidates[0].question).toBe(
      'How do // and % differ for positive integers?',
    )
    expect(preview.days[0].date).toBe('2026-12-06')
    expect(preview.days[0].exercises[0].answer).toBe('3 2 5.0 Lia! True')
    expect(preview.totalMinutes).toBe(735)
  })

  it('dia 1 rastreia tipos numéricos, texto e booleano, incluindo uma variação explicada', () => {
    const day = previewStudyTemplate('2026-12-06').days[0]
    const [exercise] = day.exercises
    expect(exercise.answer).toBe('3 2 5.0 Lia! True')
    expect(exercise.explanation).toContain(
      'pontos e bonus são int; razao é float; nome é str; revisado é bool.',
    )
    expect(exercise.trace).toContain('razao = 2 e nome = Sol: a saída vira 3 2 4 Sol! True.')
    expect(exercise.prompt).toContain('2, mantendo revisado verdadeiro')
    expect(day.candidates[1].answer).toContain('multiplicação vem antes da soma')
  })

  it('dia 2 exercita a decisão aninhada, os três operadores lógicos e as fronteiras', () => {
    const day = previewStudyTemplate('2026-12-06').days[1]
    const [exercise] = day.exercises
    expect(exercise.code).toContain('if tem_material and not bloqueado:\n    if minutos >= 45:')
    expect(exercise.code).toContain('(minutos == 25 or minutos == 45)')
    expect(exercise.answer).toBe('regular!')
    expect(exercise.trace).toContain('24 → curto; 25 → regular!; 44 → regular; 45 → longo!')
    expect(exercise.trace).toContain('tem_material = False ou bloqueado = True → pausa')
    expect(day.candidates[1].answer).toContain('and exige as duas condições verdadeiras')
  })

  it('dia 4 percorre índices e busca a primeira ocorrência após a alteração do vetor', () => {
    const day = previewStudyTemplate('2026-12-06').days[3]
    const [exercise] = day.exercises
    expect(exercise.code).toContain('for indice in range(len(tempos)):')
    expect(exercise.answer).toBe('[2, 7, 5, 5] 2')
    expect(exercise.trace).toContain(
      '0: 2 ≠ 5; 1: 7 ≠ 5; 2: 5 = 5, então encontrado = 2 e break encerra a busca',
    )
    expect(exercise.trace).toContain('alvo 2 → índice 0; alvo 7 → índice 1; alvo 9 → -1')
    expect(day.candidates[1].answer).toContain('-1 significa ausência; 0 é um índice válido')
  })

  it('dia 5 decompõe o cálculo em duas responsabilidades e rastreia chamadas e retornos', () => {
    const day = previewStudyTemplate('2026-12-06').days[4]
    const [exercise] = day.exercises
    expect(exercise.code).toContain('valor = dobrar(valor)\n    return somar_bonus(valor, 1)')
    expect(exercise.answer).toBe('7 3 1')
    expect(exercise.explanation).toContain(
      'dobrar só multiplica; somar_bonus só soma; preparar coordena as duas etapas',
    )
    expect(exercise.trace).toContain('preparar(0): dobrar devolve 0 e somar_bonus devolve 1')
    expect(exercise.trace).toContain('pontos = 5 → saída 11 5 1')
    expect(day.candidates[1].answer).toContain('responsabilidade de cada função')
  })
})
