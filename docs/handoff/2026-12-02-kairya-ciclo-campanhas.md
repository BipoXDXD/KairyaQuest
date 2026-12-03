# PR 2 · Kairya Conectada ao Ciclo e Campanhas (`wt/kairya-ciclo-campanhas`)

## Objetivo

Conectar a tutora Kairya ao ciclo diário de estudos e à área de **Campanhas**
(Opção A), enviando o contexto completo do ciclo mantendo o baú fechado na API,
implementando a ferramenta `propose_plan` com criação semanal e
**replanejamento parcial seguro**, integrando os 5 atalhos rápidos do README §5,
entregando o cartão semanal consolidado (`PlanProposalCard`), elevando
`TutorPanel` e `KairyaBubble` para instância única contínua no `<main>` do
`App.tsx` e exibindo sequência e marco na `LanternTrail`.

- **Revisão-base:** `4690686b` (`origin/main`)
- **Branch:** `wt/kairya-ciclo-campanhas`
- **Spec e plano:** [2026-12-02-kairya-ciclo-campanhas-design.md](../superpowers/specs/2026-12-02-kairya-ciclo-campanhas-design.md) e [2026-12-02-kairya-ciclo-campanhas-plan.md](../superpowers/plans/2026-12-02-kairya-ciclo-campanhas-plan.md)

## Pendências do `docs/HANDOFF.md` encerradas

- **Pendência `55/59` — resolvida:** `preparar_turno` passa a ler `ler_ciclo` e
  `ler_planos_para_contexto` no mesmo relógio e envia o objeto `"cycle"`
  (`today`, `streak`, `days_to_milestone`, `daily_today`, `special`,
  `weekly_plans` `current`/`next` com flags `editable`) dentro da linha JSON
  única de `Turno.contexto`, enquanto `GET /api/plans/current` e
  `GET /api/cycle` preservam o baú fechado (`mission: null` em dias futuros e
  especial bloqueada, C11/B3(b)). Kairya também passa a operar em Campanhas com
  `propose_plan`.
- **Pendência `113` — resolvida:** diárias e especial continuam sem
  reagendamento pelo fluxo `reschedule_mission` (`PrazoDerivadoError`
  preservado), mas o replanejamento parcial seguro da semana passa a funcionar
  pelo fluxo `propose_plan` (`replanejar_plano`).

## Decisões (`/grill-me` Q1, Q4–Q20) e justificativas de contrato

- **Q1 / Q4 — Escopo completo da Opção A no PR 2:** contexto completo do ciclo,
  `propose_plan`, 5 atalhos rápidos e `TutorPanel`/`KairyaBubble` compartilhados
  entre Quartel-General e Campanhas.
- **Q5 / Q10 / Confirmação 3 — Replanejamento parcial seguro (`replanejar_plano`):**
  edita **apenas** diárias futuras `pendente` (`day > hoje`) e especial ainda
  `pendente`; preserva integralmente `day <= hoje`, diárias/especial
  `!= PENDENTE`, `WeeklyPlan.created_at`, conclusões, evidências, avaliações e
  XP. Caso não exista nenhum item editável em semana existente, levanta
  `PlanoNaoReplanejavelError` (`CodigoDeErro.PLANO_NAO_REPLANEJAVEL`, HTTP
  `409`). Se um plano manual via `WeekPlanForm` nascer entre a proposta
  (`mode: "create"`) e a confirmação, `confirmar_acao` detecta o `WeeklyPlan`
  existente sob transação e aplica `replanejar_plano`.
