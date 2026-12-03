# Kairya Conectada ao Ciclo e Campanhas (Opção A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Execute strictly inside an isolated worktree (`scripts/novo-worktree.sh kairya-ciclo-campanhas`), created from `origin/main` **after PR 1 (`wt/groq-free`) is merged**. Do not run `git commit`, `git push`, or merge without explicit authorization from the project owner (`AGENTS.md` §2).
>
> **Parallelization note:** Tasks 1 and 2 form the sequential DB/domain foundation (run sequentially by one implementer). After Task 2 (and Task 5 TS contracts/i18n) are merged in the branch foundation, independent fronts — **Backend** (Tasks 3–4) and **Frontend** (Tasks 6 and 7 in parallel, then Task 8 wiring `PlanProposalCard` + `ActionRead`, then Task 9 integration) — can run cleanly without file conflicts (e.g., via `/swarm` with `workspace: "share"` for authors and `inherit` for reviewers), finishing with Task 10 (E2E + Playwright + audit + gate).

**Goal:** Conectar a tutora Kairya ao ciclo diário e à área de Campanhas com contexto completo (mantendo baú fechado na API), ferramenta `propose_plan` com criação e replanejamento parcial seguro, 5 atalhos rápidos com proteção de rascunho, cartão semanal consolidado (`PlanProposalCard`), `TutorPanel` e `KairyaBubble` únicos contínuos entre Quartel-General e Campanhas e resumo de sequência na `LanternTrail`.

**Architecture:** Reaproveita 1:1 `WeeklyPlan` e `Mission` existentes sem tabelas paralelas, adicionando `plan_id` em `tutor_actions` (migration `0012`) e `propose_plan` usando o schema estrito de `PlanCreate`. No replanejamento parcial, `_completar` normaliza o snapshot gravado com os dados reais do banco para dias `<= hoje` e especial não-`PENDENTE`, e `confirmar_acao` usa `replanejar_plano` sob trava global (`tutor_actions -> weekly_plans -> missions`). No frontend, `CurrentPlanRead` recebe `streak` e `days_to_milestone` aditivos (preservando `GET /api/cycle = 1`), e `App.tsx` orquestra o `<main>` único com `<KairyaBubble />`, `<TutorPanel />` e `<Headquarters>` / `<Campaigns>` como seções irmãs.

**Tech Stack:** Python 3.14, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 18, Pydantic v2, React 19, TypeScript estrito, Tailwind CSS, shadcn/ui, Vitest (100% coverage), Playwright + axe-core.

**Spec:** [.superpowers/sdd/2026-12-02-groq-e-campanhas/2026-12-02-kairya-ciclo-campanhas-design.md](.superpowers/sdd/2026-12-02-groq-e-campanhas/2026-12-02-kairya-ciclo-campanhas-design.md)

---

## Global Constraints

- Mapeamento 1:1 para `WeeklyPlan` e `Mission`; nenhuma tabela paralela de campanha.
- Replanejamento parcial seguro (`replanejar_plano`): altera apenas diárias futuras `PENDENTE` (`day > hoje`) e `ESPECIAL` `PENDENTE`; preserva integralmente `day <= hoje`, diárias/especial `!= PENDENTE`, `WeeklyPlan.created_at`, evidências, avaliações e XP; levanta `PlanoNaoReplanejavelError` (`409` / `plano_nao_replanejavel`) se nada estiver editável.
- Decisão 1 confirmada: `_completar` normaliza `TutorAction.payload` sobrescrevendo slots preservados (`day <= hoje` ou `state != PENDENTE`, especial `!= PENDENTE`) com os valores reais atuais do banco e grava `CAMPOS_DO_RETRATO_DO_PLANO = ("mode", "preserved_days", "special_preserved")`.
- Baú fechado (C11 / B3(b)): `GET /api/plans/current` e `GET /api/cycle` continuam omitindo dias futuros (`mission = null`); contexto interno (`Turno.contexto["cycle"]`) envia `daily_today`, `special`, `weekly_plans: {"current": ..., "next": ...}` completos com flag `editable`.
- Decisão 2 confirmada: `CurrentPlanRead` (`GET /api/plans/current`) adiciona `streak: int` e `days_to_milestone: int` (sem consulta extra quando há plano — mantendo `CONSULTAS_DA_TRILHA = 6` — e sem requisição extra a `/api/cycle`); `App.tsx` orquestra `<main>` único com `<KairyaBubble />` única e `<TutorPanel />` único contínuo entre áreas.
- Paridade estrita com `POST /api/plans`: `PlanCreate` (textos `1..500`, `days` len 7, `difficulty` `1..5`, `bonus` com dificuldade máxima derivada, `estimated_minutes` `1..1440`, janela semana atual ou próxima, `extra="forbid"`).
- Invariante dos prompts (`test_tutoring_persona.py`, `test_prompts_concordancia.py`): `6. Sempre` / `6. Always` permanece seção `"6"` e as 3 últimas seções permanecem `["4", "5", "6"]`; regras de ciclo e `propose_plan` ficam dentro da seção `"4"`.
- Gate `make check` 100% verde: zero violações em `test_fronteira_dos_modulos.py`, `noCrossFeatureInternals.test.ts`, `designLint.test.ts`, `tokens.test.ts` e `impeccable detect --json`; `min-h-11` (`44px`), `tokens.css` estrito, zero `transition: all`, cobertura 100% Python branch + Vitest, e zero edições diretas em `docs/HANDOFF.md`.

## Review Focus

1. Semana ativa no domingo com `ESPECIAL` em `EM_ANDAMENTO` ou `CONCLUIDA` (zero slots editáveis) → `_completar` recusa com `falhou`/`proposta_invalida`; se a especial mudou para `EM_ANDAMENTO` entre proposta e clique em Confirmar, `confirmar_acao` grava `FALHOU` + `plano_nao_replanejavel` (`409`) sem tocar nas missões (Tasks 2 e 4).
2. Criação manual via `WeekPlanForm` entre a proposta (`mode: "create"`) e a confirmação da Kairya → `confirmar_acao` detecta o `WeeklyPlan` existente sob transação e aplica `replanejar_plano` preservando `day <= hoje` e `ESPECIAL != PENDENTE` (Task 4).
3. Relógio vira domingo → segunda entre proposta e confirmação (`semana_encerrada`), ou `week_start` cai além da próxima semana (`semana_distante`) → `confirmar_acao` grava `FALHOU` com `error_code` correspondente e responde `409`; frontend mapeia ambos para `invalidated` (`RECORDS=true`) (Tasks 4 e 5).
4. Clique em qualquer um dos 5 atalhos com texto próprio no rascunho vs. vazio vs. texto igual a outro atalho → substitui quando vazio ou igual a outro atalho; anexa `\n${text}` quando há texto próprio; sempre foca `<textarea>` sem submeter (Task 7).
5. Troca de aba Quartel-General ↔ Campanhas com stream ativo / rascunho / bolha aberta → `TutorPanel` e `KairyaBubble` permanecem singulares (`role="status"` único, voz cortada sem replay), `Campaigns` tem `area-main--fab-clearance` e entrar em Campanhas não dispara `GET /api/cycle` (Tasks 6 e 9).

## File Structure

