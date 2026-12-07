# Fase 5 — PWA Offline-First, Ergonomia Mobile, Kairya Integrada & E-mail Multi-Provedor — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (or `/swarm` parallel workers with `workspace: "share"` after Foundation) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Entregar leitura offline privada (IndexedDB v2) em QG/Campanhas/Matérias/Diário, ergonomia mobile (`390x844`) com Wake Lock e lazy routes, Kairya integrada ao DAG de Matérias + 3 ações confirmáveis (`split_mission`, `submit_activity`, `request_reward_evaluation`) e suporte a e-mail transacional via Resend ou Zoho Mail SMTP.

**Architecture:** Fundação sequencial atualiza Migration `0020`, `TipoDeAcao`, `ConfiguracaoDeEmail` e IndexedDB v2 (`localDatabase.ts` + `snapshotCache.ts`). Depois, 4 frentes disjuntas rodam em paralelo: (1) E-mail SMTP/Resend, (2) Backend da Tutoria (DAG + 3 tools + Protocol sem ciclo), (3) Frontend PWA/Mobile/Offline/WakeLock/LCP, e (4) Frontend Tutoria (3 cartões + i18n) + E2E Playwright/axe-core.

**Tech Stack:** Python 3.14, FastAPI, Pydantic v2, SQLAlchemy 2, Alembic, PostgreSQL 18, `smtplib` stdlib, TypeScript strict, React 19, Vite, Tailwind v4, Vitest (100% V8), Playwright + `axe-core`.

**Spec:** `docs/superpowers/specs/2026-12-07-fase-5-pwa-mobile-kairya-tools-email-design.md`

## Global Constraints

- `TMPDIR=/tmp` obrigatório no macOS para `pytest`, `git commit`, `git push` e `make check`.
- Cobertura de `100%` (backend `branch = true` e frontend V8 `lines/branches/functions/statements`), zero `skip`, zero diretivas de ignorar cobertura.
- Fronteiras acíclicas: `test_fronteira_dos_modulos.py` com zero novos pares mútuos (`tutoring` nunca importa `evaluation`).
- `designLint.test.ts` e `tokens.css` estritos: zero paleta Tailwind padrão, zero `[...]`, zero `uppercase`, zero `rounded-full`, pesos apenas `400`/`500` (`h1`–`h4`)/`700`, toque mínimo `min-h-11` (`44px`), `prefers-reduced-motion`.
- `Cache-Control: private, no-store` preservado em toda leitura privada; zero dado privado no Cache Storage do Service Worker.
- `docs/HANDOFF.md` intocado; zero novas dependências pip/npm; zero segredos/PII em logs.

## Review Focus

1. **CRLF / Header Injection no `SmtpEmailSender`:** destinatário, remetente ou assunto contendo `\r`, `\n` ou `\x00` deve ser rejeitado antes de abrir conexão SMTP (`PERMANENT_FAILURE`), sem vazar conteúdo em logs.
2. **Transação SQL fechada em `request_reward_evaluation`:** a chamada LLM do avaliador nunca pode ocorrer com transação PostgreSQL aberta, e falhas de rede/LLM não podem deixar a `TutorAction` travada ou inconsistente.
3. **Isolamento multi-conta no IndexedDB v2 (`cached_snapshots`):** logout (`clearOwnerAndQueueRevocation`) e troca de conta devem apagar `cached_snapshots` da conta anterior; upgrade `v1 -> v2` não pode perder `drafts`, `downloaded_decks` ou `review_events` existentes.
4. **Regressão de `split_mission` em missão concluída ou do ciclo:** tentar dividir missão `concluida`, missão `diaria`/`especial` ou missão alheia deve devolver bloqueio explícito (`404` para alheia, erro de negócio claro para não-divisível) sem criar missões parciais.
5. **Ergonomia Mobile (`390x844`) & `WakeLock` indisponível:** navegadores sem `navigator.wakeLock` ou com `request()` rejeitado (`NotAllowedError` em aba em background) não podem lançar erro não tratado nem quebrar `useFocusTimer` / `ReviewSession`.

