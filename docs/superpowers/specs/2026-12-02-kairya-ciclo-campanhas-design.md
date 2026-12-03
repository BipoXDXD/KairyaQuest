# Spec de Design — PR 2: Opção A (Kairya conectada a Campanhas e ciclo diário)

**Data:** 2026-12-02
**Pré-requisito:** PR 1 (`Groq Free`) mesclado na `main`
**Base de código inspecionada:** `origin/main` (`4ee6b516`) + `docs/superpowers/specs/2026-09-18-ciclo-diario-design.md` + `.agents/rules/kairyaquest-design-media.md`
**Destino após aprovação e abertura da branch:** `docs/superpowers/specs/2026-12-02-kairya-ciclo-campanhas-design.md` na branch `wt/kairya-ciclo-campanhas`.

---

## 1. Intenção, Público e Valor

Conectar a tutora Kairya ao ciclo diário de estudos e à área de **Campanhas**, encerrando as pendências `55/59` e `113` de `docs/HANDOFF.md` e ligando à funcionalidade real os cinco pedidos previstos no `README.md` §5 (`"não entendi"`, `"quero uma pista"`, `"divida esta missão"`, `"estou sem tempo"`, `"replaneje minha semana"`).

### Objetivos, Não-Objetivos e Anti-Objetivos

- **Objetivos:**
  - Enriquecer o contexto interno enviado ao modelo (`tutoring/context.py`) com diária de hoje, sequência, dias para o marco, missão especial na janela e planos semanais (atual e próximo), mantendo o baú fechado em `GET /api/plans/current` (decisões B3/C11 e Q11).
  - Implementar a ferramenta `propose_plan` no contrato único de `PlanCreate`, permitindo criar plano semanal (semana atual ou próxima) ou fazer **replanejamento parcial seguro** apenas de diárias futuras `pendente` (`dia > hoje`) e especial ainda `pendente` (decisões Q5, Q7, Q9, Q10, Q15 e Q20).
  - Persistir ações de plano em `tutor_actions` via migration Alembic `0012` (`plan_id`, constraint atualizada) e estender `ConfirmRead` de forma aditiva (`mission | plan`).
  - Elevar `TutorPanel` para `App.tsx` (instância única contínua entre Quartel-General e Campanhas), exibir `KairyaBubble` única na área ativa, sincronizar `CycleSection`, `MissionList`, `ProgressPanel` e `LanternTrail` após confirmações, e mostrar resumo de sequência e dias para o marco no topo da `LanternTrail` (decisões Q6, Q13 e Q20).
  - Adicionar os 5 atalhos rápidos em chips `rounded-pill` (`min-h-11`) acima do campo de entrada em `TutorConversation.tsx`, com pré-preenchimento, foco e proteção de rascunho digitado (decisões Q4, Q8, Q14 e Q18).
  - Entregar o cartão semanal consolidado (`PlanProposalCard` via `ProposalCard.tsx`) com visual compacto, bônus em destaque, 7 dias em `<details>` nativo com badge `Preservado` para `<= hoje`, e navegação inteligente pós-confirmação (decisões Q7, Q12, Q13 e Q19).
- **Não-objetivos:**
  - Não criar tabelas paralelas de campanha (tudo mapeia 1:1 para `WeeklyPlan` e `Mission` existentes).
  - Não alterar regras de cálculo de sequência, XP, avaliação de entregas ou reagendamento de missões avulsas.
  - Não permitir reagendar diária ou especial pelo fluxo `reschedule_mission` (`PrazoDerivadoError` permanece intocado).
  - Não gerar novas imagens ou vozes neste incremento.
- **Anti-objetivos:**
  - Nunca modificar diárias com `day <= hoje`, missões `em_andamento`/`concluida`, histórico de XP ou `WeeklyPlan.created_at`.
  - Nunca vazar conteúdo de dias futuros em `GET /api/plans/current` ou `GET /api/cycle`.
  - Nunca duplicar `TutorPanel`, `KairyaBubble`, `role="status"` ou listeners globais no DOM.
  - Nunca violar `tests/unit/test_fronteira_dos_modulos.py`, `noCrossFeatureInternals.test.ts` ou `designLint.test.ts`.

---

## 2. Decisões Fechadas e Abordagem Escolhida (`/grill-me` Q1–Q20)

Foram comparadas três abordagens arquiteturais para a Opção A:

