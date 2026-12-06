# Flashcards manuais, assistidos e offline — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. I3 escreve F1–F4; I2 F5; I4 F6–F8, com transferência explícita de arquivos.

**Goal:** criar e estudar baralhos privados online/offline e sincronizar respostas sem duplicar revisões ou conceder XP.

**Architecture:** `flashcards` possui conteúdo, programação, sugestões e recibos. O storage mantém base autoritativa separada da projeção pendente. IA produz candidatos revisáveis; salvar selecionados usa a mesma criação manual.

**Tech Stack:** stack atual, IndexedDB de R1 e geração estruturada no provedor Groq existente; nenhuma biblioteca de algoritmo avançado.

**Spec:** [desenho aprovado](../specs/2026-12-04-contas-pwa-flashcards-design.md), §§8/10. [Índice e contratos](2026-12-04-contas-pwa-flashcards-plan.md).

`flashcards/` nos caminhos Python significa `src/kairyaquest/modules/flashcards/`;
`features/` significa `frontend/src/features/`. Migração: `alembic/versions/0016_flashcards.py`.

## Global Constraints

- Revisão de cartão é autodeclarada. Não cria XP, bônus ou conclusão de missão.
- Pergunta 1–500, resposta 1–4000 e assunto/título 1–120; texto simples persistível.
- `schedule_version=1`: Lembrei avança 1/3/7/14/30 dias; Errei reinicia e retorna em 10 minutos.
- Lote de sync até 100; sugestões de 1–10; identidade vem da sessão, nunca do payload.
- Nenhuma sugestão vira cartão antes de salvar; nenhuma revisão é sincronizada automaticamente.
- Cobertura atual de 100%, stack/tokens preservados e nenhum commit/push/deploy autorizado.

## Review Focus

1. A aplicado, B avança, A reenviado: F3 retorna recibo A e cartão atual de B.
2. Base 10 com dois eventos locais e ack 11: F5 conserva a segunda projeção sem confundir versão projetada com autoritativa.
3. Último item inválido: F3 não aplica os anteriores; mesmo UUID em duas contas é independente.
4. Queda após geração ou salvar: F2/F4 recuperam resultado persistido sem nova criação/chamada.
5. Programa começa no domingo: F7 conserva sete dias e duas semanas sem alterar dias passados ou XP.

## DTOs e contratos consumidos

Consumir `AuthenticatedAccount`/`get_authenticated_account` de A1/A4,
`SessionScope` de R2 e `LocalDatabase.withOwnerTransaction` de R1. Consumir
reserva/despacho/finalização e tipos de A7; guarda não armazena candidatos.

Definir em `flashcards/schemas.py` e `features/flashcards/types.ts`:

```text
CardInput = {question,answer,subject}
ReviewResult = again|remembered
DeckCreate = {operation_id:UUID,title,mission_id:int|null}
CardsCreate = {operation_id:UUID,cards:CardInput[1..100]}
CardsCreated = {operation_id:UUID,deck_id:int,card_ids:int[]}
CardPatch = CardInput + {expected_content_version:int>=1}
DeckRead = {id,title,mission_id,content_version,created_at,updated_at}
CardRead = CardInput + {id,deck_id,content_version>=1,review_version>=0,
  step:0..5,due_at,created_at,last_reviewed_at|null}
ReviewEvent = {operation_id:UUID,card_id,expected_content_version>=1,
  expected_review_version>=0,result:again|remembered,reviewed_at}
ReviewReceipt = {operation_id,card_id,status:applied|conflict,
  reason:null|content_changed|review_changed,effective_at|null,received_at}
DeckSnapshot = {schema_version:1,schedule_version:1,account_id,generated_at,deck,cards}
SyncRead = {schema_version:1,schedule_version:1,generated_at,results:ReviewReceipt[],cards:CardRead[]}
SuggestionCreate = {operation_id:UUID,subject,source_text:string[1..4000],count:int[1..10]}
SuggestionRead = {operation_id,status:ready,candidates:CardInput[]}
```

