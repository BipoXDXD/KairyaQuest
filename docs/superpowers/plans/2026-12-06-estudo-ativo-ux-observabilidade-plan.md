# Estudo Ativo, UX, Mídia e Observabilidade — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:dispatching-parallel-agents (Wave 1) and superpowers:subagent-driven-development / verification-before-completion to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Entregar estudo ativo completo (criação de missão avulsa, sessões de foco com pause/resume em Postgres, resumo de progresso/retenção e edição de perfil/troca de senha), elevação visual guiada por Mobbin + arte/voz/3D da Kairya, e observabilidade/hardening de produção (logs JSON, `X-Request-ID`, `pool_timeout`, CSP estrita, `compose.prod.yaml`, `docs/deploy/production.md`), com 100% de cobertura, revisão independente e merge+publish na `main`.

**Architecture:** Abordagem A — Wave 0 limpa worktrees antigos e grava spec/plano/`DESIGN.md`; Wave 1 executa 5 frentes independentes em paralelo/sequência respeitando o teto de 4 subagentes simultâneos (`B1` domínio/Postgres em `p2-b1-domain`, `B2` observabilidade/nginx/prod em `p2-b2-obs-prod`, `F1` features de produto em `p2-f1-features`, `M1` arte 2D `GPT Image 2.5`/`Nano Banana Pro 2K` + voz ElevenLabs/fallback Higgsfield + Lanterna 3D Hi3D v3.0/Blender no `ROOT`, e `F2` elevação UX/UI em `p2-f2-ux` após `M1`); Wave 2 integra tudo no `ROOT`, executa novos E2E Playwright, passa por revisão independente e gates completos, commita, faz push, abre PR, aguarda CI verde, faz merge na `main` e valida o publish/promote no GHCR.

**Tech Stack:** Python 3.14, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 18, Pydantic v2, pytest (100% cov), ruff, mypy, React 19, TypeScript estrito, Vite, Tailwind v4 (tokens próprios), Vitest (100% V8), Playwright + axe-core, Nginx, Docker.

**Spec:** `docs/superpowers/specs/2026-12-06-estudo-ativo-ux-observabilidade-design.md` (e `DESIGN.md`).

## Global Constraints

- Cobertura global de **100,00%** (statements & branches no backend; statements/branches/functions/lines no frontend) sem exceção e zero `skip`.
- Proibido `--no-verify`, `SKIP`, alterações em `docs/HANDOFF.md`, ou violação de `test_fronteira_dos_modulos.py` e `designLint.test.ts`.
- UI 100% `pt-BR` e `en` no catálogo i18n; contratos de API/JSON/DB em inglês.
- `B1` não importa `tutoring` ou quebra fronteiras (`progression -> flashcards` é apenas leitura unidirecional).
- Mídia: imagens 2D <= 2K (nunca 4K) convertidas em WebP sem metadados (`EXIF`/`XMP`/`ICC`, <= 200 KB) e registradas em `docs/ART.md`; áudios normalizados via `scripts/encode-audio.sh` e registrados em `docs/AUDIO.md`.

## Review Focus

1. Concorrência de sessões de foco (`start × resume`, `resume × resume`, `complete × pause`) protegida por índice único parcial `WHERE ended_at IS NULL`, ordem global de travas e `MissionOperation`.
2. Troca de senha (`POST /api/auth/password/change`) revogando exclusivamente outras sessões (`id != account.session_id`), incrementando `security_generation`, protegida por rate-limit `auth_abuse` e mantendo a sessão atual utilizável com CSRF válido.
3. Logs JSON e `X-Request-ID`: zero vazamento de senha, token, cookie, header `Authorization`, query string ou e-mail; rejeição de headers malformados / log injection.
4. CSP estrita em `docker/nginx.conf` e `tests/proxy/probe.py` sem quebrar Service Worker, áudio Web Audio/mp3, WebGL ou fontes locais no Playwright HTTPS.
5. `designLint.test.ts` e `axe-core` (desktop + mobile `390x844`): zero violações de tokens semânticos, escala de espaçamento, alvos de `44px`, pesos de fonte e `prefers-reduced-motion`.

---

## Wave 0 — Preparação & Worktrees

### Task 0: Preparar base limpa e 4 worktrees isolados
**Files:**
- Create: `docs/superpowers/specs/2026-12-06-estudo-ativo-ux-observabilidade-design.md`, `docs/superpowers/plans/2026-12-06-estudo-ativo-ux-observabilidade-plan.md`, `DESIGN.md`
- [x] **Step 1:** Remover worktrees antigos `20261204`, criar branch `feat/estudo-ativo-ux-observabilidade` sobre `origin/main` (`659e25ee`), garantir `make db-up` e `make check-hooks`.
- [x] **Step 2:** Gravar spec, plano e `DESIGN.md` no `ROOT`.
- [ ] **Step 3:** Criar sequencialmente os 4 worktrees `.claude/worktrees/{p2-b1-domain,p2-b2-obs-prod,p2-f1-features,p2-f2-ux}` via `scripts/novo-worktree.sh`.