1. **Abordagem 1 (Escolhida):** Contrato único de `PlanCreate` em `propose_plan` + migration `0012` com `plan_id` em `tutor_actions` + `ConfirmRead` aditivo + `TutorPanel` único elevado para `App.tsx`.
2. **Abordagem 2 (Descartada):** Schema parcial por data na tool `propose_plan`, que criaria um segundo contrato divergente de `POST /api/plans` e aumentaria a taxa de `proposta_invalida`.
3. **Abordagem 3 (Descartada):** Manter `TutorPanel` duplicado nas páginas com Provider de estado, o que duplicaria listeners da folha modal, IDs e live regions no DOM.

### Resumo das Decisões do Responsável (Q1, Q4–Q15, Q18–Q20)

| ID | Decisão consolidada |
|---|---|
| **Q1 / Q4** | Opção A completa no PR 2: contexto completo do ciclo + `propose_plan` + 5 atalhos + painel/bolha compartilhados. |
| **Q5 / Q10** | Replanejamento parcial seguro edita **apenas** diárias futuras `pendente` (`dia > hoje`) e especial ainda `pendente`; preserva dias `<= hoje`, conclusões, XP e especial `em_andamento` ou `expirada`. Recusa com `plano_nao_replanejavel` se nada estiver editável. |
| **Q6 / Q13** | `TutorPanel` único em `App.tsx`, `KairyaBubble` única na área ativa, sincronização entre áreas e link pós-confirmação inteligente (`propose_plan` → Campanhas; missões avulsas → Quartel-General). |
| **Q7 / Q9** | 1 único cartão semanal consolidado mapeado 1:1 para `WeeklyPlan` usando o contrato `PlanCreate` + `plan_id` em `tutor_actions`. |
| **Q8 / Q14** | 5 atalhos pré-preenchem e focam o input sem enviar; substituem se vazio ou igual a outro atalho e anexam em nova linha (`\n`) se houver texto próprio. |
| **Q11** | Contexto interno (`Turno.contexto`) envia planos atual e próximo com instruções para replanejar com coerência; `GET /api/plans/current` e trilha preservam baú fechado (C11). |
| **Q12 / Q19** | Cartão semanal exibe semana alvo, badge (`Novo plano` / `Replanejamento`), bloco destacado da especial e 7 dias em `<details>` nativo com badge `Preservado` para dias `<= hoje`. |
| **Q15** | Paridade estrita com `POST /api/plans` (1–500 chars, dif 1–5 / bônus 5, 1–1440 min, janela atual/próxima), gravando `semana_encerrada`/`semana_distante` na confirmação se a janela vencer. |
| **Q18** | Faixa compacta de chips `rounded-pill` (`min-h-11`, quebra de linha) logo acima do `<textarea>`, sempre visíveis quando o chat está habilitado. |
| **Q20** | `Campaigns` recebe `area-main--fab-clearance`; `LanternTrail` exibe resumo de sequência e dias para o marco; se um plano manual nascer antes da confirmação, aplica replanejamento seguro nos dias `> hoje` e especial `pendente`. |

---

## 3. Design de Backend e Banco de Dados

### 3.1 Migration `0012_propor_plano.py` e `TutorAction` (`src/kairyaquest/modules/tutoring/models.py`)

- **Alterações na tabela `tutor_actions`:**
  1. Adicionar coluna `plan_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("weekly_plans.id"), default=None)` (sem `ondelete="CASCADE"`, pelo mesmo motivo de `mission_id`: impedir remoção silenciosa de plano referenciado por ação executada) e criar índice `ix_tutor_actions_plan_id` sobre `["plan_id"]`.
  2. Substituir `ck_tutor_actions_kind` para aceitar `('create_mission', 'reschedule_mission', 'propose_plan')` (cópia congelada na migration `0012`; modelo deriva de `TipoDeAcao`).
  3. Substituir `ck_tutor_actions_missao_so_quando_executada` por uma constraint explícita por tipo (nome proposto: `ck_tutor_actions_alvo_quando_executada`, removendo a antiga na `0012`):
     ```sql
     CASE state
       WHEN 'executada' THEN
         CASE kind
           WHEN 'propose_plan' THEN plan_id IS NOT NULL AND mission_id IS NULL
           ELSE mission_id IS NOT NULL AND plan_id IS NULL
         END
       ELSE mission_id IS NULL AND plan_id IS NULL
     END
     ```