- **Criar (Backend & Testes):**
  - `alembic/versions/0012_propor_plano.py` — coluna `plan_id`, índice `ix_tutor_actions_plan_id`, constraints `ck_tutor_actions_kind` e `ck_tutor_actions_alvo_quando_executada`.
  - `tests/integration/test_propor_plano_migration.py` — upgrade, constraint de `executada`, proteção anti-delete de plano referenciado e recusa no downgrade.
  - `tests/integration/test_tutoring_plan_proposal.py` — fluxo ponta a ponta de serviço/API de `propose_plan` (criação, replanejamento parcial, snapshot fiel, corrida com `WeekPlanForm`, falhas gravadas `409`, idempotência por `operation_id`).
- **Criar (Frontend & E2E):**
  - `frontend/src/features/tutoring/PlanProposalCard.tsx` e `frontend/src/features/tutoring/PlanProposalCard.test.tsx` — cartão semanal consolidado e testes unitários completos.
  - `frontend/tests/e2e/kairya-campaigns.spec.ts` — E2E Playwright + axe-core (`propose_plan`, replanejamento, 5 atalhos, navegação pós-confirmação, persistência entre abas em desktop e mobile `390x844`).
- **Modificar (Backend):**
  - `src/kairyaquest/core/errors.py`, `src/kairyaquest/main.py`
  - `src/kairyaquest/modules/missions/cycle_service.py`, `src/kairyaquest/modules/missions/cycle_schemas.py`, `src/kairyaquest/modules/missions/cycle_router.py`
  - `src/kairyaquest/modules/tutoring/domain.py`, `src/kairyaquest/modules/tutoring/models.py`, `src/kairyaquest/modules/tutoring/tool_definitions.py`, `src/kairyaquest/modules/tutoring/groq_provider.py`, `src/kairyaquest/modules/tutoring/context.py`, `src/kairyaquest/modules/tutoring/service.py`, `src/kairyaquest/modules/tutoring/schemas.py`, `src/kairyaquest/modules/tutoring/router.py`, `src/kairyaquest/modules/tutoring/prompts/persona.pt-BR.md`, `src/kairyaquest/modules/tutoring/prompts/persona.en.md`
  - Testes backend impactados: `test_cycle_service.py`, `test_cycle_api.py`, `test_plans_leitura_consultas.py`, `test_tutoring_context.py`, `test_tutoring_persona.py`, `test_prompts_concordancia.py`, `test_groq_provider.py`, `test_tutoring_domain.py`, `test_tutoring_service.py`, `test_tutoring_api.py`, `test_ordem_global_das_travas.py`.
- **Modificar (Frontend & E2E & Docs):**
  - `frontend/src/features/campaigns/{types.ts, useCurrentPlan.ts, LanternTrail.tsx, index.ts}` + testes (`useCurrentPlan.test.tsx`, `LanternTrail.test.tsx`, `LanternTrail.createPlan.test.tsx`, `App.test.tsx` fixtures)
  - `frontend/src/shared/i18n/messages/{pt-BR.ts, en.ts}` + `catalog.test.ts` se houver
  - `frontend/src/features/tutoring/{types.ts, actionFailure.ts, TutorConversation.tsx, ProposalCard.tsx, DecisionControls.tsx, TutorPanel.tsx}` + testes correspondentes
  - `frontend/src/pages/{Headquarters.tsx, Campaigns.tsx, Headquarters.test.tsx, Campaigns.test.tsx}`, `frontend/src/{App.tsx, App.test.tsx}`
  - `frontend/tests/e2e/{layoutData.ts, layout.spec.ts, cycle.spec.ts, cycle-focus.spec.ts, axe-transitorios.spec.ts, navigation.spec.ts}`
  - `docs/superpowers/specs/2026-12-02-kairya-ciclo-campanhas-design.md`, `docs/superpowers/plans/2026-12-02-kairya-ciclo-campanhas-plan.md`, `docs/handoff/2026-12-02-kairya-ciclo-campanhas.md`, `docs/ARCHITECTURE.md`, `README.md`.

---

### Task 1: Migration `0012_propor_plano.py`, `TutorAction.plan_id` e `TipoDeAcao.PROPOR_PLANO`

**Files:**
- Create: `alembic/versions/0012_propor_plano.py`, `tests/integration/test_propor_plano_migration.py`
- Modify: `src/kairyaquest/modules/tutoring/domain.py:47-107`, `src/kairyaquest/modules/tutoring/models.py:109-147`
- Test: `tests/integration/test_migrations.py`, `tests/integration/test_paridade_geral_do_esquema.py`, `tests/integration/test_migracoes_offline.py`

**Interfaces:**
- `TipoDeAcao.PROPOR_PLANO = "propose_plan"`
- Em `tutoring/domain.py`: `SEMANA_ENCERRADA = "semana_encerrada"`, `SEMANA_DISTANTE = "semana_distante"`, `PLANO_NAO_REPLANEJAVEL = "plano_nao_replanejavel"`
- `TutorAction.plan_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("weekly_plans.id"), default=None)`
- Constraints de `tutor_actions`: `ck_tutor_actions_kind` (`create_mission`, `reschedule_mission`, `propose_plan`), `ck_tutor_actions_alvo_quando_executada`, índice `ix_tutor_actions_plan_id`.

- [ ] **Step 1: Escrever teste de migração e modelo em `tests/integration/test_propor_plano_migration.py`**

Testar:
1. `TutorAction(kind=TipoDeAcao.PROPOR_PLANO, state=EstadoDaAcao.PROPOSTA, payload={}, plan_id=None, mission_id=None)` persiste.
2. `EstadoDaAcao.EXECUTADA` com `PROPOR_PLANO` exige `plan_id IS NOT NULL AND mission_id IS NULL` (recusa `IntegrityError` com `plan_id=None` ou ambos preenchidos).
3. `EstadoDaAcao.EXECUTADA` com `CRIAR_MISSAO`/`REAGENDAR_MISSAO` continua exigindo `mission_id IS NOT NULL AND plan_id IS NULL`.
4. Tentar deletar o `WeeklyPlan` referenciado por `TutorAction.plan_id` levanta `IntegrityError` (sem `ondelete="CASCADE"`).
5. `alembic downgrade 0011_idempotency_keys` passa em banco vazio e recusa com `RuntimeError` quando existe `TutorAction` com `kind = 'propose_plan'` ou `plan_id IS NOT NULL`.

- [ ] **Step 2: Rodar os testes para confirmar falha**

Run: `uv run pytest tests/integration/test_propor_plano_migration.py tests/integration/test_paridade_geral_do_esquema.py -q`
Expected: FAIL.

- [ ] **Step 3: Implementar `domain.py`, `models.py` e `0012_propor_plano.py`**

1. Adicionar `PROPOR_PLANO = "propose_plan"` em `TipoDeAcao` e as 3 constantes `SEMANA_ENCERRADA`, `SEMANA_DISTANTE`, `PLANO_NAO_REPLANEJAVEL` em `tutoring/domain.py`.
2. Atualizar `TutorAction` em `tutoring/models.py` com `plan_id` (`ForeignKey("weekly_plans.id")`), índice `ix_tutor_actions_plan_id` e substituir `ck_tutor_actions_missao_so_quando_executada` por `ck_tutor_actions_alvo_quando_executada`.
3. Criar `alembic/versions/0012_propor_plano.py` (revision `0012_propor_plano`, down_revision `"0011_idempotency_keys"`): `upgrade()` adiciona `plan_id`, `ix_tutor_actions_plan_id`, `fk_tutor_actions_plan_id_weekly_plans` (sem cascade), substitui `ck_tutor_actions_kind` e troca `ck_tutor_actions_missao_so_quando_executada` por `ck_tutor_actions_alvo_quando_executada`; `downgrade()` falha se houver linha `kind = 'propose_plan' OR plan_id IS NOT NULL`, caso contrário restaura as constraints anteriores e remove coluna/índice.

