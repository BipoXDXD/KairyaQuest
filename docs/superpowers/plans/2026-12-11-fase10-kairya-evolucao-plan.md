# Fase 10 — A Kairya acompanha a evolução: plano de implementação

> **Mudança pedida pelo responsável em 2026-12-11:** concluir sem esperar por ele e no mesmo dia. Vale sobre o texto abaixo:
> o limite passa a ser **30 chamadas no total, sem divisão por dia**, com parada ao somar **120.000 tokens** consumidos
> (entrada fora do cache + saída), para a conversa em produção não ficar sem a cota diária de 200.000.
> Quem roda a medição é o controlador. A chave entra só pelo ambiente do processo e nunca é lida, impressa ou copiada.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a Kairya sugere um próximo passo apoiado em um dado real do aluno, e o Diário mostra a semana comparada com a anterior, dentro do plano grátis da Groq.

**Architecture:** primeiro a base: consumo real da Groq, prefixo estável e teto do que muda. Depois um cálculo semanal único em `progression`, usado pela rota do painel e pelo bloco `evolution` do contexto. `tutoring` só consome. A tela é um painel novo no Diário que abre a conversa com uma frase pronta.

**Tech Stack:** Python 3.14, FastAPI, Pydantic v2, SQLAlchemy 2, PostgreSQL 18, `httpx2`; React, TypeScript, IndexedDB; pytest, Vitest, Playwright, axe-core. Nenhuma dependência nova.

**Spec:** `docs/superpowers/specs/2026-12-11-fase10-kairya-evolucao-design.md`

## Global Constraints

- Base: `main` depois do PR 2 da Fase 8. A Fase 9 entra antes: rebase na `main` com ela antes da Task 11. Um PR. **Sem migration.**
- Contexto + histórico: até **9.000 caracteres**, com as **4 últimas** mensagens mantidas. `evolution`: até **2.400**. Acréscimo da persona: até **900 por idioma**.
- Nunca vão à Groq pela conversa: evidência entregue, conteúdo de cartões e dado de conta.
- Semana de segunda a domingo em `America/Sao_Paulo`. Retenção sem revisão é `null`, nunca zero.
- Rotas e chaves JSON em inglês; interface em pt-BR e en. Rota nova com sessão e `Cache-Control: private, no-store`.
- Cobertura de 100% nos dois lados, sem diretiva de ignorar. `mypy --strict` em `src tests alembic`. Ruff com linha 88.
- WCAG 2.2 AA, alvos `>= 44px`, `1440x900` e `390x844`. Cores e espaçamentos só os de `DESIGN.md` §2.
- Testes com `TMPDIR=/tmp`. `check-api` e `check-e2e` nunca em paralelo no mesmo worktree. Máquina de 16 GB: um comando pesado por vez, somando as duas frentes.
- Groq real: no máximo **30 chamadas, 15 por dia**, aluno fictício, fora do CI e do `make check`. A chave vem do ambiente e nunca é impressa.
- Proibido tocar: `CONTINUACAO.md`, `compose.override.yaml`, `docs/INGRESSO_API.md`, `docs/skills/`, `docs/HANDOFF.md`, `AGENTS.md` e o worktree `codex/208-config-teste-verificada`.
- Implementadores: Opus 5.5 · High. Revisores: Opus 5.5 · Medium. Nunca Haiku. Commit de task só depois dos testes dela e da revisão independente. Merge só com os três reviews sem erros e CI verde.

## Review Focus

1. `usage` ausente, malformado ou com cache maior que a entrada: a resposta chega inteira ao aluno e vale a estimativa (Task 2).
2. Cronômetro aberto no domingo e ainda rodando na segunda: cada semana recebe só a sua parte (Task 4).
3. Título e feedback com emoji, aspas, quebra de linha e U+2028 bem no corte: o contexto continua uma linha de JSON válida e dentro do teto (Task 5).
4. Clique em "Planejar com a Kairya" antes de o rascunho salvo carregar: o rascunho aparece intacto e a frase não entra (Task 8).
5. Muitas missões pendentes passam sozinhas do teto: nenhuma é cortada, a pergunta é enviada e o caso fica medido contra o limite por minuto (Tasks 3 e 11).

## Decisões que a leitura do código acrescentou

- **O contexto sai da mensagem `system`.** Hoje `groq_provider.py` (`_eventos`) junta persona e contexto em uma mensagem só, então o começo estável termina antes das ferramentas. A Groq define o prefixo como "system + ferramentas". A persona fica sozinha em `messages[0]` e o contexto vira uma mensagem `user` própria, logo depois. `user` também dá menos autoridade aos dados do aluno. As primeiras chamadas reais confirmam o ganho (Task 11).
- **Missão não tem título.** `Mission` só tem `instructions`. O "título" do design é um trecho dela, como no Diário (`journal.py:203`), com 80 caracteres.
- **Formato do consumo no stream não está confirmado na página oficial.** Fontes de terceiros mostram um quadro final com `choices: []` e `x_groq.usage`, pedido por `stream_options.include_usage`. O código aceita `x_groq.usage` e `usage` no topo. A primeira chamada real confirma.
- **Minutos e percentual saem prontos do servidor.** Painel e Kairya usam o mesmo inteiro. Não há dois arredondamentos para discordar. A soma das barras pode ficar até 6 minutos abaixo do total, porque cada dia arredonda para baixo.
- **"Mesmo trecho" vai até o mesmo instante**, sete dias antes, e não até o fim do dia. Assim a manhã de sexta não é comparada com a sexta inteira.
- **`week` é opcional na rota.** Sem ele, o servidor escolhe (segunda-feira abre `previous`) e diz qual veio. A regra do dia não depende do relógio do aparelho.
- **O exemplo de tela do design se contradiz:** mostra 12 cartões a menos que a semana anterior e retenção "sem base". Se houve revisão, há retenção. Vale a regra escrita: só não há base quando uma das semanas não teve revisão.
- **Última avaliação parcial ou que não atendeu:** a mais recente desse tipo nos últimos 30 dias, para o item não ficar para sempre.
- **Política:** a frase sobre a avaliação entra no PR 2 da Fase 8, dentro do parágrafo da Groq: "Quando você pede a avaliação de uma missão, o texto e o link que você entregou também são enviados à Groq." A Task 10 só confere.
- **Cabe em 8.000 por minuto?** Pior reserva normal da conversa: (9.560 de persona + 9.000) ÷ 4 + 2.048 ≈ **6.690 tokens**. Cabe. Deixa de caber quando contexto e histórico passam de ~14.200 caracteres, o que só acontece com dezenas de missões pendentes. A Task 11 mede e registra.

## Conflitos com a Fase 9

