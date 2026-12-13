# 2026-12-13 — Correção do build `publish-web` no Docker (`wt/fix-web-docker`)

## Objetivo

Restaurar o build da imagem `docker/web.Dockerfile` (`publish-web`) após o PR #272, removendo os imports estáticos de `tests/fixtures/` que quebravam `tsc -b` dentro do contêiner (onde `tests/fixtures/` fica fora do contexto por `.dockerignore`) sem alterar `docker/web.Dockerfile` nem `.dockerignore`.

## Revisão-base

- `cf47d43a` (Merge PR #272, Fase 12 — simulado).

## Decisões (e por quê)

1. **`readSource` nos testes Node (`api.test.ts` e `parsers.test.ts`):** os seis JSONs de `tests/fixtures/quiz_*.json` passam a ser lidos via `readSource('../tests/fixtures/...')` e `JSON.parse`, seguindo o padrão já usado em `weeklyApi.test.ts` e `schedule.test.ts`.
2. **Constantes inline em `frontend/src/test/quizServer.ts`:** como `quizServer.ts` também é importado pela galeria no navegador (`frontend/src/test/gallery/quizCase.tsx`), ele não pode importar `node:fs` / `readSource`; as seis constantes (`ANSWERING`, `GRADING`, `COMPLETED`, `COMPLETION`, `OPTIONS`, `REQUEUE`) foram definidas inline com o conteúdo exato de `tests/fixtures/quiz_*.json` e tipagem da feature `quizzes`.
3. **Paridade e guarda contra regressão:**
   - `frontend/src/features/quizzes/parsers.test.ts` verifica `toEqual` entre cada constante de `quizServer.ts` e o respectivo JSON lido por `readSource('../tests/fixtures/...')`.
   - `frontend/src/test/noStaticFixtureImports.test.ts` usa a AST do TypeScript para barrar qualquer importação estática (`import`, `export ... from`, `import type`, `import()`, `require`) em `frontend/src/` apontando para `tests/fixtures/`.

## Alterações principais

- `frontend/src/features/quizzes/api.test.ts` — trocados os 6 imports estáticos de `tests/fixtures/quiz_*.json` por `JSON.parse(readSource(...))`.
- `frontend/src/features/quizzes/parsers.test.ts` — trocados os 6 imports estáticos por `readSource` e adicionado o teste de paridade com `quizServer.ts`.
- `frontend/src/test/quizServer.ts` — removidos os 6 imports estáticos e definidas inline as constantes `ANSWERING`, `GRADING`, `COMPLETED`, `COMPLETION`, `OPTIONS` e `REQUEUE`.
- `frontend/src/test/noStaticFixtureImports.test.ts` — nova função de aptidão impedindo imports estáticos de `tests/fixtures/` em `frontend/src/`.
- `docs/handoff/2026-12-13-fix-web-docker.md` — este registro.

## Comandos e resultados

| Comando | Resultado |
|---|---|
| `TMPDIR=/tmp npx vitest run src/test/noStaticFixtureImports.test.ts` (antes da correção) | Falhou conforme esperado (TDD), acusando as 18 linhas em `api.test.ts`, `parsers.test.ts` e `quizServer.ts` |
| `TMPDIR=/tmp make check-web` | Aprovado (`picomatch_backport.py verify`, `eslint` 0 warnings, `prettier --check`, `tsc -b`, `vitest`: 289 arquivos / 5812 testes aprovados; 100% linhas, ramificações, funções e instruções) |
| `docker build -f docker/web.Dockerfile -t kairyaquest-web:fix-check .` (e `docker rmi` em seguida) | Aprovado (`RUN VITE_API_URL=/api npm run build` concluído no estágio `build`, imagem efêmera removida) |
| `TMPDIR=/tmp make check-handoff` | Aprovado (`docs/HANDOFF.md` intocado em relação a `origin/main`) |
| `TMPDIR=/tmp make check-secrets` | Aprovado (`gitleaks`: nenhum vazamento encontrado) |

## Pendências

- Nenhuma pendência nova.