- [ ] **Step 4: Validar migrações, paridade geral de esquema e offline**

Run: `uv run pytest tests/integration/test_propor_plano_migration.py tests/integration/test_migrations.py tests/integration/test_paridade_geral_do_esquema.py tests/integration/test_migracoes_offline.py -q`
Expected: PASS.

---

### Task 2: Domínio/Serviço do Ciclo e `CurrentPlanRead` com Sequência

**Files:**
- Modify: `src/kairyaquest/core/errors.py:110-130`, `src/kairyaquest/main.py:175-200`, `src/kairyaquest/modules/missions/cycle_service.py:100-376`, `src/kairyaquest/modules/missions/cycle_schemas.py:135-167`, `src/kairyaquest/modules/missions/cycle_router.py:58-67`
- Test: `tests/integration/test_cycle_service.py`, `tests/integration/test_cycle_api.py`, `tests/integration/test_plans_leitura_consultas.py`, `tests/unit/test_fronteira_dos_modulos.py`

**Interfaces:**
- `core/errors.py`: `class PlanoNaoReplanejavelError(DomainError)`
- `main.py`: `CodigoDeErro.PLANO_NAO_REPLANEJAVEL = "plano_nao_replanejavel"` + handler `409 Conflict`
- `cycle_service.py`:
  - `@dataclass(frozen=True) class DiaContexto(dia: date, state: MissionState, availability: Availability, editable: bool, instructions: str, completion_criterion: str, difficulty: int, estimated_minutes: int)`
  - `@dataclass(frozen=True) class EspecialContexto(state: MissionState, availability: Availability, editable: bool, instructions: str, completion_criterion: str, estimated_minutes: int)`
  - `@dataclass(frozen=True) class PlanoContexto(semana: date, dias: tuple[DiaContexto, ...], especial: EspecialContexto)`
  - `ler_planos_para_contexto(session: Session, user_id: int, *, clock: Clock) -> tuple[PlanoContexto | None, PlanoContexto | None]`
  - `@dataclass(frozen=True) class PlanoAtualLido(plano: PlanoLido | None, sequencia: int, dias_para_o_marco: int)`
  - `ler_plano_atual_com_sequencia(session: Session, user_id: int, *, clock: Clock) -> PlanoAtualLido` (mantém `ler_plano_atual` preservado e usa `_ler_plano` sem queries extras quando há plano, mantendo `CONSULTAS_DA_TRILHA = 6`)
  - `replanejar_plano(session: Session, *, user_id: int, semana: date, diarias: Sequence[NovaDiaria], especial: NovaEspecial, clock: Clock) -> PlanoLido`
- `cycle_schemas.py`: `class CurrentPlanRead(BaseModel): plan: PlanRead | None; streak: int; days_to_milestone: int`

- [ ] **Step 1: Escrever testes falhando de `replanejar_plano`, `ler_planos_para_contexto` e `CurrentPlanRead` em `test_cycle_service.py` e `test_cycle_api.py`**

1. `test_cycle_service.py`:
   - `replanejar_plano`: em quarta-feira (`2026-09-23`) edita apenas `2026-09-24..2026-09-27` (`day > hoje` e `PENDENTE`) e `ESPECIAL` `PENDENTE`; preserva seg/ter/qua (`<= hoje`), conclusão e `WeeklyPlan.created_at`.
   - Se quinta já concluída/em andamento (improvável por regra, mas defensivo via estado), preserva; se sexta `PENDENTE`, edita só sexta..domingo.
   - Se `ESPECIAL` está `EM_ANDAMENTO` ou `CONCLUIDA` ou `expirada`, preserva instruções/critério/estimativa originais da especial enquanto atualiza diárias futuras pendentes.
   - No domingo com `ESPECIAL` em `EM_ANDAMENTO` ou `CONCLUIDA` (0 itens editáveis), levanta `PlanoNaoReplanejavelError`.
   - Semana encerrada (`SemanaEncerradaError`) e semana além da próxima (`SemanaDistanteError`).
   - `ler_planos_para_contexto`: retorna `(current, next)` com instruções reais mesmo de dias futuros (`bloqueada`) e `editable` correto por dia e na especial.
2. `test_cycle_api.py`:
   - Atualizar `test_plano_atual_nulo_e_depois_na_mesma_forma_do_201` (L415-417) para `{"plan": None, "streak": 0, "days_to_milestone": 7}` e `{"plan": criado, "streak": 0, "days_to_milestone": 7}`.
   - Novo teste verificando `GET /api/plans/current` com 2 diárias concluídas retornando `streak == 2` e `days_to_milestone == 5` tanto quando há plano quanto sem plano na semana atual (caso com semana anterior concluída).
   - Teste em `test_plans_leitura_consultas.py` garantindo que `ler_plano_atual_com_sequencia` não ultrapassa `CONSULTAS_DA_TRILHA = 6`.

- [ ] **Step 2: Rodar os testes para confirmar falha**

Run: `uv run pytest tests/integration/test_cycle_service.py tests/integration/test_cycle_api.py tests/integration/test_plans_leitura_consultas.py -q`
Expected: FAIL.

- [ ] **Step 3: Implementar `errors.py`, `main.py`, `cycle_service.py`, `cycle_schemas.py` e `cycle_router.py`**

1. Em `cycle_service.py`: `_ler_plano` já chama `carregar_historico` e calcula `seq = sequencia(historico, hoje)`. Retornar `PlanoLido` ou helper interno `(plano_lido, seq)` para `ler_plano_atual_com_sequencia` não repetir query no banco quando `plano is not None`; quando `plano is None`, calcular `seq` com 1 chamada a `carregar_historico`.
2. Implementar `ler_planos_para_contexto` (carregando até 2 `WeeklyPlan`s `semana_atual` e `semana_atual + 7d` com suas `Mission`s, `carregar_historico` e `disponibilidade_da_diaria` / `disponibilidade_da_especial` / `com_inicio_a_tempo` com `editable = dia > hoje and m.state is MissionState.PENDENTE` na diária e `m.state is MissionState.PENDENTE` na especial).
3. Implementar `replanejar_plano` travando `WeeklyPlan` (`with_for_update=True, populate_existing=True`) e suas `Mission`s ordenadas por `Mission.id` (`with_for_update=True`), editando apenas `dia > hoje and PENDENTE` nas diárias e `PENDENTE` na especial; se `editados == 0`, levantar `PlanoNaoReplanejavelError`.
4. Atualizar `CurrentPlanRead` e `GET /api/plans/current` em `cycle_schemas.py` e `cycle_router.py`.

- [ ] **Step 4: Validar ciclo, fronteira de módulos e consultas**

Run: `uv run pytest tests/integration/test_cycle_service.py tests/integration/test_cycle_api.py tests/integration/test_plans_leitura_consultas.py tests/unit/test_fronteira_dos_modulos.py -q && uv run mypy src/`
Expected: PASS.

---

### Task 3: Contexto Completo (`context.py`), Ferramenta `propose_plan` e Personas Bilíngues