- **Q6 / Q13 / Confirmação 2 — `<main>` único + `CurrentPlanRead` aditivo:**
  - `App.tsx` orquestra um **único `<main>`** (`area-main area-main--fab-clearance`)
    com `<SoundInvite />`, `<KairyaBubble />` única, `<Headquarters hidden={...} />`,
    `<Campaigns />` e `<TutorPanel />` único como irmão do `<main>`. Mantém
    rascunho, stream e região viva `tutor-live` contínuos entre abas, cortando
    voz (`stopVoice`) na navegação sem re-tocar falas já emitidas.
  - `CurrentPlanRead` (`GET /api/plans/current`) adiciona `streak: int` e
    `days_to_milestone: int` de forma aditiva via `ler_plano_atual_com_sequencia`,
    sem consulta extra ao banco quando há plano (mantendo
    `CONSULTAS_DA_TRILHA = 6`) e sem requisição extra a `/api/cycle` no
    frontend (`GET /api/cycle = 1` no QG, `0` em Campanhas).
  - Link pós-confirmação inteligente: `propose_plan` direciona para Campanhas
    (`proposal-campaigns-link`) e atualiza `LanternTrail` via `LanternTrailHandle`;
    missões avulsas direcionam para o Quartel-General (`proposal-board-link`).
- **Q7 / Q9 / Confirmação 1 — Contrato único `PlanCreate` e snapshot fiel em `_completar`:**
  - `propose_plan` reutiliza exatamente o schema `PlanCreate` (paridade estrita
    com `POST /api/plans`: textos `1..500`, `days` len 7, `difficulty` `1..5`,
    `estimated_minutes` `1..1440`, `extra="forbid"`), mapeado 1:1 para
    `WeeklyPlan` e `Mission` existentes (zero tabela paralela).
  - Em `_completar`, quando já existe `WeeklyPlan` para `(user_id, week_start)`,
    os slots preservados (`day <= hoje` ou `state != PENDENTE`, e especial
    `!= PENDENTE`) têm seus campos no `payload` gravado em `TutorAction`
    sobrescritos pelos valores **reais atuais do banco** (nunca texto inventado
    pelo modelo) junto com `CAMPOS_DO_RETRATO_DO_PLANO = ("mode", "preserved_days", "special_preserved")`.
- **Q8 / Q14 / Q18 — 5 atalhos rápidos acima do `<textarea>`:**
  chips `rounded-pill` (`min-h-11`) para *Não entendi*, *Quero uma pista*,
  *Divida esta missão*, *Estou sem tempo* e *Replaneje minha semana*;
  pré-preenchem e focam sem enviar, substituem se vazio ou igual a outro
  atalho e anexam `\n<texto>` se houver rascunho próprio.
- **Q11 — Baú fechado preservado na API:** contexto interno (`Turno.contexto["cycle"]`)
  envia planos atual e próximo com `editable` e instruções (sem `id` de
  diárias/especial e sem `evidence.text` completo); `GET /api/plans/current` e
  `GET /api/cycle` continuam ocultando dias futuros e especial bloqueada.
- **Q12 / Q15 / Q19 / Q20 — Cartão semanal consolidado e validações:**
  `PlanProposalCard` exibe semana alvo, badge `Novo plano`/`Replanejamento parcial`,
  bloco destacado da especial (`Prova da semana`, badge `Preservada` quando
  aplicável) e 7 dias em `<details>` recolhíveis com badge `Preservado` para
  slots protegidos. Na confirmação, janela vencida ou distante grava `falhou`
  (`semana_encerrada`, `semana_distante`, `plano_nao_replanejavel`) antes do
  commit e responde `409`; no frontend, `actionFailure.ts` mapeia os três
  códigos como `invalidated`.