- **Downgrade da `0012`:** recusa com `RuntimeError` caso exista qualquer linha em `tutor_actions` com `kind = 'propose_plan'` ou `plan_id IS NOT NULL` (mesmo padrão das migrations `0003`, `0005` e `0006`).
- **Fronteira:** `tutoring/models.py` já pode referenciar `"weekly_plans.id"` porque `missions/models.py` é importado no módulo/registry (e `tutoring → missions` já é uma direção permitida por `test_fronteira_dos_modulos.py`, sem criar par mútuo).

### 3.2 Regras e Caso de Uso no Ciclo (`src/kairyaquest/modules/missions/`)

1. **Novo erro de domínio em `core/errors.py` e `main.py`:**
   - `PlanoNaoReplanejavelError(DomainError)`: levantado quando o plano da semana existe, a semana não está encerrada nem distante, mas não há nenhum item editável (nenhuma diária `day > hoje` em `PENDENTE` e especial não está `PENDENTE`, por exemplo no domingo com especial `em_andamento` ou `concluida`).
   - `CodigoDeErro.PLANO_NAO_REPLANEJAVEL = "plano_nao_replanejavel"` → traduzido em `main.py` como HTTP `409 Conflict`.

2. **Leitura dos planos para o contexto em `cycle_service.py`:**
   - Nova função somente leitura `ler_planos_para_contexto(session: Session, user_id: int, *, clock: Clock) -> tuple[PlanoContexto | None, PlanoContexto | None]`:
     - Busca `WeeklyPlan` da semana atual (`segunda_da_semana(hoje)`) e da próxima semana (`segunda_atual + 7 dias`), com as respectivas `Mission`s (`DIARIA` e `ESPECIAL`).
     - Para cada dia, informa `day`, `state`, `availability`, `editable: bool` (`day > hoje and state is MissionState.PENDENTE`), `instructions`, `completion_criterion`, `difficulty`, `estimated_minutes`.
     - Para a especial de cada semana, informa `state`, `availability`, `editable: bool` (`state is MissionState.PENDENTE`), `instructions`, `completion_criterion`, `estimated_minutes`.
     - Não altera `ler_plano_atual` (`GET /api/plans/current`), que mantém `mission=None` para dias futuros e especial bloqueada (C11/B3(b)).

3. **Replanejamento parcial seguro em `cycle_service.py`:**
   - Nova função:
     ```python
     def replanejar_plano(
         session: Session,
         *,
         user_id: int,
         semana: date,
         diarias: Sequence[NovaDiaria],
         especial: NovaEspecial,
         clock: Clock,
     ) -> PlanoLido:
     ```
   - Ordem obrigatória de validações e travas:
     1. Valida `len(diarias) == DIAS_DA_SEMANA`.
     2. Lê `agora = clock()`, `hoje = dia_de(agora)`, `segunda_atual = segunda_da_semana(hoje)`.
     3. Valida janela: `SemanaDistanteError` se `semana > segunda_atual + timedelta(days=7)`, `SemanaEncerradaError` se `semana + timedelta(days=6) < hoje`.
     4. Busca e trava o `WeeklyPlan` (`with_for_update=True, populate_existing=True`) por `(user_id, semana)`. Se não existir (ex.: corrida onde foi removido — hoje não há rota de remoção), delega ou levanta conforme caso de uso.
     5. Carrega e trava as `Mission`s de `plan_id == plano.id` (`with_for_update=True, order_by=Mission.id`).
     6. Determina os itens editáveis:
        - Diárias: `day > hoje and missao.state is MissionState.PENDENTE`.
        - Especial: `missao.state is MissionState.PENDENTE`.
     7. Se **nenhum** item for editável (nem diária futura `pendente`, nem especial `pendente`), levanta `PlanoNaoReplanejavelError`.
     8. Atualiza apenas os campos `instructions`, `completion_criterion`, `difficulty` (só nas diárias; especial permanece `DIFICULDADE_DA_ESPECIAL`), `estimated_minutes` nos itens editáveis. **Preserva** `WeeklyPlan.created_at`, todas as diárias com `day <= hoje`, diárias `!= PENDENTE`, especial `!= PENDENTE`, conclusões, evidências, avaliações e entradas de XP.
     9. `session.flush()` e retorna `_ler_plano(session, plano, agora)`.

### 3.3 Contexto, Ferramenta, Confirmação e Personas (`src/kairyaquest/modules/tutoring/`)

