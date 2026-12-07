# Fase 4 — Matérias (DAG), Diário de Estudo, Check-in Proativo e Cosméticos do Dojo — Plano Executável

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or `/swarm` (`workspace: "share"` para autores, `inherit` para revisores).

**Goal:** Implementar Matérias (DAG de pré-requisitos e vínculos), Diário de Estudo unificado com cursor, Check-in Proativo da Kairya (100% determinístico) e Cosméticos do Dojo sobre uma única Migration `0019`, mantendo 100% de cobertura, zero `skip`, zero violações `axe-core` e revisões `APPROVE`.

**Architecture:**
- `subjects` (novo módulo): depende unidirecionalmente de `core`, `users.models`, `missions.models`, `flashcards.models`.
- `progression`: hospeda `journal` e `cosmetics` (zero ciclo novo com `users`, `missions` ou `tutoring`).
- `tutoring`: hospeda `checkin` com leitura unidirecional em `flashcards.models`.

**Spec:** [2026-12-07-fase-4-materias-diario-checkin-cosmeticos-design.md](../specs/2026-12-07-fase-4-materias-diario-checkin-cosmeticos-design.md)

## Global Constraints
- `make check` completo (incluindo `TMPDIR=/tmp` no macOS), 100% cobertura backend (`branch = true`) e frontend (V8), 0 `skip`.
- `test_fronteira_dos_modulos.py` com zero novos pares mútuos; `test_paridade_geral_do_esquema.py` e `test_migracoes_offline.py` verdes.
- `designLint.test.ts` e `noCrossFeatureInternals.test.ts` verdes; `axe-core` 0 violações em desktop e mobile `390x844`; toques `min-h-11` (44px).
- `docs/HANDOFF.md` intocado; nunca `--no-verify`, `SKIP`, `git add -A`/`.`.

---

## Fase 1 — Fundação Sequencial
1. Criar `alembic/versions/0019_phase4_subjects_checkin_cosmetics.py` (`down_revision = "0018"`) com tabelas `subjects`, `subject_prerequisites`, `subject_links`, `user_checkin_dismissals` e `user_cosmetic_loadouts`, FKs compostas de dono, CHECKs e índices parciais.
2. Criar `src/kairyaquest/modules/subjects/{__init__,models}.py`, adicionar `UserCheckinDismissal` em `tutoring/models.py`, adicionar `UserCosmeticLoadout` em `progression/models.py`, registrar `subjects.models` em `alembic/env.py` e `tests/integration/test_paridade_geral_do_esquema.py`.
3. Adicionar exceções de domínio em `src/kairyaquest/core/errors.py` e `CodigoDeErro` + handlers em `src/kairyaquest/main.py`.
4. Atualizar `frontend/src/app/{routes,areas,SideNav,AppShell}.ts(x)`, `frontend/src/pages/headings.ts`, stubs `Subjects.tsx`/`Journal.tsx`, `phase4Shell.{pt-BR,en}.ts` e testes de navegação (`SideNav.test.tsx`, `routes.test.ts`, `AppShell.test.tsx`).
5. Verificar `alembic upgrade/downgrade/upgrade`, paridade de esquema, fronteiras de módulos, typecheck e testes unitários de navegação.

## Fase 2 — 4 Frentes Paralelas no `/swarm` (`workspace: "share"`)
1. **Worker `subjects`:** `modules/subjects/{domain,schemas,service,router}.py`, `tests/unit/test_subjects_domain.py`, `tests/integration/test_subjects_api.py`, `frontend/src/features/subjects/*`, `frontend/src/pages/Subjects.{tsx,test.tsx}`.
2. **Worker `journal`:** `modules/progression/journal.py`, `tests/unit/test_journal_domain.py`, `tests/integration/test_progress_journal.py`, `frontend/src/features/progression/{journalApi,useStudyJournal,StudyJournalPanel}.*`, `frontend/src/pages/Journal.{tsx,test.tsx}`.
3. **Worker `checkin`:** `modules/tutoring/checkin_{domain,service,schemas}.py`, `tests/unit/test_checkin_domain.py`, `tests/integration/test_tutoring_checkin.py`, `frontend/src/features/tutoring/{checkInApi,useKairyaCheckIn,KairyaCheckInBanner}.*`.
4. **Worker `cosmetics`:** `modules/progression/cosmetics_{domain,service,schemas}.py`, `tests/unit/test_cosmetics_domain.py`, `tests/integration/test_progress_cosmetics.py`, `frontend/src/features/progression/{cosmeticsApi,useCosmetics,CosmeticEmblem,DojoCosmeticsPanel}.*`.

## Fase 3 — Integração, Wiring, E2E e Gate Completo
1. Integrar arquivos dos 4 workers e encerrá-los após confirmação.
2. Wiring em `main.py`, `progression/router.py`, `tutoring/router.py`, `Headquarters.tsx`, `AccountPages.tsx`, `pt-BR.ts`, `en.ts`, `DESIGN.md`, `docs/ARCHITECTURE.md`.
3. Criar `frontend/tests/e2e/phase4-subjects-journal-checkin-cosmetics.spec.ts` (desktop + mobile `390x844` + `axe-core`).
4. Validar com `lsp-bridge`, `dbhub` (`search_objects`, `explain_sql`) e `TMPDIR=/tmp make check` (100% cobertura, 0 `skip`).

## Fase 4 — Revisões Independentes (`/swarm`, `workspace: "inherit"`)
- `reviewer-code` (`/code-review`), `reviewer-design` (`/design-critique`), `reviewer-security` (`/security-review`) até todos retornarem `Verdict: APPROVE`.

## Fase 5 — Handoff e Parada para Autorização
- Criar `docs/handoff/fase-4-materias-diario-checkin-cosmeticos.md`, rodar `make check-handoff` e aguardar autorização explícita para commit, PR, merge, atualização de retomada e deploy unificado em produção (`ssh stillon`).