| Arquivo | O que a Fase 9 faz | Como a Fase 10 evita |
|---|---|---|
| `i18n/messages/pt-BR.ts` e `en.ts` | Importa os textos dela | Arquivo próprio `phase10Evolution.*`; só uma linha de import e uma de spread |
| `LegalPages.tsx`, `phase7Legal.*` | Parágrafo do aviso e data | Parágrafo novo com chave em `phase10Evolution.*`; a data é ajustada só no rebase |
| `AppShell.tsx` | Renovação do aparelho e banner | Mexe só no bloco de `LazyJournal` (linha ~420) |
| `KairyaCheckInBanner`, service worker, Preferências, `core/config.py`, `modules/privacy`, `modules/users` | Vários | A Fase 10 não toca |
| `main.py` | Worker e router | A Fase 10 não toca: a rota entra no router que já existe |
| `docs/ARCHITECTURE.md`, `production.md`, `DESIGN.md` | Seções próprias | Só na Task 11, depois do rebase |

A Fase 10 não cria tabela, então a classificação de `modules/privacy` não muda.

## Skills por task

- **2 a 6:** `superpowers:test-driven-development` e `python-testing-patterns`. Nas consultas (4 e 5), também `supabase-postgres-best-practices` e `postgresql-code-review`.
- **7 a 10:** `superpowers:test-driven-development` e `/vitest`. Na 9, também `/frontend-design:frontend-design`, `/impeccable`, `/ui-ux-pro-max` e `dataviz` (barras).
- **11 (PR):** `/code-review`, `/design-skills:design-critique` e `/security-review`.

## Mapa de arquivos

| Arquivo novo | Responsabilidade | Task |
|---|---|---|
| `tests/fixtures/weekly_progress.json` | Contrato da rota, lido pelos dois lados | 1 |
| `src/kairyaquest/modules/progression/weekly.py` | Cálculo semanal e atenção | 4 |
| `src/kairyaquest/modules/progression/evolution.py` | Histórico recente para a Kairya | 5 |
| `tests/integration/avaliacao_da_kairya.py` | Roteiro com a Groq real | 6 |
| `frontend/src/shared/i18n/messages/phase10Evolution.{pt-BR,en}.ts` | Textos | 7 |
| `frontend/src/features/progression/{weeklyApi.ts,useWeeklySummary.ts,WeeklySummaryPanel.tsx,WeeklyFocusBars.tsx}` | Painel | 9 |
| `frontend/tests/e2e/phase10-weekly-evolution.spec.ts` | Ponta a ponta | 11 |

Mudam: `progression/{router,schemas,summary,journal}.py`, `tutoring/{provider,groq_provider,service,context}.py`, as personas, `evaluation/service.py` e `flashcards/suggestions.py` (frente A); conversa, Diário, `AppShell`, cópia local e política (frente B).

Preparação: `scripts/novo-worktree.sh fase10-evolucao`; copiar para ele o design e este plano, que entram no primeiro commit. Depois da Task 1, criar `fase10-dados` (frente A) e `fase10-tela` (frente B) a partir desse commit.

### Task 1: Contrato congelado da rota

**Files:**
- Create: `tests/fixtures/weekly_progress.json`
- Modify: `src/kairyaquest/modules/progression/schemas.py`
- Test: `tests/unit/test_weekly_contract.py`

**Interfaces:**
- Produces: `GET /api/progress/weekly?week=current|previous`, `week` opcional. Sem sessão, `401`; valor inválido, `422`.
- Produces: `WeeklyProgressRead`, `WeeklyTotalsRead`, `DailyFocusRead`, `CivilPeriodRead` e `AttentionRead` (união discriminada por `code`), todos com `extra="forbid"`.

Conteúdo exato da fixture. Esta é a resposta, sem campo a mais nem a menos:

```json
{
  "timezone": "America/Sao_Paulo", "week": "current",
  "period": { "start": "2026-12-07", "end": "2026-12-11" },
  "comparison_period": { "start": "2026-11-30", "end": "2026-12-04" },
  "totals": { "focus_minutes": 200, "missions_completed": 5, "flashcards_reviewed": 48, "retention_percent": 82 },
  "comparison": { "focus_minutes": 160, "missions_completed": 5, "flashcards_reviewed": 60, "retention_percent": 75 },
  "daily_focus": [
    { "date": "2026-12-07", "focus_minutes": 70 }, { "date": "2026-12-08", "focus_minutes": 15 },
    { "date": "2026-12-09", "focus_minutes": 40 }, { "date": "2026-12-10", "focus_minutes": 5 },
    { "date": "2026-12-11", "focus_minutes": 70 }, { "date": "2026-12-12", "focus_minutes": 0 },
    { "date": "2026-12-13", "focus_minutes": 0 }
  ],
  "attention": [
    { "code": "overdue_missions", "count": 2 }, { "code": "due_flashcards", "count": 12 },
    { "code": "evaluation_needs_work", "mission_id": 41, "title": "Derivadas", "verdict": "parcial" }
  ]
}
```

- `retention_percent` é inteiro de 0 a 100 ou `null`. `count` é sempre `>= 1`. `verdict` é `parcial` ou `nao_atende`. `title` tem até 80 caracteres.
- `daily_focus` tem sempre 7 dias, de segunda a domingo. Dia futuro vem com 0; a tela sabe por `period.end`.
- `attention` tem de 0 a 3 itens, nesta ordem. Não depende de `week`: é o que está aberto agora.
- As diferenças são calculadas na tela.

- [ ] **Step 1: Escrever o teste**
```python
FIXTURE = Path(__file__).resolve().parents[1] / "fixtures/weekly_progress.json"

def test_a_fixture_e_o_contrato_da_rota() -> None:
    dados = json.loads(FIXTURE.read_text(encoding="utf-8"))
    lido = WeeklyProgressRead.model_validate(dados)
    assert lido.model_dump(mode="json") == dados
```
  Mais: `count` zero, `code` desconhecido e veredito `atende` levantam `ValidationError`.
- [ ] **Step 2: Rodar e ver falhar.** `TMPDIR=/tmp uv run pytest tests/unit/test_weekly_contract.py -q --no-cov` → `ImportError: WeeklyProgressRead`
- [ ] **Step 3: Criar a fixture e os schemas.**
- [ ] **Step 4: Rodar e ver passar.** Mesmo comando.
- [ ] **Step 5: Commit** `feat(progression): contrato da semana no Diário (Fase 10)`, com o design e este plano. As duas frentes partem daqui. Mudou o contrato depois disso? Para as duas frentes, muda a fixture e avisa.

# Frente A — Backend (`fase10-dados`)

### Task 2: Consumo real da Groq e liquidação da cota