1. **Contexto completo do ciclo (`tutoring/context.py` e `tutoring/service.py`):**
   - `preparar_turno` já lê `ciclo = ler_ciclo(session, user_id, clock=lambda: agora)`. Passa a ler também `planos_contexto = ler_planos_para_contexto(session, user_id, clock=lambda: agora)` na mesma transação e relógio.
   - `montar_turno` passa a incluir o objeto `"cycle"` dentro da linha JSON única de `Turno.contexto` (mantendo `"now_utc"`, `"pending_missions"`, `"late_cycle_missions"` e `"progress"`):
     - `"today"`: ISO civil (`YYYY-MM-DD`).
     - `"streak"`: inteiro.
     - `"days_to_milestone"`: inteiro (`1..7`).
     - `"daily_today"`: `null` ou objeto sem `"id"` com `day`, `instructions`, `completion_criterion`, `difficulty`, `estimated_minutes`, `state`, `availability`, `started_at`, `completed_at`, `deadline_utc`, `deadline_sao_paulo`, `evaluation` (veredito/estado resumidos quando existir).
     - `"special"`: `null` ou objeto sem `"id"` quando vigente na janela (`ciclo.especial`), com `instructions`, `completion_criterion`, `difficulty`, `estimated_minutes`, `state`, `availability`, `started_at`, `completed_at`, `deadline_utc`, `deadline_sao_paulo`, `evaluation`.
     - `"weekly_plans"`: `{"current": ..., "next": ...}` (cada um `null` ou com `week_start`, `days` de 7 itens com `editable`, e `special` com `editable`).
   - Atualizar `CABECALHO_DO_CONTEXTO` explicando que `"cycle"` é dado de estado atual, que diárias/especiais não têm `"id"` porque não usam `reschedule_mission`, e que `"weekly_plans"` serve para consultar planos e propor criação/replanejamento via `propose_plan` (onde `editable: false` significa dia preservado/imutável).
   - **Limites de payload do contexto:** não enviar `evidence.text` completo ou histórico ilimitado de outras semanas — apenas `current` e `next` (no máximo 2 semanas) e resumo de `evaluation` (`state`, `verdict`), mantendo o tamanho do prompt controlado para o Free tier do Groq.

2. **Ferramenta `propose_plan` (`tutoring/domain.py`, `tutoring/tool_definitions.py`, `tutoring/groq_provider.py`):**
   - Em `TipoDeAcao`: adicionar `PROPOR_PLANO = "propose_plan"`.
   - Novos `error_code` em `tutoring/domain.py` (espelhando `CodigoDeErro` de `main.py` e travados por teste):
     - `SEMANA_ENCERRADA = "semana_encerrada"`
     - `SEMANA_DISTANTE = "semana_distante"`
     - `PLANO_NAO_REPLANEJAVEL = "plano_nao_replanejavel"`
   - Em `tool_definitions.py`:
     - `DESCRICAO_DO_PLANO`: orienta propor ou replanejar o plano semanal (`week_start` segunda-feira, 7 diárias, 1 bônus), explicando que não cria/altera nada sem confirmação e que em semana existente apenas dias futuros em aberto e bônus pendente serão atualizados.
     - `esquema_do_plano()`: gerado de `PlanCreate.model_json_schema()` removendo `"description"` e `"title"` do topo (mesma técnica de `esquema_da_proposta`), garantindo paridade estrita com `POST /api/plans` (textos 1–500, `extra="forbid"`, `days` len 7, `difficulty` 1–5, `estimated_minutes` 1–1440).
   - Em `ProvedorGroq.responder`: incluir a terceira ferramenta `Ferramenta(TipoDeAcao.PROPOR_PLANO.value, DESCRICAO_DO_PLANO, esquema_do_plano())` com `parallel_tool_calls: False`.

