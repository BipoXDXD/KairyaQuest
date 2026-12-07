# Fase 4 — Matérias (DAG), Diário de Estudo, Check-in Proativo e Cosméticos do Dojo — Especificação

Data: 07/12/2026. Base: `origin/main` (`ac0fa1b5`).
Estado: **aprovado pelo responsável (Abordagem A — mídia a custo zero, 4 frentes paralelas no `/swarm` após fundação sequencial; deploy unificado Fase 3 + Fase 4 em produção somente após aprovação explícita, merge e promoção no GHCR)**.

---

## 1. Intenção e Escopo

Esta fase fecha os pilares restantes do mapa do produto descrito no `README.md` (§§5–8) antes do deploy unificado em produção:

1. **Matérias & Árvore de Habilidades (`modules/subjects` + `/subjects`):** CRUD de matérias com grafo acíclico dirigido (DAG) de pré-requisitos persistido no PostgreSQL, bloqueio explícito contra ciclos e autorreferência, proteção contra marcar uma matéria como dominada enquanto houver pré-requisito ativo pendente, e vínculo opcional com missões e baralhos de flashcards.
2. **Diário de Estudo (`GET /api/progress/journal` + `/journal`):** linha do tempo unificada e paginada por cursor opaco reunindo sessões de foco fechadas, missões concluídas, avaliações, reagendamentos, conquistas e revisões SM-2 aplicadas, com filtros por tipo e janela (`7d`/`30d`/`90d`).
3. **Check-in Proativo da Kairya (`GET /api/tutoring/check-in` + `POST /api/tutoring/check-in/dismiss` + banner no QG):** avaliação 100% determinística ao abrir o app (sem custo de LLM), respeitando `reminders_paused` e janela silenciosa em `America/Sao_Paulo`, adaptando tom (`gentle`/`balanced`/`firm`) e oferecendo ações diretas ou dispensa diária.
4. **Cosméticos & Insígnias do Dojo (`GET/PATCH /api/progress/cosmetics` + painel em Conta + exibição no QG):** catálogo determinístico de 6 títulos e 6 emblemas SVG originais desbloqueados por nível/conquistas e equipáveis sem nunca inventar progresso.

---

## 2. Fronteiras de Módulos (Zero Novos Pares Mútuos)

- `subjects` -> `core`, `users.models`, `missions.models`, `flashcards.models` (unidirecional; ninguém importa `subjects` além de `main.py`, `alembic/env.py` e testes).
- `progression` -> mantém arestas existentes para `missions`, `flashcards`, `tutoring`, `users`; `journal` e `cosmetics` moram em `progression` (logo `users` nunca importa `progression`).
- `tutoring` -> ganha leitura unidirecional em `flashcards.models` para contar cartões vencidos no check-in (`flashcards` nunca importa `tutoring`).

---

## 3. Banco de Dados (`alembic/versions/0019_phase4_subjects_checkin_cosmetics.py`, `down_revision = "0018"`)

1. `subjects`: `id`, `user_id` (`FK users.id ON DELETE CASCADE`), `title` (`1..120`), `description` (`<= 500`), `mastery_state` (`not_started | studying | mastered`), `archived_at`, `created_at`, `updated_at`, `uq_subjects_user_id_id`, índice parcial `ix_subjects_user_active` (`WHERE archived_at IS NULL`).
2. `subject_prerequisites`: `user_id`, `subject_id`, `prerequisite_id`, PK `(subject_id, prerequisite_id)`, FKs compostas de dono para `subjects(user_id, id)` com `ON DELETE CASCADE`, `ck_subject_prerequisites_no_self` (`subject_id <> prerequisite_id`), `ix_subject_prerequisites_user_prereq`.
3. `subject_links`: `id`, `user_id`, `subject_id`, `mission_id`, `deck_id`, `created_at`, FKs compostas de dono para `subjects`, `missions`, `flashcard_decks` com `ON DELETE CASCADE`, `ck_subject_links_exactly_one_target` (`(mission_id IS NULL) <> (deck_id IS NULL)`), índices únicos parciais `uq_subject_links_subject_mission` e `uq_subject_links_subject_deck`, `ix_subject_links_user_subject`.
4. `user_checkin_dismissals`: `user_id` (`FK users.id ON DELETE CASCADE`), `civil_date` (`Date`), `dismissed_at` (`DateTime(timezone=True)`), PK `(user_id, civil_date)`.
5. `user_cosmetic_loadouts`: `user_id` PK (`FK users.id ON DELETE CASCADE`), `equipped_title_code` (`Text NULL`), `equipped_emblem_code` (`Text NULL`), `updated_at`, `CHECK`s fechados para os 6 títulos e 6 emblemas.

---

## 4. Navegação, UI/UX e Mídia

- **Rotas:** `/subjects` e `/journal` adicionadas em `routes.ts` e `safeReturnPath`.
- **Navegação responsiva:** desktop (`lg:`) exibe as 7 áreas no rail lateral; mobile (`390x844`) mantém `mobile-bottom-nav` em `grid-cols-5` (`QG`, `Campanhas`, `Matérias`, `Flashcards`, `Diário`) e links diretos de `Rascunhos` (`nav-drafts`) e `Conta` (`nav-sessions`) no cabeçalho do `<nav>`, preservando todos os `data-testid="nav-*"` acessíveis (`min-h-11`), zero rolagem horizontal e zero quebra nos E2E.
- **Mídia:** custo zero (6 emblemas SVG originais com `currentColor`/tokens semânticos em `CosmeticEmblem.tsx`, sem novas imagens nem áudios pagos).

---

## 5. Gate Não Negociável

- `TMPDIR=/tmp make check` 100% verde (`check-handoff`, `check-supply-chain-npm`, `check-web` 100% V8, `check-api` 100% Stmts+Branches, `check-proxy`, `check-e2e` 0 `skip` + `axe-core` desktop/mobile, `check-secrets`, `check-wheel`).
- `/code-review`, `/design-critique` e `/security-review` independentes com `Verdict: APPROVE`.