IDs de recurso são inteiros positivos; instantes são ISO UTC com timezone.
Recusar campos extras/NUL/limites antes de escrever. Candidatos têm exatamente
`count` itens válidos. `cards` em `SyncRead` são estados atuais, não fotografias
copiadas dos recibos.

## F1 — Domínio, modelos e migração

**Files:** criar `src/kairyaquest/modules/flashcards/{domain,models,schemas,errors}.py`, `0016_flashcards.py`, `tests/unit/test_flashcards_domain.py`, `tests/integration/test_flashcards_migration.py` e tipos TS/testes. Coordenador registra modelos e FKs de missão.

```python
schedule_review(*, step: int, lower_bound: datetime, result: ReviewResult,
                declared_at: datetime, received_at: datetime) -> ScheduledReview
```

`ScheduledReview={step,due_at,effective_at}`. Clamp de instante entre criação/
última revisão efetiva e recebimento. Card novo: etapa/revisão 0 e vencido agora.

Asserção executável mínima da agenda:

```python
def test_primeira_revisao_amanha():
    now = datetime(2026, 12, 4, tzinfo=UTC)
    result = schedule_review(step=0, lower_bound=now,
        result=ReviewResult("remembered"), declared_at=now, received_at=now)
    assert result.step == 1
    assert result.due_at == now + timedelta(days=1)
```

- [ ] Escrever agenda parametrizada para todos os intervalos, teto 30 dias, erro/10min e relógio regressivo/adiantado. Migração compara legado e FKs em banco vazio/populado.
- [ ] Rodar `uv run pytest tests/unit/test_flashcards_domain.py tests/integration/test_flashcards_migration.py -q`; confirmar RED.
- [ ] Criar decks/cards/reviews com FKs compostas por proprietário; associação opcional a missão não altera recompensa. Histórico é imutável durante revisão/edição.
- [ ] Criar `flashcard_operations(user_id,operation_id,kind,fingerprint,result_ids)` para recibos duráveis de criação; `flashcard_suggestions(user_id,operation_id,fingerprint,candidates,state,reservation_id)` para replay de IA. Não reutilizar deduplicação de missão com validade 24h.
- [ ] Repetir testes e paridade; `0016` depende da `0015` integrada, sem fork de Alembic. Downgrade recusa perda de dados novos.

## F2 — Recursos privados, versões e download

**Files:** criar `flashcards/{service,router,operations,snapshot}.py`, `tests/integration/test_flashcards_api.py`; coordenador integra router/handlers em `main.py`.

```python
create_deck(session, *, user_id:int, data:DeckCreate, clock:Clock) -> DeckRead
create_cards(session, *, user_id:int, deck_id:int, data:CardsCreate, clock:Clock) -> CardsCreated
update_card(session, *, user_id:int, card_id:int, data:CardPatch, clock:Clock) -> CardRead
download_deck(session, *, account:AuthenticatedAccount, deck_id:int, clock:Clock) -> DeckSnapshot
```

`CardsCreated={operation_id,deck_id,card_ids}`. Listagem GET é paginada, com
limite 20/padrão e 100/máximo, cursor opaco por ID e contagens do dono.

- [ ] Testar criação manual/replay com mesmos IDs e XP invariável; alteração incrementa versões de conteúdo/revisão e reinicia agenda, preservando histórico. Alheio/ausente têm o mesmo 404 e zero escrita.
- [ ] Rodar `uv run pytest tests/integration/test_flashcards_api.py -q`; confirmar RED.
- [ ] Implementar endpoints da §8.1. Fingerprint divergente para a mesma operação recusa antes de escrita. Snapshot vem de leitura consistente e conta autenticada.
- [ ] Repetir comando; concorrência de criação deixa somente um recibo/lote. Não anunciar download antes do commit local em F5.

## F3 — Lotes e recibos imutáveis