---

## Fase 0 — Fundação Sequencial (1 agente, antes do `/swarm`)

### Task 1: Migration `0020`, Contratos Compartilhados Backend e IndexedDB v2

**Files:**
- Create: `alembic/versions/0020_phase5_tutor_tools.py`
- Modify: `src/kairyaquest/modules/tutoring/domain.py`
- Modify: `src/kairyaquest/core/config.py`
- Modify: `.env.example`
- Modify: `frontend/src/shared/storage/types.ts`
- Modify: `frontend/src/shared/storage/localDatabase.ts`
- Create: `frontend/src/shared/storage/snapshotCache.ts`
- Test: `tests/integration/test_paridade_geral_do_esquema.py` (existente), `frontend/src/shared/storage/localDatabase.test.ts`, `frontend/src/shared/storage/snapshotCache.test.ts`

**Interfaces:**
- Produces (Backend):
  - `TipoDeAcao`: adiciona `DIVIDIR_MISSAO = "split_mission"`, `ENVIAR_ATIVIDADE = "submit_activity"`, `PEDIR_AVALIACAO = "request_reward_evaluation"`.
  - `ConfiguracaoDeEmail`: adiciona `email_provider: Literal["resend", "smtp"] = "resend"`, `email_smtp_host: str | None = None`, `email_smtp_port: int = 465`, `email_smtp_username: str | None = None`, `email_smtp_password: SecretStr | None = None`, `email_smtp_security: Literal["ssl", "starttls"] = "ssl"`.
  - Migration `0020` (`down_revision = "0019"`): recria `ck_tutor_actions_kind` incluindo os 3 novos valores; `downgrade()` restaura a lista anterior.
- Produces (Frontend):
  - `LocalStoreName`: adiciona `'cached_snapshots'`.
  - `DATABASE_VERSION = 2` em `localDatabase.ts`, criando `'cached_snapshots'` em `onupgradeneeded` sem recriar stores já existentes e incluindo `'cached_snapshots'` em `clearOwnerAndQueueRevocation`.
  - `snapshotCache.ts`: `saveSnapshot<T>(scope: SessionScope, key: SnapshotKey, payload: T, syncedAt?: string): Promise<void>`, `loadSnapshot<T>(scope: SessionScope, key: SnapshotKey, validator: (v: unknown) => T | null): Promise<StoredSnapshot<T> | null>`, `type SnapshotKey = 'headquarters' | 'campaigns' | 'subjects' | 'journal'`.

- [ ] **Step 1:** Atualizar `TipoDeAcao` em `src/kairyaquest/modules/tutoring/domain.py` e criar `alembic/versions/0020_phase5_tutor_tools.py` (`upgrade` + `downgrade`).
- [ ] **Step 2:** Estender `ConfiguracaoDeEmail` em `src/kairyaquest/core/config.py` e documentar variáveis SMTP opcionais em `.env.example`.
- [ ] **Step 3:** Atualizar `LocalStoreName`, `DATABASE_VERSION = 2` (`onupgradeneeded` seguro para v1 -> v2 + limpeza no logout) em `localDatabase.ts` e criar `snapshotCache.ts` + testes unitários cobrindo 100% dos ramos (incluindo upgrade v1 -> v2, logout, payload inválido e quota/erro).
- [ ] **Step 4:** Rodar testes de paridade de esquema (`TMPDIR=/tmp uv run pytest tests/integration/test_paridade_geral_do_esquema.py`) e storage (`cd frontend && npx vitest run src/shared/storage/`).

---

## Fase 1 — 4 Frentes Paralelas no `/swarm` (`Gemini 4 Hydrogen High`, `workspace: "share"`)

### Task 2 (Worker `email`): E-mail Transacional Multi-Provedor (Resend + Zoho Mail SMTP)