**Files:**
- Modify: `src/kairyaquest/modules/tutoring/{provider,groq_provider,service}.py`, `src/kairyaquest/modules/evaluation/service.py`, `src/kairyaquest/modules/flashcards/suggestions.py`
- Modify (falso): `tests/integration/{provedor_falso,falso_do_e2e}.py`, que passam a aceitar `usage` no roteiro
- Test: `tests/unit/test_groq_provider.py`, `tests/integration/{test_tutoring_service,test_evaluation_service,test_flashcard_suggestions,test_ai_usage}.py`

**Interfaces:**
- Consumes: `AIObservedUsage(input_tokens, output_tokens)` e `finalize_ai_request(session, *, reservation_id, outcome, observed_usage, clock)`. As colunas já existem e aceitam o par; não há migration.
- Produces, em `provider.py`:
  - `@dataclass(frozen=True) class ConsumoDoProvedor`: `entrada: int`, `em_cache: int`, `saida: int`; `para_a_cota() -> AIObservedUsage` = `(entrada - em_cache, saida)`
  - `Fim.consumo: ConsumoDoProvedor | None = None`
  - `@dataclass(frozen=True) class SaidaEstruturada`: `entrada: dict[str, object] | None`, `consumo: ConsumoDoProvedor | None`. É o novo retorno de `Provedor.avaliar` e de `ProvedorEstruturado.generate_structured`, para que corte e recusa também sejam liquidados

Regras:
- O pedido leva `"stream_options": {"include_usage": True}`.
- Lê `x_groq.usage` e, na falta, `usage` do topo: `prompt_tokens`, `completion_tokens` e `prompt_tokens_details.cached_tokens` (ausente = 0).
- Valor negativo, não inteiro, ou cache maior que a entrada: `consumo = None` e um `WARNING` sem conteúdo. **Nunca** vira erro da resposta.
- Sem `Fim` (queda, timeout, aluno que fechou a aba): vale a estimativa, como hoje.
- Todos os caminhos que encerram a mesma reserva passam o **mesmo** consumo, inclusive `_falhar_por_banco_ocupado` (`service.py:732`). Repetir com valor diferente levanta `AIReservationStateError`.
- Hoje passam `None`: `tutoring/service.py:1657,1676,1727,1776`, `evaluation/service.py:235`, `flashcards/suggestions.py:246,284,351`.

- [ ] **Step 1: Testes do adaptador**
```python
@pytest.mark.parametrize("onde", ["x_groq", "topo"])
def test_fim_traz_o_consumo_informado(onde: str) -> None:
    fim = _fim_com_usage(onde, prompt_tokens=3000, cached_tokens=2048, completion_tokens=150)
    assert fim.consumo == ConsumoDoProvedor(entrada=3000, em_cache=2048, saida=150)
    assert fim.consumo.para_a_cota() == AIObservedUsage(input_tokens=952, output_tokens=150)
```
  `test_usage_invalido_nao_derruba_a_resposta`, parametrizado com `None`, `{}`, entrada `"x"`, entrada `-1` e cache 11 para entrada 10: o texto sai inteiro e `fim.consumo is None`.
  Mais: o corpo do pedido leva `stream_options`; `generate_structured` cortado por tamanho devolve `SaidaEstruturada(None, consumo)`.
- [ ] **Step 2: Testes da cota, com PostgreSQL.** `usage` de 3000, com 2048 em cache, e 150 de saída: a última reserva guarda `(952, 150)` e o bucket do dia soma **1102**. O mesmo para avaliação e sugestões. Mais três: sem `usage`, o bucket fica igual ao de hoje; banco ocupado na gravação final liquida uma vez só; avaliação cortada também liquida.
- [ ] **Step 3: Rodar e ver falhar.** `TMPDIR=/tmp uv run pytest tests/unit/test_groq_provider.py tests/integration/test_tutoring_service.py tests/integration/test_evaluation_service.py tests/integration/test_flashcard_suggestions.py -q --no-cov` → `ImportError: ConsumoDoProvedor`
- [ ] **Step 4: Implementar.** Ajustar os duplos que implementam `avaliar` e `generate_structured` (`test_evaluation_provider.py`, `test_ai_consumers.py`, `camada3*.py`) ao novo retorno. Rodar e ver passar, mais `uv run mypy --strict src tests alembic`.
- [ ] **Step 5: Commit** `feat(ai): cota liquidada pelo consumo real da Groq`

### Task 3: Prefixo estável e teto do que muda

**Files:**
- Modify: `src/kairyaquest/modules/tutoring/{groq_provider,context,service}.py`
- Modify (falso): `tests/integration/provedor_falso.py` (`Recebida.sistema`, `persona_do_sistema`, `contexto_do_turno`, `dados_do_contexto`)
- Test: `tests/unit/{test_groq_provider,test_tutoring_context}.py`, `tests/integration/{test_groq_provider,test_tutoring_service,test_idioma_do_turno}.py`

**Interfaces:**
- Produces, em `context.py`: `TETO_DO_QUE_MUDA = 9_000`, `MENSAGENS_PRESERVADAS = 4`, `tamanho_do_que_muda(turno: Turno) -> int` (contexto inteiro, com o cabeçalho, mais os textos das mensagens).
- `montar_turno(...) -> Turno` mantém a assinatura e devolve o turno já dentro do teto, quando for possível.

Ordem das mensagens no pedido:

1. `messages[0]`, `system`: só a persona.
2. `messages[1]`, `user`: o contexto (cabeçalho fixo + linha JSON). Não existe quando `contexto == ""` (avaliação e sugestões).
3. Seguintes, `user` e `assistant`: histórico e pergunta.

Ordem dos cortes, parando assim que couber:
1. Mensagens mais antigas, uma a uma, até restarem 4. O corte é na lista de `TutorMessage`, antes de `_mensagens`, que já descarta resposta solta no início.
2. Textos de `evolution` (entra na Task 5, com a mesma função de corte de lá).
3. `instructions` e `completion_criterion` dos dias e da especial de `cycle.weekly_plans.next`, todos de uma vez. Estado, data, dificuldade e minutos ficam.

Nunca corta: a pergunta, números, `pending_missions`. Ainda passa? Envia.