**Files:**
- Modify: `src/kairyaquest/modules/tutoring/context.py`, `src/kairyaquest/modules/tutoring/tool_definitions.py`, `src/kairyaquest/modules/tutoring/groq_provider.py`, `src/kairyaquest/modules/tutoring/prompts/persona.pt-BR.md`, `src/kairyaquest/modules/tutoring/prompts/persona.en.md`
- Test: `tests/unit/test_tutoring_context.py`, `tests/unit/test_tutoring_persona.py`, `tests/unit/test_prompts_concordancia.py`, `tests/unit/test_groq_provider.py`

**Interfaces:**
- `context.py`:
  - `montar_turno(..., ciclo: CicloLido | None = None, planos: tuple[PlanoContexto | None, PlanoContexto | None] = (None, None), ...) -> Turno`
  - Objeto `"cycle"` em `Turno.contexto` JSON: `today`, `streak`, `days_to_milestone`, `daily_today` (sem `id`), `special` (sem `id`), `weekly_plans: {"current": ..., "next": ...}` (com `week_start`, `days` de 7 objetos com `editable` + instruções, e `special` com `editable` + instruções).
  - `_dados_da_acao`: quando `acao.kind is TipoDeAcao.PROPOR_PLANO`, retorna `{"type": "propose_plan", "action_id": acao.id, "week_start": ..., "mode": ..., "state": ..., "plan_id": acao.plan_id}`.
- `tool_definitions.py`:
  - `DESCRICAO_DO_PLANO: str`
  - `esquema_do_plano() -> dict[str, Any]` (derivado de `PlanCreate.model_json_schema()`, removendo `description` e `title` do topo e `$defs`)
- `groq_provider.py`: inclui 3ª ferramenta `Ferramenta(TipoDeAcao.PROPOR_PLANO.value, DESCRICAO_DO_PLANO, esquema_do_plano())` em `responder`.
- `persona.pt-BR.md` e `persona.en.md`: instrução de ciclo + `propose_plan` + 5 pedidos rápidos dentro da seção `## 4.` preservando a última lista de seções `["4", "5", "6"]`.

- [ ] **Step 1: Atualizar testes unitários de contexto, personas e provedor Groq**

1. `tests/unit/test_tutoring_context.py`: testar bloco `"cycle"` (`today`, `streak`, `days_to_milestone`, `daily_today` sem `"id"` com estado/prazo/avaliação, `special` sem `"id"`, `weekly_plans` `current`/`next` com `editable` true/false e instruções futuras), que `"cycle"` fica dentro da linha única JSON após `CABECALHO_DO_CONTEXTO`, e `_dados_da_acao` compacto para `PROPOR_PLANO`.
2. `tests/unit/test_tutoring_persona.py`: verificar `TipoDeAcao.PROPOR_PLANO.value in secao["4"]`, manutenção de `list(secoes(PERSONA))[-3:] == ["4", "5", "6"]`, cobertura dos 5 pedidos rápidos do README §5 em PT-BR e EN.
3. `tests/unit/test_prompts_concordancia.py`: adicionar `"propose_plan"` em `FRASE_COM_A_PROPOSTA` na seção `"4"`, checar cabeçalhos `4.x` pareados nos dois idiomas e verificar em `test_listas_do_contexto_sao_nomeadas_pela_chave_json` que `"cycle"`, `"daily_today"`, `"weekly_plans"`, `"streak"`, `"days_to_milestone"` constam na seção `"4"`.
4. `tests/unit/test_groq_provider.py`: verificar envio das 3 ferramentas (`create_mission`, `reschedule_mission`, `propose_plan`) com `parallel_tool_calls: False`.

- [ ] **Step 2: Rodar os testes para confirmar falha**

Run: `uv run pytest tests/unit/test_tutoring_context.py tests/unit/test_tutoring_persona.py tests/unit/test_prompts_concordancia.py tests/unit/test_groq_provider.py -q`
Expected: FAIL.

- [ ] **Step 3: Implementar `context.py`, `tool_definitions.py`, `groq_provider.py` e `persona.{pt-BR,en}.md`**

1. `context.py`: implementar `_dados_do_ciclo(ciclo, planos, agora)` e atualizar `CABECALHO_DO_CONTEXTO` e `_dados_da_acao` (mantendo zero vazamento de `"id"` em diárias/especial e zero despejo completo de 7 dias no histórico).
2. `tool_definitions.py`: adicionar `DESCRICAO_DO_PLANO` e `esquema_do_plano()` removendo `"description"`/`"title"` do topo e `$defs`.
3. `groq_provider.py`: adicionar `Ferramenta(TipoDeAcao.PROPOR_PLANO.value, DESCRICAO_DO_PLANO, esquema_do_plano())` em `responder`.
4. `persona.pt-BR.md` e `persona.en.md`: estruturar `## 4. Missões` / `## 4. Missions` com `### 4.1.` (missões avulsas e `create_mission`) e `### 4.2.` (ciclo diário, pistas graduais/divisão para os 5 pedidos, e `propose_plan` citando `"cycle"`, `"daily_today"`, `"weekly_plans"`, `"streak"`, `"days_to_milestone"`, preservação de dias passados/concluídos/especial em andamento e frase curta obrigatória na mesma resposta). Manter `## 5.` e `## 6.` nos exatos índices finais.

- [ ] **Step 4: Validar testes de unidade + wheel**

Run: `uv run pytest tests/unit/test_tutoring_context.py tests/unit/test_tutoring_persona.py tests/unit/test_prompts_concordancia.py tests/unit/test_groq_provider.py -q && make check-wheel`
Expected: PASS.

---

### Task 4: Snapshot Fiel, Confirmação Segura (`service.py`) e `ConfirmRead` Aditivo (`schemas.py`, `router.py`)

**Files:**
- Modify: `src/kairyaquest/modules/tutoring/schemas.py:108-150`, `src/kairyaquest/modules/tutoring/service.py:166-289,580-687,950-1063`, `src/kairyaquest/modules/tutoring/router.py:13-60,144-185`
- Create: `tests/integration/test_tutoring_plan_proposal.py`
- Modify: `tests/integration/test_tutoring_service.py`, `tests/integration/test_tutoring_api.py`, `tests/integration/test_ordem_global_das_travas.py`

**Interfaces:**
- `schemas.py`:
  - `CAMPOS_DO_RETRATO_DO_PLANO = ("mode", "preserved_days", "special_preserved")`
  - `ActionRead`: adicionar `plan_id: int | None` (além de `mission_id: int | None`)
  - `ConfirmRead`: `action: ActionRead; mission: MissionRead | None = None; plan: PlanRead | None = None`