**Files:**
- Modify: `src/kairyaquest/modules/users/email_delivery.py`
- Modify: `src/kairyaquest/modules/users/email_worker.py`
- Modify: `tests/unit/test_email_delivery.py` (e/ou criar `tests/unit/test_smtp_email_sender.py`)
- Modify: `tests/unit/test_config.py` (testes dos novos campos SMTP de `ConfiguracaoDeEmail`)

**Interfaces:**
- Consumes: `ConfiguracaoDeEmail` da Task 1.
- Produces: `SmtpEmailSender`, `create_email_sender(config: ConfiguracaoDeEmail) -> EmailSender`, `email_is_configured(config: ConfiguracaoDeEmail) -> bool`.

- [ ] **Step 1:** Escrever testes unitários falhando para `ConfiguracaoDeEmail` SMTP (`email_provider="smtp"`, rejeição de host/user vazio, porta fora de `1..65535`, booleano em porta, segurança inválida) e para `SmtpEmailSender` (SSL `:465`, STARTTLS `:587`, rejeição de CRLF/NUL em headers -> `PERMANENT_FAILURE`, `SMTPResponseException` 4xx -> `TEMPORARY_FAILURE`, 5xx -> `PERMANENT_FAILURE`, `OSError`/`SMTPException` -> `TEMPORARY_FAILURE`, `create_email_sender` selecionando Resend vs SMTP).
- [ ] **Step 2:** Implementar `SmtpEmailSender`, `create_email_sender` e atualizar `email_is_configured` em `email_delivery.py` e `start_email_worker` em `email_worker.py`.
- [ ] **Step 3:** Rodar `TMPDIR=/tmp uv run pytest tests/unit/test_config.py tests/unit/test_email* tests/integration/test_email*` e `uv run mypy src/kairyaquest/core/config.py src/kairyaquest/modules/users/email_delivery.py src/kairyaquest/modules/users/email_worker.py`.

---

### Task 3 (Worker `tutor-be`): Kairya Integrada ao DAG de Matérias + `split_mission`, `submit_activity` e `request_reward_evaluation`

**Files:**
- Modify: `src/kairyaquest/core/errors.py` (se algum erro novo for necessário)
- Modify: `src/kairyaquest/modules/missions/service.py` (função `dividir_missao` para atualizar original para Parte 1 e criar Partes 2..N atomicamente)
- Modify: `src/kairyaquest/modules/tutoring/schemas.py` (`SplitMissionProposal`, `SplitMissionPart`, `SubmitActivityProposal`, `RequestEvaluationProposal`, `ConfirmRead` com `created_missions`, `evaluation`, `reward`)
- Modify: `src/kairyaquest/modules/tutoring/tool_definitions.py` (esquemas e descrições das 3 novas tools)
- Modify: `src/kairyaquest/modules/tutoring/context.py` (parâmetro `materias` -> chave `"subjects"` read-only + rótulos de histórico das novas ações)
- Modify: `src/kairyaquest/modules/tutoring/dependencies.py` (porta `AvaliadorDeEntrega` Protocol + provider default injetável)
- Modify: `src/kairyaquest/modules/tutoring/service.py` (validação de propostas, retratos, execução de `split_mission`, `submit_activity` e preparo/finalização fora de transação para `request_reward_evaluation`)
- Modify: `src/kairyaquest/modules/tutoring/router.py` (despacho das 3 novas ações em `/actions/{action_id}/confirm`)
- Modify: `src/kairyaquest/main.py` (registro da dependência real de avaliação para `tutoring` sem ciclo + handlers de erro)
- Modify: `src/kairyaquest/modules/tutoring/prompts/persona.pt-BR.md` e `persona.en.md`
- Create/Modify: `tests/unit/test_tutor_phase5_tools.py`, `tests/integration/test_tutor_phase5_tools.py`

