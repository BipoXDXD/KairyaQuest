# Rascunhos locais e cliente de conta — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Executar por subtarefa, com revisão independente e ownership do índice.

**Goal:** recuperar chat, evidência, reagendamento e plano semanal após recarga/fechamento, com isolamento por conta.

**Architecture:** IndexedDB guarda rascunhos e pedidos preparados separadamente. Toda transação privada valida conta/época; interface só anuncia salvamento após commit. Cliente de sessão invalida respostas tardias e despacha capacidades de logout por caminho próprio.

**Tech Stack:** React/TypeScript, IndexedDB, cliente HTTP atual; `fake-indexeddb==6.2.9` somente para testes unitários, complementado por navegador real.

**Spec:** [desenho aprovado](../specs/2026-12-04-contas-pwa-flashcards-design.md), §§4/6/7. [Índice e contratos](2026-12-04-contas-pwa-flashcards-plan.md).

Nos blocos Files, `shared/`, `features/` e `app/` são caminhos sob
`frontend/src/`; caminhos já iniciados por `frontend/` ou `tests/` partem da raiz.

## Global Constraints

- Interface pt-BR; nomes de coluna, chaves JSON e rotas em inglês.
- Rascunhos neste aparelho, separados por conta; não sincronizar rascunhos entre aparelhos.
- Preservar IDs e corpos de pedidos com resultado desconhecido; nenhum envio automático de missão ou chat.
- Rascunho sem envio: 30 dias desde edição. Operação desconhecida e revisão pendente não expiram automaticamente.
- Uma transação confirma o salvamento antes de mostrar **Salvo neste dispositivo**.
- Limiares atuais de 100%, worktree interno próprio e nenhuma publicação/commit/push autorizado.

## Review Focus

1. Request IDB resolve e transação aborta depois: R1 não resolve o salvamento prematuramente.
2. Outra aba ou conta troca durante um await: R1/R2 recusam gravação/aplicação fora da época.
3. Usuário digita enquanto o chat envia: R3 conserva o texto novo e reconcilia somente o envio original.
4. Domingo muda semana relativa: R5 restaura a semana absoluta e exige recibo correspondente.
5. Logout apaga A enquanto cookie já é B: R7 conserva só a capacidade limitada e não toca B.

## R1 — Banco versionado e transações por proprietário

**Files:** criar `frontend/src/shared/storage/{types,localDatabase}.ts` e testes adjacentes; alterar `frontend/package.json`/lock somente para a dependência de teste.

**Interfaces:** `LocalStoreName = 'drafts' | 'pending_operations' | 'downloaded_decks' | 'review_events' | 'local_session' | 'pending_revocations'`.

```typescript
openLocalDatabase(): Promise<LocalDatabase>
LocalDatabase.activateSession(scope: SessionScope): Promise<void>
LocalDatabase.readActiveSession(): Promise<SessionScope | null>
LocalDatabase.withOwnerTransaction<T>(scope: SessionScope,
  stores: readonly LocalStoreName[], mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => Promise<T>): Promise<T>
LocalDatabase.withRevocationTransaction<T>(
  run: (tx: IDBTransaction) => Promise<T>): Promise<T>
```

`activateSession` estabelece metadados somente após identidade online validada e
época corrente; `readActiveSession` lê apenas metadados, inclusive expirados,
para a UX de retomada. Ativação recusa época menor/equivalente de outra sessão.
O método de revogação abre exclusivamente `pending_revocations`, sem acesso aos
dados privados. O primeiro inclui `local_session` e valida proprietário/época
dentro da transação. Callbacks só encadeiam requests IDB; hash/rede/timers ficam
fora deles. Banco `kairyaquest-local`, versão 1. Nenhum shared importa feature.

- [ ] Adicionar `fake-indexeddb@6.2.9` como devDependency exata, revisar diff do lock e preservar dependências existentes; motivo: jsdom não fornece IDB.
- [ ] Escrever `localDatabase.test.ts`: request concluído antes de `oncomplete` mantém promessa pendente; abort rejeita e deixa zero registros; versão futura, quota, abertura negada e upgrade bloqueado produzem erros distintos sem apagar banco.
- [ ] Rodar `npm --prefix frontend run test -- src/shared/storage/localDatabase.test.ts`; RED apenas por comportamento ausente, não por ambiente.
- [ ] Implementar interfaces, fechamento em `versionchange` e validação de schema. Usar `IDBFactory` nova por teste, sem poluir storage global.
- [ ] Repetir comando; esperar aprovação de todos os efeitos e complementar IDB real em P7.

## R2 — Sessão cliente, codecs e revisão otimista