- `service.py`:
  - `@dataclass(frozen=True) class PlanoExecutado(acao: TutorAction, plano: PlanoLido)`
  - `_ESQUEMA_DA_FERRAMENTA` inclui `TipoDeAcao.PROPOR_PLANO: PlanCreate`
  - `ResultadoDaConfirmacao` inclui `Executada | PlanoExecutado | PrazoExpirado | ReagendamentoInvalido | ForaDoLimite | PropostaInvalida | SemanaEncerrada | SemanaDistante | PlanoNaoReplanejavel` (ou classes de falha gravada por código)
  - `preparar_turno` passa `ciclo=ciclo` e `planos=planos_contexto` (lidos no mesmo `agora`) para `montar_turno`.
  - `_completar`: se `isinstance(dados, PlanCreate)`, valida janela + disponibilidade de ao menos 1 slot editável quando há `WeeklyPlan` (senão `_PreCondicaoRecusada` → `falhou`/`proposta_invalida`), normaliza os slots preservados em `payload` com dados reais atuais do `WeeklyPlan` no banco e grava `mode`, `preserved_days`, `special_preserved`.
  - `confirmar_acao`: para `PROPOR_PLANO`, trava `WeeklyPlan` existente se houver, chama `criar_plano` ou `replanejar_plano` (tratando `PlanoExistenteError` raro em corrida como `replanejar_plano`), grava `FALHOU` + `flush()` em `SemanaEncerradaError`/`SemanaDistanteError`/`PlanoNaoReplanejavelError` (`409` na rota após commit!), e no sucesso preenche `acao.state = EXECUTADA`, `acao.plan_id = plano_id`, `acao.mission_id = None`.
  - `_resultado_anterior`: para `EstadoDaAcao.EXECUTADA` com `PROPOR_PLANO`, lê `PlanoLido` para devolver `PlanoExecutado(acao, plano_lido)` de forma idempotente no reenvio de `operation_id`.

- [ ] **Step 1: Escrever testes integrados falhando em `tests/integration/test_tutoring_plan_proposal.py` e `test_ordem_global_das_travas.py`**

Cobrir com Postgres real e `ServidorGroqFalso`:
1. `preparar_turno` passa `daily_today`, `streak`, `days_to_milestone`, `special` e `weekly_plans` no contexto sem vazar `evidence.text` completo.
2. `propose_plan` em semana sem plano grava `mode: "create"`, `preserved_days: []`, `special_preserved: False`, confirma criando `WeeklyPlan` + 8 `Mission`s, retorna `200 ConfirmRead(mission=None, plan=PlanRead)`, grava `plan_id` e mantém idempotência com mesmo `operation_id`.
3. `propose_plan` em semana ativa (`quarta-feira` com `seg` concluída e `especial` `EM_ANDAMENTO`): `_completar` grava `mode: "replan"`, `preserved_days` com `seg/ter/qua` e `special_preserved: True`, sobrescrevendo no `payload` gravado em `TutorAction` os campos de `seg/ter/qua` e `especial` com os dados **reais do banco** (não o texto alucinado pelo modelo). Ao confirmar, apenas `qui..dom` pendentes mudam; `seg` concluída, XP e `especial` ficam intactos.
4. `propose_plan` em domingo com `especial` `EM_ANDAMENTO` ou `CONCLUIDA` (0 slots editáveis): no turno vira `falhou`/`proposta_invalida`; se estado mudou após proposta e antes de confirmar, `POST /actions/{id}/confirm` grava `falhou`/`plano_nao_replanejavel`, commita e devolve HTTP `409` `code == "plano_nao_replanejavel"`.
5. Criação manual concorrente via `POST /api/plans` entre proposta (`mode: "create"`) e confirmação (`POST /actions/{id}/confirm`): aplica replanejamento parcial seguro nos dias `> hoje` e especial `pendente`.
6. Meia-noite cruza domingo entre proposta e confirmação → `409` `semana_encerrada` gravado em `tutor_actions`; semana > próxima → `409` `semana_distante` gravado.
7. Bloqueio de exclusão de `WeeklyPlan` referenciado e cenário cruzado em `test_ordem_global_das_travas.py` confirmando trava `tutor_actions -> weekly_plans -> missions` sem deadlock.

- [ ] **Step 2: Rodar os novos testes de integração para confirmar falha**

Run: `uv run pytest tests/integration/test_tutoring_plan_proposal.py -q`
Expected: FAIL.

- [ ] **Step 3: Implementar mudanças em `schemas.py`, `service.py` e `router.py`**

Aplicar as assinaturas e fluxos descritos nas Interfaces acima, garantindo `session.commit()` antes de levantar `SemanaEncerradaError`, `SemanaDistanteError` ou `PlanoNaoReplanejavelError` em `router.py` (mesma regra das linhas 151-170 de `router.py`), e verificando 100% de cobertura branch em `service.py` e `router.py`.

- [ ] **Step 4: Validar `make check-api` completo**

Run: `make check-api`
Expected: PASS (100% cobertura branch, mypy estrito e Ruff verdes).

---

### Task 5: Contratos Frontend, i18n (`pt-BR.ts` / `en.ts`), `actionFailure.ts` e `useCurrentPlan.ts`

**Files:**
- Modify: `frontend/src/features/campaigns/types.ts`, `frontend/src/features/campaigns/useCurrentPlan.ts`, `frontend/src/features/tutoring/types.ts`, `frontend/src/features/tutoring/actionFailure.ts`, `frontend/src/shared/i18n/messages/pt-BR.ts`, `frontend/src/shared/i18n/messages/en.ts`
- Modify tests/fixtures: `frontend/src/features/campaigns/useCurrentPlan.test.tsx`, `frontend/src/features/campaigns/LanternTrail.test.tsx`, `frontend/src/features/campaigns/LanternTrail.createPlan.test.tsx`, `frontend/src/pages/Campaigns.test.tsx`, `frontend/src/features/tutoring/actionFailure.test.ts`, `frontend/src/features/tutoring/useDecideAction.test.tsx`, `frontend/src/App.test.tsx`

**Interfaces:**
- `features/campaigns/types.ts`: `export interface CurrentPlan { plan: Plan | null; streak: number; days_to_milestone: number }`
- `useCurrentPlan.ts`: `CurrentPlanState` inclui `streak: number` e `days_to_milestone: number` nos ramos `'no-plan'` e `'loaded'`.
- `features/tutoring/types.ts`:
  - `PlanProposalDay`, `PlanProposalBonus`, `PlanProposalPayload` (`week_start`, `days`, `bonus`, `mode: 'create' | 'replan'`, `preserved_days: string[]`, `special_preserved: boolean`)
  - `ProposePlanAction` (`kind: 'propose_plan'`, `payload: PlanProposalPayload`)
  - `ActionBase.plan_id?: number | null`
  - Manter `ActionRead = CreateMissionAction | RescheduleMissionAction` até Task 8 (mantendo `tsc` e cobertura 100% verdes enquanto Tasks 6 e 7 rodam em paralelo)
  - `ConfirmRead`: `{ action: ActionRead; mission?: CreatedMission | null; plan?: { week_start: string } | null }`
  - `ActionErrorCode`: incluir `'semana_encerrada' | 'semana_distante' | 'plano_nao_replanejavel'`
- `actionFailure.ts`: preencher `ACTION_FAILURE_BY_CODE` para os 3 novos códigos (`action: 'invalidated'`); `UNCONFIRMED_CONFIRM.propose_plan` entra na Task 8 junto com `ProposePlanAction` em `ActionRead`.
- `messages/pt-BR.ts` e `messages/en.ts`: chaves de `tutoring.shortcut.*` (`notUnderstood`, `wantHint`, `splitMission`, `shortOnTime`, `replanWeek`, region label `tutoring.shortcuts.label`), `tutoring.plan.*` (título, badges `Novo plano`/`Replanejamento parcial`, `Prova da semana`, `Preservado`, `Preservada`, `Dia N`, `Plano criado`, `Ver em Campanhas`, `campaignsLink`, anúncios SR e erros `semana_encerrada`/`semana_distante`/`plano_nao_replanejavel`), `tutoring.proposal.line.plan` e `campaigns.trail.streak` / `campaigns.trail.milestone`.

- [ ] **Step 1: Atualizar testes unitários de `useCurrentPlan.test.tsx` e `actionFailure.test.ts` primeiro**