**Interfaces:**
- Consumes: `TipoDeAcao` + Migration `0020` da Task 1; `Subject`/`SubjectPrerequisite` de `modules/subjects/models.py` (read-only); `registrar_evidencia`/`dividir_missao` de `modules/missions/service.py`.
- Produces:
  - Contratos JSON em `ActionRead.payload` e `ConfirmRead` (`mission`, `created_missions: list[MissionRead]`, `plan`, `evaluation: EvaluationSummaryRead | None`, `reward: RewardRead | None`).
  - Zero import de `evaluation` dentro de `tutoring` (`test_fronteira_dos_modulos.py` verde).

- [ ] **Step 1:** Escrever testes unitários e de integração cobrindo contexto `"subjects"` (até 20 matérias + `blocked_by_titles`), `split_mission` (sucesso 2..5 partes, bloqueio em concluída/ciclo/alheia/prazo expirado), `submit_activity` (sucesso, limite de evidência, bloqueio em alheia/estado inválido), `request_reward_evaluation` (sucesso retornando `evaluation` + `reward`, sem evidência, erro do provedor gravando falha sem transação aberta) e idempotência com `operation_id`.
- [ ] **Step 2:** Implementar `dividir_missao` em `missions/service.py`, contexto DAG + tools + prompts + Protocol `AvaliadorDeEntrega` em `tutoring/` e wiring em `main.py`.
- [ ] **Step 3:** Rodar `TMPDIR=/tmp uv run pytest tests/unit/test_fronteira_dos_modulos.py tests/unit/test_tutor* tests/integration/test_tutor*` + `uv run mypy src tests alembic`.

---

### Task 4 (Worker `pwa-mobile`): Offline-First Snapshots, Instalabilidade PWA, Wake Lock & Ergonomia Mobile (`390x844`)

**Files:**
- Modify: `frontend/public/manifest.webmanifest`
- Modify: `frontend/src/pwa/installController.ts` e `frontend/src/pwa/InstallNotice.tsx` (+ testes)
- Modify: `frontend/src/app/OfflineStatusBanner.tsx` (+ teste)
- Modify: `frontend/src/app/AppShell.tsx` (lazy `Campaigns`, `SessionsPage`, `NotFoundPage` + botão de reconectar/sync no banner)
- Create: `frontend/src/shared/hooks/useWakeLock.ts` e `useWakeLock.test.ts`
- Modify: `frontend/src/features/missions/useFocusTimer.ts` (integrar `useWakeLock`)
- Modify: `frontend/src/features/flashcards/ReviewSession.tsx` (integrar `useWakeLock` + barra de resposta ergonômica mobile `390x844`)
- Modify: `frontend/src/pages/Headquarters.tsx`, `frontend/src/features/campaigns/LanternTrail.tsx`, `frontend/src/features/subjects/useSubjects.ts`, `frontend/src/pages/Subjects.tsx`, `frontend/src/features/progression/useStudyJournal.ts`, `frontend/src/features/progression/StudyJournalPanel.tsx`, `frontend/src/pages/Journal.tsx` (integração de `saveSnapshot`/`loadSnapshot` + selo discreto offline `"Modo offline · salvo às HH:MM"`)
- Create: `frontend/src/shared/i18n/messages/phase5PwaMobile.pt-BR.ts` e `phase5PwaMobile.en.ts` (registrados em `catalog.ts` / `pt-BR.ts` / `en.ts`)

**Interfaces:**
- Consumes: `saveSnapshot`, `loadSnapshot` de `frontend/src/shared/storage/snapshotCache.ts` (Task 1).
- Produces:
  - `useWakeLock(active: boolean): void`
  - Snapshots offline nas 4 áreas (`headquarters`, `campaigns`, `subjects`, `journal`) com `data-testid="offline-snapshot-badge"`.
  - `OfflineStatusBanner` com botão `data-testid="offline-sync-retry"` (`min-h-11`).
  - `manifest.webmanifest` com `shortcuts`, `description`, `categories`, `display_override`.

