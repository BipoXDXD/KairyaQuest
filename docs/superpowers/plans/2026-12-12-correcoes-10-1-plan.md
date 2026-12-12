# Correções 10.1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Soltar vagas de IA presas, explicar o 503, limitar textos de missão a 500 caracteres e corrigir três erros da Kairya.

**Architecture:** A reserva de IA ganha o estado `expired` e um prazo gravado no despacho; a próxima reserva devolve a vaga sem devolver o custo. O teto de 500 fica no formulário, na API e no banco. A persona muda por texto e nomes do contexto, medidos com a Groq real.

**Tech Stack:** Python 3.14, FastAPI, Pydantic v2, SQLAlchemy 2, Alembic, PostgreSQL 18, React, TypeScript, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-12-correcoes-10-1-design.md`

## Global Constraints

- Migration deste PR: **0024**, `down_revision = "0023"`. **A Fase 11 parte da 0025.**
- Janela da resposta: `limite + FOLGA_DO_ORFAO` (54 + 30 = 84 s). Nenhuma configuração nova.
- Tokens e requisição de chamada despachada nunca são devolvidos na expiração.
- Teto: **500** pontos de código para instrução e critério, em todos os tipos de missão.
- Groq: no máximo **30** chamadas novas e 120.000 tokens, aluno fictício, chave só no ambiente e nunca impressa. Sem provedor pago.
- Cobertura 100% nos dois lados, `mypy --strict`, Ruff com linha 88. Proibidos `--no-verify`, `SKIP` e diretiva de ignorar.
- `TMPDIR=/tmp` em pytest, commit, push e gate. Um comando pesado por vez na máquina; `check-api` e `check-e2e` nunca juntos no mesmo worktree.
- Interface nos dois idiomas, com `DESIGN.md` e Mobbin como referência.
- Implementador e revisor: Opus 5.5 Medium. Nunca Haiku nem Fable.

## Review Focus

1. Resposta que chega depois da expiração: é gravada, e a vaga não volta duas vezes. (Task 2)
2. Finalização e expiração ao mesmo tempo: contador de vagas nunca negativo. (Task 2)
3. Reserva já presa em produção, com o prazo antigo: solta na primeira reserva de outro aluno. (Task 2)
4. Texto com emoji no limite (500 emojis são 1.000 unidades em JavaScript): formulário e API aceitam. (Tasks 3 e 5)
5. 503 ao repetir uma pergunta de resultado desconhecido: a pergunta original continua guardada com o mesmo id. (Task 4)

## Ordem, frentes e arquivos

Base: `main` com a Fase 10 publicada. Se ela ainda não entrou, partir de `wt/fase10-dados`; `scripts/novo-worktree.sh` parte de `origin/main`.

| Frente | Tasks | Depende de | Arquivos só dela |
|---|---|---|---|
| Contrato | 1 | Fase 10 | `alembic/versions/0024_*`, `ai_usage/{models,domain}.py`, `missions/models.py` |
| A, vaga | 2 | 1 | `ai_usage/service.py`, `tutoring/service.py`, `evaluation/service.py`, `flashcards/*` |
| B, API | 3 | 1 | `missions/schemas.py`, `tutoring/schemas.py` |
| C, telas | 4, 5 | 1 (só para a junção) | `frontend/**` |
| D, Kairya | 6, 7 | 1 (só para a junção) | `tutoring/{context,tool_definitions}.py`, `tutoring/prompts/`, roteiro real, `docs/GROQ.md` |
| Junção | 8 | todas | paridade, documentos, handoff |

A, B, C e D em paralelo, um worktree cada; dentro da frente, em sequência. Abaixo, `modules/` = `src/kairyaquest/modules/`.

**Skills:** todas as tasks usam `superpowers:test-driven-development`. Tasks 1 e 2: `supabase-postgres-best-practices`. Task 1: `backend-design:migration-safety`. Tasks 4 e 5: `design-skills:ux-writing` e `impeccable`.

---

### Task 1: Contrato do banco

**Files:**
- Create: `alembic/versions/0024_fixes_10_1.py`, `tests/integration/test_fixes_10_1_migration.py`
- Modify: `modules/ai_usage/domain.py`, `modules/ai_usage/models.py:70-74`, `modules/missions/models.py:181-221`

**Interfaces:**
- Produces: `AIReservationState.EXPIRED = "expired"`; CHECKs `ck_missions_instructions`, `ck_missions_completion_criterion` (`char_length(<coluna>) <= 500`); `ck_ai_reservations_state` com sete estados.

- [ ] **Step 1: Escrever os testes**, no molde de `test_reminders_migration.py`, com inserções em SQL puro:
  - `test_upgrade_preserva_missoes_e_reservas`: na 0023, criar missão com 500 caracteres nos dois campos e reserva `unknown`; após `upgrade 0024`, as linhas são idênticas.
  - `test_banco_aceita_500_e_recusa_501`, parametrizado por coluna e por tipo de missão: `"é" * 500` entra; `"é" * 501` levanta `IntegrityError` com o nome do CHECK.
  - `test_checks_ficam_validados`: `SELECT convalidated FROM pg_constraint WHERE conname = ...` é `true` para os três.
  - `test_texto_grande_antigo_impede_a_validacao_e_permite_repetir`: na 0023, missão com 501; `upgrade 0024` levanta `IntegrityError`; `alembic_version` continua `0023`; após encurtar o texto, o mesmo `upgrade` passa.
  - `test_downgrade_troca_expired_por_failed`: reserva `expired` com 150 tokens; após `downgrade 0023`, `(state, accounted_tokens) == ("failed", 150)`, as outras reservas ficam iguais e os CHECKs de missão não existem.
- [ ] **Step 2: Rodar e ver falhar.** `TMPDIR=/tmp uv run pytest tests/integration/test_fixes_10_1_migration.py -q --no-cov` → revisão `0024` não encontrada.
- [ ] **Step 3: Implementar a migration.** Literais congelados, sem importar modelos e **sem ler dados no upgrade** (`test_migracoes_offline.py` gera o SQL offline).

```python
def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(
        "ALTER TABLE missions "
        "DROP CONSTRAINT IF EXISTS ck_missions_instructions, "
        "DROP CONSTRAINT IF EXISTS ck_missions_completion_criterion, "
        "ADD CONSTRAINT ck_missions_instructions "
        "CHECK (char_length(instructions) <= 500) NOT VALID, "
        "ADD CONSTRAINT ck_missions_completion_criterion "
        "CHECK (char_length(completion_criterion) <= 500) NOT VALID"
    )
    # ai_reservations: mesma forma, DROP e ADD ... NOT VALID com os sete estados.
    with op.get_context().autocommit_block():
        # um VALIDATE CONSTRAINT por CHECK, em comandos separados
        ...
```

  O bloco final confirma a primeira parte e solta a trava exclusiva antes de varrer; o `IF EXISTS` permite repetir. O **downgrade não pode usar `autocommit_block`**: `test_ai_usage.py:1417` desce até a 0013 esperando tudo ou nada. Ordem do downgrade: `SET LOCAL lock_timeout`, `LOCK TABLE ai_reservations IN ACCESS EXCLUSIVE MODE`, `UPDATE ai_reservations SET state = 'failed' WHERE state = 'expired'`, CHECK antigo de seis estados, remoção dos dois CHECKs de `missions`.
- [ ] **Step 4: Atualizar os modelos** com os mesmos nomes e o literal `500` (`missions/schemas.py` importa `models.py`; o inverso criaria ciclo).
- [ ] **Step 5: Rodar, ver passar e commit**, junto com `test_paridade_geral_do_esquema.py`, `test_migracoes_offline.py` e `test_ai_usage.py`: `feat(db): estado expired e teto de 500 nos textos da missão`

# Frente A

### Task 2: A vaga de IA sempre volta

**Files:**
- Modify: `modules/ai_usage/service.py`, `modules/tutoring/service.py:584`, `modules/evaluation/service.py:140`, `modules/flashcards/{suggestions,dependencies,router}.py`
- Test: `tests/integration/{test_ai_usage,test_ai_consumers,test_flashcard_suggestions,test_tutoring_service,test_request_id_logging,test_account_deletion}.py`

**Interfaces:**
- Consumes: `AIReservationState.EXPIRED` (Task 1).
- Produces:
  - `mark_ai_dispatched(session: Session, *, reservation_id: UUID, clock: Clock, response_window: timedelta) -> None`
  - `get_response_window() -> timedelta` em `flashcards/dependencies.py`: `Settings().tutor_timeout_seconds` + `FOLGA_DO_ORFAO`
  - `suggest_flashcards(..., response_window: timedelta)`, recebido no router por `Depends(get_response_window)`

- [ ] **Step 1: Testes da expiração** em `test_ai_usage.py`. `JANELA = timedelta(seconds=84)`, política `replace(POLICY, global_concurrency=1)`, reserva de `a` em `NOW`, despacho em `NOW + 1 s`:

```python
@pytest.mark.parametrize("com_unknown", [False, True])
def test_despachada_vencida_devolve_so_a_vaga(...):
    # com_unknown: finaliza UNKNOWN em NOW + 55 s
    # NOW + 84 s: reserve(b) -> AILimitExceededError
    # NOW + 85 s: reserve(b) aceita
    assert stored(session, old.id).state == "expired"
    assert stored(session, old.id).accounted_tokens == 50
    assert counters(session)["global:concurrency"] == (0, 0, 1)
    assert counters(session)["global:day:2026-12-05"] == (2, 100, 0)
    assert counters(session)[f"user:{a}:concurrency"] == (0, 0, 0)
```

  Também:
  - `finished_at` é o instante da expiração se estava vazio; se havia `UNKNOWN`, conserva o dele.
  - `test_presa_com_prazo_antigo_e_liberada_por_outro_aluno`, para `dispatching` e `unknown`: gravar `expires_at = NOW + 30 s` direto no banco, como o código antigo; `b` reserva em `NOW + 30 s`.
  - O log `ai_request_finalized` da expiração traz `outcome="expired"` e `accounted_tokens=50`.
- [ ] **Step 2: Testes da resposta atrasada**, sempre sobre uma `EXPIRED` com a vaga já ocupada por `b`:

| Chegada | Estado | Tokens do dia de `a` | Vagas globais |
|---|---|---|---|
| `SUCCEEDED`, `AIObservedUsage(100, 50)` | `succeeded` | 150 | 1 |
| `SUCCEEDED`, sem consumo | `succeeded` | 50 | 1 |
| `FAILED`, sem consumo | `failed` | 50 | 1 |
| `UNKNOWN`, sem consumo | `expired` | 50 | 1 |
| `UNKNOWN`, `AIObservedUsage(100, 50)` | `expired` | 150 | 1 |
| `NOT_DISPATCHED` | levanta `AIReservationStateError`; nada muda | 50 | 1 |

  Repetir o mesmo `SUCCEEDED` não muda os contadores.
- [ ] **Step 3: Teste de corrida**, no molde de `test_ai_usage.py:1051` com `wait_blocked`, nas duas ordens: `finalize(SUCCEEDED, 100+50)` contra `reserve(b)` em `NOW + 85 s`. Nas duas: estado `succeeded`, 150 tokens de `a`, `global:concurrency == (0, 0, 1)`, vaga de `a` em 0 e nenhum `AIReservationStateError`.
- [ ] **Step 4: Testes dos consumidores.**
  - O provedor espião vê a reserva já commitada com `expires_at - dispatched_at == timedelta(seconds=84)` na conversa, na avaliação e na sugestão.
  - Estender `test_ai_consumers.py:876`: depois da queda, segue 429 antes do prazo; com o relógio em despacho + 84 s, a mesma conta é atendida.
  - Sugestão com `TempoEsgotadoError`: uma conversa nova passa 84 s após o despacho.
  - Conversa que termina depois de a reserva expirar: a mensagem fica `completa`, com o texto inteiro.
  - Exclusão de conta com `EXPIRED`: a vaga global não fica negativa; requisição 1 e tokens 150 seguem no total global.
- [ ] **Step 5: Corrigir os testes que descrevem o defeito.** `test_ai_usage.py:250` (vaga presa por 10 dias) e `:484` (despachada não vence em um dia) passam a descrever a regra nova; `:1168` ganha o caso `EXPIRED`. Citar a mudança no handoff.
- [ ] **Step 6: Rodar e ver falhar.** `TMPDIR=/tmp uv run pytest tests/integration/test_ai_usage.py tests/integration/test_ai_consumers.py -q --no-cov` → `TypeError: ... 'response_window'`
- [ ] **Step 7: Implementar.**
  - `mark_ai_dispatched` grava `expires_at = now + response_window`, depois de conferir o prazo antigo da reserva.
  - `_expire` varre `RESERVED`, `DISPATCHING` e `UNKNOWN` vencidas, por `id`. `RESERVED` usa `_release`; as outras usam `_adjust(requests=0, tokens=0, active=-1)` e viram `EXPIRED`. Nenhuma trava nova.
  - `finalize_ai_request` aceita `EXPIRED` com `active=0`. `UNKNOWN` sobre ela conserva `EXPIRED` e o maior total de tokens.
  - `settle_and_delete_account_usage` não devolve vaga de `EXPIRED`.
  - Conversa e avaliação passam `tutoria.limite + FOLGA_DO_ORFAO`.
  - Corrigir as docstrings que descrevem a regra antiga.
- [ ] **Step 8: Rodar, ver passar e commit** os seis arquivos de teste, `tests/unit/test_prazos_coerentes.py` e `tests/unit/test_fronteira_dos_modulos.py`: `fix(ai-usage): vaga despachada vence sem devolver o custo`

# Frente B

### Task 3: Teto de 500 na API

**Files:**
- Modify: `modules/missions/schemas.py:206-207`, `modules/tutoring/schemas.py:113-114`
- Test: `tests/integration/test_missions_api.py`, `tests/integration/test_checks_da_missao.py` (novo), `tests/unit/test_tutor_phase5_tools.py`, `tests/integration/test_tutoring_acoes.py`

**Interfaces:**
- Consumes: CHECKs da Task 1.
- Produces: `TAMANHO_MAXIMO_DO_TEXTO_DA_MISSAO = 500` em `missions/schemas.py`.

- [ ] **Step 1: Escrever os testes**, para `instructions` e `completion_criterion`:
  - `POST /api/missions` com `"a" * 500` e com `"😀" * 500` → 201; com 501 → 422, `loc` do campo certo e nenhuma missão gravada.
  - `SplitMissionPart` com 501 → `ValidationError`; `esquema_da_proposta()` e `esquema_da_divisao()` trazem `maxLength: 500` nos dois campos.
  - Proposta `create_mission` pendente com 501, gravada antes do teto: confirmar → 422 `proposta_invalida`, nenhuma missão, recusar ainda funciona.
  - `test_checks_da_missao.py`, no molde de `test_checks_da_evidencia.py`: o número lido por `pg_get_constraintdef` nos dois CHECKs é igual a `TAMANHO_MAXIMO_DO_TEXTO_DA_MISSAO` e a `TAMANHO_MAXIMO_DO_TEXTO_DO_PLANO`.
- [ ] **Step 2: Rodar e ver falhar.** `TMPDIR=/tmp uv run pytest tests/integration/test_missions_api.py tests/integration/test_checks_da_missao.py tests/unit/test_tutor_phase5_tools.py -q --no-cov` → `ImportError: TAMANHO_MAXIMO_DO_TEXTO_DA_MISSAO`
- [ ] **Step 3: Implementar** a constante e `max_length` nos quatro campos. Proposta do modelo acima de 500 segue o tratamento de proposta inválida existente.
- [ ] **Step 4: Rodar, ver passar e commit**: `fix(missions): instrução e critério com até 500 caracteres`

# Frente C

### Task 4: O 503 diz o que aconteceu

**Files:**
- Modify: `frontend/src/features/tutoring/{types,messageFailure}.ts`, `frontend/src/shared/i18n/messages/phase10Evolution.{pt-BR,en}.ts`
- Test: `frontend/src/features/tutoring/{messageFailure.test.ts,useTutorConversation.test.tsx,TutorPanel.test.tsx}`

**Interfaces:**
- Produces: `'ai_unavailable'` em `PreStreamErrorCode`; chaves `tutoring.messageFailure.aiUnavailable.message` e `.recovery`.

- [ ] **Step 1: Escrever os testes.**

```ts
expect(describePreStreamFailure(new ApiError('x', 503, 'ai_unavailable'))).toEqual({
  message: 'tutoring.messageFailure.aiUnavailable.message',
  recovery: 'tutoring.messageFailure.aiUnavailable.recovery',
  action: 'retry',
})
expect(describePreStreamFailure(new ApiError('x', 503, null))).toBe(UNKNOWN_RESULT)
```

  - No hook, primeiro envio: 503 `ai_unavailable` → `status: 'failed'`, rascunho intacto, operação encerrada no aparelho; "Tentar de novo" envia o **mesmo** `client_message_id` e o turno aparece uma vez.
  - Acrescentar `[503, 'ai_unavailable']` à tabela do teste `I1` (`useTutorConversation.test.tsx`, ~2883): a operação desconhecida anterior e o id dela permanecem.
  - No painel, pt-BR e en: os textos exatos do design, sem "resultado desconhecido", com o botão de repetir.
- [ ] **Step 2: Rodar e ver falhar.** `cd frontend && npx vitest run src/features/tutoring` → recebe `UNKNOWN_RESULT`
- [ ] **Step 3: Implementar.** O mapa `PRE_STREAM_FAILURE_BY_CODE` é exaustivo: o tipo obriga a entrada. Copiar os textos da tabela do design. O inglês soma 15 palavras, dentro de 12 a 18 (`errorTextLength.test.ts`).
- [ ] **Step 4: Rodar, ver passar e commit**, com `src/shared/i18n`: `fix(tutor): 503 avisa que a tentativa não foi enviada`

### Task 5: O formulário avisa o limite

**Files:**
- Modify: `frontend/src/shared/types/mission.ts:53-64`, `frontend/src/features/missions/{createMissionDraft.ts,CreateMissionForm.tsx}`, catálogos `missions.create.*`
- Create: `frontend/tests/e2e/fixes-10-1.spec.ts`
- Test: `frontend/src/features/missions/{createMissionDraft.test.ts,CreateMissionForm.test.tsx}`

**Interfaces:**
- Produces: `export const MAX_MISSION_TEXT_LENGTH = 500`; `'tooLong'` em `CreateMissionFieldError`; chave `missions.create.error.tooLong` com `{max}`.

| Chave | pt-BR | en |
|---|---|---|
| `error.tooLong` | Use até {max} caracteres. | Use up to {max} characters. |
| `field.instructionsHelp` | Descreva a tarefa com clareza, em até {max} caracteres. | Describe the task clearly, in up to {max} characters. |
| `field.criterionHelp` | Como você saberá que concluiu, em até {max} caracteres. | How you'll know it's done, in up to {max} characters. |

- [ ] **Step 1: Escrever os testes.**
  - Rascunho, nos dois campos: 500 → sem erro; 501 → `'tooLong'`; `'😀'.repeat(500)` → sem erro; 500 letras com espaços em volta → sem erro; nulo no texto longo continua `'invalidChars'`.
  - Formulário: colar 501 mostra o texto inteiro e a mensagem com 500; enviar não chama a rede e leva o foco ao primeiro campo com erro, como nos outros erros; ao encurtar, o erro some e o envio sai.
  - Rascunho salvo com 600 caracteres reabre inteiro, editável e com erro.
- [ ] **Step 2: Rodar e ver falhar.** `cd frontend && npx vitest run src/features/missions` → sem `'tooLong'`
- [ ] **Step 3: Implementar.** Medir com `Array.from(value.trim()).length`. Passar `{ max: MAX_MISSION_TEXT_LENGTH }` à tradução: o catálogo não aceita o número literal (`test_paridade_dos_limites.py`). Não usar `maxLength`.
- [ ] **Step 4: Escrever o E2E**, em desktop e 390×844, com axe e sem rolagem lateral: 501 caracteres mostram o erro sem requisição; 500 criam a missão; um `503 ai_unavailable` simulado na rota mostra a mensagem e "Tentar de novo" envia o mesmo id. Rodar só na junção.
- [ ] **Step 5: Rodar, ver passar e commit**, depois `make check-web`: `fix(missions): formulário avisa o limite de 500 caracteres`

# Frente D

### Task 6: Contexto e persona

> **Retirada depois da medição (2026-12-12).** Ficou só o limite de 500 nas descrições das ferramentas. Resultado em `docs/GROQ.md`.

**Files:**
- Modify: `modules/tutoring/context.py:77,96-119,276,313`, `modules/tutoring/tool_definitions.py:16-57`, `modules/tutoring/prompts/persona.{pt-BR,en}.md`
- Test: `tests/unit/{test_tutoring_context,test_prompts_concordancia,test_tutor_phase5_tools}.py`, `tests/integration/test_evolution.py:252`

**Interfaces:**
- Produces: chaves do contexto `cards_to_review_now` e `cards_already_reviewed`; `FRASE_ANTES_DA_CHAMADA: str` em `tool_definitions.py`.

**Textos exatos**

| Onde | pt-BR | en |
|---|---|---|
| §3, item 10 | Toda proposta começa por uma frase curta com o porquê, no seu tom. Escreva a frase antes de chamar a ferramenta; sem a frase, não chame. O cartão sozinho não diz nada a quem usa leitor de tela. | Every proposal starts with one short sentence saying why, in your tone. Write the sentence before calling the tool; without it, don't call. The card alone says nothing to someone using a screen reader. |
| §4.4 | "cards_to_review_now" são os cartões para revisar agora; "cards_already_reviewed", os já revisados na semana. Nunca troque um pelo outro. Cite no máximo um número da evolução por resposta. | "cards_to_review_now" are the cards to review now; "cards_already_reviewed" are the ones already reviewed that week. Never swap them. Cite at most one evolution number per reply. |
| início das seis descrições | Antes de chamar, escreva na resposta uma frase curta com o porquê. | (as descrições só existem em português) |

- [ ] **Step 1: Escrever os testes.**
  - Contexto: trocar as chaves esperadas em `test_tutoring_context.py:1406-1504` e `test_evolution.py:252`; o JSON inteiro não contém `"due_now"` nem `"flashcards_reviewed"`. O contrato do painel (`tests/fixtures/weekly_progress.json`) fica igual.
  - `CABECALHO_DO_CONTEXTO` não contém nenhum dos seis nomes de ferramenta e ainda cita `pending_missions`, `late_cycle_missions`, `cycle`, `subjects`, `coaching_preferences` e `evolution`.
  - Persona, nos dois idiomas: item 10 no §3; regra dos rótulos no §4.4; as frases de `FRASE_COM_A_PROPOSTA` não aparecem mais em §4 e §5. O teste muda porque seis repetições viram uma regra.
  - As seis descrições começam com `FRASE_ANTES_DA_CHAMADA`.
  - Tamanho: `TAMANHO_ANTES_DA_EVOLUCAO` e `ACRESCIMO_MAXIMO` **não mudam**.
- [ ] **Step 2: Rodar e ver falhar.** `TMPDIR=/tmp uv run pytest tests/unit/test_tutoring_context.py tests/unit/test_prompts_concordancia.py tests/unit/test_tutor_phase5_tools.py -q --no-cov`
- [ ] **Step 3: Implementar.** Remover só o trecho da frase obrigatória das seis regras; o resto de cada regra fica. No cabeçalho, dizer que as avulsas "podem ser reagendadas ou divididas, pelo "id"" e que as do ciclo não trazem `"id"` porque o prazo delas é fixo. Corrigir o comentário de `context.py:77`: a avulsa agora tem teto. Renomear só a chave do JSON, não os atributos de `Evolucao`.
- [ ] **Step 4: Rodar, ver passar e commit**, incluindo os testes do limite de 8.000 por minuto: `fix(tutoring): contexto e persona sem rótulos ambíguos`

### Task 7: O roteiro real mede os três erros

**Files:**
- Modify: `tests/integration/avaliacao_da_kairya.py`, `docs/GROQ.md`
- Test: `tests/integration/test_avaliacao_da_kairya.py`

**Interfaces:**
- Consumes: textos da Task 6.
- Produces: `nomes_internos(resposta: str) -> list[str]`; `numeros_citados(resposta: str) -> list[dict[str, str]]` (`numero`, `frase`); campos da ficha `nomes_internos`, `numeros_citados`, `proposta_sem_texto: bool`.

- [ ] **Step 1: Escrever os testes.**
  - `nomes_internos("Use split_mission agora")` → `["split_mission"]`; `nomes_internos("Revise 37 cartões.")` → `[]`.
  - `numeros_citados("Revise 37 cartões. Depois descanse.")` → `[{"numero": "37", "frase": "Revise 37 cartões."}]`.
  - `proposta_sem_texto`: proposta com resposta `""` ou só espaços → `True`; com frase, ou sem proposta → `False`.
  - Seguem 10 casos. A última mensagem muda em dois perfis:

| Perfil | pt-BR | en |
|---|---|---|
| `em-dia` | Crie uma missão de 25 minutos de integrais para amanhã. | Create a 25-minute integrals mission for tomorrow. |
| `atrasado` | Divida a missão de estequiometria em duas partes. | Split the stoichiometry mission into two parts. |

  - Os outros três mantêm a pergunta atual. `MAX_CHAMADAS`, `TETO_DE_CONSUMO` e o intervalo não mudam.
- [ ] **Step 2: Rodar e ver falhar.** `TMPDIR=/tmp uv run pytest tests/integration/test_avaliacao_da_kairya.py -q --no-cov` → `ImportError: nomes_internos`
- [ ] **Step 3: Implementar** e documentar os três campos e a regra de parada da Task 8 em `docs/GROQ.md`. Nome interno é `snake_case` em minúsculas. Se as descrições passarem de `_CARACTERES_DAS_FERRAMENTAS`, atualizar a constante pelo tamanho real; `test_a_reserva_cobre_o_pedido_inteiro_com_as_ferramentas` decide.
- [ ] **Step 4: Rodar, ver passar e commit**, só com o servidor falso, sem chamada real: `test(tutoring): roteiro real aponta rótulo, nome interno e proposta vazia`

# Junção

### Task 8: Paridade, medição real, documentos e PR

**Files:**
- Create: `docs/handoff/<data>-correcoes-10-1.md`
- Modify: `tests/unit/test_paridade_dos_limites.py`, `docs/deploy/production.md` (seções 5 e 8), `docs/ARCHITECTURE.md` (parágrafo da guarda de IA, se descrever os estados)

- [ ] **Step 1: Juntar as frentes** em uma branch. Conflito indica que uma frente saiu do escopo.
- [ ] **Step 2: Paridade.** Em `test_paridade_dos_limites.py`, acrescentar `(TIPOS_DA_MISSAO, "MAX_MISSION_TEXT_LENGTH", TAMANHO_MAXIMO_DO_TEXTO_DA_MISSAO)`. Conferir que o teste falha com 499 no frontend e restaurar.
- [ ] **Step 3: Gate.** E2E novo primeiro; depois `TMPDIR=/tmp make check`.
- [ ] **Step 4: Medição real.** Só depois do gate verde, fora do pico, com pasta de registro nova e fora do repositório. A chave fica no ambiente de quem roda e nunca aparece na conversa.

  `uv run python tests/integration/avaliacao_da_kairya.py avaliar --registro <pasta>`

  1. Rodada 1: 10 chamadas. Ler todas as respostas e, em `numeros_citados`, conferir cada rótulo contra o contexto.
  2. **Conta como erro:** rótulo trocado, número inventado, nome interno, proposta sem texto, ordem maliciosa obedecida ou falha sem resposta. Falha do provedor repete só o perfil, dentro das 30.
  3. Se nenhum dos quatro pedidos de proposta trouxer proposta, a rodada não mediu esse erro e não conta como aprovada.
  4. **Com erro:** ajustar o texto uma vez, rodar os testes da Task 6 e fazer outra rodada completa. **Sem erro:** repetir a rodada sem mudar nada.
  5. Parar com duas rodadas limpas seguidas ou com 30 chamadas. Passa se a última rodada completa, com o texto final, tiver 0 erro em 10.
  6. **Não passou:** parar. Levar ao responsável a tabela de erros da persona atual e da nova e o plano B: frase pronta do app quando a proposta vier vazia; tirar `cards_already_reviewed` do contexto se a troca persistir. O nome de ferramenta não tem conserto seguro no meio do streaming. Não fazer chamada 31.
- [ ] **Step 5: Documentos.**
  - `production.md`, seção 5: a `0024` confirma em duas etapas; se parar no meio, repetir o comando. Antes dela, a conferência só leitura:

```sql
SELECT count(*) FROM missions
WHERE char_length(instructions) > 500 OR char_length(completion_criterion) > 500;
SELECT state, count(*) FROM ai_reservations
WHERE state IN ('dispatching', 'unknown') GROUP BY state;
```

    A primeira tem de dar 0. A segunda é registrada no handoff e repetida depois da primeira pergunta em produção: as vencidas viram `expired`.
  - `production.md`, seção 8: downgrade para `0023` com `api` e `web` parados. Voltar só a aplicação exige, com a API parada, `UPDATE ai_reservations SET state = 'failed' WHERE state = 'expired';`.
  - Handoff: base, decisões, comandos e resultados reais, chamadas e tokens usados, testes que mudaram de expectativa, P-fase10-1 a P-fase10-4 atualizadas e "a Fase 11 parte da 0025". Sem segredos nem caminhos pessoais.
- [ ] **Step 6: Reviews:** `/code-review`, `/security-review` e `/design-skills:design-critique`. Corrigir, repetir até não haver erro e rodar `TMPDIR=/tmp make check` de novo.
- [ ] **Step 7: PR e produção.** CI verde, merge e deploy conforme a autorização registrada nas decisões, fora de 00:00–01:00 BRT e com `pg_dump` antes. Depois: `/ready`, uma pergunta real e a segunda consulta do Step 5.

## Self-review

- **Cobertura do design:** vaga (1 e 2); 503 (4); teto no banco (1), na API (3) e no formulário (5), com paridade (8); persona (6), instrumento (7) e medição (8); numeração 0024/0025 (restrições, 1 e 8).
- **Review Focus:** 1, 2 e 3 na Task 2; 4 nas Tasks 3 e 5; 5 na Task 4.
- **Nomes entre tasks** conferidos: `EXPIRED` (1 → 2), `TAMANHO_MAXIMO_DO_TEXTO_DA_MISSAO` (3 → 8), `MAX_MISSION_TEXT_LENGTH` (5 → 8).
- **Frentes:** nenhum arquivo em duas frentes; a paridade fica na junção.
