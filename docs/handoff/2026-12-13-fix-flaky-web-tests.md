# 2026-12-13 — Estabilização dos testes intermitentes na CI (`wt/fix-flaky-web-tests`)

## Objetivo

Eliminar de forma determinística duas falhas intermitentes pré-existentes no job `check-web` da CI (`LanternTrail.test.tsx:844-858` e `FeedbackDialog.test.tsx:94`), corrigindo a causa raiz na ordem de limpeza do `setup.ts` e aguardando os efeitos passivos correspondentes, sem alterar código de produção, sem aumentar tempos de espera e mantendo 100% de cobertura.

## Revisão-base

- `dfc3678e` (`main` após os PRs #272 e #273).

## Decisões (e por quê)

1. **Unificação dos `afterEach` em `frontend/src/test/setup.ts` (`cleanup()` antes de `localStorage.clear()`):**
   - No Vitest 5 (`sequence.hooks = 'stack'`), hooks `afterEach` registrados no mesmo escopo executam em ordem inversa de registro (LIFO). Com `afterEach(cleanup)` antes do `afterEach` de limpeza de ambiente, `localStorage.clear()` e `removeAttribute('lang')` rodavam *antes* de `cleanup()`. Quando um teste encerrava com um efeito passivo pendente (como `useLanternReveal` em `LanternTrail.test.tsx:844`), `cleanup()` descarregava esse efeito durante `root.unmount()` *após* o `clear()`, vazando o valor gravado (`'2026-09-25'`) para o teste seguinte (`LanternTrail.test.tsx:858`).
   - Os dois blocos foram unificados em um único `afterEach` que executa `cleanup()` primeiro e só então restaura mocks e limpa `<html lang>` e `localStorage`.
2. **Teste de regressão em `frontend/src/test/setup.test.tsx` (TDD):**
   - Reproduz um commit assíncrono fora de `act` com efeito passivo pendente que grava `localStorage` e `<html lang>`, observando o commit no DOM via `MutationObserver` com `IS_REACT_ACT_ENVIRONMENT = false` (padrão de `useRefreshOnReturn.test.tsx`), afirmando que o efeito ainda está pendente no fim do primeiro teste e garantindo com `{ shuffle: false, concurrent: false }` que o teste seguinte encontre o ambiente limpo.
3. **Aguardar os efeitos passivos esperados em `LanternTrail.test.tsx` e `FeedbackDialog.test.tsx`:**
   - `LanternTrail.test.tsx` (`'vista em outro dia, a lanterna de hoje acende'`): passou a aguardar e verificar `localStorage.getItem(LANTERN_REVEAL_KEY)` igual a `HOJE` via `waitFor`, alinhado aos demais testes do bloco.
   - `FeedbackDialog.test.tsx`: `OpenFeedbackDialog` move o foco para o botão `Fechar` em `useEffect([sent])` após o commit do DOM. Como `waitFor(() => expect(status).toHaveTextContent(SENT))` resolve assim que o DOM atualiza, a verificação do foco passou a usar `await waitFor(...)` em vez de asserção síncrona.

## Alterações principais

- `frontend/src/test/setup.ts` — unifica os dois `afterEach` garantindo `cleanup()` antes de `vi.restoreAllMocks()`, `removeAttribute('lang')` e `localStorage.clear()`.
- `frontend/src/test/setup.test.tsx` — teste de regressão provando o isolamento de `localStorage` e `<html lang>` mesmo quando um teste encerra com efeito passivo pendente.
- `frontend/src/features/campaigns/LanternTrail.test.tsx` — aguarda e afirma a gravação de `LANTERN_REVEAL_KEY` no teste `'vista em outro dia, a lanterna de hoje acende'`.
- `frontend/src/features/feedback/FeedbackDialog.test.tsx` — aguarda a mudança de foco para o botão `Fechar` via `waitFor` após o envio.
- `docs/handoff/2026-12-13-fix-flaky-web-tests.md` — este registro.

## Comandos e resultados

| Comando | Resultado |
|---|---|
| `TMPDIR=/tmp npx vitest run src/test/setup.test.tsx` (antes da correção em `setup.ts`) | Falhou conforme esperado (TDD RED: `expected 'vazado' to be null`) |
| `TMPDIR=/tmp npx vitest run src/test/setup.test.tsx` (após a correção em `setup.ts`) | Aprovado (2/2 testes, sem avisos no stderr) |
| Loop 5x de `setup.test.tsx`, `LanternTrail.test.tsx` e `FeedbackDialog.test.tsx` | Aprovado nas 5 repetições (3 arquivos / 70 testes em cada) |
| `TMPDIR=/tmp npx vitest run src/test/setup.test.tsx --sequence.shuffle` (após ajuste da revisão) | Aprovado (2/2 testes) |
| `TMPDIR=/tmp make check-web` (final) | Aprovado (`picomatch_backport.py verify`, `eslint` 0 warnings, `prettier --check`, `tsc -b`, `vitest`: 290 arquivos / 5814 testes aprovados; 100% linhas, ramificações, funções e instruções) |
| `docker build -f docker/web.Dockerfile -t kairyaquest-web:flaky-check .` (e `docker rmi` em seguida) | Aprovado (`RUN VITE_API_URL=/api npm run build` concluído, imagem efêmera removida) |
| `TMPDIR=/tmp make check-handoff` | Aprovado (`docs/HANDOFF.md` intocado em relação a `origin/main`) |
| `TMPDIR=/tmp make check-secrets` | Aprovado (`gitleaks`: nenhum vazamento encontrado) |

## Pendências

- Nenhuma pendência nova.