- [ ] **Step 1:** Escrever testes unitários/componente falhando para `useWakeLock`, `InstallNotice` iOS hint, `OfflineStatusBanner` retry/sync, `ReviewSession` barra mobile, e leitura offline por snapshot em QG/Campanhas/Matérias/Diário.
- [ ] **Step 2:** Implementar todas as melhorias respeitando 100% `designLint.test.ts`, `tokens.css`, `min-h-11`, `prefers-reduced-motion` e `noCrossFeatureInternals.test.ts`.
- [ ] **Step 3:** Rodar `cd frontend && npx vitest run` (confirmando 100% V8) + `npm run lint` + `npx tsc -b`.

---

### Task 5 (Worker `tutor-fe-e2e`): Cartões das 3 Novas Tools no Chat + Testes E2E Mobile (`390x844`) & PWA Offline

**Files:**
- Modify: `frontend/src/features/tutoring/types.ts`
- Create: `frontend/src/features/tutoring/SplitMissionProposalCard.tsx` (+ `.test.tsx`)
- Create: `frontend/src/features/tutoring/SubmitActivityProposalCard.tsx` (+ `.test.tsx`)
- Create: `frontend/src/features/tutoring/RequestEvaluationProposalCard.tsx` (+ `.test.tsx`)
- Modify: `frontend/src/features/tutoring/TutorConversation.tsx`, `TutorPanel.tsx`, `useDecideAction.ts`, `shortcuts.ts`
- Create: `frontend/src/shared/i18n/messages/phase5TutorTools.pt-BR.ts` e `phase5TutorTools.en.ts`
- Create: `frontend/tests/e2e/phase5-pwa-mobile-tutor-tools.spec.ts`
- Modify: `frontend/tests/e2e/pwa.spec.ts` (shortcuts / snapshot offline)

**Interfaces:**
- Consumes: Contratos `ActionRead` e `ConfirmRead` da Task 3; `data-testid="offline-snapshot-badge"` e `data-testid="offline-sync-retry"` da Task 4.
- Produces: Cartões acessíveis e testados (`100%` V8) para `split_mission`, `submit_activity` e `request_reward_evaluation` + suíte E2E desktop + mobile (`390x844`) + `axe-core` (0 violações).

- [ ] **Step 1:** Implementar tipos, i18n (`pt-BR` e `en`) e os 3 componentes de cartão confirmável com cobertura V8 de `100%`, atualizando `TutorConversation` e `TutorPanel` para recarregar QG/missões/progresso após confirmação.
- [ ] **Step 2:** Escrever E2E Playwright cobrindo: leitura offline de QG/Campanhas/Matérias/Diário no viewport mobile `390x844`, `manifest.webmanifest` com `shortcuts`, Wake Lock / revisão mobile sem rolagem horizontal, confirmação das 3 novas ações da Kairya e auditoria `axe-core` com `0` violações.

---

## Fase 2 — Integração, Gate Completo, Revisões Independentes e Handoff

### Task 6: Integração, `make check`, Revisões e Documentação

- [ ] **Step 1:** Integrar os 4 workers do `/swarm` em `wt/fase5`, reconciliar i18n/barrel exports e atualizar `docs/ARCHITECTURE.md`, `DESIGN.md` e `docs/handoff/2026-12-07-fase5.md` (sem tocar em `docs/HANDOFF.md`).
- [ ] **Step 2:** Rodar gate completo `TMPDIR=/tmp make check` no worktree `wt/fase5` (100% backend/frontend, 0 `skip`, `check-proxy`, `check-e2e`, `check-secrets`, `check-wheel`, `check-handoff`).
- [ ] **Step 3:** Submeter a revisões independentes (`Gemini 4 Hydrogen High`, `workspace: "inherit"`): `/code-review`, `/design-critique` e `/security-review` até `Verdict: APPROVE` em todas.
- [ ] **Step 4:** Solicitar autorização explícita antes de commit/push/PR/merge e deploy em produção (`ssh stillon` com backup, preflight `0019 -> 0020`, `KAIRYAQUEST_EMAIL_ENABLED=true` via Resend ou Zoho Mail SMTP, e isolamento DNS preservado).
