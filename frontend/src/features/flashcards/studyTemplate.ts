import type { Locale } from '../../shared/i18n/locale'
import { translate } from '../../shared/i18n/catalog'
import { studyTemplateDates } from './studyTemplateDates'

export type StudyBlockKind = 'review' | 'theory' | 'practice' | 'mock_exam' | 'correction' | 'cards'

export interface StudyTemplateCandidate {
  id: string
  question: string
  answer: string
  subject: string
}

export interface StudyTemplateExercise {
  id: string
  prompt: string
  code: string
  answer: string
  explanation: string
  trace: string
}

export interface StudyTemplateDay {
  number: number
  date: string
  subject: string
  objective: string
  blocks: { kind: StudyBlockKind; minutes: number; instruction: string }[]
  exercises: StudyTemplateExercise[]
  candidates: StudyTemplateCandidate[]
}

export interface StudyTemplatePreviewData {
  startDate: string
  totalMinutes: number
  provenance: 'kairyaquest-original-v1'
  days: StudyTemplateDay[]
}

/** Exemplos originais, fixos e legíveis; o produto nunca executa código do estudante. */
const EXERCISES = {
  ex1: {
    code: 'pontos = 4\nbonus = 3\nrazao = 2.5\nnome = "Lia"\nrevisado = True\npontos = pontos * 2 + bonus\nprint(pontos // 3, pontos % 3, razao * 2, nome + "!", revisado)',
    answer: '3 2 5.0 Lia! True',
  },
  ex2: {
    code: 'minutos = 25\ntem_material = True\nbloqueado = False\nif tem_material and not bloqueado:\n    if minutos >= 45:\n        faixa = "longo"\n    elif minutos >= 25:\n        faixa = "regular"\n    else:\n        faixa = "curto"\nelse:\n    faixa = "pausa"\nif faixa != "pausa" and (minutos == 25 or minutos == 45):\n    faixa += "!"\nprint(faixa)',
    answer: 'regular!',
  },
  ex3: {
    code: 'total = 0\nfor numero in range(1, 5):\n    if numero % 2 == 0:\n        total += numero\nprint(total)',
    answer: '6',
  },
  ex4: {
    code: 'tempos = [2, 4, 5, 5]\ntempos[1] = tempos[1] + tempos[0] + 1\nalvo = 5\nencontrado = -1\nfor indice in range(len(tempos)):\n    if tempos[indice] == alvo:\n        encontrado = indice\n        break\nprint(tempos, encontrado)',
    answer: '[2, 7, 5, 5] 2',
  },
  ex5: {
    code: 'def dobrar(valor):\n    return valor * 2\ndef somar_bonus(valor, bonus):\n    return valor + bonus\ndef preparar(valor):\n    valor = dobrar(valor)\n    return somar_bonus(valor, 1)\npontos = 3\nresultado = preparar(pontos)\nprint(resultado, pontos, preparar(0))',
    answer: '7 3 1',
  },
  ex6: {
    code: 'def dobro(valor):\n    return valor * 2\nsaida = []\nfor valor in [1, 3, 2, 4]:\n    if valor >= 3:\n        saida.append(dobro(valor))\nprint(saida)',
    answer: '[6, 8]',
  },
  ex7: {
    code: 'total = 5\nfor numero in range(2, 5):\n    if numero % 2 != 0:\n        total += numero\nprint(total)',
    answer: '8',
  },
  ex8: { code: 'valores = [4, 1]\nvalores[1] = valores[0]\nprint(valores[0])', answer: '4' },
  ex9: {
    code: 'def ajustar(valor):\n    if valor > 4:\n        return valor - 1\n    return valor + 1\nprint(ajustar(4))',
    answer: '5',
  },
} as const

const LESSONS = [
  { number: 1, exercises: ['ex1'] },
  { number: 2, exercises: ['ex2'] },
  { number: 3, exercises: ['ex3'] },
  { number: 4, exercises: ['ex4'] },
  { number: 5, exercises: ['ex5'] },
  { number: 6, exercises: ['ex6'] },
  { number: 7, exercises: ['ex7', 'ex8', 'ex9'] },
] as const

/** Puro: toda chamada cria dados e candidatos editáveis novos, sem planos, cards ou XP. */
export function previewStudyTemplate(
  startDate: string,
  locale: Locale = 'pt-BR',
): StudyTemplatePreviewData {
  const dates = studyTemplateDates(startDate)
  const days = LESSONS.map(({ number, exercises }, index) => {
    const subject = translate(locale, `flashcards.template.day${number}.subject`)
    const blocks: { kind: StudyBlockKind; minutes: number }[] =
      number === 7
        ? [
            { kind: 'review', minutes: 15 },
            { kind: 'mock_exam', minutes: 45 },
            { kind: 'correction', minutes: 30 },
            { kind: 'cards', minutes: 15 },
          ]
        : [
            { kind: 'review', minutes: 15 },
            { kind: 'theory', minutes: 30 },
            { kind: 'practice', minutes: 45 },
            { kind: 'cards', minutes: 15 },
          ]
    return {
      number,
      date: dates[index],
      subject,
      objective: translate(locale, `flashcards.template.day${number}.objective`),
      blocks: blocks.map((block) => ({
        ...block,
        instruction: translate(locale, `flashcards.template.block.${block.kind}.instruction`),
      })),
      exercises: exercises.map((id) => ({
        id,
        ...EXERCISES[id],
        prompt: translate(locale, `flashcards.template.${id}.prompt`),
        explanation: translate(locale, `flashcards.template.${id}.explanation`),
        trace: translate(locale, `flashcards.template.${id}.trace`),
      })),
      candidates: ([1, 2] as const).map((card) => ({
        id: `day${number}-card${card}`,
        subject,
        question: translate(locale, `flashcards.template.day${number}.card${card}.question`),
        answer: translate(locale, `flashcards.template.day${number}.card${card}.answer`),
      })),
    }
  })
  return { startDate, totalMinutes: 735, provenance: 'kairyaquest-original-v1', days }
}