**Files:** criar `flashcards/sync.py`, `tests/integration/test_flashcards_sync.py`, `test_flashcards_concurrency.py`.

```python
sync_reviews(session, *, user_id:int, events:list[ReviewEvent], clock:Clock) -> SyncRead
```

- [ ] Escrever `test_replay_devolve_recibo_antigo_e_card_atual`, `test_ultimo_item_invalido_nao_aplica_primeiro`, `test_mesmo_uuid_em_duas_contas`, `test_disputa_mesma_versao` e `test_conteudo_alterado_preserva_pratica`.
- [ ] Rodar `uv run pytest tests/integration/test_flashcards_sync.py tests/integration/test_flashcards_concurrency.py -q`; confirmar RED.
- [ ] Validar lote inteiro e propriedade antes de escrever; IDs repetidos no lote dão 422, reuso persistido/outro corpo 409. Travar cartões por ID crescente e aplicar eventos na ordem recebida.
- [ ] Persistir recibos de aplicado/conflito uma vez. Conflito conserva prática sem avançar programação; eventos encadeados inválidos também recebem conflito. Reler estado atual dos cartões após o lote, inclusive no replay.
- [ ] Repetir comando com conexões reais e perda de resposta após commit; uma aplicação, recibos originais, estado corrente e XP invariável.

## F4 — Sugestões revisáveis e guarda de IA

**Files:** criar `flashcards/{suggestions,dependencies}.py`, prompts `flashcards/prompts/cards.{pt-BR,en}.md`, `tests/integration/test_flashcard_suggestions.py`; modificar `tutoring/{provider,groq_provider}.py` e falsos afetados. Coordenador integra verificação dos prompts no wheel.

**Produces:** `generate_structured(turn:Turno, tool:Ferramenta, *, max_tokens:int, label:str)->dict[str,Any]|None`, implementado no provedor, com a leitura/teto existentes; avaliação reutiliza a extração sem mudar comportamento.

- [ ] Testar sucesso, schema inválido/corte/recusa/timeout, quantidade exata, quota 429 sem chamada, replay pronto sem nova chamada e resultado desconhecido sem redispatch. Afirmar zero cards/missões/XP antes de salvar.
- [ ] Rodar `uv run pytest tests/integration/test_flashcard_suggestions.py -q`; confirmar RED.
- [ ] Reservar `card_generation` de A7 e persistir proposta `reserved/generating/ready/failed/unknown`. Candidatos pertencem à sugestão; não são cartões salvos. Nova solicitação explícita tem novo ID; pronta é recuperável pelo mesmo POST/id.
- [ ] Usar ferramenta estrita, saída até 4096 tokens e fonte de até 4000 caracteres. Prompt trata material como dado; falha conserva edição local. Nenhum fallback/redirect/retry automático de IA.
- [ ] Repetir testes, regressões de avaliação e `make check-wheel`; novos prompts devem estar no wheel real, não apenas na árvore fonte.

## F5 — Storage e reconciliador de revisão

**Files:** criar `features/flashcards/{storage,outbox,schedule,reconcile,codecs}.ts`/testes e `tests/fixtures/flashcard_schedule_v1.json`.

```typescript
saveDownload(scope:SessionScope, snapshot:DeckSnapshot):Promise<void>
recordReview(scope:SessionScope, cardId:number, result:ReviewResult, at:string):Promise<ReviewEvent>
applySync(scope:SessionScope, response:SyncRead):Promise<SyncSummary>
```

`SyncSummary={confirmed:number,conflicts:number,pending:number}`. Base autoritativa
é separada da projeção local; `recordReview` incrementa projeção e evento na
mesma transação. Compare versões recebidas somente com a base.

