# Estudo Ativo, Elevação UX, Mídia e Observabilidade — Especificação

Data: 06/12/2026. Base: `origin/main` (`659e25ee`).
Estado: **desenho e abordagem aprovados pelo responsável (Abordagem A — 19 subtasks nas Ondas 0, 1 e 2; merge e publish GHCR autorizados após revisão independente e gates verdes sem `skip`)**.

---

## 1. Visão Geral e Decisões Confirmadas

Esta fase amplia o KairyaQuest sobre os quatro pilares aprovados no `/grill-me`:

1. **Produto & Estudo Ativo (`B1` + `F1`):**
   - **Criação manual de missão avulsa no QG:** formulário conectado a `POST /api/missions` já existente, com rascunho local em IndexedDB isolado por `accountId:epoch`, `Idempotency-Key` estável e espelho dos limites de negócio (1–1440 min, prazo até 365 dias).
   - **Sessões de foco / timer real por missão (pendência 111):** tabela `mission_focus_sessions` autoritativa no PostgreSQL (Migration `0017_focus_sessions.py`), abertura automática no início da missão, fechamento automático na conclusão e controle idempotente via `POST /api/missions/{mission_id}/focus/pause` e `/focus/resume`, alimentando cronômetro ao vivo sem perda em recarga.
   - **Resumo analítico de estudo & retenção:** endpoint `GET /api/progress/summary` (somente leitura, `Cache-Control: private, no-store`, importação unidirecional `progression -> flashcards` para manter `test_fronteira_dos_modulos.py` verde) + painel visual no QG/Campanhas com tempo líquido focado (7d/30d), missões concluídas (7d/30d), sequência atual (`streak`), cartões vencidos (`flashcards_due`), revisões recentes (`flashcards_reviewed_7d`) e retenção em 30 dias (`flashcards_retention_rate`).
   - **Perfil e segurança em Conta:** `PATCH /api/me` ampliado para editar `display_name` (1..80 trimmed, sem caracteres de controle) e/ou `locale` (ao menos 1 campo, `extra="forbid"` -> `400 campo_desconhecido`), além de `POST /api/auth/password/change` autenticado com CSRF + rate-limit `auth_abuse`, conferência da senha atual, validação de nova senha (`15..128` diferente da atual), rotação de `security_generation`, revogação de todas as demais sessões e rotação do CSRF da sessão corrente.

2. **Elevação Visual & UX (`F2` + `DESIGN.md`):**
   - Guiada por referências reais do **Mobbin**, preservando 100% da identidade *dojo-biblioteca ao anoitecer* (`frontend/src/styles/tokens.css` e `base.css`) e todas as regras de `designLint.test.ts` e WCAG 2.2 AA (`axe-core` zero violações em desktop e mobile `390x844`).
   - Alvos principais: navegação global (`AppShell` + `SideNav` mobile/desktop com contagem de revisões devidas), `Headquarters`, `DraftsHub`, e área/revisão de `Flashcards` (`Pages/Flashcards.tsx` + `ReviewSession.tsx`).

3. **Mídia, Vozes da Kairya & 3D (`M1`):**
   - **Arte 2D (`GPT Image 2.5` ou `Nano Banana Pro 2K`, <= 2K, nunca 4K, WebP <= 200 KB sem metadados + registro em `docs/ART.md`):** `frontend/public/art/scenes/flashcards.webp` (1600×900) e `frontend/public/art/empty/flashcards.webp` (1600×1600).
   - **Vozes e SFX (`elevenlabs` `eleven_v4` nas vozes salvas `Kairya PT` `ammaQj63LoLEE4PB1dxU` / `Kairya EN` `nDPrY1ROoHMmgN9arroD`, fallback autorizado `higgsfield` + `scripts/encode-audio.sh` + registro em `docs/AUDIO.md`):** 4 falas PT-BR + 4 EN (`focus_paused_1`, `focus_resumed_1`, `flashcards_done_1`, `flashcards_done_2`) e 2 SFX (`card_flip.mp3`, `focus_chime.mp3`).
   - **Lanterna de Foco 3D (`hi3d-studio` v3.0 Ultra + Blender headless a custo zero):** ativo otimizado e frame/turntable leve (`frontend/public/art/focus/lantern-still.webp` + animação respeitando `prefers-reduced-motion` e orçamento <= 200 KB).

4. **Observabilidade, Hardening & Preparação de Produção (`B2`):**
   - `KAIRYAQUEST_LOG_FORMAT=text|json` (padrão `text` local; `json` no `docker/api.Dockerfile`), `core/request_context.py` (`request_id`, `entry_point`), middleware HTTP `X-Request-ID` (aceita `^[A-Za-z0-9._-]{1,64}$`, senão gera UUID4; nunca registra PII/segredos/query string), `pool_timeout` explícito em `core/database.py` (pendência 193), eventos estruturados em `ai_usage`/`groq_provider` e `email_worker`.
   - `docker/nginx.conf` com CSP estrita e `Permissions-Policy` validados por `tests/proxy/probe.py` (`make check-proxy`), mais `compose.prod.yaml` hardened (`cap_drop: [ALL]`, `no-new-privileges`, limites, healthchecks) e `docs/deploy/production.md` (runbook VPS/Traefik/Cloudflare/TLS/backups/rollback).

