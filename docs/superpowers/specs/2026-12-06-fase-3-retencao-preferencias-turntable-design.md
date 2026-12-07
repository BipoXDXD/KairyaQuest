# Fase 3 — Retenção SM-2, Flashcards CRUD & Import/Export Seguro, Preferências da Kairya e Turntable 3D Real — Especificação

Data: 06/12/2026. Base: `origin/main` (`cec3786bb2639ba1f930c2809ae63baeb0b8f798`).
Estado: **aprovado pelo responsável (Abordagem A — Fase 3 Completa em 4 frentes paralelas no `/swarm`; merge e publicação no GHCR autorizados após `/code-review`, `/design-critique`, `/security-review` e `make check` 100% verde sem `skip`)**.

---

## 1. Intenção e Por Quê

A Fase 2 fechou sessões de foco persistidas, resumo semanal, perfil/senha, observabilidade JSON e CSP estrita. Restavam quatro lacunas centrais para consolidar a autonomia de estudo e o fechamento visual da personagem:

1. **Visibilidade longitudinal de retenção SM-2:** o resumo de 7d/30d mostrava agregados, mas não permitia enxergar consistência dia a dia (heatmap 30d/90d), carga futura de revisões (próximos 7 dias) nem quais baralhos estão perdendo retenção.
2. **Ciclo completo de baralhos e portabilidade segura:** o usuário podia criar baralhos/cartões e baixar snapshot offline, mas não podia renomear ou arquivar baralhos/cartões nem importar/exportar material em JSON ou TSV/CSV (Anki) com proteção contra CSV formula injection.
3. **Preferências de cobrança da Kairya e resiliência de sessão (`README.md §5 & §8`):** faltava persistir intensidade das cobranças, pausa sem perda de progresso e janela silenciosa em `America/Sao_Paulo`, alimentar o contexto da tutora no Groq Free e blindar o shell com `ErrorBoundary` global e indicador discreto de status offline/sincronização.
4. **Turntable 3D real da Kairya (Issue `#208` / `#174`) e novas falas:** o componente `KairyaTurntable`, botão de pausa WCAG 2.2.2 e scripts locais (`scripts/kairya_turntable.py`, `scripts/encode-turntable.sh`) estavam prontos na `main` aguardando o modelo 3D real da personagem.

---

## 2. Abordagens Consideradas

- **Abordagem A (Escolhida — Fase 3 Completa):** 4 frentes independentes em paralelo no `/swarm` (Analytics SM-2 + Heatmap/Previsão; CRUD + Import/Export seguro JSON/TSV/CSV; Preferências de cobrança da Kairya + ErrorBoundary/status offline; Turntable 3D real `#208/#174` + 4 falas ElevenLabs). *Trade-off:* PR mais amplo, mitigado por fundação sequencial (Migration `0018`), posse disjunta de arquivos por worker e três revisões independentes (`/code-review`, `/design-critique`, `/security-review`).
- **Abordagem B (Somente Estudo & Retenção, sem 3D/mídia):** menor risco operacional, mas deixaria `#208/#174` novamente adiado mesmo com o pipeline Blender + VP9 pronto.
- **Abordagem C (Somente Produto Conversacional & 3D):** entregaria preferências e turntable, mas deixaria o fluxo de flashcards incompleto sem arquivamento nem import/export.

---

## 3. Contratos Compartilhados

### 3.1 Banco de Dados (`alembic/versions/0018_phase3_prefs_and_deck_archive.py`, `down_revision = "0017_focus_sessions"`)

1. **Tabela `user_coaching_preferences`:**
   - `user_id`: `Integer` PK, `FK users.id ON DELETE CASCADE`
   - `intensity`: `Text NOT NULL DEFAULT 'balanced'`, `CHECK (intensity IN ('gentle', 'balanced', 'firm'))` (`ck_user_coaching_preferences_intensity`)
   - `reminders_paused`: `Boolean NOT NULL DEFAULT false`
   - `quiet_start_hour`: `Integer NULL`, `CHECK (quiet_start_hour IS NULL OR quiet_start_hour BETWEEN 0 AND 23)` (`ck_user_coaching_preferences_quiet_start`)
   - `quiet_end_hour`: `Integer NULL`, `CHECK (quiet_end_hour IS NULL OR quiet_end_hour BETWEEN 0 AND 23)` (`ck_user_coaching_preferences_quiet_end`)
   - `CHECK ((quiet_start_hour IS NULL) = (quiet_end_hour IS NULL))` (`ck_user_coaching_preferences_quiet_pair`)
   - `CHECK (quiet_start_hour IS NULL OR quiet_start_hour <> quiet_end_hour)` (`ck_user_coaching_preferences_quiet_non_empty`)
   - `updated_at`: `DateTime(timezone=True) NOT NULL DEFAULT now()`

2. **Soft-archive em Flashcards (preservando recibos de `flashcard_reviews`):**
   - `flashcard_decks.archived_at`: `DateTime(timezone=True) NULL`
   - `flashcards.archived_at`: `DateTime(timezone=True) NULL`
   - `ck_flashcard_operations_kind`: atualizado para `kind IN ('create_deck', 'create_cards', 'import_deck')`.

3. **Índices parciais para analytics e listagens ativas:**
   - `ix_flashcard_reviews_user_applied_effective_at` em `flashcard_reviews (user_id, effective_at) WHERE status = 'applied' AND effective_at IS NOT NULL`
   - `ix_flashcards_user_active_due_at` em `flashcards (user_id, due_at) WHERE archived_at IS NULL`
   - `ix_flashcard_decks_user_active_id` em `flashcard_decks (user_id, id) WHERE archived_at IS NULL`

### 3.2 Contratos HTTP