**Files:** criar `frontend/src/shared/types/account.ts`, `shared/storage/{draftRepository,pendingOperations,codecs}.ts`, `features/auth/{api,sessionStore,useSession}.ts` e testes; modificar `frontend/src/shared/api/client.ts`/teste para credenciais same-origin e CSRF.

**Consumes:** `MeRead`, `LoginRead`, `PendingRevocationRead` de A4. **Produces:** `SessionScope` fixo do índice; `DraftCodec<T> = {decode(value:unknown):T; encode(value:T):unknown}`; `DraftEnvelope<T>` com owner/kind/key/schema/revision/tempos/payload.

```typescript
readDraft<T>(scope: SessionScope, key: string, codec: DraftCodec<T>): Promise<DraftEnvelope<T> | null>
saveDraft<T>(scope: SessionScope, draft: DraftInput<T>, expectedRevision: number | null,
  codec: DraftCodec<T>): Promise<DraftEnvelope<T>>
discardDraft(scope: SessionScope, key: string, expectedRevision: number): Promise<void>
prepareOperation(scope: SessionScope, operation: PendingOperation): Promise<void>
settleOperation(scope: SessionScope, operationKey: string): Promise<void>
```

`DraftInput<T>` contém `kind`, `resourceKey`, `payload`, `updatedAt`, `expiresAt`.
`DraftEnvelope<T>` usa precisamente `ownerId`, `kind`, `resourceKey`,
`schemaVersion:1`, `revision`, `updatedAt`, `expiresAt` e `payload`.
`DraftKind` enumera `tutor-message|evidence|reschedule|weekly-plan|card-editor|card-suggestion`;
o hub principal registra os quatro primeiros, e Flashcards recupera os seus.
`PendingOperation` contém owner, tipo/recurso, operação, corpo exato, fingerprint,
estado `prepared|unknown` e criação; não contém cookie/senha. Codecs concretos
ficam na feature; o hub usa registro público de editores na composição `app`.

Campos persistidos de `PendingOperation`: `ownerId`, `kind`, `resourceKey`,
`operationId`, `requestBody`, `fingerprint`, `state` e `createdAt`.
Asserções mínimas dos testes R1/R4, com variáveis produzidas pelo respectivo setup:

```typescript
expect(savedBeforeTransactionComplete).toBe(false)
expect(recordAfterAbortedTransaction).toBeNull()
expect(restored.operationId).toBe(original.operationId)
expect(restored.requestBody).toEqual(original.requestBody)
```

- [ ] Testes `two_tabs_cannot_silently_overwrite`, `stale_epoch_does_not_write`, `invalid_payload_does_not_hydrate`, `unknown_operation_has_no_ttl`: afirmar versão/conteúdo preservados, ausência de escrita cruzada e recusa de corpo divergente para a mesma operação.
- [ ] Rodar `npm --prefix frontend run test -- src/shared/storage src/features/auth`; observar falhas relevantes.
- [ ] Implementar CAS de revisão e BroadcastChannel com somente chave/versão/época; falha mantém texto em memória. Respostas HTTP conferem conta/época antes de atualizar estado.
- [ ] Testar contratos cliente de login/reset/verificação e logout-all: erro genérico, sem segredo de sessão no JSON/storage e retorno seguro consumido de P1. As telas pertencem a P2. Nenhum GET confirma token.
- [ ] Repetir comando; exigir casos A/B e duas abas aprovados. Registrar ownership dos componentes de acesso com I4.

## R3 — Chat e resultado desconhecido

**Files:** modificar `features/tutoring/useTutorConversation.ts` e testes existentes; criar `tutorDraft.ts`/teste na mesma feature.

**Interfaces:** `tutorDraftCodec: DraftCodec<TutorDraft>`; `TutorDraft={content:string,revision:number}`. Envio preparado conserva `client_message_id` e corpo original separadamente do texto em edição.

- [ ] Escrever `reload_unknown_turn_reuses_exact_message`: fechar após envio, reabrir e tentar novamente; ID/corpo iguais e uma mensagem persistida. `typing_while_streaming_keeps_new_draft` conserva texto novo; `failed_prepare_prevents_post` mantém campo e zero POST.
- [ ] Rodar `npm --prefix frontend run test -- src/features/tutoring/useTutorConversation`; confirmar RED.
- [ ] Hidratar antes de habilitar edição/envio; preparar operação antes do stream; reconciliar `user_message`/histórico somente com o envio correspondente. Conta/época antigas nunca atualizam B.
- [ ] Repetir testes e os componentes existentes de tutoria; sem automatizar reenvio ao reconectar.

## R4 — Evidência, reagendamento e identidade de operações

**Files:** modificar `features/missions/useCompletionRegistry.ts`, `useCompleteMission.ts`, `useStartMission.ts`, `useRescheduleMission.ts` e testes relacionados; criar `missionDrafts.ts`/teste.

