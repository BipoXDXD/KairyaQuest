import { cleanup } from '@testing-library/react'
import { afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import './dialog'

// O React so entra em "modo de teste" quando este sinalizador global esta
// definido. Sem ele, todo act() -- inclusive o de src/main.test.tsx --
// imprime "The current testing environment is not configured to support
// act(...)" e NAO faz o que o teste afirma que faz: o React nao garante
// que o trabalho agendado foi descarregado antes da assercao. O aviso
// passava despercebido porque o reporter padrao do Vitest so mostra a
// saida de stderr com --reporter=verbose.
//
// Nao vem de graca do @testing-library/react: quem usa render() ganha o
// sinalizador por tabela, mas main.test.tsx importa o modulo direto e
// chama act() do proprio React, sem passar pela biblioteca. Definir aqui
// cobre os dois casos.
declare global {
  // "var" e obrigatorio aqui: so declaracoes com var sao anexadas ao tipo
  // de globalThis. A regra no-var nao esta ligada nesta configuracao, e um
  // eslint-disable para ela seria uma diretiva inutil -- o proprio ESLint
  // avisa quando isso acontece.
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

// O idioma do navegador fixado em `pt-BR`: o `I18nProvider` sem
// `initialLocale` (o de main.tsx) detecta o idioma por ele, e os testes
// existentes estao todos escritos em PT. No jsdom a propriedade vem do
// prototipo; redefini-la aqui como `configurable` e o que deixa um teste usar
// `vi.spyOn(navigator, 'language', 'get')` para simular outro idioma.
Object.defineProperty(navigator, 'language', { configurable: true, get: () => 'pt-BR' })

// Desmonta o que cada teste renderizou e so depois limpa o ambiente global
// (`vi.restoreAllMocks`, `<html lang>`, `localStorage`).
//
// 1. O @testing-library/react so registra `afterEach(cleanup)` por conta
//    propria quando `afterEach` global existe -- e o Vitest daqui roda com
//    `globals: false`, entao o registro automatico nao acontece. Sem `cleanup`,
//    o DOM acumula entre os testes do mesmo arquivo.
// 2. No Vitest 5 (`sequence.hooks = 'stack'`), dois `afterEach` separados
//    rodam em ordem inversa de registro: registrar `cleanup` antes fazia
//    `localStorage.clear()` correr primeiro e um efeito passivo descarregado no
//    unmount vazar estado para o teste seguinte.
// 3. O `restoreAllMocks` e global de proposito: um spy que vaza de um teste
//    para o seguinte faz o resultado depender da ordem. Crie spies em
//    `beforeEach` ou no proprio teste (`vi.fn()` solto nao e afetado).
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  // Mesma guarda do localStorage abaixo: sem DOM no ambiente node.
  if (typeof document !== 'undefined') {
    document.documentElement.removeAttribute('lang')
  }
  // Os testes com `@vitest-environment node` (tests/unit/) nao tem
  // localStorage, e este setup roda para eles tambem.
  if (typeof localStorage !== 'undefined') {
    localStorage.clear()
  }
})