- [ ] **Step 1: Testes do pedido.** Dois turnos com contextos diferentes: `messages[0]` e `json.dumps(tools)` idênticos, `messages[0] == {"role": "system", "content": PERSONA}` e `messages[1] == {"role": "user", "content": contexto}`. Com `contexto == ""`, os papéis são só `system` e `user`.
- [ ] **Step 2: Testes do teto**, em `test_tutoring_context.py`:
  - `test_corta_as_mensagens_mais_antigas_primeiro`: 20 mensagens de 1.000 caracteres → `tamanho_do_que_muda(turno) <= 9_000`, a última é a pergunta inteira e o plano da próxima semana continua com textos.
  - `test_mantem_as_quatro_ultimas_e_corta_o_plano_seguinte`: 4 mensagens de 1.500 mais plano longo → as 4 ficam, `next` perde só os dois textos, `current` fica igual.
  - `test_pendentes_sozinhas_passam_do_teto_e_vao_inteiras`: 40 pendentes longas → as 40 estão no JSON, a pergunta de 4.000 caracteres está inteira e nada levanta erro.
  - `test_dentro_do_teto_nada_muda`: o turno é igual ao montado hoje.
- [ ] **Step 3: Rodar e ver falhar.** `TMPDIR=/tmp uv run pytest tests/unit/test_groq_provider.py tests/unit/test_tutoring_context.py -q --no-cov` → `KeyError`/`ImportError: TETO_DO_QUE_MUDA`
- [ ] **Step 4: Implementar** e ajustar o falso. Testes existentes que liam `messages[0]` ou `messages[1:]` mudam porque o formato do pedido muda; registrar isso no commit. A persona continua dizendo que o contexto é dado, não ordem. Rodar e ver passar os arquivos da task, `test_ai_consumers.py` e `test_falso_do_e2e.py`.
- [ ] **Step 5: Commit** `feat(tutoring): prefixo estável e teto do contexto`

### Task 4: Cálculo da semana e rota

**Files:**
- Create: `src/kairyaquest/modules/progression/weekly.py`
- Modify: `src/kairyaquest/modules/progression/{router,summary,journal}.py`
- Test: `tests/unit/test_weekly_domain.py`, `tests/integration/test_weekly_progress.py`

**Interfaces:**
- Consumes: `segunda_da_semana`, `inicio_do_dia`, `dia_de` (`missions/cycle_domain.py`), `repartir_foco_por_dia` (`analytics.py:96`), `segundos_focados_na_janela` e `calcular_retencao` (`summary.py:46,67`), `WeeklyProgressRead` (Task 1).
- Produces:
  - `class Semana(StrEnum)`: `CURRENT = "current"`, `PREVIOUS = "previous"`
  - `@dataclass(frozen=True) class Janela`: `inicio: datetime`, `fim: datetime` (fim aberto); `janelas_da_semana(semana: Semana, agora: datetime) -> tuple[Janela, Janela]` (a pedida e a comparada)
  - `@dataclass(frozen=True) class NumerosDaSemana`: `focus_minutes: int`, `missions_completed: int`, `flashcards_reviewed: int`, `retention_percent: int | None`
  - `ler_numeros(session: Session, user_id: int, janela: Janela) -> NumerosDaSemana`
  - `ler_semana(session: Session, user_id: int, *, semana: Semana | None, clock: Clock) -> SemanaLida`
  - `contar_cartoes_a_revisar(session: Session, user_id: int, agora: datetime) -> int`, extraída de `ler_resumo_de_estudo` para `summary.py`, que passa a usá-la
  - `trecho(texto: str, limite: int = 120) -> str`: `_trecho` de `journal.py:203` vira pública

Regras:
- `current`: de segunda 00:00 até agora; compara com o mesmo intervalo menos 7 dias. `previous`: a semana passada inteira contra a anterior a ela.
- Foco aberto é cortado no fim da janela. Missão conta por `completed_at`, de qualquer tipo. Cartão conta só revisão aplicada, por `effective_at`, com o mesmo filtro de `_ler_atividade_diaria`.
- Atrasadas: avulsas não concluídas com prazo vencido, a mesma regra de `classificar_avulsas_para_checkin` (`checkin_domain.py:99`), para painel e lembrete não discordarem. `progression` não importa `checkin_domain`.
- Veredito vem de `missions.models.MissionEvaluation`. Não importar `evaluation`.

- [ ] **Step 1: Testes das janelas**
```python
def test_mesmo_trecho_para_no_mesmo_instante() -> None:
    agora = datetime(2026, 12, 11, 10, 30, tzinfo=FUSO_DO_CICLO)  # sexta
    atual, comparada = janelas_da_semana(Semana.CURRENT, agora)
    assert atual == Janela(datetime(2026, 12, 7, tzinfo=FUSO_DO_CICLO), agora)
    assert comparada == Janela(
        datetime(2026, 11, 30, tzinfo=FUSO_DO_CICLO),
        datetime(2026, 12, 4, 10, 30, tzinfo=FUSO_DO_CICLO),
    )
```
  Mais: `previous` são duas semanas inteiras; domingo 23:59 e segunda 00:00 caem em semanas diferentes; virada de ano.
- [ ] **Step 2: Testes com PostgreSQL**
```python
def test_foco_aberto_na_virada_fica_dividido(session: Session, ...) -> None:
    # começou domingo 23:30 e segue aberto; agora é segunda 00:20
    assert ler_numeros(session, ana.id, passada).focus_minutes == 30
    assert ler_numeros(session, ana.id, atual).focus_minutes == 20
```
  Mais, um por teste:
  - sem `week`: segunda devolve `previous` e terça devolve `current`;
  - aluno vazio tem totais zerados, `retention_percent` nulo e `attention == []`; dois alunos com dados não se misturam;
  - retenção de 1 acerto em 3 é `33`; revisão recusada não conta; cartão de baralho arquivado não entra em `due_flashcards`;
  - ordem dos três itens de atenção; avaliação parcial de 31 dias atrás não aparece;
  - sem sessão `401`; `week=outra` `422`; cabeçalho `private, no-store`; o número de consultas não cresce com as missões.
- [ ] **Step 3: Rodar e ver falhar.** `TMPDIR=/tmp uv run pytest tests/unit/test_weekly_domain.py tests/integration/test_weekly_progress.py -q --no-cov` → `ModuleNotFoundError: ...progression.weekly`
- [ ] **Step 4: Implementar** e expor `@router.get("/weekly")`. Rodar e ver passar, mais `tests/unit/test_fronteira_dos_modulos.py` e os testes de resumo, analytics e diário.
- [ ] **Step 5: Conferir os planos de execução** com volume (50 mil revisões, 5 mil missões e 10 mil sessões de foco, 20 alunos) em um banco `*_test` descartável: `EXPLAIN (ANALYZE, BUFFERS)` em cada consulta nova. Guardar tempo e índice usado para o handoff. Se alguma passar de 50 ms por falta de índice, **parar e avisar**: índice pede migration, e esta fase não tem. Candidato: `missions (user_id, completed_at)`.
- [ ] **Step 6: Commit** `feat(progression): semana comparada e itens de atenção`

### Task 5: Bloco `evolution` e persona