**Interfaces:** codecs de evidência e `OpenReschedule`; preservar texto/link, prazo civil/original, motivo, `openedFor`, `openedAtMs`, último corpo enviado e chaves por tipo de ação.

- [ ] Testar `reopen_preserves_unknown_reschedule`, `server_deadline_change_does_not_send`, `completion_cleans_only_confirmed_records`: recarga preserva ID/corpo, nenhuma mutação implícita, sucesso de uma ação não apaga outras.
- [ ] Rodar `npm --prefix frontend run test -- src/features/missions/useCompletionRegistry src/features/missions/useCompleteMission src/features/missions/useStartMission src/features/missions/useRescheduleMission`; confirmar RED.
- [ ] Integrar gravação antes do envio e hidratação por conta/missão. Fechar disclosure conserva rascunho; descartar é ação explícita. Falha de storage impede envio desprotegido e conserva campos.
- [ ] Repetir comando; verificar reuso proibido dentro da conta e independência A/B definidos em A1.

## R5 — Semana absoluta e recibo persistido

**Files:** modificar `features/campaigns/WeekPlanForm.tsx`, `weekPlanDraft.ts` e testes; criar `planCreationFingerprint.ts`/teste. Consumir fixture `tests/fixtures/plan_creation_fingerprints.json` criada por A6.

**Interface:** `creationFingerprint(body: PlanCreateBody): Promise<string>`; JSON canônico UTF-8 de payload normalizado com chaves ordenadas, sem normalização Unicode extra. Consumir `GET /api/plans/receipt?week_start=YYYY-MM-DD` de A6.

- [ ] Testar `unknown_plan_requires_matching_creation_receipt`: mesma impressão confirma; divergência/null/404 não confirmam. Atravessar domingo conserva `week_start` original e oferece copiar, nunca mover silenciosamente.
- [ ] Rodar `npm --prefix frontend run test -- src/features/campaigns/planCreationFingerprint src/features/campaigns/WeekPlanForm`; confirmar RED.
- [ ] Guardar corpo absoluto antes do POST. Consultar recibo em retomada/retry, preservando o estado desconhecido quando necessário. Cópia exige escolher nova semana editável.
- [ ] Repetir comando e comparar todas as fixtures com Python. Nenhum `operation_id` inventado para POST `/plans`.

## R6 — Hub de recuperação e descarte

**Files:** criar `features/drafts/{DraftsHub,types,index}.tsx/ts`, testes adjacentes e `app/draftEditors.ts`; integrar página/rota em P2, sem importações cruzadas de detalhes internos.

**Interface:** `DraftsHub({scope,onOpen})`, com `onOpen({kind,resourceKey})`; editor recebe payload validado do storage, nunca pela URL. Contexto offline indica última informação recebida.

- [ ] Testar abertura dos quatro tipos, conflito de duas abas, vencimento de rascunho com operação desconhecida e cancelar descarte com pendências. `Salvo neste dispositivo` só aparece após `oncomplete`.
- [ ] Rodar `npm --prefix frontend run test -- src/features/drafts`; confirmar RED.
- [ ] Implementar seleção e descarte informado, preservando operações/revisões sem TTL. Remover downloads para liberar espaço somente após ação do usuário.
- [ ] Repetir testes; aplicar skills recuperadas, tokens, i18n, foco e 44px, com referências reais antes do componente novo.

## R7 — Ponte de sessão e logout offline

**Files:** criar `shared/storage/localSessionBridge.ts`/teste; integrar `features/auth/pendingRevocations.ts`/teste.

```typescript
clearOwnerAndQueueRevocation(scope: SessionScope, intent: PendingRevocationRead): Promise<void>
flushLocalWrites(scope: SessionScope): Promise<void>
```

**Consumes:** A4, R1/R2. Atualizar época, apagar namespace privado e guardar só a
capacidade limitada na mesma transação. O despacho usa exclusivamente
`withRevocationTransaction`, `credentials:'omit'` e a rota de A4.

- [ ] Testar `offline_logout_a_preserves_b_and_minimal_revocation`, `expired_offline_access_preserves_pending`, `revocation_failure_does_not_claim_success`: A inacessível, B intacta, intenção retida em falha e removida após confirmação.
- [ ] Rodar `npm --prefix frontend run test -- src/shared/storage/localSessionBridge src/features/auth/pendingRevocations`; confirmar RED.
- [ ] Implementar janela offline de 24h limitada pela validade conhecida, bloqueio sem apagar pendências e diálogo de itens não sincronizados. Nenhuma senha é validada localmente.
- [ ] Repetir testes e E2E R/P7; atualizar handoff da entrega, preparar diff e gate completo antes de propor commit. Comandos desta página ainda não foram executados.
