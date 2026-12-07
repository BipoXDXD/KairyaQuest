# Fase 3 — Retenção SM-2, Flashcards CRUD/Import-Export, Preferências Kairya & Turntable 3D — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `/swarm` with `gemini-4-neon-high` as coordinator and `gemini-4-hydrogen-high` workers (`workspace: "share"` for authors, `workspace: "inherit"` for reviewers). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Entregar analytics SM-2 (heatmap 30d/90d, previsão 7d e retenção por baralho), CRUD completo e import/export seguro de flashcards (JSON/TSV/CSV), preferências de cobrança da Kairya com `ErrorBoundary`/status offline no shell e o turntable 3D real da Kairya (`#208/#174`) com 4 novas falas ElevenLabs.

**Architecture:** Monólito modular FastAPI + PostgreSQL 18 (Migration `0018`) preservando dependências estritamente unidirecionais (`progression -> flashcards`, `progression -> missions`, `tutoring -> users`) e soft-archive em flashcards para preservar recibos imutáveis de `flashcard_reviews`. Frontend React + TypeScript estrito + Tailwind semântico (`DESIGN.md` / `designLint.test.ts`) + Playwright/axe-core + pipeline Blender/VP9 local para o turntable.

**Tech Stack:** Python 3.14, FastAPI, Pydantic v2, SQLAlchemy 2, Alembic, PostgreSQL 18, React 19, TypeScript, Vite, Tailwind CSS, Vitest, Playwright, axe-core, Blender headless, FFmpeg/ImageMagick, Hi3D v3.0 Ultra / Tripo Studio, ElevenLabs `eleven_v4`.

**Spec:** `docs/superpowers/specs/2026-12-06-fase-3-retencao-preferencias-turntable-design.md`

## Global Constraints

- Sempre passar `TMPDIR=/tmp` ao rodar `pytest`, `git commit`, `git push` ou `make check`.
- Mac 16 GB RAM: rodar no máximo 1 comando pesado por vez (`pytest`, `vitest`, `playwright`, `blender`, `docker build`).
- Cobertura 100,00% backend (statements + branches) e frontend (V8 statements/branches/functions/lines), 0 `skip`, 0 violações `axe-core` em desktop e mobile `390x844`.
- `docs/HANDOFF.md` intocado (`make check-handoff`); nunca usar `--no-verify`, `SKIP`, `git add -A` ou `git add .`.
- Zero pares mútuos novos em `tests/unit/test_fronteira_dos_modulos.py`.
- Zero violações em `frontend/src/shared/ui/designLint.test.ts` (apenas tokens semânticos, pesos 400/500/700, `rounded-ui`/`rounded-pill`, `min-h-11`, `prefers-reduced-motion`).
- Mutações exigem `Content-Type: application/json` + `Depends(require_auth_csrf)`; leituras privadas e exports emitem `Cache-Control: private, no-store`.

## Review Focus

1. **Segmentos de foco cruzando meia-noite (`America/Sao_Paulo`)** em `GET /api/progress/analytics` -> repartir segundos exatos entre o dia D e o dia D+1 sem duplicação nem perda (`tests/unit/test_analytics_domain.py`, Task 1).
2. **CSV/TSV Formula Injection com whitespace inicial** em `GET /api/flashcards/decks/{id}/export` -> células começando com `=`, `+`, `-`, `@`, `\t`, `\r` (com ou sem espaços iniciais) recebem prefixo `'` (`tests/unit/test_flashcards_portable.py`, Task 2).
3. **Sincronização offline após arquivamento de cartão/baralho** -> `POST /api/flashcards/reviews/sync` devolve `status="conflict", reason="content_changed"` sem erro 500 nem reativação (`tests/integration/test_flashcards_crud_import_export.py`, Task 2).
4. **Janela silenciosa virando a meia-noite (`22..7`)** -> `is_quiet_now` verdadeiro às 23:00 e 06:59 BRT, falso às 07:00 e 21:59 BRT; horas iguais ou apenas uma preenchida devolvem `422` (`tests/unit/test_coaching_preferences_domain.py` + `tests/integration/test_coaching_preferences.py`, Task 3).
5. **Fallback resiliente e `prefers-reduced-motion` no `KairyaTurntable` real** -> com `TURNTABLE !== null`, movimento padrão renderiza `<video>` + botão pausar/retomar (WCAG 2.2.2), `reducedMotion: 'reduce'` monta só `<img data-testid="kairya-turntable-poster">` sem `<video>`, erro recua para placeholder (`frontend/src/features/kairya/KairyaTurntable.test.tsx` + `frontend/tests/e2e/turntable.spec.ts`, Task 4).