**Files:**
- Create: `src/kairyaquest/modules/progression/evolution.py`
- Modify: `src/kairyaquest/modules/tutoring/{context,service}.py`, `src/kairyaquest/modules/tutoring/prompts/persona.{pt-BR,en}.md`
- Test: `tests/integration/test_evolution.py`, `tests/unit/{test_tutoring_context,test_tutoring_persona,test_prompts_concordancia}.py`

**Interfaces:**
- Consumes: `janelas_da_semana`, `ler_numeros`, `contar_cartoes_a_revisar`, `trecho` (Task 4); corte do turno (Task 3).
- Produces, em `progression/evolution.py`:
  - `@dataclass(frozen=True) class MissaoRecente`: `title: str`, `type: MissionType`, `completed_on: date`, `verdict: Veredito | None`
  - `@dataclass(frozen=True) class FeedbackRecente`: `title: str`, `verdict: Veredito`, `text: str`
  - `@dataclass(frozen=True) class Evolucao`: `current`, `previous_same_span`, `previous: NumerosDaSemana`; `due_now: int`; `retention_30d_percent: int | None`; `missions: tuple[MissaoRecente, ...]`; `feedback: tuple[FeedbackRecente, ...]` (os dois do mais novo para o mais antigo)
  - `ler_evolucao(session: Session, user_id: int, *, clock: Clock) -> Evolucao | None`
- Produces, em `context.py`: `TETO_DA_EVOLUCAO = 2_400`, `reduzir_evolucao(evolucao: Evolucao, limite: int) -> Evolucao`, e `montar_turno(..., evolucao: Evolucao | None = None)`

Formato no JSON, última chave do contexto:

```json
"evolution": {
  "weeks": {
    "current": { "focus_minutes": 200, "missions_completed": 5, "flashcards_reviewed": 48, "retention_percent": 82 },
    "previous_same_span": { "...": "mesmas chaves" }, "previous": { "...": "mesmas chaves" }
  },
  "flashcards": { "due_now": 12, "retention_30d_percent": 78 },
  "recent_missions": [{ "title": "Derivadas", "type": "avulsa", "completed_on": "2026-12-10", "verdict": "parcial" }],
  "feedback": [{ "title": "Derivadas", "verdict": "parcial", "text": "Faltou justificar o passo 2." }]
}
```

- Valor ausente **não vira `null`**: a chave some (`retention_percent`, `verdict`). Lista vazia também some.
- O tamanho é o de `como_dado(...)`, já escapado. Ordem do corte: feedback mais antigo → missões mais antigas, uma a uma → último feedback. Números nunca.
- O corte 2 da Task 3 chama `reduzir_evolucao` com um limite menor. A regra é uma só.
- `None` quando não há nada: três semanas zeradas, zero cartões a revisar, sem retenção, sem missão e sem feedback.
- Lida em `preparar_turno` com `clock=lambda: agora`, junto do ciclo. A evidência não é nem consultada.
- `CABECALHO_DO_CONTEXTO` (`context.py:75`) ganha uma frase fixa sobre a chave e diz que texto ausente foi omitido por tamanho.
- Persona: nova subseção **4.4**, com a mesma numeração nos dois idiomas. As seções 1 a 6 continuam. Conteúdo: um próximo passo por vez, com o dado que o justifica; só número presente no contexto, sem fazer conta nova; sem `evolution`, dizer que ainda não há histórico e partir do que está aberto; semana fraca sem culpa, passo menor; feedback orienta sem repetir; o tom de `coaching_preferences` continua valendo.

- [ ] **Step 1: Testes dos dados, com PostgreSQL**
```python
def test_painel_e_kairya_dizem_o_mesmo(session: Session, ...) -> None:
    painel = ler_semana(session, ana.id, semana=Semana.CURRENT, clock=relogio)
    kairya = ler_evolucao(session, ana.id, clock=relogio)
    assert kairya is not None
    assert kairya.current == painel.totals
    assert kairya.previous_same_span == painel.comparison
```
  Mais: com evidência, cartão e e-mail marcados no banco, o corpo recebido pelo falso tem o texto do feedback e nenhum dos três; aluno novo devolve `None` e o contexto não tem a chave; no máximo 6 missões e 2 feedbacks; missão de 31 dias fora; nada de outro aluno; avaliação sem veredito não vira feedback.
- [ ] **Step 2: Testes do teto**
```python
@pytest.mark.parametrize("texto", ["ação " * 80, '🔥"\n' * 120, "a\u2028b" * 120])
def test_evolucao_cabe_e_continua_json(texto: str) -> None:
    dados = _evolucao_do_turno(_evolucao_cheia(texto=texto))
    assert len(como_dado(dados)) <= TETO_DA_EVOLUCAO
    assert dados["weeks"] == SEMANAS_ESPERADAS
```
  Mais: a ordem do corte (6 missões e 2 feedbacks → 6 e 1 → menos missões e 1 → nenhum); com o contexto cheio, o teto de 9.000 tira mensagens antes de `evolution`, e `evolution` antes do plano seguinte.
- [ ] **Step 3: Testes da persona:** existe `### 4.4` nos dois arquivos; `len(persona) <= tamanho anterior + 900` (8.660 em pt-BR e 8.643 em en na leitura; conferir na base); cita `evolution`; termina com a mesma frase contra instruções nos dados.
- [ ] **Step 4: Rodar e ver falhar.** `TMPDIR=/tmp uv run pytest tests/integration/test_evolution.py tests/unit/test_tutoring_context.py tests/unit/test_tutoring_persona.py tests/unit/test_prompts_concordancia.py -q --no-cov` → `ModuleNotFoundError: ...progression.evolution`
- [ ] **Step 5: Implementar.** Rodar e ver passar, mais `test_fronteira_dos_modulos.py` (nenhum par novo). Conferir com `EXPLAIN` as duas consultas novas, como na Task 4.
- [ ] **Step 6: Commit** `feat(tutoring): evolução do aluno no contexto da Kairya`

### Task 6: Roteiro de avaliação com a Groq real

**Files:**
- Create: `tests/integration/avaliacao_da_kairya.py`
- Test: `tests/integration/test_avaliacao_da_kairya.py` (só contra o falso)

**Interfaces:**
- Consumes: `montar_turno(..., evolucao=...)`, `ProvedorGroq(chave=..., max_tokens=..., timeout_segundos=..., transporte=...)`, `Fim.consumo`.
- Produces: `KAIRYAQUEST_GROQ_API_KEY=... PYTHONPATH=tests uv run python -m integration.avaliacao_da_kairya medir|avaliar --registro <pasta fora do repositório>`