---

## 2. Contratos Compartilhados Fechados na Fundação

### 2.1 Banco de Dados (`alembic/versions/0017_focus_sessions.py`, `down_revision = "0016_flashcards"`)

Tabela `mission_focus_sessions`:
- `id`: `Integer` PK autoincrement
- `mission_id`: `Integer` `FK missions.id ON DELETE CASCADE`, `nullable=False`
- `user_id`: `Integer` `FK users.id ON DELETE CASCADE`, `nullable=False`
- `started_at`: `DateTime(timezone=True)`, `nullable=False`
- `ended_at`: `DateTime(timezone=True)`, `nullable=True`
- `CHECK (ended_at IS NULL OR ended_at >= started_at)` (`ck_mission_focus_sessions_interval`)
- Índice único parcial `uq_mission_focus_sessions_one_open` em `(mission_id) WHERE ended_at IS NULL`
- Índice composto `ix_mission_focus_sessions_user_started_at` em `(user_id, started_at)`

### 2.2 API HTTP (Contratos Novos e Aditivos)

- `FocusStateRead` (aninhado no campo `focus` de `MissionRead` e `MissionCompletionRead`):
  - `state`: `"idle" | "running" | "paused" | "completed"`
  - `accumulated_seconds`: `int` (>= 0; soma de segmentos fechados truncados em segundos inteiros)
  - `active_started_at`: `datetime | None` (`started_at` em UTC do segmento aberto quando `state == "running"`)
- `POST /api/missions/{mission_id}/focus/pause` e `POST /api/missions/{mission_id}/focus/resume` (`dependencies=[Depends(require_auth_csrf)]`, body `MissionFocusCommand { operation_id: UUID }`, resposta `200 MissionRead`, idempotência via `MissionOperation`).
- `GET /api/progress/summary` (leitura autenticada, `Cache-Control: private, no-store`) -> `ProgressSummaryRead`:
  - `focus_seconds_7d: int`
  - `focus_seconds_30d: int`
  - `missions_completed_7d: int`
  - `missions_completed_30d: int`
  - `streak: int`
  - `flashcards_due: int`
  - `flashcards_reviewed_7d: int`
  - `flashcards_retention_rate: float | None` (0.0..1.0 em 30d; `null` quando 0 revisões)
- `PATCH /api/me` (`MeUpdate`):
  - `locale: Idioma | None = None`
  - `display_name: TextoPersistivel | None = None` (1..80 após `.strip()`, erro se vazio; `@model_validator` recusa payload sem nenhum dos dois campos)
  - `extra="forbid"` -> `400 campo_desconhecido` via `RotaQueRecusaCampoExtra`
- `POST /api/auth/password/change` (`dependencies=[Depends(require_auth_csrf)]`, rate-limit por conta + origem em `auth_abuse`):
  - Entrada (`ChangePassword`): `current_password: Password`, `new_password: Password` (`15..128`, diferente de `current_password`)
  - Saída (`PasswordChangeRead`, `Cache-Control: private, no-store`): `{ "status": "ok", "revoked_sessions": int, "csrf_token": str }`

### 2.3 Observabilidade & Headers HTTP

- `KAIRYAQUEST_LOG_FORMAT`: `"text" | "json"` (default `"text"`).
- `KAIRYAQUEST_DATABASE_POOL_TIMEOUT_SECONDS`: inteiro positivo (default `10`).
- Middleware `X-Request-ID`: valida `^[A-Za-z0-9._-]{1,64}$`; se ausente ou inválido gera `uuid4().hex`; propaga no `ContextVar` e ecoa no header `X-Request-ID`.
- Nginx (`docker/nginx.conf`):
  - `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`
  - `Permissions-Policy`: `camera=(), microphone=(), geolocation=(), payment=(), usb=()`

---

## 3. Restrições Não Negociáveis

- Cobertura **100,00%** (backend `pytest --cov` statements+branches e frontend `vitest --coverage` V8), zero `skip`, `ruff`/`mypy`/`eslint`/`prettier`/`tsc`/`designLint.test.ts`/`test_fronteira_dos_modulos.py`/`check-proxy`/`check-e2e`/`check-secrets`/`check-wheel`/`check-handoff` todos verdes.
- `docs/HANDOFF.md` intocado durante a branch (handoffs da execução ficam em `.superpowers/sdd/` ou `docs/handoff/`).
- Zero `git commit --no-verify`, zero `SKIP`, zero PII/segredos em logs ou artefatos.