- **Justificativa da migration `0012_propor_plano.py` e contratos:**
  - Zero biblioteca nova e zero serviço de infraestrutura novo.
  - Adiciona `tutor_actions.plan_id` (`ForeignKey("weekly_plans.id")`, sem
    `ondelete="CASCADE"` para impedir remoção silenciosa de plano referenciado),
    índice `ix_tutor_actions_plan_id`, atualiza `ck_tutor_actions_kind` para
    incluir `'propose_plan'` e substitui `ck_tutor_actions_missao_so_quando_executada`
    por `ck_tutor_actions_alvo_quando_executada` (exclusividade entre `plan_id`
    para `propose_plan` e `mission_id` para os demais tipos quando `executada`).
    O `downgrade` recusa com `RuntimeError` caso exista `kind = 'propose_plan'`
    ou `plan_id IS NOT NULL`.
  - Contratos HTTP aditivos: `CurrentPlanRead` (`streak`, `days_to_milestone`),
    `ActionRead.plan_id`, `ConfirmRead` (`mission: MissionRead | None = None`,
    `plan: PlanRead | None = None`), `CodigoDeErro.PLANO_NAO_REPLANEJAVEL` (`409`).
  - Prompts (`persona.pt-BR.md` e `persona.en.md`): mantêm exatamente as 3
    últimas seções `["4", "5", "6"]` (fitness functions em
    `test_tutoring_persona.py` e `test_prompts_concordancia.py`).

## Alterações

- **Documentação e handoff (esta frente):**
  - Copiados `docs/superpowers/specs/2026-12-02-kairya-ciclo-campanhas-design.md`
    e `docs/superpowers/plans/2026-12-02-kairya-ciclo-campanhas-plan.md`.
  - Atualizados `README.md` (§5, §6 e §14) e `docs/ARCHITECTURE.md`
    (`Turno.contexto["cycle"]`, `alembic/` `0001..0012`, `tutor_actions`,
    `ConfirmRead`, `propose_plan`/`replanejar_plano`, `CurrentPlanRead`,
    `plano_nao_replanejavel`, encerramento de `55/59`, layout único em `App.tsx`,
    `TutorPanel`/`KairyaBubble` contínuos, 5 atalhos, `PlanProposalCard` e
    `LanternTrail` com sequência).
  - Criado este arquivo `docs/handoff/2026-12-02-kairya-ciclo-campanhas.md`;
    `docs/HANDOFF.md` permanece intocado (`make check-handoff`).
- **Backend, migração e testes Python (Tasks 1–4 do plano):**
  - Criados: `alembic/versions/0012_propor_plano.py`,
    `tests/integration/test_propor_plano_migration.py`,
    `tests/integration/test_tutoring_plan_proposal.py`.
  - Alterados em `src/`: `src/kairyaquest/core/errors.py`,
    `src/kairyaquest/main.py`,
    `src/kairyaquest/modules/missions/{cycle_router,cycle_schemas,cycle_service}.py`,
    `src/kairyaquest/modules/tutoring/{context,domain,groq_provider,models,router,schemas,service,tool_definitions}.py`,
    `src/kairyaquest/modules/tutoring/prompts/persona.{en,pt-BR}.md`.
  - Alterados em `tests/`:
    `tests/integration/test_camada3_{da_conclusao_tardia,do_reagendamento}.py`,
    `tests/integration/test_{cycle_api,cycle_service,groq_provider,ordem_global_das_travas,plans_leitura_consultas,progression_migration,tutoring_api,tutoring_models}.py`,
    `tests/unit/test_{groq_provider,prompts_concordancia,tutoring_context,tutoring_persona}.py`.