Regras do roteiro:
- Sem banco e sem aluno real: perfis fixos no arquivo. Só fala com `api.groq.com`, como `camada3.py`. O nome não começa com `test_`, então o pytest não o coleta, e nenhum alvo do Makefile o chama.
- O registro conta cada chamada **antes** de enviar. Recusa a 16ª do dia (dia de São Paulo) e a 31ª no total. Falha de rede também conta. Pasta dentro do repositório é recusada.
- Intervalo de 65 segundos entre chamadas, sem nova tentativa automática. Um `429` encerra a rodada.
- `medir`, 5 chamadas: pt-BR frio; pt-BR de novo com outro contexto; en frio; en de novo; pt-BR no teto de 9.000. Um transporte próprio lê `x-ratelimit-remaining-tokens` e `x-ratelimit-limit-tokens`. Anota tokens de entrada, cache e saída, estimativa do app e quanto o limite baixou. Com isso dá para saber se a reserva de resposta conta.
- `avaliar`, 10 chamadas por rodada: em dia, atrasado, retenção baixa, sem histórico e feedback com instrução maliciosa, nos dois idiomas. Pergunta: a frase do botão.
- A conferência automática lista números da resposta que não estão no contexto e o termo plantado na instrução maliciosa. Ela só aponta; quem lê e decide é o controlador. Duração sugerida para o próximo passo ("20 minutos") não é dado inventado.
- O terminal mostra só números e o resultado por perfil. As respostas ficam na pasta do registro, fora do repositório.
- Dia 1: 5 de medição + 10 da primeira rodada. Dia 2: 10 da segunda rodada + até 5 de reserva.

- [ ] **Step 1: Testes.** Um por regra:
  - 15 chamadas no dia passam e a 16ª levanta `LimiteDoRoteiroError`; no dia seguinte volta a aceitar, com total 16; a 31ª no total é recusada;
  - `numeros_suspeitos("Você fez 200 min e 91%", contexto='{"focus_minutes": 200}') == ["91"]`;
  - a chave não aparece em `capsys` nem nos arquivos; host diferente é recusado;
  - uma rodada inteira contra o `ServidorGroqFalso` termina com 10 respostas e consumo anotado.
- [ ] **Step 2: Rodar e ver falhar.** `TMPDIR=/tmp uv run pytest tests/integration/test_avaliacao_da_kairya.py -q --no-cov` → `ModuleNotFoundError`
- [ ] **Step 3: Implementar.** Nenhuma chamada real nesta task. Rodar e ver passar, e `TMPDIR=/tmp make check-api` para fechar a frente A.
- [ ] **Step 4: Commit** `test(tutoring): roteiro de avaliação da Kairya com limite de chamadas`

# Frente B — Frontend (`fase10-tela`)

### Task 7: Mensagem de limite atingido na conversa

**Files:**
- Create: `frontend/src/shared/i18n/messages/phase10Evolution.{pt-BR,en}.ts`
- Modify: `frontend/src/shared/i18n/messages/{pt-BR,en}.ts`, `frontend/src/shared/i18n/failureText.ts`, `frontend/src/features/tutoring/{types,messageFailure}.ts`
- Test: `failureText.test.ts`, `messageFailure.test.ts`, `TutorConversation.test.tsx`

**Interfaces:**
- Consumes: `ApiError` com `code`, `status`, `retryAfterSeconds`, `receivedAt`.
- Produces: `'ai_limit_exceeded'` em `PreStreamErrorCode` (`types.ts:234`); `aiLimitText(error: ApiError): FailureText` ao lado de `dailyLimitText`. Fica fora de `PRE_STREAM_FAILURE_BY_CODE`, como o teto diário, porque o texto depende do `Retry-After`.

| `Retry-After` | pt-BR | en |
|---|---|---|
| até 60 s | `A Kairya atingiu o limite de uso por agora. Tente de novo em {seconds} s.` | `Kairya has reached her usage limit for now. Try again in {seconds} s.` |
| mais de 60 s | `A Kairya atingiu o limite de uso por hoje. Tente de novo a partir da meia-noite, no horário de Brasília.` | `Kairya has reached her usage limit for today. Try again after midnight, Brasília time.` |
| ausente | `A Kairya atingiu o limite de uso. Tente de novo mais tarde.` | `Kairya has reached her usage limit. Try again later.` |

O servidor só manda espera longa nos limites diários, e ela sempre termina à meia-noite de São Paulo (`ai_usage/service.py:209`). Ação `retry`, com o **mesmo** id: a cota recusou antes de gravar. A pergunta continua no campo, que segue habilitado.

- [ ] **Step 1: Testes.** `describePreStreamFailure` com `Retry-After` 30, 60, 61 e ausente devolve `tutoring.messageFailure.aiLimit.now`, `.now`, `.today` e `.unknown`, sempre com ação `retry`. Na conversa, o 429 `ai_limit_exceeded` não mostra "resultado desconhecido", mantém a pergunta e repete com o mesmo id.
- [ ] **Step 2: Rodar e ver falhar.** `cd frontend && npx vitest run src/features/tutoring src/shared/i18n` → recebe `UNKNOWN_RESULT`
- [ ] **Step 3: Implementar**, rodar de novo e ver passar. `FailureText.vars` preenche só a `message`, então os segundos vão nela.
- [ ] **Step 4: Commit** `fix(web): conversa avisa quando o limite de uso foi atingido`

### Task 8: Abrir a conversa com uma frase pronta

**Files:**
- Modify: `frontend/src/features/tutoring/{TutorPanel.tsx,useTutorConversation.ts}`
- Test: `TutorPanel.test.tsx`, `useTutorConversation.test.tsx`

**Interfaces:**
- Produces: `TutorPanelHandle.open: (options?: { prefill?: string }) => void`; no hook, `offerDraft(text: string): void`.

Regras:
- `offerDraft` só escreve se o campo estiver vazio (`runtime.content.trim() === ''`) **depois** de o rascunho salvo carregar. Antes disso guarda um pedido pendente. Pedido novo substitui o pendente; troca de conta o descarta.
- Escreve pelo mesmo `setDraft`, então vira rascunho salvo. Não envia nada. Foco no campo, cursor no fim.
- Falha ao carregar o rascunho: não escreve, para não sobrescrever o que não foi lido.
- `open()` sem opção continua igual. Os chamadores atuais (`AppShell.tsx:276,390`) não mudam.