1. `useCurrentPlan.test.tsx`: atualizar mocks `{ plan, streak, days_to_milestone }` e afirmar propagação de `streak` e `days_to_milestone` tanto em `no-plan` quanto em `loaded`.
2. `actionFailure.test.ts`: cobrir `semana_encerrada`, `semana_distante` e `plano_nao_replanejavel` em `ACTION_FAILURE_BY_CODE`, `recordedErrorCode` e `failedActionText`.

- [ ] **Step 2: Implementar tipos, `useCurrentPlan.ts`, `actionFailure.ts`, catálogos i18n e atualizar fixtures**

Atualizar arquivos listados acima sem adicionar `ProposePlanAction` ao union `ActionRead` ainda (evita quebra de exaustividade em `ProposalCard.tsx` e permite executar Task 6 e Task 7 em paralelo).

- [ ] **Step 3: Verificar typecheck, i18n e testes afetados**

Run: `cd frontend && npm run typecheck && npm run test:coverage -- src/features/campaigns/useCurrentPlan.test.tsx src/features/tutoring/actionFailure.test.ts`
Expected: PASS.

---

### Task 6: `LanternTrail` com Resumo de Sequência + `LanternTrailHandle` e `Campaigns.tsx`

**Files:**
- Modify: `frontend/src/features/campaigns/LanternTrail.tsx`, `frontend/src/features/campaigns/index.ts`, `frontend/src/pages/Campaigns.tsx`
- Test: `frontend/src/features/campaigns/LanternTrail.test.tsx`, `frontend/src/features/campaigns/LanternTrail.createPlan.test.tsx`, `frontend/src/pages/Campaigns.test.tsx`

**Interfaces:**
- `export interface LanternTrailHandle { refresh: () => void }` (reexportado por `features/campaigns/index.ts`)
- `LanternTrail({ ref, onOpenHeadquarters }: { ref?: Ref<LanternTrailHandle>; onOpenHeadquarters?: () => void })`
- `Campaigns({ ref, onOpenHeadquarters }: { ref?: Ref<LanternTrailHandle>; onOpenHeadquarters?: () => void } = {})`: renderiza `<section data-testid="campaigns" className="campaigns-main mx-auto w-full min-w-0">`, passando `ref` ao `<LanternTrail>` e mantendo hero + `<LanternTrail>` (ou manter classe `area-main--fab-clearance` no `<main>` do `App.tsx`, além de validar folga no E2E de `Campaigns` mobile `390x844`). *Nota:* conferir no E2E em mobile que nenhum botão de `Campaigns` (`week-plan-open`, `trail-go-headquarters`, `week-plan-submit`) fica sob `tutor-sheet-open`!

- [ ] **Step 1: Atualizar `LanternTrail.test.tsx` e `Campaigns.test.tsx` para exigir resumo de sequência, `LanternTrailHandle.refresh()` e `<section data-testid="campaigns">`**

1. `LanternTrail.test.tsx`:
   - Exibição de `streak` (`data-testid="trail-streak"`) e `days_to_milestone` (`data-testid="trail-milestone"`) no topo tanto em `no-plan` quanto em `loaded`, sem disparar chamada para `GET /api/cycle`.
   - Chamada via `ref.current.refresh()` dispara novo `GET /api/plans/current` sem passar por skeleton (`trail-loading`).
2. `Campaigns.test.tsx`: trocar asserções `screen.getByRole('main')` por `screen.getByTestId('campaigns')` e validar repasse do `ref` para `LanternTrailHandle.refresh()`.

- [ ] **Step 2: Rodar os testes de `LanternTrail` e `Campaigns` para confirmar falha**

Run: `cd frontend && npm run test -- src/features/campaigns/ src/pages/Campaigns.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implementar `LanternTrail.tsx`, `features/campaigns/index.ts` e `Campaigns.tsx`**

1. Adicionar componente `StreakSummary({ streak, daysToMilestone })` exibindo sequência e dias restantes usando o mesmo padrão plural PT-BR (`zero`/`one`/`other`) de `CycleSection.tsx` e chaves `campaigns.trail.*`.
2. Expor `useImperativeHandle(ref, () => ({ refresh }), [refresh])` em `LanternTrail`.
3. Atualizar `Campaigns.tsx` para encaminhar `ref` para `<LanternTrail>` e ajustar container para `<section data-testid="campaigns" ...>`.

- [ ] **Step 4: Rodar testes + linter de design**

Run: `cd frontend && npm run test -- src/features/campaigns/ src/pages/Campaigns.test.tsx src/shared/ui/designLint.test.ts`
Expected: PASS.

---

### Task 7: Os 5 Atalhos Rápidos em `TutorConversation.tsx`

**Files:**
- Modify: `frontend/src/features/tutoring/TutorConversation.tsx:275-380`
- Test: `frontend/src/features/tutoring/TutorPanel.test.tsx` (ou `TutorConversation.test.tsx` dedicado)

**Interfaces:**
- 5 chaves em ordem fixa: `'tutoring.shortcut.notUnderstood'`, `'tutoring.shortcut.wantHint'`, `'tutoring.shortcut.splitMission'`, `'tutoring.shortcut.shortOnTime'`, `'tutoring.shortcut.replanWeek'`.
- Função pura de combinação de rascunho (`applyShortcut(draft: string, shortcutText: string, allShortcutTexts: readonly string[]): string`): se `draft.trim() === ''` ou `allShortcutTexts.includes(draft.trim())`, retorna `shortcutText`; caso contrário retorna `${draft.trimEnd()}\n${shortcutText}`.

- [ ] **Step 1: Escrever testes falhando cobrindo os 5 atalhos**

1. Renderiza 5 botões acima do `<textarea>` dentro de grupo acessível (`role="group"` com `aria-label` i18n `tutoring.shortcuts.label`), cada um com `type="button"` e `min-h-11`.
2. Clique com campo vazio preenche e foca o `<textarea>` sem chamar `POST /api/tutoring/messages`.
3. Clique consecutivo em outro atalho quando o rascunho atual é igual a um dos atalhos (com ou sem espaços extras) substitui pelo novo atalho.
4. Clique após digitar texto próprio anexa `\n<texto do atalho>` mantendo o texto original intacto, move cursor para o fim e foca o `<textarea>` sem enviar.
5. Quando `unavailable`, `dailyLimitReached`, `status.status !== 'available'` ou `busy`, os 5 botões ficam `disabled`.

- [ ] **Step 2: Rodar testes para confirmar falha**

Run: `cd frontend && npm run test -- src/features/tutoring/TutorPanel.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implementar faixa de chips em `TutorConversation.tsx`**

Usar `useRef<HTMLTextAreaElement>(null)` interno combinado ao `inputRef` externo (ou ref callback/imperativa limpa sem ramo morto para 100% coverage) para garantir `field.focus()` + `setSelectionRange(next.length, next.length)` em qualquer chamada, mesmo se `inputRef` prop não for passada em testes isolados. Estilizar com tokens exatos: `min-h-11 rounded-pill border border-border-strong bg-bg-raised px-3 py-2 text-sm text-text-primary hover:border-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-60 motion-safe:transition-colors motion-safe:duration-150`.

- [ ] **Step 4: Verificar cobertura 100% e lint de design**

Run: `cd frontend && npm run test:coverage -- src/features/tutoring/TutorPanel.test.tsx src/shared/ui/designLint.test.ts`
Expected: PASS.