- [ ] Testar base10/A+B pendentes/ackA11 conservando B projetado12; replay antigo após base12; resposta parcial; conteúdo novo mantendo corpo B em conflito; erro abortando evento/projeção; época antiga sem escrita.
- [ ] Rodar `npm --prefix frontend run test -- src/features/flashcards/storage src/features/flashcards/outbox src/features/flashcards/reconcile src/features/flashcards/schedule`; confirmar RED.
- [ ] Implementar transações R1. Confirmar somente IDs nomeados; reaplicar pendentes compatíveis sem alterar IDs/corpos. Incompatíveis permanecem como conflito explícito; recibos ficam no histórico local após sair da outbox.
- [ ] Repetir testes com fixtures Python/TS, duas abas e IDB real em P7. Atualizar download não apaga eventos pendentes.

## F6 — Biblioteca, edição e estudo no celular

**Files:** criar `features/flashcards/{api,useFlashcards,DeckList,CardEditor,SuggestionEditor,ReviewSession,SyncStatus,index}.ts/tsx`, testes adjacentes e `pages/Flashcards.tsx`. I4 consome tipos de F1 e rotas P1; não reimplementa o storage de F5.

- [ ] Testar revelar antes de responder, salvar só candidatos selecionados, editar/excluir candidato, falha mantendo rascunho, download só após commit e sincronização somente por botão.
- [ ] Rodar `npm --prefix frontend run test -- src/features/flashcards`; confirmar RED.
- [ ] Implementar UI com cliente central, skills recuperadas, Mobbin, tokens/i18n, foco/teclado, 44px e movimento reduzido. Mostrar offline, pendências e conflitos sem afirmar sucesso remoto.
- [ ] Repetir testes, axe e inspeção visual; nenhuma chamada de missão/XP é disparada por revisão ou sugestão.

## F7 — Programa original de sete dias

**Files:** criar `features/flashcards/{studyTemplate,studyTemplateDates}.ts`, `StudyTemplatePreview.tsx` e testes adjacentes.

**Interface:** `previewStudyTemplate(startDate:string):StudyTemplatePreviewData`, pura e sem HTTP. `StudyTemplatePreviewData` tem dias absolutos, assunto, blocos de minutos, exercício, respostas explicadas e candidatos editáveis.

- [ ] Testar sete dias/735min, dias1–6 15/30/45/15, dia7 15 revisão/45 simulado/30 correção/15 cards. Rastrear os exemplos para conferir respostas, sem teste que só conte campos.
- [ ] Rodar `npm --prefix frontend run test -- src/features/flashcards/studyTemplate`; confirmar RED.
- [ ] Criar conteúdo original: variáveis/operadores, condicionais, laços, vetores, funções, interpretação integrada, simulado/erros. Dois candidatos úteis por dia, editáveis antes de salvar.
- [ ] Testar domingo atravessando semanas e preservação de dias concluídos. Datas fora da janela atual/próxima permitida continuam em preview; não enfraquecer `WeeklyPlan` para aplicá-las. Usar propostas existentes confirmáveis por semana, nunca POST ao abrir preview.
- [ ] Repetir testes de efeito e confirmar que planos/XP existentes não mudam sem confirmação explícita.

## F8 — Aceite e revisão da entrega

**Files:** criar `frontend/tests/e2e/flashcards.spec.ts`, atualizar arquitetura/handoff quando contratos estiverem implementados.

- [ ] E2E: manual → sugestão editada → download → offline → fechar/reabrir → responder → reconectar → sync → replay sem novo avanço.
- [ ] Cobrir duas contas, duas abas, outro aparelho avançando estado e download atualizado com fila pendente; afirmar persistência real e XP invariável.
- [ ] Após preflight, rodar testes focalizados, detector nos alvos UI alterados e `make check` integral; esperar aprovação, 100% e nenhuma falha ignorada.
- [ ] Registrar teste físico separadamente de Chromium/390x844/axe; aparelho indisponível fica pendente, sem alegar validação física.
- [ ] Revisar diff/segredos/contratos e entregar para autorização específica de commit/push. Os comandos deste plano ainda não foram executados.