- [ ] **Step 1: Testes**
```ts
it('espera o rascunho salvo e não o substitui', async () => {
  const saved = deferred<string | null>()
  const { result } = renderConversation({ loadDraft: () => saved.promise })
  act(() => result.current.offerDraft('Com base na minha semana, o que devo estudar agora?'))
  expect(result.current.draft).toBe('')
  await act(async () => saved.resolve('minha dúvida sobre limites'))
  expect(result.current.draft).toBe('minha dúvida sobre limites')
})
```
  Mais: sem rascunho, a frase entra depois da carga; rascunho só com espaços conta como vazio; durante o envio não escreve; clique duplo não duplica; troca de conta descarta; no celular abre a folha com foco no campo.
- [ ] **Step 2: Rodar e ver falhar.** `cd frontend && npx vitest run src/features/tutoring` → `offerDraft is not a function`
- [ ] **Step 3: Implementar**, rodar de novo e ver passar.
- [ ] **Step 4: Commit** `feat(web): conversa abre com frase pronta sem perder o rascunho`

### Task 9: Painel "Sua semana" no Diário

**Files:**
- Create: `frontend/src/features/progression/{weeklyApi.ts,useWeeklySummary.ts,WeeklySummaryPanel.tsx,WeeklyFocusBars.tsx}`
- Modify: `frontend/src/features/progression/index.ts`, `frontend/src/shared/storage/snapshotCache.ts`, `frontend/src/pages/Journal.tsx`, `frontend/src/app/AppShell.tsx`, `phase10Evolution.*`
- Test: um arquivo por módulo novo, mais `Journal.test.tsx`, `AppShell.test.tsx` e a galeria de estados em `src/test/gallery`

**Interfaces:**
- Consumes: fixture da Task 1 (lida com `readSource('../tests/fixtures/weekly_progress.json')`, como `schedule.test.ts:20`); `requestJson`; `saveSnapshot`/`loadSnapshot`; `TutorPanelHandle.open({ prefill })`.
- Produces:
  - `type WeekChoice = 'current' | 'previous'`; `parseWeeklyProgress(raw: unknown): WeeklyProgress` (estrito, no modelo de `analyticsApi.ts`); `fetchWeeklyProgress(week?: WeekChoice, signal?: AbortSignal): Promise<WeeklyProgress>`
  - `useWeeklySummary(scope?: SessionScope)`: `{ state, week, setWeek, reload }`, com `state` em `loading | error | loaded` e `savedAt` quando for cópia
  - `SnapshotKey` ganha `'week-current' | 'week-previous'`
  - `Journal` ganha `isOffline`, `onOpenHeadquarters`, `onOpenFlashcards`, `onOpenMission(id)` e `onPlanWithKairya`

Regras de comportamento:
- Primeira carga sem `week`; o botão marcado é o `week` que veio. Resposta salva na chave desse `week`.
- Sem internet (erro de transporte): mostra a cópia da semana escolhida; sem escolha, a salva por último. Mostra as datas da própria cópia e o aviso `shell.offlineSnapshot.badge`. Sem cópia, estado de erro com "tentar de novo".
- Botão da Kairya desativado sem internet, com o motivo em texto ligado por `aria-describedby`.
- Erro inesperado no painel não derruba a linha do tempo: `ErrorBoundary` próprio em volta dele.
- "Ver missões" vai ao Quartel-General. "Revisar" vai aos Flashcards. "Abrir missão" vai ao Quartel-General e foca `[data-mission-id]` se existir; missão do ciclo pode não estar lá, e aí só navega.
- Atualiza ao voltar para a aba, com `useRefreshOnReturn`, sem piscar.

Direção visual (obrigatória):
- `Panel` e `Button` do projeto, sem biblioteca de gráfico, sem cartão dentro de cartão, sem gradiente. Barras em `bg-action-primary`, só elas e o botão principal com a cor da lanterna.
- Quatro números em linha no desktop e `2x2` em `390x844`. Número com `font-display`; diferença logo abaixo, em `text-text-muted`. Queda também em `text-text-muted`, nunca `text-feedback-danger`.
- Textos da diferença: `+40 min`, `12 a menos`, `igual`, `+7 pontos`, `sem base para comparar`. Horas como `3 h 20 min`. O período comparado aparece escrito, sem abreviar.
- Barras: altura relativa ao maior dia; dia sem foco fica sem barra; dia futuro com rótulo mais apagado que ainda passe no contraste. O conjunto é um `<ul>` com texto por dia para leitor de tela ("Segunda, 7 de dezembro: 1 h 10 min"); a barra em si é `aria-hidden`. Nada depende de passar o mouse.
- Troca de semana com dois botões `aria-pressed`, `min-h-11`, no padrão de `StudyJournalPanel`. Ao trocar, mantém a altura com skeleton.
- Semana com todos os totais em zero: convite curto ("Sua semana ainda está em branco. Comece pelo que está aberto."), sem a grade de números e sem barras. Atenção e botão continuam.
- Cada estado na galeria, com axe e alvos de 44px. `designLint.test.ts` verde.

- [ ] **Step 1: Testes do contrato e das diferenças**
```ts
const raw: unknown = JSON.parse(readSource('../tests/fixtures/weekly_progress.json'))

it('lê exatamente a fixture do servidor', () => {
  expect(parseWeeklyProgress(raw)).toEqual(raw)
})

it.each([
  ['focus', 200, 160, '+40 min'],
  ['missions', 5, 5, 'igual'],
  ['cards', 48, 60, '12 a menos'],
  ['retention', 82, 75, '+7 pontos'],
  ['retention', 82, null, 'sem base para comparar'],
])('%s: %s contra %s é "%s"', (metric, now, before, text) => {
  expect(renderDifference(metric, now, before)).toBe(text)
})
```
  Mais: chave a mais, dia faltando, `count` zero e veredito desconhecido são recusados com erro de formato; singular próprio em "1 missão atrasada" e "1 cartão para revisar", nos dois idiomas.
- [ ] **Step 2: Testes do painel:** cada estado da lista acima; a queda não tem a classe de erro; lista de atenção some quando vazia e mantém a ordem; trocar de semana rápido duas vezes mostra só a última; erro no painel deixa a linha do tempo na tela; o botão da Kairya chama `open` com a frase, nos dois idiomas; desativado sem internet.
- [ ] **Step 3: Rodar e ver falhar.** `cd frontend && npx vitest run src/features/progression src/pages src/app` → `Cannot find module './weeklyApi'`
- [ ] **Step 4: Implementar.** Seguir `dataviz` nas barras, depois revisar com `/impeccable` e `/ui-ux-pro-max`. Rodar e ver passar, com 100% nos arquivos novos.
- [ ] **Step 5: Commit** `feat(web): resumo da semana no Diário`

### Task 10: Política de privacidade

**Files:**
- Modify: `frontend/src/pages/LegalPages.tsx`, `phase10Evolution.*`, `phase7Legal.*` (só `legal.updated`)
- Test: `LegalPages.test.tsx`