---

## Wave 1 — Implementação Paralela (`/dispatching-parallel-agents`)

### Subtask B1.1: Migration `0017_focus_sessions` + Domínio/Serviço/Rotas de Foco
**Worktree:** `.claude/worktrees/p2-b1-domain`
**Files:**
- Create: `alembic/versions/0017_focus_sessions.py`, `src/kairyaquest/modules/missions/focus_service.py`, `tests/integration/test_focus_sessions.py`, `tests/unit/test_focus_domain.py`
- Modify: `src/kairyaquest/modules/missions/models.py`, `src/kairyaquest/modules/missions/schemas.py`, `src/kairyaquest/modules/missions/service.py`, `src/kairyaquest/modules/missions/cycle_service.py`, `src/kairyaquest/modules/missions/router.py`, `src/kairyaquest/modules/missions/domain.py`
**Interfaces:**
- Produces: `FocusStateRead(state, accumulated_seconds, active_started_at)` em `MissionRead.focus`; `MissionFocusCommand(operation_id: UUID)`; `POST /api/missions/{mission_id}/focus/{pause,resume}` -> `200 MissionRead`; `pausar_foco`, `retomar_foco`, `fechar_foco_ao_concluir`, `abrir_foco_ao_iniciar`, `resumo_de_foco_da_missao`.
- [ ] **Step 1 (TDD):** Escrever testes de migração/paridade, domínio (`FocusStateRead`, segmentos sem sobreposição, arredondamento em segundos) e concorrência (`pause`/`resume` idempotentes, `start` abre segmento, `complete` fecha segmento aberto e devolve tempo acumulado).
- [ ] **Step 2:** Implementar `0017_focus_sessions.py`, `MissionFocusSession` model com `uq_mission_focus_sessions_one_open` (`WHERE ended_at IS NULL`), `focus_service.py`, wiring em `service.py`/`cycle_service.py`/`router.py` e paridade em `tests/integration/test_alembic_e_modelos.py` (se aplicável).
- [ ] **Step 3:** Rodar `make reset-test-db` e `TMPDIR=/tmp uv run pytest --cov` no foco + suíte de missões garantindo 100%.

### Subtask B1.2: Resumo Analítico de Progresso & Retenção (`GET /api/progress/summary`)
**Worktree:** `.claude/worktrees/p2-b1-domain`
**Files:**
- Create: `src/kairyaquest/modules/progression/summary.py`, `tests/integration/test_progress_summary.py`, `tests/unit/test_progress_summary_domain.py`
- Modify: `src/kairyaquest/modules/progression/schemas.py`, `src/kairyaquest/modules/progression/router.py`
**Interfaces:**
- Produces: `ProgressSummaryRead(focus_seconds_7d, focus_seconds_30d, missions_completed_7d, missions_completed_30d, streak, flashcards_due, flashcards_reviewed_7d, flashcards_retention_rate)`; `GET /api/progress/summary`.
- [ ] **Step 1 (TDD):** Escrever testes cobrindo usuário vazio, janelas exatamente no limite 7d/30d, foco ativo parcialmente dentro da janela, retenção de flashcards (com e sem revisões), isolamento entre contas e `Cache-Control: private, no-store`.
- [ ] **Step 2:** Implementar `summary.py`, `ProgressSummaryRead` e rota em `progression/router.py` mantendo dependência estritamente unidirecional (`progression -> flashcards`, zero ciclo novo).
- [ ] **Step 3:** Rodar `tests/unit/test_fronteira_dos_modulos.py` e `pytest --cov` garantindo 100%.