---

### Task 0: Fundação, Migration `0018` e Modelos ORM (Wave 0 — Coordenador)

**Files:**
- Create: `alembic/versions/0018_phase3_prefs_and_deck_archive.py`
- Modify: `src/kairyaquest/modules/users/models.py`
- Modify: `src/kairyaquest/modules/flashcards/models.py`

**Interfaces:**
- Produces: tabela `user_coaching_preferences` (`UserCoachingPreference`), colunas `archived_at` em `FlashcardDeck` e `Flashcard`, `ck_flashcard_operations_kind` aceitando `'import_deck'`, e índices parciais `ix_flashcard_reviews_user_applied_effective_at`, `ix_flashcards_user_active_due_at`, `ix_flashcard_decks_user_active_id`.

- [ ] Criar `alembic/versions/0018_phase3_prefs_and_deck_archive.py` com `upgrade()` e `downgrade()` completos.
- [ ] Atualizar ORM models em `users/models.py` e `flashcards/models.py` espelhando exatamente constraints e índices da `0018`.
- [ ] Validar `TMPDIR=/tmp make migrate-test`, downgrade/upgrade idempotente no banco de teste, `dbhub` `search_objects` e `pytest tests/unit/test_fronteira_dos_modulos.py`.
- [ ] Commit atômico da Wave 0 em `feat/fase-3-retencao-preferencias-turntable`.

---

### Task 1 (`p3-b1-analytics`): Backend Analytics SM-2, Heatmap 30/90d & Previsão 7d (Wave 1)

**Files:**
- Create: `src/kairyaquest/modules/progression/analytics.py`
- Modify: `src/kairyaquest/modules/progression/schemas.py`, `src/kairyaquest/modules/progression/router.py`, `src/kairyaquest/modules/progression/summary.py`
- Test: `tests/unit/test_analytics_domain.py`, `tests/integration/test_progress_analytics.py`

**Interfaces:**
- Consumes: `FlashcardDeck.archived_at`, `Flashcard.archived_at`, `FlashcardReview`, `MissionFocusSession`, `Mission`, `ix_flashcard_reviews_user_applied_effective_at`, `ix_flashcards_user_active_due_at`.
- Produces: `GET /api/progress/analytics?days=30|90` -> `ProgressAnalyticsRead { window_days, timezone, daily_activity, due_forecast_7d, deck_retention }`.

- [ ] Escrever testes unitários (incluindo segmento de foco cruzando meia-noite BRT, níveis de intensidade 0..4, previsão 7d com atrasados no dia 0 e ordenação de retenção por baralho) e vê-los falhar.
- [ ] Implementar funções puras e consultas em `progression/analytics.py`, schemas em `progression/schemas.py`, rota `GET /api/progress/analytics` em `progression/router.py` (`Cache-Control: private, no-store`) e filtro `archived_at IS NULL` em `progression/summary.py`.
- [ ] Escrever testes de integração com Postgres real (isolamento entre contas, exclusão de baralhos/cartões arquivados, query param inválido `422`) e validar `EXPLAIN`.
- [ ] Rodar `ruff`, `mypy` e `pytest --cov` verificando 100% Stmts+Branches nos arquivos tocados + `test_fronteira_dos_modulos.py`. Commit local no workspace.

