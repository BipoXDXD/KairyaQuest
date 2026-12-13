# 2026-12-13 — Fase 12: Simulado com os cartões do aluno (`wt/fase12-simulado`)

## Objetivo

Entregar o simulado com os próprios cartões do aluno por matéria (10, 20 ou 30
perguntas sorteadas de baralhos ativos ligados à matéria, mínimo de 5 cartões):
gabarito protegido até a entrega, tempo total opcional (60 s por pergunta,
tolerância de 10 s), autocorreção por pergunta, +20 XP no primeiro simulado
concluído do dia civil em `America/Sao_Paulo`, botão para trazer os cartões
errados para a revisão de hoje sem alterar a etapa nem `review_version`, resumo
no Diário, exposição segura no contexto da Kairya (`recent_quizzes`), exportação,
exclusão de conta e limpeza automática de textos após 30 dias e tentativas
paradas após 7 dias.

## Revisão-base

- `main` em `af01986a` (PR #271, Fase 11 + correções da Etapa 1, migration
  `0025`), com migration nova `0026_phase12_quizzes.py` (`0026 (head)` única).

## Decisões (e por quê)

1. **Módulo folha `quizzes` e fronteira `progression -> quizzes`:**
   `quizzes` importa apenas `core`, `users`, `subjects.models` e `flashcards`;
   nunca importa `progression`, `tutoring` nem `missions`. O desfecho com XP
   (`POST /api/quizzes/{id}/complete`), o resumo semanal e a evolução da Kairya
   vivem em `progression`, que importa `quizzes` sem criar ciclo
   (`tests/unit/test_fronteira_dos_modulos.py`).
2. **Ordem global das travas e privacidade:** `quiz_attempts` entra em
   `LOCK_ORDER` logo antes de `subjects` (`quiz_attempts -> flashcards -> users`
   na conclusão/requeue; `quiz_attempts -> subjects -> ... -> users` na exclusão
   da conta). Em `answering`, tanto a API quanto a exportação (`export_service.py`)
   omitem `answer` e `card_id`.
3. **XP sem missão (`xp_entries`):** `xp_entries.mission_id` passa a aceitar
   `NULL` com `CHECK` exclusivo (`ck_xp_entries_origin`) entre missão e simulado
   (`quiz_attempt_id`, `credited_on`), garantindo 20 XP uma única vez por dia
   civil em `America/Sao_Paulo` via índice único parcial
   `uq_xp_entries_quiz_day`.
4. **Trazer errados sem perder retenção nem fila offline:** `requeue_wrong`
   atualiza apenas `due_at = least(due_at, now)` nos cartões marcados como
   `wrong` (pulando `partial` e arquivados), sem mexer em `step`,
   `review_version` ou histórico; o navegador sincroniza revisões pendentes
   antes (`onBeforeRequeue`) e aplica os cartões via `applySync`.
5. **Contexto da Kairya e teto de tokens:** `tutoring/context.py` inclui
   `recent_quizzes` (até 3 simulados dos últimos 30 dias com título sanitizado,
   data e contagens, nunca perguntas, respostas ou gabaritos) e omite
   `quizzes_completed` de `weeks`, mantendo os tetos de 2.400 e 10.000
   caracteres e o corte por último na redução de evolução.
6. **Escopo fechado e decisões adiadas pelo responsável:**
   - **Zero chamadas reais na Groq** neste PR (E2E usa exclusivamente
     `ServidorGroqFalso` em loopback).
   - **Mídia paga opcional da Fase 12 (Task 18)** adiada para PR próprio após
     aprovação do responsável; a aba Simulado usa a cena de Flashcards e os
     efeitos sonoros já existentes.
   - **Turnstile no cadastro (`P-fase11-3`)** e **nova verba Groq (`P-fase10-1`,
     `P-corr101-1`)** seguem adiados para PRs próprios após a Fase 12.

## Alterações principais

- **Migration & modelos:** `alembic/versions/0026_phase12_quizzes.py`,
  `alembic/env.py`, `src/kairyaquest/modules/quizzes/` (`domain`, `models`,
  `schemas`, `errors`, `state`, `service`, `requeue`, `conclusion`, `router`) e
  `src/kairyaquest/main.py`.
- **XP, Diário e Kairya:** `src/kairyaquest/modules/progression/`
  (`domain`, `models`, `schemas`, `weekly`, `evolution`, `quiz_rewards`,
  `quiz_router`), `src/kairyaquest/modules/tutoring/context.py` e `docs/GROQ.md`.
