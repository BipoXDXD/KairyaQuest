/// <reference types="node" />
import { dirname, join, normalize } from 'node:path/posix'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { listSources, readSource } from './readSource'

/**
 * `docker/web.Dockerfile` compila o frontend dentro de `/web` sem `tests/fixtures/`
 * (excluído pelo `.dockerignore`). Um `import` estático de `tests/fixtures/` em
 * `frontend/src/` — inclusive em `.test.ts` ou `src/test/`, pois `tsc -b` usa
 * `tsconfig.app.json` com `"include": ["src"]` — quebra `npm run build` no Docker.
 *
 * Os testes Node devem ler as fixtures com `readSource('../tests/fixtures/...')`;
 * código que também roda no navegador (ex.: galeria) mantém constantes locais com
 * teste de paridade contra o arquivo JSON.
 */

const FIXTURES_SEGMENT = /(?:^|\/)tests\/fixtures(?:\/|$)/

function staticSpecifiersIn(
  filePath: string,
  text: string,
): Array<{ specifier: string; line: number }> {
  const kind = filePath.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, kind)
  const found: Array<{ specifier: string; line: number }> = []

  const pushLiteral = (literal: ts.StringLiteralLike): void => {
    const line = source.getLineAndCharacterOfPosition(literal.getStart(source)).line + 1
    found.push({ specifier: literal.text, line })
  }

  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      if (ts.isStringLiteralLike(node.moduleSpecifier)) pushLiteral(node.moduleSpecifier)
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      pushLiteral(node.moduleReference.expression)
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      pushLiteral(node.argument.literal)
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression
      const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require'
      const first = node.arguments[0]
      if ((isDynamicImport || isRequire) && first && ts.isStringLiteralLike(first)) {
        pushLiteral(first)
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  return found
}

function pointsToFixtures(filePath: string, specifier: string): boolean {
  const resolved = specifier.startsWith('.')
    ? normalize(join(dirname(filePath), specifier))
    : specifier
  return FIXTURES_SEGMENT.test(resolved)
}

function staticFixtureImportsIn(filePath: string, text: string): string[] {
  if (!text.includes('fixtures')) return []
  return staticSpecifiersIn(filePath, text)
    .filter(({ specifier }) => pointsToFixtures(filePath, specifier))
    .map(({ line }) => `${filePath}:${line}`)
}

describe('nenhum import estático de tests/fixtures/ em frontend/src/', () => {
  it('acusa import estático, re-export, import type, import() e require', () => {
    expect(
      staticFixtureImportsIn(
        'src/test/exemplo.ts',
        "import a from '../../../tests/fixtures/quiz_options.json'",
      ),
    ).toEqual(['src/test/exemplo.ts:1'])
    expect(
      staticFixtureImportsIn(
        'src/features/quizzes/a.test.ts',
        "export { default as x } from '../../../../tests/fixtures/x.json'",
      ),
    ).toEqual(['src/features/quizzes/a.test.ts:1'])
    expect(
      staticFixtureImportsIn('src/a.ts', "type T = typeof import('../../tests/fixtures/x.json')"),
    ).toEqual(['src/a.ts:1'])
    expect(
      staticFixtureImportsIn('src/a.ts', "const m = await import('../../tests/fixtures/x.json')"),
    ).toEqual(['src/a.ts:1'])
    expect(
      staticFixtureImportsIn('src/a.ts', "const r = require('../../tests/fixtures/x.json')"),
    ).toEqual(['src/a.ts:1'])
  })

  it('permite readSource e comentários ou textos de string', () => {
    expect(
      staticFixtureImportsIn(
        'src/features/quizzes/a.test.ts',
        "const raw = JSON.parse(readSource('../tests/fixtures/quiz_options.json'))",
      ),
    ).toEqual([])
    expect(
      staticFixtureImportsIn(
        'src/a.ts',
        "// import a from '../../../tests/fixtures/quiz_options.json'",
      ),
    ).toEqual([])
  })

  it('nenhum arquivo de frontend/src/ importa tests/fixtures/ estaticamente', () => {
    const files = listSources('src/**/*.{ts,tsx,mts,cts}')
    expect(files.length).toBeGreaterThan(0)
    const offenders = files.flatMap((file) => staticFixtureImportsIn(file, readSource(file)))
    expect(offenders).toEqual([])
  })
})