---

### Task 2 (`p3-b2-flashcards`): Backend Flashcards CRUD, Soft-Archive & Import/Export Seguro (Wave 1)

**Files:**
- Create: `src/kairyaquest/modules/flashcards/portable.py`
- Modify: `src/kairyaquest/modules/flashcards/{schemas,service,snapshot,sync,router}.py`
- Test: `tests/unit/test_flashcards_portable.py`, `tests/integration/test_flashcards_crud_import_export.py`

**Interfaces:**
- Consumes: `FlashcardDeck.archived_at`, `Flashcard.archived_at`, `ck_flashcard_operations_kind` (`'import_deck'`), `record_operation_or_replay`.
- Produces: `PATCH /api/flashcards/decks/{deck_id}`, `DELETE /api/flashcards/decks/{deck_id}`, `DELETE /api/flashcards/cards/{card_id}`, `GET /api/flashcards/decks/{deck_id}/export?format=json|tsv|csv`, `POST /api/flashcards/decks/import`.

- [ ] Escrever testes unitários de `portable.py` (CSV/TSV formula injection com whitespace inicial, JSON v1 sem PII/SM-2, parser TSV/CSV/JSON, limite 256 KiB / 100 cartões, NUL bytes) e vê-los falhar.
- [ ] Implementar `portable.py`, schemas (`DeckPatch`, `DeckArchiveRead`, `CardArchiveRead`, `PortableDeckExport`, `DeckImportRequest`, `DeckImportRead`), serviços de rename/archive/export/import e filtros `archived_at IS NULL` em `service.py`/`snapshot.py`/`sync.py`.
- [ ] Escrever testes de integração (404 cross-user, 409 version mismatch, replay idempotente do import, conflito `content_changed` no sync de cartão arquivado, headers `Cache-Control: private, no-store` e `Content-Disposition`).
- [ ] Rodar `ruff`, `mypy` e `pytest --cov` verificando 100% Stmts+Branches nos arquivos tocados. Commit local no workspace.

---

### Task 3 (`p3-b3-prefs`): Backend Preferências de Cobrança da Kairya + Contexto Tutoria (Wave 1)

**Files:**
- Create: `src/kairyaquest/modules/users/preferences_domain.py`, `src/kairyaquest/modules/users/preferences_service.py`
- Modify: `src/kairyaquest/modules/users/{schemas,router}.py`, `src/kairyaquest/modules/tutoring/{context,service}.py`
- Test: `tests/unit/test_coaching_preferences_domain.py`, `tests/integration/test_coaching_preferences.py`

**Interfaces:**
- Consumes: `UserCoachingPreference` (`users/models.py`), `FUSO_DO_CICLO` (`America/Sao_Paulo`).
- Produces: `GET /api/me/preferences`, `PATCH /api/me/preferences`, `CoachingPreferencesRead`, e chave `"coaching_preferences"` no JSON de `tutoring/context.py`.

- [ ] Escrever testes unitários de `preferences_domain.py` (janela normal, janela virando meia-noite `22..7`, limites 0/23, valores inválidos) e vê-los falhar.
- [ ] Implementar `preferences_domain.py`, `preferences_service.py` (upsert atômico `ON CONFLICT DO UPDATE`), schemas/rotas em `users/{schemas,router}.py` (herdando `RotaQueRecusaCampoExtra` -> `400 campo_desconhecido`) e injeção em `tutoring/{context,service}.py`.
- [ ] Escrever testes de integração (defaults sem linha, PATCH parcial/limpeza de janela, campo extra `400`, par inválido `422`, isolamento por usuário, contexto da tutora contendo `coaching_preferences`).
- [ ] Rodar `ruff`, `mypy` e `pytest --cov` verificando 100% Stmts+Branches + `test_fronteira_dos_modulos.py`. Commit local no workspace.

---

### Task 4 (`p3-m1-turntable`): Turntable 3D Real da Kairya (`#208/#174`) & 4 Falas ElevenLabs (Wave 1)