---

### Task 8: Cartão Semanal Consolidado (`PlanProposalCard.tsx`, `ProposalCard.tsx`, `ActionRead` e `proposalLine`)

**Files:**
- Create: `frontend/src/features/tutoring/PlanProposalCard.tsx`, `frontend/src/features/tutoring/PlanProposalCard.test.tsx`
- Modify: `frontend/src/features/tutoring/types.ts` (`ActionRead`), `frontend/src/features/tutoring/actionFailure.ts` (`UNCONFIRMED_CONFIRM.propose_plan`), `frontend/src/features/tutoring/TutorConversation.tsx:42-55` (`proposalLine`), `frontend/src/features/tutoring/ProposalCard.tsx:1-30,225-239`, `frontend/src/features/tutoring/DecisionControls.tsx:128-146`
- Test: `frontend/src/features/tutoring/ProposalCard.test.tsx`, `frontend/src/features/tutoring/PlanProposalCard.test.tsx`, `frontend/src/features/tutoring/actionFailure.test.ts`, `frontend/src/features/tutoring/TutorPanel.test.tsx`

**Interfaces:**
- `ActionRead = CreateMissionAction | RescheduleMissionAction | ProposePlanAction`
- `UNCONFIRMED_CONFIRM.propose_plan` em `actionFailure.ts`
- `proposalLine` em `TutorConversation.tsx` inclui `case 'propose_plan': return 'tutoring.proposal.line.plan'`
- `PlanProposalCard(props: ProposalCardProps<ProposePlanAction>)`
- `ProposalCard.tsx`: `case 'propose_plan': return <PlanProposalCard {...props} action={action} />` mantendo `default: return <UnknownProposal action={action} />` (`never` exaustivo).
- `DecisionControls.tsx` (`BoardLink`): aceita opcionalmente `label?: string` e `testId?: string` (padrão `t('tutoring.proposal.boardLink')` e `'proposal-board-link'`) ou componente irmão no mesmo arquivo para link pós-confirmação `data-testid="proposal-campaigns-link"` em Campanhas.
- `PlanProposalCard` testids: `tutor-plan-proposal`, `plan-proposal-week`, `plan-proposal-mode`, `plan-proposal-special`, `plan-proposal-day`, `proposal-plan-confirmed`, `proposal-campaigns-link`.

- [ ] **Step 1: Escrever `PlanProposalCard.test.tsx` e adicionar casos em `ProposalCard.test.tsx`, `actionFailure.test.ts` e `TutorPanel.test.tsx`**

Cobrir 100% dos ramos:
1. Renderização em `mode: 'create'` (badge `Novo plano`, prova da semana destacada sem badge `Preservada`, 7 `<details>` inicialmente fechados com `<summary>` contendo dia da semana + resumo e sem badge `Preservado`, expansão revela critério/dificuldade `N de 5`/estimativa em `min`).
2. Renderização em `mode: 'replan'` (`Replanejamento parcial`, badge `Preservado` apenas nos dias listados em `preserved_days`, badge `Preservada` na prova da semana apenas quando `special_preserved === true`).
3. Confirmação bem-sucedida mostra `proposal-plan-confirmed`, `proposal-campaigns-link` e invoca `onMissionCreated` e `onGoToCampaigns` (ou callback de destino).
4. Recusa e falhas gravadas (`semana_encerrada`, `semana_distante`, `plano_nao_replanejavel`, `proposta_invalida`), além de `UNCONFIRMED_CONFIRM.propose_plan` (`fallback`/`timeout`/`network`), recuperação de foco e anúncio SR (`role="status"`).
5. Idiomas `pt-BR` e `en`, despacho em `ProposalCard.test.tsx` e `proposalLine` para `propose_plan` em `TutorPanel.test.tsx`.

- [ ] **Step 2: Rodar os testes do cartão para confirmar falha**

Run: `cd frontend && npm run test -- src/features/tutoring/PlanProposalCard.test.tsx src/features/tutoring/ProposalCard.test.tsx src/features/tutoring/actionFailure.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar `PlanProposalCard.tsx`, expandir `ActionRead` e ligar `UNCONFIRMED_CONFIRM`, `ProposalCard` e `proposalLine`**

Seguir rigorosamente `tokens.css` (Mobbin refs Manus/Lindy: cabeçalho compacto + badge `<Badge>`, prova da semana em `rounded-ui border border-action-primary bg-bg-surface p-3`, `<ol>` de 7 `<details className="rounded-ui border border-border-subtle bg-bg-surface p-2">` com `<summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 text-sm font-bold text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring">`), sem truncar erros `409` e com retorno explícito `ReactElement` no `Outcome`.

- [ ] **Step 4: Verificar cobertura 100%, lint de design e fronteira**

Run: `cd frontend && npm run test:coverage -- src/features/tutoring/ src/shared/ui/designLint.test.ts src/test/noCrossFeatureInternals.test.ts`
Expected: PASS.

---

### Task 9: `TutorPanel` e `KairyaBubble` Únicos e Sincronização em `App.tsx` e `Headquarters.tsx`

**Files:**
- Modify: `frontend/src/App.tsx`, `frontend/src/pages/Headquarters.tsx`, `frontend/src/features/tutoring/TutorPanel.tsx`, `frontend/src/features/tutoring/types.ts` (prop opcional `onActionConfirmed?: (kind: ActionRead['kind']) => void`, `campaignsHref?: string`, `onGoToCampaigns?: () => void`, `onGoToBoard?: () => void` em desktop quando fora do QG)
- Test: `frontend/src/App.test.tsx`, `frontend/src/pages/Headquarters.test.tsx`, `frontend/src/features/tutoring/TutorPanel.test.tsx`

**Interfaces:**
- `HeadquartersHandle`: `{ reloadBoard: () => void; refreshCycle: () => void; refreshProgress: () => void }` em `Headquarters.tsx`.
- `Headquarters`: `<section data-testid="headquarters" hidden={hidden}>` sem `<TutorPanel>`, sem `<KairyaBubble />` e sem `<main>`.
- `App.tsx`:
  - Um único `<main className="area-main area-main--fab-clearance mx-auto w-full min-w-0 flex-1 px-4 pt-8 lg:px-6 lg:py-8 xl:p-8">` dentro de `<div className="headquarters-layout min-w-0 flex-1 lg:flex">`.
  - `<SoundInvite />` e `<KairyaBubble />` únicos dentro de `<main>`.
  - `<Headquarters ref={headquarters} hidden={area !== 'headquarters'} />` e `{area === 'campaigns' && <Campaigns ref={campaigns} onOpenHeadquarters={() => navigate('headquarters')} />}`.
  - `<TutorPanel>` único irmão de `<main>`, com `onActionConfirmed={(kind) => ...}`:
    - Chama `headquarters.current!.reloadBoard()`, `headquarters.current!.refreshCycle()`, `headquarters.current!.refreshProgress()` e `campaigns.current?.refresh()` (se Campanhas estiver montada).
    - `TutorPanel` despacha `dispatch({ type: 'say', topic: kind === 'propose_plan' ? 'weekPlanCreated' : 'proposalAccepted' })`.
    - `onGoToBoard`: se `area !== 'headquarters'`, chama `navigate('headquarters')` e fecha sheet mobile; em `propose_plan`, `onGoToCampaigns` navega para `'campaigns'` (se `area !== 'campaigns'`) e fecha sheet mobile.
  - Preserva backwards-compatibility opcional em `TutorPanel` (`onMissionCreated?: () => void` + `onActionConfirmed?: (kind: ActionRead['kind']) => void`) ou atualiza todos os testes diretos de `TutorPanel` de forma uniforme.