- **Frontend e E2E (Tasks 5–10 do plano):**
  - Criados:
    `frontend/src/features/tutoring/{PlanProposalCard.tsx,PlanProposalCard.test.tsx,TutorConversation.test.tsx,shortcuts.ts}`,
    `frontend/tests/e2e/kairya-campaigns.spec.ts`.
  - Alterados em `frontend/src/`: `frontend/src/App.{tsx,test.tsx}`,
    `frontend/src/index.css`,
    `frontend/src/features/campaigns/{LanternTrail.tsx,LanternTrail.test.tsx,LanternTrail.createPlan.test.tsx,index.ts,types.ts,useCurrentPlan.ts,useCurrentPlan.test.tsx}`,
    `frontend/src/features/tutoring/{DecisionControls.tsx,ProposalCard.tsx,ProposalCard.test.tsx,RescheduleProposalCard.tsx,TutorConversation.tsx,TutorPanel.tsx,TutorPanel.test.tsx,actionFailure.ts,actionFailure.test.ts,types.ts,useDecideAction.test.tsx}`,
    `frontend/src/pages/{Campaigns.tsx,Campaigns.test.tsx,Headquarters.tsx,Headquarters.test.tsx,Headquarters.audio.test.tsx}`,
    `frontend/src/shared/i18n/messages/{en,pt-BR}.ts`.
  - Alterados em `frontend/tests/e2e/`:
    `axe-transitorios.spec.ts`, `cycle-focus.spec.ts`, `cycle.spec.ts`,
    `layout.spec.ts`, `layoutData.ts`, `navigation.spec.ts`,
    `reschedule-focus-scroll.spec.ts`, `tracking.spec.ts`, `tutor-focus.spec.ts`.

## Comandos e resultados

- **Gate completo (`make check`, `exit 0` em `wt/kairya-ciclo-campanhas`):**
  - `check-handoff` → PASS (`docs/HANDOFF.md` intocado em relação a `origin/main`).
  - `check-supply-chain-npm` → PASS (`picomatch_backport` + `trivy` sem vulnerabilidades bloqueantes).
  - `check-web` → PASS (`picomatch_backport verify`, `eslint`, `prettier`, `tsc -b`, `vitest`: `140` arquivos de teste, `3008` testes aprovados, `100%` Stmts/Branch/Funcs/Lines).
  - `check-api` → PASS (`uv lock --check` `55 packages`, `ruff check .`, `ruff format --check .` `264` arquivos, `mypy` `253` arquivos sem erros, `pytest --cov`: `2702 passed, 54 subtests passed in 388.36s`, `TOTAL 2975 stmts, 0 miss, 558 branch, 0 partial -> 100.00%`).
  - `check-proxy` → PASS (`./scripts/check-proxy.sh`, `exit 0`).
  - `check-e2e` → PASS (`reset-test-db` + `alembic upgrade head` `0001 -> 0012` + `vite build` + Playwright + axe-core: `290 passed (6.5m)`, incluindo `tracking.spec.ts` e `kairya-campaigns.spec.ts`).
  - `check-secrets` → PASS (`.tools/gitleaks`: `~30.24 MB` varridos em `438ms`, `no leaks found`).
  - `check-wheel` → PASS (`kairyaquest-0.1.0-py3-none-any.whl`, `4 prompts presentes no wheel`).
- **Auditoria independente somente leitura:** aprovada (migration `0012`, `_payload_do_plano`, travas `tutor_actions -> weekly_plans -> missions`, `<main>`/`<KairyaBubble />`/`<TutorPanel />` únicos, `CurrentPlanRead` sem consulta extra).
- *Nota:* após este registro final de resultados em `docs/handoff/2026-12-02-kairya-ciclo-campanhas.md`, `make check-handoff`, `make check-secrets`, o hook `pre-commit` (`make check` completo) e o hook `pre-push` validam novamente o conteúdo final antes da integração na `main`.

## Pendências e limitações

- **`P-kairya-ciclo-campanhas-1`:** Validação manual com chave real da Groq no
  plano Free (`openai/gpt-oss-20b`) usando os 5 atalhos rápidos e geração/replanejamento
  via `propose_plan`, pois o gate automatizado usa `ServidorGroqFalso` em loopback.
- **Escopo futuro mantido fora deste PR:** `submit_activity` e
  `request_reward_evaluation` seguem no roadmap (`README.md` §6); nenhuma imagem
  ou voz nova foi gerada neste incremento.
- **Observação não bloqueante de revisão:** `src/kairyaquest/modules/tutoring/service.py`
  repete o mapeamento `PlanCreate` → `NovaDiaria`/`NovaEspecial` já existente em
  `src/kairyaquest/modules/missions/cycle_router.py`.