1. **Analytics SM-2 (`GET /api/progress/analytics?days=30|90`, `Cache-Control: private, no-store`):**
   - `window_days`: `30 | 90` (default `30`, outros valores `422`)
   - `timezone`: `"America/Sao_Paulo"`
   - `daily_activity`: lista contígua de `window_days` dias encerrando hoje em `America/Sao_Paulo`: `{ date, focus_seconds, missions_completed, flashcards_reviewed, intensity_level (0..4) }`. Segmentos de foco cruzando meia-noite são repartidos entre os dias civis correspondentes.
   - `due_forecast_7d`: 7 dias `[hoje..hoje+6]` em `America/Sao_Paulo` (`due_count` de cartões ativos em baralhos ativos; dia 0 inclui atrasados `due_at <= fim_de_hoje`).
   - `deck_retention`: baralhos ativos do usuário com `{ deck_id, deck_title, card_count, due_count, reviewed_30d, retention_rate_30d }`, ordenados por menor retenção (`None` por último), maior `due_count`, `deck_id` asc.
   - Fronteira estritamente unidirecional: `progression -> flashcards` e `progression -> missions`.

2. **Flashcards CRUD & Import/Export Seguro:**
   - `PATCH /api/flashcards/decks/{deck_id}` (`require_auth_csrf`, `DeckPatch { title, expected_content_version }`) -> `200 DeckRead` (`404` se inexistente/alheio/arquivado; `409` se versão divergir).
   - `DELETE /api/flashcards/decks/{deck_id}` (`require_auth_csrf`) -> soft-archive do baralho e de seus cartões ativos (bump `content_version`), `200 DeckArchiveRead { id, archived_at }`.
   - `DELETE /api/flashcards/cards/{card_id}` (`require_auth_csrf`) -> soft-archive do cartão (bump `content_version`), `200 CardArchiveRead { id, deck_id, archived_at }`.
   - `list_decks`, `create_cards`, `update_card`, `download_deck` ignoram/404 `archived_at IS NOT NULL`; `sync_reviews` retorna recibo `status="conflict", reason="content_changed"` para cartão ou baralho arquivado.
   - `GET /api/flashcards/decks/{deck_id}/export?format=json|tsv|csv` (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Disposition: attachment; filename="deck-<id>.<ext>"`):
     - `json`: `{ schema_version: 1, exported_at, title, cards: [{ question, answer, subject }] }` (zero `user_id`/`account_id`/SM-2).
     - `tsv`/`csv`: UTF-8 (`question`, `answer`, `subject`) com neutralização anti-CSV-injection prefixando `'` em células cujo texto bruto ou após `lstrip(" \t\r\n")` comece com `=`, `+`, `-`, `@`, `\t`, `\r`.
   - `POST /api/flashcards/decks/import` (`require_auth_csrf`, `201 DeckImportRead { operation_id, deck, imported_count, card_ids }`):
     - `DeckImportRequest { operation_id, format ("json"|"tsv"|"csv"), title?, default_subject?, payload (1..262144 chars) }`.
     - Rejeita NUL (`\x00`), formato inválido, 0 ou >100 cartões (`422`), valida cada cartão com `CardInput`, idempotente por `(user_id, operation_id)` com `kind="import_deck"`.

3. **Preferências de Cobrança da Kairya:**
   - `GET /api/me/preferences` (`Cache-Control: private, no-store`) -> `CoachingPreferencesRead { intensity, reminders_paused, quiet_start_hour, quiet_end_hour, is_quiet_now, updated_at }`.
   - `PATCH /api/me/preferences` (`require_auth_csrf`, `RotaQueRecusaCampoExtra` -> `400 campo_desconhecido`) -> `CoachingPreferencesUpdate` (`extra="forbid"`, validação de paridade e não-igualdade da janela silenciosa) -> upsert atômico `200 CoachingPreferencesRead`.
   - Injeção read-only `"coaching_preferences": { intensity, reminders_paused, quiet_hours_active }` no JSON de `tutoring/context.py` (`tutoring -> users`, estritamente unidirecional).

### 3.3 Mídia, 3D e Áudio

- **Turntable 3D da Kairya (`#208/#174`):** malha 3D gerada a partir de `frontend/public/art/kairya/portrait.webp` via `hi3d-studio` v3.0 Ultra OAuth (fallback `tripo-studio`), render de 72 quadros em Blender headless (`scripts/kairya_turntable.py`) e codificação via `scripts/encode-turntable.sh` em `frontend/public/art/kairya/turntable.webm` (<= 1,5 MiB) e `frontend/public/art/kairya/turntable.webp` (<= 200 KiB, sem metadados). `TURNTABLE` ativado em `frontend/src/features/kairya/turntable.ts`.
- **4 falas ElevenLabs (`eleven_v4`):** `deck_imported_1` e `prefs_saved_1` em `pt-BR` (`ammaQj63LoLEE4PB1dxU`) e `en` (`nDPrY1ROoHMmgN9arroD`), codificadas via `scripts/encode-audio.sh` e registradas em `docs/AUDIO.md`, `events.ts`, `lines.ts` e catálogos i18n.

---

## 4. Restrições Não Negociáveis

- Cobertura **100,00%** (backend Stmts+Branches e frontend V8 Stmts/Branch/Funcs/Lines), **0 `skip`**, **0 violações `axe-core`** em desktop e mobile (`390x844`).
- `test_fronteira_dos_modulos.py`, `designLint.test.ts`, `check-proxy`, `check-e2e`, `check-secrets`, `check-wheel`, `check-handoff` todos verdes.
- `docs/HANDOFF.md` intocado; zero `--no-verify`, zero `SKIP`, zero PII/segredos em logs ou artefatos.
- Aprovação explícita de `/code-review`, `/design-critique` e `/security-review` antes do merge e promoção no GHCR.