### Subtask B1.3: Perfil (`PATCH /api/me`) & Troca de Senha (`POST /api/auth/password/change`)
**Worktree:** `.claude/worktrees/p2-b1-domain`
**Files:**
- Modify: `src/kairyaquest/modules/users/schemas.py`, `src/kairyaquest/modules/users/service.py`, `src/kairyaquest/modules/users/router.py`, `src/kairyaquest/modules/users/auth_schemas.py`, `src/kairyaquest/modules/users/auth_service.py`, `src/kairyaquest/modules/users/auth_router.py`
- Create: `tests/integration/test_profile_and_password_change.py`
**Interfaces:**
- Produces: `MeUpdate(locale?: Idioma, display_name?: TextoPersistivel)`, `ChangePassword(current_password, new_password)`, `PasswordChangeRead(status, revoked_sessions, csrf_token)`.
- [ ] **Step 1 (TDD):** Escrever testes para `PATCH /api/me` (`display_name` só, `locale` só, ambos, vazio/whitespace/controle -> 422, corpo vazio -> 422, campo extra -> 400 `campo_desconhecido`) e `POST /api/auth/password/change` (senha atual errada -> 401, nova igual à atual -> 422, rate-limit `auth_abuse` -> 429, revoga sessões != atual e mantém sessão atual válida com novo CSRF + `Cache-Control: private, no-store`).
- [ ] **Step 2:** Implementar validação, serviço e rotas; validar com `ruff`, `mypy` e `TMPDIR=/tmp uv run pytest --cov` 100% no worktree `p2-b1-domain`.

### Subtask B2.1 & B2.2: Logging JSON, `X-Request-ID`, `pool_timeout` e Eventos Estruturados
**Worktree:** `.claude/worktrees/p2-b2-obs-prod`
**Files:**
- Create: `src/kairyaquest/core/request_context.py`, `tests/unit/test_observability.py`, `tests/integration/test_request_id_logging.py`
- Modify: `src/kairyaquest/core/config.py`, `src/kairyaquest/core/log.py`, `src/kairyaquest/core/database.py`, `src/kairyaquest/main.py`, `src/kairyaquest/modules/users/email_worker.py`, `src/kairyaquest/modules/ai_usage/service.py`, `docker/api.Dockerfile`, `.env.example`
**Interfaces:**
- Produces: `Settings.log_format`, `Settings.database_pool_timeout_seconds`, `request_context` (`get_request_id`, `bind_request_context`, `sanitize_request_id`), formato JSON allowlisted em `core/log.py`, middleware HTTP `X-Request-ID`.
- [ ] **Step 1 (TDD):** Escrever testes provando formato `json` vs `text`, validação/sanitização contra header malicioso (`\n`, >64 chars), retorno `X-Request-ID` até em respostas `4xx`/`500`, `pool_timeout` explícito na engine e ausência absoluta de senha/token/cookie/e-mail nos logs capturados.
- [ ] **Step 2:** Implementar `request_context.py`, `core/log.py`, config/database/main middleware e logging estruturado em `email_worker`/`ai_usage` + `ENV KAIRYAQUEST_LOG_FORMAT=json` em `docker/api.Dockerfile`.

### Subtask B2.3: CSP Estrita no Nginx, `compose.prod.yaml` & `docs/deploy/production.md`
**Worktree:** `.claude/worktrees/p2-b2-obs-prod`
**Files:**
- Modify: `docker/nginx.conf`, `tests/proxy/probe.py`
- Create: `compose.prod.yaml`, `docs/deploy/production.md`
- [ ] **Step 1 (TDD):** Adicionar asserções em `tests/proxy/probe.py` exigindo `Content-Security-Policy` e `Permissions-Policy` estritos em HTML e `/api/*` e testar que `make check-proxy` falha antes da mudança.
- [ ] **Step 2:** Atualizar `docker/nginx.conf`, criar `compose.prod.yaml` hardened e `docs/deploy/production.md`, validar `make check-proxy`, `ruff`, `mypy` e `pytest --cov` 100% em `p2-b2-obs-prod`.

### Subtask M1.1–M1.3: Arte 2D (GPT Image 2.5 / Nano Banana Pro 2K), Voz ElevenLabs e Lanterna 3D Hi3D/Blender
**Workspace:** `ROOT` (escopo exclusivo em `frontend/public/{art,audio}/`, `docs/{ART,AUDIO}.md`, `frontend/src/shared/audio/`, `frontend/src/features/kairya/`)
- [ ] **Step 1 (`M1.1`):** Gerar `frontend/public/art/scenes/flashcards.webp` (1600×900) e `frontend/public/art/empty/flashcards.webp` (1600×1600) com GPT Image 2.5 ou Nano Banana Pro 2K (<= 2K), converter via `cwebp -q 85 -m 6 -sharp_yuv -metadata none` (<= 200 KB), registrar em `docs/ART.md`.
- [ ] **Step 2 (`M1.2`):** Gerar 4 falas PT-BR + 4 EN (`focus_paused_1`, `focus_resumed_1`, `flashcards_done_1`, `flashcards_done_2`) no ElevenLabs (`eleven_v4`, vozes `ammaQj63LoLEE4PB1dxU`/`nDPrY1ROoHMmgN9arroD`, fallback Higgsfield) + 2 SFX (`card_flip.mp3`, `focus_chime.mp3`), normalizar com `scripts/encode-audio.sh`, registrar em `docs/AUDIO.md`, atualizar `sfx.ts`/`lines.ts`/`messages/{pt-BR,en}.ts` + testes com 100% cobertura.
- [ ] **Step 3 (`M1.3`):** Gerar Lanterna de Foco 3D via `hi3d-studio` v3.0 Ultra + otimizar/renderizar em Blender headless sem custo (`frontend/public/art/focus/lantern-still.webp` + sheet/frames leves <= 200 KB respeitando `prefers-reduced-motion`) e registrar em `docs/ART.md`.