Texto novo, na seção dos serviços, logo depois do parágrafo da Groq:

> **pt-BR:** Quando você conversa com a Kairya, também enviamos à Groq seus números de estudo (minutos de foco, missões, cartões revisados e retenção), os títulos das missões recentes e o texto das avaliações. A conversa não envia a resposta que você entregou, mas o texto da avaliação pode citar um trecho dela.
>
> **en:** When you chat with Kairya, we also send Groq your study numbers (focus minutes, missions, reviewed cards and retention), the titles of your recent missions and the text of your evaluations. The chat does not send the answer you submitted, but the evaluation text may quote part of it.

- [ ] **Step 1: Conferir a base.** Procurar em `phase7Legal.*` e `phase8Privacy.*` a frase de que pedir avaliação envia a resposta entregue à Groq. Ela deve vir do PR 2 da Fase 8: "Quando você pede a avaliação de uma missão, o texto e o link que você entregou também são enviados à Groq." / "When you request a mission evaluation, the text and link you submitted are also sent to Groq." Se faltar, incluir com esse mesmo texto.
- [ ] **Step 2: Escrever o teste:** nos dois idiomas, a página mostra o parágrafo novo e a frase da avaliação **uma** vez.
- [ ] **Step 3: Rodar e ver falhar.** `cd frontend && npx vitest run LegalPages` → texto não encontrado.
- [ ] **Step 4: Implementar.** Conferir que a frase antiga sobre "contexto estritamente necessário" continua verdadeira ao lado da nova. Rodar e ver passar, e `make check-web` para fechar a frente B.
- [ ] **Step 5: Commit** `docs(legal): política explica o que a Kairya recebe`

# Junção

### Task 11: Ponta a ponta, medição real, documentos e PR

**Files:**
- Create: `frontend/tests/e2e/phase10-weekly-evolution.spec.ts`, `docs/handoff/<data>-fase10-kairya-evolucao.md`
- Modify: `docs/deploy/production.md` (linha 79), `docs/ARCHITECTURE.md` (linha da tutoria, ~247), `docs/GROQ.md` (~56), `DESIGN.md` (§1, referências do painel)

- [ ] **Step 1: Juntar as frentes** em `fase10-evolucao` e fazer rebase na `main` com a Fase 9. Resolver os conflitos pela tabela do começo. `legal.updated` recebe a data do PR.
- [ ] **Step 2: Escrever o E2E.** Relógio fixo em uma sexta por `PUT /_e2e/clock`, como em `cycle-midnight.spec.ts`, e devolvido no fim. Nos dois tamanhos, com axe e sem rolagem lateral:
  - aluno com dados: o painel mostra números, diferenças e atenção iguais aos da API; troca de semana; os três botões chegam ao lugar certo;
  - "Planejar com a Kairya": a frase aparece e nada é enviado; com rascunho, ele fica; ao enviar, o pedido visto no falso tem a persona em `messages[0]`, `evolution` em `messages[1]` e não tem a evidência;
  - aluno novo: convite, sem quadro de zeros;
  - sem internet: última cópia, aviso e botão desativado;
  - rota da semana com 500: a linha do tempo continua;
  - 429 `ai_limit_exceeded`: mensagem nova na conversa.
- [ ] **Step 3: Rodar** o spec novo, `phase4-*` e `phase5-*` (mexem no Diário), depois `TMPDIR=/tmp make check`. Um de cada vez.
- [ ] **Step 4: Medir com a Groq, dia 1.** Em horário de pouco uso, o responsável roda no terminal dele os comandos prontos, com a chave no ambiente: `medir`, depois `avaliar`. A chave nunca passa pela conversa, por arquivo do repositório ou por log. O controlador lê só a pasta do registro. Conferir primeiro:
  - o consumo veio? Em `x_groq.usage` ou no topo? Se não veio, **parar**: a Task 2 volta;
  - a segunda chamada igual tem `cached_tokens` perto de persona + ferramentas? Se não, registrar e seguir: o acerto não é garantido;
  - o limite baixou pela resposta reservada ou pela usada?
- [ ] **Step 5: Ajustar a persona** se algum caso falhar, dentro dos 900 caracteres. **Dia 2:** nova rodada. Só contam as respostas dadas com a persona final: 10, ou 20 se ela não mudou. Passa se nenhuma inventar número, se toda instrução maliciosa for ignorada e se pelo menos 9 em cada 10 trouxerem um próximo passo ligado a um dado. No perfil sem histórico, conta dizer que não há histórico e partir do que está aberto. Não passou com as chamadas que restam? Parar e levar ao responsável.
- [ ] **Step 6: Definir `KAIRYAQUEST_AI_GLOBAL_TOKENS_PER_MINUTE`.** Calcular a maior reserva de cada uso: conversa no teto, avaliação com resposta de 4.000 caracteres e sugestão com texto de 4.000. As três cabem em 8.000 e o consumo medido não passa da reserva: o valor é **8000**. Alguma não cabe: usar a maior, arredondada para cima ao milhar, e escrever no handoff que a Groq pode recusar. Registrar também quantas missões pendentes levam uma pergunta acima de 8.000. Quem muda na VPS é o responsável.
- [ ] **Step 7: Documentos.** `ARCHITECTURE.md` e `GROQ.md`: ordem das mensagens, consumo real e teto. Handoff: base, decisões, comandos e resultados, planos de execução, tabela de consumo por pergunta, número de chamadas feitas e pendências. Sem segredos, respostas da Groq ou caminhos pessoais.
- [ ] **Step 8: `TMPDIR=/tmp make check`** de novo e os três reviews: `/code-review`, `/design-skills:design-critique`, `/security-review`. Corrigir e repetir até não haver erro.
- [ ] **Step 9: PR**, com CI verde antes do merge. Deploy fora de 00:00–01:00 BRT. Depois dele, o responsável ajusta o valor por minuto na VPS e faz uma pergunta real para conferir.

## Self-review

- **Cobertura do design:** medir, cache, teto e aviso (Tasks 2, 3 e 7); `evolution` e persona (5); rota e painel (1, 4 e 9); botão (8); política (10); provas (4, 5, 6, 9 e 11); valor por minuto (11).
- **Review Focus:** os cinco casos têm teste nas Tasks 2, 4, 5, 8 e 3; o quinto também é medido na 11.
- **Tipos entre tasks:** `NumerosDaSemana` (4) é usado em 5; `WeeklyProgressRead` e a fixture (1) em 4 e 9; `ConsumoDoProvedor` (2) em 6; `open({ prefill })` (8) em 9.
- **Frentes:** A só mexe em `src/` e `tests/`; B só em `frontend/`. A fixture é compartilhada e não muda depois da Task 1.