3. **Gravação da proposta, retrato e confirmação (`tutoring/service.py`, `schemas.py`, `router.py`):**
   - Em `_ESQUEMA_DA_FERRAMENTA`: mapear `TipoDeAcao.PROPOR_PLANO: PlanCreate`.
   - Em `_completar`: quando `isinstance(dados, PlanCreate)`:
     - Calcula o retrato do plano e **normaliza os slots preservados com os dados reais do banco** (proposta recomendada de design para confirmar na aprovação):
       - Verifica janela (`semana_encerrada` / `semana_distante`) e, se já existir `WeeklyPlan` para `(user_id, dados.week_start)`, verifica se resta ao menos 1 slot editável (`day > hoje` em `PENDENTE` ou `especial` em `PENDENTE`). Caso a janela seja inválida ou não exista slot editável, recusa como `_PreCondicaoRecusada()` (`falhou`/`proposta_invalida` sem gravar ação, igual a `_payload_do_reagendamento`).
       - **Snapshot fiel dos itens preservados:** quando já existe `WeeklyPlan`, os dias preservados (`day <= hoje` ou `state != PENDENTE`) e a `especial` preservada (`state != PENDENTE`) têm seus campos (`instructions`, `completion_criterion`, `difficulty`, `estimated_minutes`) substituídos no `payload` gravado em `TutorAction` pelos valores **reais atuais do banco** (nunca texto inventado pelo modelo para dias já encerrados), gravando também `CAMPOS_DO_RETRATO_DO_PLANO = ("mode", "preserved_days", "special_preserved")` com `mode = "replan"`, `preserved_days = [...]` e `special_preserved = bool`. Em semana sem plano, `mode = "create"`, `preserved_days = []` e `special_preserved = False`. Assim o `PlanProposalCard` sempre mostra com exatidão o que será preservado e o que será criado/alterado.
   - Em `confirmar_acao`:
     - Ordem global de travas: `tutor_actions` (`FOR UPDATE`) → leitura de relógio → idempotência por `operation_id` → validação de transição → execução em `missions` (`weekly_plans` → `missions`).
     - Remove campos de retrato (`CAMPOS_DO_RETRATO_DO_PLANO`) e revalida `PlanCreate.model_validate(...)` (falha → `falhou`/`proposta_invalida` → 422).
     - Verifica se existe `WeeklyPlan` para `(user_id, dados.week_start)` **agora** (sob transação):
       - Se **não existe**: chama `criar_plano(...)` (se `PlanoExistenteError` por corrida rara, trata como `replanejar_plano`).
       - Se **já existe** (inclusive criado manualmente pelo usuário via `WeekPlanForm` entre a proposta e o clique em Confirmar — decisão **Q20**): chama `replanejar_plano(...)`.
     - Em `SemanaEncerradaError`, `SemanaDistanteError` ou `PlanoNaoReplanejavelError`: grava `acao` como `FALHOU` com o respectivo `error_code`, dá `flush()`, rota commita e levanta o erro de domínio correspondente (HTTP `409`).
     - No sucesso: `acao.state = EstadoDaAcao.EXECUTADA`, `acao.plan_id = plano_id_real`, `acao.mission_id = None`, `acao.operation_id = operation_id`, `acao.decided_at = agora`, retorna `PlanoExecutado(acao, plano_lido)`.
   - Em `schemas.py` e `router.py`:
     - `ConfirmRead`: `action: ActionRead`, `mission: MissionRead | None = None`, `plan: PlanRead | None = None`.
     - Para `create_mission` / `reschedule_mission`, `mission` vem preenchido e `plan` é `None` (100% compatível com clientes/testes existentes). Para `propose_plan`, `mission` é `None` e `plan` vem preenchido com `PlanRead.da_leitura(resultado.plano)`.
   - Em `context._dados_da_acao`: formatar ações `propose_plan` no histórico como `{"type": "propose_plan", "action_id": ..., "week_start": ..., "mode": ..., "state": ..., "plan_id": ...}` (sem despejar 7 dias inteiros repetidamente no histórico de turnos futuros, economizando janela de contexto no Groq Free).

4. **Prompts das Personas (`persona.pt-BR.md` e `persona.en.md`):**
   - **Preservar estrutura `["4", "5", "6"]` das fitness functions (invariante de `test_tutoring_persona.py` e `test_prompts_concordancia.py`):**
     - `6. Sempre` / `6. Always` permanece como a última seção (`"6"`, regra anti-injeção imutável).
     - As instruções do ciclo e do `propose_plan` entram dentro da seção **`4. Missões`** / **`4. Missions`** (em subseção `### 4.1 Missões avulsas` e `### 4.2 Ciclo diário e plano semanal (propose_plan)` ou lista estruturada sob `## 4.`), mantendo `## 5. Reagendar` e `## 6. Sempre` nos mesmos índices.
     - Incluir `"propose_plan"` em `FRASE_COM_A_PROPOSTA` na seção `"4"` (`test_prompts_concordancia.py`) exigindo frase curta na mesma resposta para leitores de tela, e atualizar `test_listas_do_contexto_sao_nomeadas_pela_chave_json` para cobrir `"cycle"`, `"daily_today"`, `"weekly_plans"`, `"streak"` e `"days_to_milestone"`.
     - Conectar explicitamente os 5 pedidos do README §5 (`"não entendi"`, `"quero uma pista"`, `"divida esta missão"` → pistas graduais ou `create_mission`; `"estou sem tempo"` → passo menor ou `reschedule_mission` em avulsas; `"replaneje minha semana"` → negociar disponibilidade e chamar `propose_plan`), lembrando que dias passados/concluídos e especial já iniciada permanecem preservados.
   - Manter `tests/unit/test_tutoring_persona.py`, `test_prompts_concordancia.py` e `make check-wheel` verdes.