### Subtask F1.1–F1.4: Features Frontend (Criar Missão, Timer ao Vivo, Resumo, Perfil/Senha)
**Worktree:** `.claude/worktrees/p2-f1-features`
**Files:**
- Modify: `frontend/src/shared/types/mission.ts`, `frontend/src/shared/types/account.ts`, `frontend/src/features/missions/{api,MissionCard,MissionList,index}.ts*`, `frontend/src/features/auth/{api,authUi,index}.ts*`, `frontend/src/pages/{Headquarters,AccountPages}.tsx`, `frontend/src/shared/i18n/messages/{pt-BR,en}.ts`
- Create: `frontend/src/features/missions/{createMissionDraft,CreateMissionForm,useFocusTimer}.ts*`, `frontend/src/features/progression/{useProgressSummary,StudySummaryPanel}.tsx` + testes, `frontend/src/features/auth/ProfileSecuritySection.tsx` + testes
- [ ] **Step 1 (TDD):** Escrever testes unitários/componente cobrindo rascunho em IndexedDB e criação idempotente (`CreateMissionForm`), cronômetro + pause/resume + recarga (`useFocusTimer` + `MissionCard`), painel de resumo (`StudySummaryPanel` loading/empty/error/dados) e perfil/troca de senha (`ProfileSecuritySection`) com 100% V8 e zero violações `axe`/`designLint`.
- [ ] **Step 2:** Implementar módulos seguindo estritamente tokens de `tokens.css` e contratos B1; validar `make check-web` 100% em `p2-f1-features`.

### Subtask F2.1–F2.2: Elevação UX/Visual (`AppShell`/`SideNav`, `Headquarters`, `DraftsHub`, `Flashcards`/`ReviewSession`)
**Worktree:** `.claude/worktrees/p2-f2-ux` (após `M1` concluído e copiado)
**Files:**
- Modify: `frontend/src/app/{AppShell,SideNav}.tsx` + testes, `frontend/src/pages/{Headquarters,Flashcards}.tsx`, `frontend/src/features/drafts/DraftsHub.tsx`, `frontend/src/features/flashcards/ReviewSession.tsx`, `frontend/src/styles/base.css`, `frontend/src/shared/i18n/messages/{pt-BR,en}.ts`
- [ ] **Step 1:** Aplicar o `DESIGN.md` (referências Mobbin + tokens do sistema visual *dojo-biblioteca ao anoitecer* + artes/vozes/3D novos de `M1` em Flashcards e QG) mantendo navegação mobile `390x844` sem overflow e folga `area-main--fab-clearance`.
- [ ] **Step 2:** Atualizar/expandir testes Vitest + `axe` + rodar `impeccable` e `make check-web` garantindo 100% V8 e zero violações em `designLint.test.ts`.

---

## Wave 2 — Integração, E2E, Revisão Independente, Merge & Publish

### Subtasks I1–I3: Integração, Novos E2E, Revisão Independente & Entrega
- [ ] **I1 (Integração):** Trazer B1 + B2 + F1 + F2 para o `ROOT` (`M1` já lá), reconciliar `Headquarters.tsx`, `AccountPages.tsx`, `Flashcards.tsx`, `main.py` e i18n, e remover os 4 worktrees temporários `p2-*`.
- [ ] **I2 (E2E + Gates):** Escrever e rodar novos cenários Playwright (criar missão avulsa + reload rascunho; iniciar/pausar/retomar foco + reload; resumo de progresso; editar `display_name` + trocar senha revogando 2ª sessão; header `X-Request-ID` e CSP intacta em desktop e mobile `390x844` + `axe-core`). Rodar `TMPDIR=/tmp make check` completo 100%.
- [ ] **I3 (Revisão Independente → Commit/Push/PR/Merge/Publish):** Despachar subagente `revisor` independente (leitura + testes/diagnósticos), corrigir qualquer achado, rodar `git commit` e `git push` com hooks reais, abrir PR para `main`, aguardar CI verde, mesclar na `main` e confirmar os 12 jobs incluindo `publish-api`, `publish-web` e `promote-images` no GHCR em `success`.