- **Privacidade e limpeza:** `src/kairyaquest/modules/privacy/`
  (`classification`, `deletion_service`, `export_service`, `cleanup`,
  `cleanup_worker`).
- **Frontend:** `frontend/src/features/quizzes/` (API, parsers estritos com
  `decode.ts`, máquina de sessão, fila de gravação com retry, relógio por
  diferença do servidor, telas de setup/resposta/correção/resultado),
  `frontend/src/features/subjects/SubjectTree.tsx` (`Fazer simulado`),
  `frontend/src/features/progression/WeeklySummaryPanel.tsx` (linha de
  simulados), `frontend/src/features/flashcards/useFlashcards.ts`
  (`applyRequeuedCards`), `frontend/src/pages/{Flashcards,Subjects,LegalPages}.tsx`,
  `frontend/src/app/AppShell.tsx`, catálogos `phase12Quiz.{pt-BR,en}.ts` e
  `phase12Integration.{pt-BR,en}.ts`, e `phase8Privacy.{pt-BR,en}.ts`.
- **Testes:** unitários e de integração de backend (`tests/unit/test_quiz_*`,
  `tests/integration/test_quiz*`, privacidade, progressão e contexto), testes
  Vitest e 18 casos da galeria em pt-BR/en (`quizCase.tsx`, `ui-states.spec.ts`),
  novo E2E `frontend/tests/e2e/phase12-quiz.spec.ts`, correção de integração em
  `frontend/tests/e2e/phase10-weekly-evolution.spec.ts` (separando totais da
  API semanal dos números de `weeks` no contexto da Kairya), correções das
  revisões independentes (`quizText.ts` e `QuizSetup.tsx` com plural para `0`
  em `pt-BR`, `QuizGrading.tsx` desativando "Marcar as que faltam" durante ação
  em andamento e inclusão de `POST /api/quizzes/{id}/complete` na matriz de
  `tests/integration/test_resource_authorization.py`).
- **Documentação:** `docs/ARCHITECTURE.md` (módulo `quizzes`, fronteira e
  `LOCK_ORDER`), `DESIGN.md` §1 (referências do Mobbin), `docs/deploy/production.md`
  §8 (rollback e downgrade da `0026`) e este handoff.

## Comandos e resultados

- `uv run alembic heads`: `0026 (head)`.
- `TMPDIR=/tmp make check-api`: aprovado (`uv lock --check`, `ruff check .`,
  `ruff format --check .` em 509 arquivos, `mypy --strict` em 495 arquivos,
  `pytest` com `5740 passed, 56 subtests passed`, `100.00%` de cobertura de
  ramificação em 10.697 instruções / 2.090 desvios).
- E2E afetados (`phase12-quiz.spec.ts`, `ui-states.spec.ts`, `flashcards.spec.ts`,
  `phase4-subjects-journal-checkin-cosmetics.spec.ts`, `phase8-data-account.spec.ts`,
  `phase10-weekly-evolution.spec.ts`, em `1440x900` e `390x844` com `axe-core`,
  usando `ServidorGroqFalso` e `PUT /_e2e/clock`): `185 passed (4.0m)`.
- `TMPDIR=/tmp make check-web`: aprovado (`picomatch_backport`, `eslint`,
  `prettier --check`, `tsc -b`, Vitest com `288` arquivos / `5803` testes e
  `100%` de cobertura em Statements, Branches, Functions e Lines).
- Pós-revisões (`phase12-quiz.spec.ts` + `ui-states.spec.ts` com novo build e
  `test_resource_authorization.py` + `ruff` + `mypy`): `163 passed (2.6m)` no
  Playwright e 100% aprovado em `test_resource_authorization.py` (266 casos).
- `TMPDIR=/tmp make check-handoff`, `TMPDIR=/tmp make check-secrets` e
  `TMPDIR=/tmp make check-wheel`: aprovados.
- Três revisões independentes antes do commit (`/code-review`, `/security-review`,
  `/design-critique`): achados corrigidos em TDD e revalidados.

## Pendências

- **P-fase12-1:** mídia opcional da Fase 12 (Task 18: cena `scenes/quiz.webp` e
  12 falas da Kairya) adiada para PR próprio após autorização do responsável.
- **Seguem abertas:** `P-fase11-3` (Turnstile no cadastro), `P-corr-fase11-1`
  (status `409` em sugestão em andamento), restante de `P-fase10-1` e
  `P-corr101-1` (nova verba Groq após Fase 12).
- **Pendente antes do commit/merge final:** reaprovação do `/design-critique`
  (se exigida) e `TMPDIR=/tmp make check` completo antes do commit/push.