---

## 4. Design de Frontend e UX (Impeccable + Frontend-Design + Emil Design Eng + Mobbin)

### 4.1 Briefing Visual e Referências (Modo *Operate* — *Dojo-Biblioteca ao Anoitecer*)

- **Paleta e superfície:** estritamente `tokens.css` (`bg-canvas`, `bg-surface`, `bg-raised`, `border-subtle`, `border-strong`, `text-primary`, `text-muted`, `action-primary` `#f2b950`, `feedback-success` `#6fd3a8`, `feedback-danger` `#f08a76`, `focus-ring`).
- **Conformidade mecânica obrigatória:** zero violações em `frontend/src/shared/ui/designLint.test.ts` e `tokens.test.ts`; todos os botões e `<summary>` clicáveis com `min-h-11` (`44px`); movimento restrito a `motion-safe` e respeitando `prefers-reduced-motion` (`base.css`), com transições curtas de `transform`/`opacity` (`<= 200ms ease-out`, zero `transition: all`).
- **Referências Mobbin aplicadas:**
  - *Chips de atalho acima do input:* inspirados na ergonomia de [Langdock](https://mobbin.com/screens/4cd79e97-0e80-4149-9bf0-db96dbcb29c0?utm_source=antigravity&utm_medium=ai-assistant&utm_source_platform=mcp), [WRITER](https://mobbin.com/screens/9652aa1a-2aeb-469c-8a84-12d4d01c788c?utm_source=antigravity&utm_medium=ai-assistant&utm_source_platform=mcp) e [Plane](https://mobbin.com/screens/567b285a-8208-4b65-b8fb-fd37b2c11237?utm_source=antigravity&utm_medium=ai-assistant&utm_source_platform=mcp) — faixa compacta logo acima do campo de texto, sem poluir a área de mensagens e sem carrossel que esconde opções.
  - *Cartão semanal consolidado em painel estreito (`384px` / mobile):* inspirado em [Manus](https://mobbin.com/screens/65f21438-4b6f-4089-8d7c-aa9076d7f235?utm_source=antigravity&utm_medium=ai-assistant&utm_source_platform=mcp) e [Lindy](https://mobbin.com/screens/9f4affd5-f387-4149-860e-95c83f9bbba5?utm_source=antigravity&utm_medium=ai-assistant&utm_source_platform=mcp) — cabeçalho com título + badge de estado/tipo, bloco principal destacado (missão especial) e itens diários recolhíveis (`<details>`) para manter legibilidade em coluna estreita sem parede de texto.

### 4.2 Orquestração Compartilhada em `App.tsx`, `Headquarters.tsx` e `Campaigns.tsx`

- **Layout raiz (`App.tsx`):**
  ```text
  [SideNav] | [Área Central: <Headquarters hidden=... /> ou <Campaigns />] | [TutorPanel (único, sempre montado)]
  ```
  - `TutorPanel` sai de `Headquarters.tsx` e passa a viver em `App.tsx`, mantendo uma única instância de `useTutorConversation`, `useActionKeys`, `useTutorStatus`, folha mobile e região viva `tutor-live` em qualquer área ativa.
  - `Headquarters.tsx` continua montado com `hidden={area !== 'headquarters'}` (preserva rascunhos de evidência/reagendamento), mas não renderiza mais `TutorPanel` nem `KairyaBubble` duplicada.
  - **Gerenciamento de `KairyaBubble` única e atualização dos E2E antigos:**
    - *Proposta recomendada (para confirmar na aprovação):* manter a **bolha contínua** entre `Quartel-General` e `Campanhas` usando uma **única instância** de `<KairyaBubble />` montada dentro de um `<main>` único orquestrado por `App.tsx` (que renderiza o conteúdo da área ativa mantendo o estado preservado sem duplicar `role="status"` nem `<main>` visível), mantendo `spoken = WeakSet` no provider para não re-tocar voz na troca de aba (além do `stopVoice()` já existente na navegação). *(Alternativa a confirmar: fechar/dispensar a bolha na troca de área caso se mantenham dois `<main>` separados.)*
    - Atualizar os E2E que antes afirmavam `tutor-panel` ausente em Campanhas (`frontend/tests/e2e/layout.spec.ts` L232-235 e `cycle.spec.ts` L389-392), que passam a validar o painel compartilhado visível nas duas áreas.
  - **Sincronização após confirmar ações e resumo de sequência em Campanhas (`App.tsx` e `LanternTrail`):**
    - `Headquarters` expõe callbacks/refs para `CycleSection`, `MissionList` e `ProgressPanel`, e `LanternTrail` expõe `LanternTrailHandle { refresh: () => void }` (via `useImperativeHandle`, igual a `CycleSectionHandle`).
    - Quando `TutorPanel` dispara `onActionConfirmed(kind)`: atualiza `MissionList.reload()`, `CycleSection.refresh()`, `ProgressPanel.refresh()` e `LanternTrail.current?.refresh()`, e despacha `topic: kind === 'propose_plan' ? 'weekPlanCreated' : 'proposalAccepted'`.
    - **Sequência e dias para o marco em `LanternTrail` sem chamada extra a `/api/cycle` (preserva `navigation.spec.ts` L131-163 e `noCrossFeatureInternals.test.ts`):** `CurrentPlanRead` (`GET /api/plans/current` e `201 POST /api/plans` se aplicável via `CurrentPlanRead` / `PlanRead`) recebe de forma aditiva `streak: int` e `days_to_milestone: int` no backend (já calculados em `_ler_plano` pelo mesmo `sequencia(historico, hoje)`, sem consulta extra ao banco e sem nova requisição HTTP no frontend). Assim `LanternTrail` exibe `streak` e `days_to_milestone` no topo (tanto com plano quanto em `no-plan`) mantendo `GET /api/cycle` exatamente em `1` chamada no HQ e `0` em Campanhas. *(Alternativa a confirmar: elevar `useCycle` para `App.tsx` e atualizar as contagens esperadas em `navigation.spec.ts`.)*

### 4.3 Os 5 Atalhos Rápidos (`TutorConversation.tsx`)

- **Posição e visual:** logo acima do `<textarea>` no `<form>`, container `flex flex-wrap gap-2` com os 5 botões:
  1. `Não entendi` (`shortcut.notUnderstood`)
  2. `Quero uma pista` (`shortcut.wantHint`)
  3. `Divida esta missão` (`shortcut.splitMission`)
  4. `Estou sem tempo` (`shortcut.shortOnTime`)
  5. `Replaneje minha semana` (`shortcut.replanWeek`)
  *(Com chaves i18n em PT-BR e EN no catálogo `frontend/src/shared/i18n/messages.*`.)*
- **Estilização:** `min-h-11 rounded-pill border border-border-strong bg-bg-raised px-3 py-2 text-sm text-text-primary hover:border-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-60 motion-safe:transition-colors motion-safe:duration-150`.
- **Interação (decisões Q8 e Q14):**
  - Desabilitados quando `inputDisabled || busy`.
  - Lista pura de textos dos 5 atalhos no idioma ativo (`SHORTCUT_TEXTS`):
    - Se `draft.trim() === ''` ou `draft.trim()` é igual a qualquer um dos textos dos atalhos (no idioma atual): chama `conversation.setDraft(text)`.
    - Se houver texto próprio digitado: chama `conversation.setDraft(`${draft.trimEnd()}\n${text}`)`.
  - Em seguida chama `inputRef` `.focus()`, movendo o cursor para o fim sem enviar automaticamente (`submit()` não é chamado).

### 4.4 Cartão Semanal Consolidado (`PlanProposalCard.tsx` e `ProposalCard.tsx`)

- **Tipos isolados em `features/tutoring/types.ts` (zero import de `missions/` ou `campaigns/`):**
  - `PlanProposalDay`: `instructions`, `completion_criterion`, `difficulty`, `estimated_minutes`.
  - `PlanProposalBonus`: `instructions`, `completion_criterion`, `estimated_minutes`.
  - `PlanProposalPayload`: `week_start`, `days` (7), `bonus`, mais campos de retrato do backend: `mode: 'create' | 'replan'`, `preserved_days: string[]`, `special_preserved: boolean`.
  - `ProposePlanAction`: `ActionBase & { kind: 'propose_plan'; payload: PlanProposalPayload }`.
  - `ActionRead = CreateMissionAction | RescheduleMissionAction | ProposePlanAction`.
  - `ConfirmRead`: `{ action: ActionRead; mission?: CreatedMission | null; plan?: { week_start: string } | null }`.
  - `ActionErrorCode`: incluir `'semana_encerrada' | 'semana_distante' | 'plano_nao_replanejavel'`.
- **Estrutura visual do `PlanProposalCard.tsx` (`data-testid="tutor-plan-proposal"`):**
  1. **Cabeçalho:** título (`Proposta de plano semanal`), data civil formatada da semana (`formatCivilDate(payload.week_start, locale)`) e `<Badge tone={payload.mode === 'replan' ? 'action' : 'neutral'}>` (`Novo plano` / `Replanejamento parcial`).
  2. **Missão Especial em destaque:** `<div className="mt-2 rounded-ui border border-action-primary bg-bg-surface p-3">` mostrando rótulo `Prova da semana`, badge `Preservada` (quando `special_preserved`), instruções, critério, dificuldade máxima (`5 de 5`) e estimativa em minutos.
  3. **Lista dos 7 dias (`ol`):** cada dia (`addCivilDays(payload.week_start, index)`) em um `<details className="rounded-ui border border-border-subtle bg-bg-surface p-2">` fechado por padrão:
     - `<summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 text-sm font-bold text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring">`: dia da semana (`civilWeekday`), resumo curto da instrução (ou indicação do dia) e `<Badge tone="neutral">Preservado</Badge>` quando o dia civil estiver em `payload.preserved_days`.
     - Conteúdo expandido: instrução completa, critério de conclusão, dificuldade (`N de 5`) e estimativa (`X min`).
  4. **Controles e desfecho:** reaproveita integralmente `DecisionControls`, `useProposalDecisionFeedback` (`confirmed` / `rejected` announcements), `RecordedFailure` e link de destino para **Campanhas** (`data-testid="proposal-campaigns-link"` ou `BoardLink` parametrizado para rota/texto de Campanhas).
- **Mapeamento de falhas e fallback de frase:**
  - `actionFailure.ts`: preencher `UNCONFIRMED_CONFIRM.propose_plan` (timeout/network/fallback) e `ACTION_FAILURE_BY_CODE` para `semana_encerrada`, `semana_distante` e `plano_nao_replanejavel` (todas com `action: 'invalidated'` e `RECORDS` `true`, espelhando a falha gravada pelo backend após recarga).
  - `TutorConversation.tsx`: atualizar `proposalLine` para retornar `'tutoring.proposal.line.plan'` quando `first.kind === 'propose_plan'` e `message.content.trim() === ''`.
  - `ProposalCard.tsx`: adicionar `case 'propose_plan'` mantendo `default: return <UnknownProposal action={action} />` exaustivo sobre `never`.

---

## 5. Critérios de Aceitação e Verificação

1. **Backend e Banco:**
   - Migration `0012` aplica upgrade limpo em banco vazio, passa `test_paridade_geral_do_esquema.py` e `test_migracoes_offline.py`, e recusa downgrade quando existir `propose_plan`.
   - Testes unitários e de integração com Postgres real cobrindo: contexto completo de ciclo e planos; `propose_plan` criando plano novo; replanejamento parcial preservando dias `<= hoje`, conclusões, XP e especial `em_andamento`/`concluida`/`expirada`; concorrência de criação manual antes da confirmação (`WeekPlanForm` → `confirmar_acao`); falhas gravadas (`semana_encerrada`, `semana_distante`, `plano_nao_replanejavel`, `proposta_invalida`); idempotência por `operation_id`; e `test_fronteira_dos_modulos.py` verde sem novos pares mútuos.
2. **Frontend, A11y e Design:**
   - Cobertura 100% (linhas, ramos, funções e instruções) no Vitest; `designLint.test.ts`, `tokens.test.ts` e `noCrossFeatureInternals.test.ts` verdes.
   - Playwright E2E cobrindo: fluxo completo com `propose_plan` via servidor falso Groq (criação e replanejamento), persistência de conversa/rascunho/stream entre QG e Campanhas, link pós-confirmação navegando para Campanhas e atualizando `LanternTrail` + `CycleSection`, clique nos 5 atalhos (vazio vs. texto próprio) e auditoria axe-core em desktop (`1280x800`) e mobile (`390x844`).
   - Detector mecânico `impeccable detect --json` limpo nos arquivos de UI alterados.
3. **Gate e Revisão:** `make check` completo (`exit 0`) no worktree `wt/kairya-ciclo-campanhas` e revisão independente somente leitura (`self`) aprovada.