**Files:**
- Create: `frontend/public/art/kairya/turntable.webm`, `frontend/public/art/kairya/turntable.webp`, `frontend/public/audio/{pt-BR,en}/{deck_imported_1,prefs_saved_1}.mp3`
- Modify: `frontend/src/features/kairya/{turntable.ts,turntable.test.ts,KairyaTurntable.test.tsx,events.ts,lines.ts,lines.test.ts,recordingScript.test.ts}`, `frontend/src/features/missions/{EvaluationPanel.test.tsx,RewardAnnouncement.test.tsx,MissionCard.audio.test.tsx}`, `frontend/src/shared/i18n/messages/{pt-BR,en}.ts` (somente `kairya.lines.deck_imported_1` e `prefs_saved_1`), `frontend/tests/e2e/turntable.spec.ts`, `docs/ART.md`, `docs/AUDIO.md`, `scripts/kairya_turntable.py` (se necessário para compatibilidade Blender 5).

**Interfaces:**
- Produces: `TURNTABLE` ativo (`TurntableAsset`), `SayTopic` com `'deckImported'` e `'prefsSaved'`, assets dentro dos tetos (`webm <= 1.5 MiB`, `poster webp <= 200 KiB`, áudio MP3 64 kbps mono).

- [ ] Ler `/Users/01bipo/.claude/knowledge/3d.md`; gerar malha 3D via `hi3d-studio` v3.0 Ultra OAuth a partir de `frontend/public/art/kairya/portrait.webp` (fallback `tripo-studio`).
- [ ] Renderizar 72 frames via `blender -b --python-exit-code 1 -P scripts/kairya_turntable.py` e codificar via `scripts/encode-turntable.sh`; remover metadados do `.webp` e inspecionar visualmente com `read_file`.
- [ ] Ativar `TURNTABLE` em `turntable.ts`, atualizar todos os 5 testes unitários e `frontend/tests/e2e/turntable.spec.ts`.
- [ ] Gerar 4 falas via ElevenLabs `eleven_v4` (`ammaQj63LoLEE4PB1dxU` / `nDPrY1ROoHMmgN9arroD`), codificar com `scripts/encode-audio.sh`, ligar `deckImported`/`prefsSaved` e documentar em `docs/ART.md` e `docs/AUDIO.md`.
- [ ] Rodar `npx vitest run` focado + `tsc -b`. Commit local no workspace.

---

### Task 5 (`p3-f1-analytics-flashcards`): Frontend Analytics SM-2 + CRUD & Import/Export Flashcards (Wave 2)

**Files:**
- Create: `frontend/src/features/progression/{analyticsApi.ts,analyticsApi.test.ts,useProgressAnalytics.ts,useProgressAnalytics.test.tsx,StudyAnalyticsPanel.tsx,StudyAnalyticsPanel.test.tsx}`, `frontend/src/features/flashcards/{DeckManageControls.tsx,DeckManageControls.test.tsx,DeckImportExportPanel.tsx,DeckImportExportPanel.test.tsx}`, `frontend/src/shared/i18n/messages/phase3AnalyticsFlashcards.{pt-BR,en}.ts`
- Modify: `frontend/src/features/progression/{types.ts,index.ts}`, `frontend/src/features/flashcards/{api.ts,api.test.ts,types.ts,useFlashcards.ts,useFlashcards.test.tsx,DeckList.tsx,CardEditor.tsx,FlashcardsComponents.test.tsx,index.ts}`, `frontend/src/pages/{Campaigns.tsx,Campaigns.test.tsx,Flashcards.tsx,Flashcards.test.tsx}`, `DESIGN.md`

**Interfaces:**
- Consumes: `GET /api/progress/analytics`, `PATCH/DELETE /api/flashcards/decks/{id}`, `DELETE /api/flashcards/cards/{id}`, `GET /api/flashcards/decks/{id}/export`, `POST /api/flashcards/decks/import`, cue `say: 'deckImported'`.