- [ ] **Step 1: Atualizar `Headquarters.test.tsx`, `App.test.tsx` e `TutorPanel.test.tsx` para a arquitetura elevada**

1. `Headquarters.test.tsx`: ajustar testes standalone de `<Headquarters>` para 3 fetches (`cycle`, `missions`, `progress`), testar `HeadquartersHandle` (`reloadBoard`, `refreshCycle`, `refreshProgress`), mover testes que dependiam de `<KairyaBubble />` e `<TutorPanel />` para `App.test.tsx` (ou garantir que continuem integralmente cobertos em `App.test.tsx`!).
2. `App.test.tsx`:
   - Confirmar presença única de `<main>`, `<aside data-testid="tutor-panel">`, `kairya-bubble-anchor` e `kairya-announcement` (`role="status"` único) antes e depois de navegar QG ↔ Campanhas.
   - Rascunho e stream em voo sobrevivem dentro de Campanhas e `tutor-panel` continua visível e operante lá.
   - Confirmação de `propose_plan` estando no QG ou em Campanhas atualiza `CycleSection`, `ProgressPanel`, `MissionList` e `LanternTrail`, despacha `weekPlanCreated`, e clique em `proposal-campaigns-link` abre Campanhas com foco em `#campaigns-heading`.
   - Confirmação de `create_mission` estando em Campanhas + clique em `proposal-board-link` navega para QG com foco em `#missions-heading`.
   - Troca de área corta voz (`stopVoice`) sem re-tocar fala já emitida ao voltar.
3. `TutorPanel.test.tsx`: testar despacho `weekPlanCreated` para `propose_plan` vs `proposalAccepted` para `create_mission`/`reschedule_mission`, navegação de área no desktop e no mobile (fechando `#tutor-sheet`).

- [ ] **Step 2: Rodar `App.test.tsx`, `Headquarters.test.tsx` e `TutorPanel.test.tsx` para confirmar falha**

Run: `cd frontend && npm run test -- src/App.test.tsx src/pages/Headquarters.test.tsx src/features/tutoring/TutorPanel.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Refatorar `Headquarters.tsx`, `TutorPanel.tsx` e `App.tsx`**

Implementar exatamente a árvore descrita nas Interfaces, garantindo zero ramos mortos (Vitest 100% coverage) e zero violações em `noCrossFeatureInternals.test.ts`.

- [ ] **Step 4: Rodar `make check-web` completo (ESLint, Prettier, TypeScript, 100% Vitest coverage)**

Run: `make check-web`
Expected: PASS (`100%` Statements/Branches/Functions/Lines).

---

### Task 10: E2E Playwright + Axe-Core, Auditoria `impeccable`, Docs/Handoff e Gate Final

**Files:**
- Modify: `frontend/tests/e2e/layoutData.ts`, `frontend/tests/e2e/layout.spec.ts:230-242`, `frontend/tests/e2e/cycle.spec.ts:385-416`, `frontend/tests/e2e/cycle-focus.spec.ts:205-220`, `frontend/tests/e2e/axe-transitorios.spec.ts`, `frontend/tests/e2e/navigation.spec.ts`
- Create: `frontend/tests/e2e/kairya-campaigns.spec.ts`
- Create: `docs/superpowers/specs/2026-12-02-kairya-ciclo-campanhas-design.md`, `docs/superpowers/plans/2026-12-02-kairya-ciclo-campanhas-plan.md`, `docs/handoff/2026-12-02-kairya-ciclo-campanhas.md`
- Modify: `docs/ARCHITECTURE.md`, `README.md`

- [ ] **Step 1: Atualizar os E2E existentes para o painel compartilhado e novo contrato `CurrentPlan`**

1. `layoutData.ts`: atualizar padrão `plan: CurrentPlan = { plan: null, streak: 0, days_to_milestone: 7 }`.
2. `layout.spec.ts` L232-238: verificar que ao navegar para Campanhas `tutor-panel` **permanece visível** com o rascunho preservado e nenhum overflow horizontal (`noHorizontalOverflow` + `accessible`).
3. `cycle.spec.ts` L389-410: verificar que `tutor-sheet-open` está visível tanto no QG quanto em Campanhas (`390x844`) sem sobrepor os botões da trilha (`area-main--fab-clearance`).
4. `cycle-focus.spec.ts` L212: atualizar para `await expect(page.getByRole('main')).toHaveAttribute('inert', '')`.
5. `navigation.spec.ts`: manter contagem exata `GET /api/cycle == 1` no QG / `0` em Campanhas (confirmando cumprimento da Decisão 2).

- [ ] **Step 2: Criar `frontend/tests/e2e/kairya-campaigns.spec.ts`**

Cenários obrigatórios (API real + `ServidorGroqFalso` + `axe-core` sem violações):
1. Usuário navega para Campanhas, conversa com Kairya usando atalho rápido (testando clique com campo vazio e com texto próprio digitado — sem auto-envio), recebe cartão `tutor-plan-proposal` com 7 `<details>` fechados + prova da semana, expande dia, confirma, vê `LanternTrail` atualizada com dias preservados/semana e bolha `KairyaBubble` sem repetir voz ao voltar ao QG.
2. Replanejamento parcial em semana ativa com dia concluído: proposta marca dia concluído como `Preservado`, confirmar mantém o dia concluído + XP e atualiza dias futuros `pendente`.
3. Em Quartel-General, confirmar `propose_plan` + clicar `proposal-campaigns-link` leva a Campanhas; confirmar `create_mission` em Campanhas + clicar `proposal-board-link` leva ao QG.
4. Viewport mobile `390x844` em Campanhas: folha `tutor-sheet`, chips de atalho com altura `>= 44px`, zero overflow horizontal e `AxeBuilder` limpo.

- [ ] **Step 3: Rodar auditoria mecânica `impeccable detect --json` e `make check` completo**

Run:
1. `npx impeccable detect --json frontend/src/App.tsx frontend/src/pages/Campaigns.tsx frontend/src/pages/Headquarters.tsx frontend/src/features/campaigns/LanternTrail.tsx frontend/src/features/tutoring/PlanProposalCard.tsx frontend/src/features/tutoring/TutorConversation.tsx frontend/src/features/tutoring/TutorPanel.tsx`
2. Documentar alterações em `README.md`, `docs/ARCHITECTURE.md` (atualizar descrição de ciclo + tutoria + layout único `App.tsx`) e copiar spec/plano + criar `docs/handoff/2026-12-02-kairya-ciclo-campanhas.md` (registrando fechamento das pendências `55/59` e `113` e justificativa de `0012` / `propose_plan` / campos aditivos em `CurrentPlanRead` e `ConfirmRead`; nunca editar `docs/HANDOFF.md`).
3. `make check`
Expected: `impeccable detect` limpo e `make check` termina com `exit 0` sem nenhum teste ignorado.

- [ ] **Step 4: Revisão independente somente leitura e solicitação de autorização**

Acionar subagente independente somente leitura (`revisor` / `self`) sobre `git diff origin/main...HEAD`. Só após aprovação do revisor e autorização explícita do proprietário fazer `git add <arquivo>`, `git commit`, `git push origin wt/kairya-ciclo-campanhas` e abrir o PR.