- [ ] Consultar Mobbin MCP (2–3 referências reais) e atualizar `DESIGN.md`.
- [ ] Implementar `StudyAnalyticsPanel` (toggle `30d`/`90d`, heatmap acessível com rótulos semânticos, previsão 7d, retenção por baralho, estados loading/empty/error/loaded) em `Campaigns.tsx`.
- [ ] Implementar renomear/arquivar baralho, arquivar cartão, e `DeckImportExportPanel` (export JSON/TSV/CSV + import arquivo/texto com limite 256 KiB + cue `deckImported`) em `Flashcards.tsx`.
- [ ] Garantir 100% cobertura V8, `designLint.test.ts`, `tsc -b`, `eslint`. Commit local no workspace.

---

### Task 6 (`p3-f2-prefs-shell`): Frontend Preferências da Kairya, `ErrorBoundary`, Status Offline & E2E (Wave 2)

**Files:**
- Create: `frontend/src/features/auth/{preferencesApi.ts,preferencesApi.test.ts,CoachingPreferencesSection.tsx,CoachingPreferencesSection.test.tsx}`, `frontend/src/shared/ui/{ErrorBoundary.tsx,ErrorBoundary.test.tsx}`, `frontend/src/app/{OfflineStatusBanner.tsx,OfflineStatusBanner.test.tsx}`, `frontend/src/shared/i18n/messages/phase3PrefsShell.{pt-BR,en}.ts`, `frontend/tests/e2e/phase3-retention-prefs-import.spec.ts`
- Modify: `frontend/src/features/auth/index.ts`, `frontend/src/shared/ui/index.ts`, `frontend/src/pages/{AccountPages.tsx,Pages.test.tsx}`, `frontend/src/app/{AppShell.tsx,AppShell.test.tsx}`

**Interfaces:**
- Consumes: `GET/PATCH /api/me/preferences`, cue `say: 'prefsSaved'`.

- [ ] Consultar Mobbin MCP (preferências de notificação/horário silencioso).
- [ ] Implementar `CoachingPreferencesSection` em `AccountPages.tsx` (intensidade, pausa sem perda de progresso, janela silenciosa pareada, indicador `is_quiet_now`, cue `prefsSaved`).
- [ ] Implementar `ErrorBoundary` em `shared/ui` e `OfflineStatusBanner` discreto em `AppShell.tsx` (Spec §3.2.3 mantém `dailyOpening` independente de fetch extra de `/api/me/preferences` no boot do shell).
- [ ] Escrever E2E completo `frontend/tests/e2e/phase3-retention-prefs-import.spec.ts` cobrindo desktop + mobile `390x844` + `axe-core` (0 violações).
- [ ] Garantir 100% cobertura V8, `designLint.test.ts`, `tsc -b`, `eslint`. Commit local no workspace.

---

### Task 7 (Wave 3): Integração Final, Revisões Independentes, PR, Merge & GHCR

- [ ] Integrar Wave 2 e ligar dicionários i18n em `pt-BR.ts`/`en.ts` com paridade 100%.
- [ ] Rodar `TMPDIR=/tmp make check` completo (0 `skip`, 100% cobertura).
- [ ] Disparar 3 revisores independentes (`gemini-4-hydrogen-high`, `workspace: "inherit"`): `p3-code-reviewer` (`/code-review`), `p3-design-critic` (`/design-critique`), `p3-security-reviewer` (`/security-review`).
- [ ] Corrigir todos os achados, re-rodar `TMPDIR=/tmp make check` e obter `APPROVE` final no HEAD.
- [ ] Push (`TMPDIR=/tmp git push -u origin feat/fase-3-retencao-preferencias-turntable`), abrir PR (`Refs #208`), aguardar `quality-gate` verde, mesclar na `main`, aguardar `publish-api`/`publish-web`/`promote-images` no GHCR e atualizar `CONTINUACAO.md` + `docs/handoff/retomada-kairyaquest.md`.
