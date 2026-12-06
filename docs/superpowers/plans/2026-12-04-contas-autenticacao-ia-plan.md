# Contas públicas e guarda de IA — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. I1 implementa este plano; coordenador integra arquivos centrais e revisor independente verifica cada entrega.

**Goal:** autenticar contas públicas, isolar recursos e limitar chat, avaliação e sugestões no orçamento Free.

**Architecture:** `users` é dono de credenciais/sessões/e-mail; `ai_usage` é dono de reservas, não dos resultados das features. Identidade vem da sessão e operações têm escopo por usuário. Recursos são autorizados antes das travas; chamadas externas acontecem após commit.

**Tech Stack:** Python 3.14, FastAPI, PostgreSQL síncrono, SQLAlchemy/Alembic, transporte HTTP existente; novos `argon2-cffi==25.1.0` e `email-validator==2.4.0`.

**Spec:** [desenho aprovado](../specs/2026-12-04-contas-pwa-flashcards-design.md), §§4/5/7. [Índice e ownership](2026-12-04-contas-pwa-flashcards-plan.md).

Ordem obrigatória: A1 → A2 → A3 → A4 → A5 → A7 → A6 → A8 → A9.
Os IDs permanecem estáveis para referências entre planos; a migração `0014`
sempre antecede a `0015`.

## Global Constraints

- Interface pt-BR; nomes de coluna, chaves JSON e rotas em inglês.
- Manter PostgreSQL síncrono e o commit no responsável pela transação; nenhum HTTP sob trava.
- O primeiro cadastro nunca recebe o legado. Preservar IDs, valores e semântica de reenvio dentro da mesma conta.
- Cookie de sessão Secure/HttpOnly/SameSite=Lax/Path=/, prefixo `__Host-`, sem Domain.
- Argon2id, senha 15–128 sem trim; token bruto não entra em banco, fila ou log.
- Groq Free fixo, zero fallback pago e teto de chat 60/dia preservado.
- Gate e cobertura atuais de 100%; sem commit/push/deploy autorizado.

## Review Focus

1. Mesmo UUID usado em duas contas: A1/A5 não consultam unicidade global nem revelam recursos.
2. Reset e envio de e-mail concorrentes: A2/A3 usam geração da credencial e token único, sem restaurar acesso antigo.
3. Revogar A com cookie B: A4 ignora cookies na capacidade limitada e não emite `Set-Cookie`.
4. Reserva preparada versus despacho desconhecido: A7 libera somente o que comprovadamente não saiu.
5. Retry lógico mantém mensagem original mas cria tentativa física: A8 reserva por tentativa, sem duplicar resultado ou bloquear retry explícito válido.

## A1 — Modelo, identidade e chaves por conta

**Files:** criar `users/auth_domain.py`, `users/auth_models.py`, `alembic/versions/0013_accounts_and_scoped_operations.py`, `tests/integration/test_accounts_migration.py`; modificar os modelos de `users`, `missions`, `tutoring` e registro em `alembic/env.py`.

Todos os caminhos de módulos neste plano começam em `src/kairyaquest/modules/`.

**Produces:** dataclass imutável `AuthenticatedAccount(user_id:int, account_id:UUID, session_id:UUID, offline_until:datetime)`; enums `AccountState`, `AuthTokenPurpose`, `EmailIntentionState`.

Tabelas: `user_credentials`, `auth_sessions`, `auth_tokens`, `auth_rate_buckets`,
`email_intentions`. Credencial tem geração de segurança; token/intenção guardam
a geração esperada. Sessão guarda hashes de autenticação e revogação separados.

- [ ] Escrever `test_upgrade_populado_preserva_legado_xp_ids_e_fks`, `test_primeiro_cadastro_nao_recebe_usuario_legado`, `test_mesmo_uuid_e_independente_em_duas_contas` e `test_downgrade_recusa_dados_multiusuario_incompativeis`.
- [ ] Rodar `uv run pytest tests/integration/test_accounts_migration.py -q`; RED por schema/contrato ausente, nunca por banco errado.
- [ ] Criar migração aditiva: UUID público estável, legado sem credencial, backfill de proprietário nas operações/reagendamentos. Trocar unicidades para `(user_id,operation_id)` e `(user_id,client_message_id)`; adaptar FKs compostas de histórico e vínculos de tutoria. IDs primários e dados permanecem.
- [ ] Atualizar buscas para receber usuário antes da chave; manter rejeição de corpo/tipo/recurso diferentes dentro da conta. Atualizar testes de paridade como mudança principal do contrato multiusuário.
- [ ] Repetir comando; comparar legado, XP, IDs e FKs em conexão nova, incluindo banco vazio/populado e downgrade que recusa perda.

## A2 — Credenciais, tokens e abuso

**Files:** criar `users/{auth_service,auth_crypto,auth_schemas,auth_abuse}.py`, `tests/unit/test_auth_crypto.py`, `tests/integration/test_auth_credentials.py`; coordenador altera `pyproject.toml`/`uv.lock` para as duas dependências.

```python
register_account(session: Session, *, email: str, password: str,
                 display_name: str, clock: Clock) -> None
confirm_email(session: Session, *, token: str, clock: Clock) -> None
reset_password(session: Session, *, token: str, password: str, clock: Clock) -> None
hash_password(password: str) -> str
verify_password(password: str, encoded: str) -> bool
```

Asserção executável mínima de `test_auth_crypto.py`:

```python
def test_senha_nao_sofre_trim():
    password = "frase longa de estudo"
    encoded = hash_password(password)
    assert encoded != password
    assert verify_password(password, encoded)
    assert not verify_password(password + " ", encoded)
```

`register_account` cria conta pendente/intenção ou devolve resultado genérico;
duplicidade não altera senha. Validação de endereço não faz consulta DNS durante
o request/teste; entrega/confirmar endereço prova o canal. Comparação canônica
case-insensitive consistente, com domínio normalizado; não remover pontos ou `+`.

- [ ] Testes: senha nos limites e sem trim; e-mail equivalente não cria outra conta; token expirado/reutilizado/finalidade errada não atua; dois resets só têm um vencedor; abuso não cria token/intenção adicional.
- [ ] Rodar `uv run pytest tests/unit/test_auth_crypto.py tests/integration/test_auth_credentials.py -q`; confirmar RED.
- [ ] Implementar Argon2id com 19.456 KiB, duas iterações e paralelismo 1 como início, medindo o custo real. Aleatoriedade criptográfica e digests; reset consome token, incrementa geração e revoga sessões atomicamente.
- [ ] Repetir comando; banco/logs não contêm senha/token bruto e falha não deixa escritas parciais. Tratar medição como evidência, sem baixar mínimos para passar.

## A3 — Entrega durável de e-mail

**Files:** criar `users/{email_delivery,email_worker}.py`, testes `test_auth_email_delivery.py`; integrar início/finalização do consumidor no lifespan de `main.py` pelo coordenador.

**Interfaces:** `EmailSender.send(message:EmailMessage)->DeliveryResult`; `EmailMessage` é transitória e contém destinatário/assunto/corpo. `DeliveryResult` contém somente identificador seguro/estado. `DispatchResult` enum `sent|retry_scheduled|expired|unconfigured|idle`.

```python
dispatch_email_intention(factory: Callable[[], Session], sender: EmailSender,
                         *, clock: Clock) -> DispatchResult
```

- [ ] Testar dois consumidores, lease vencido, intenção expirada, falta de configuração, erro HTTP, queda após envio e reset que mudou geração. Afirmar ausência de token bruto em tabela/fila/log e uma aplicação de reset.
- [ ] Rodar `uv run pytest tests/integration/test_auth_email_delivery.py -q`; confirmar RED.
- [ ] Reservar intenção em transação curta, gerar token no despacho, gravar digest e enviar fora da transação. No máximo três tentativas, timeout 10s, lease 60s; retry de e-mail pode duplicar entrega, nunca a ação do token. Intenção com geração antiga não envia.
- [ ] Consumidor possui parada/join limitados e reserva entre processos; sem Celery/Redis. Resend tem adaptador sobre transporte existente; teste usa entrega falsa exclusiva do harness.
- [ ] Repetir comando; emissão real permanece desabilitada, cotas 0 por padrão e nenhum domínio externo é alterado por teste.

## A4 — Sessão, CSRF e revogação offline

**Files:** criar `users/{auth_sessions,auth_csrf,auth_dependencies,auth_router}.py`, `tests/integration/test_auth_sessions.py`; registrar handlers/rotas pelo coordenador.

**Produces:** `get_authenticated_account(...) -> AuthenticatedAccount`;
`PendingRevocationRead={session_id:UUID,revocation_token:str,expires_at:datetime}`;
`LoginRead={account:MeRead,csrf_token:str,pending_revocation:PendingRevocationRead}`.
`MeRead` preserva nome/idioma e acrescenta account/session IDs, email/verificação e
`offline_until`. Nunca inclui o segredo de autenticação do cookie.

- [ ] Testar cookie seguro, rotação de pré-sessão, expiração/revogação, CSRF/origem alheia, reset, listagem/revogação própria e capacidade inválida. `test_pending_logout_a_nao_altera_cookie_ou_sessao_b` exige zero `Set-Cookie` e B ainda autenticada.
- [ ] Rodar `uv run pytest tests/integration/test_auth_sessions.py -q`; confirmar RED.
- [ ] Implementar as rotas da §4.2 do desenho. CSRF assinado e vinculado à pré-sessão/sessão, com comparação constante; JSON e origem exata continuam obrigatórios. GET abre tela e POST confirma token; sem CORS permissivo.
- [ ] `pending-logout` autoriza somente pela capacidade limitada; inválida/inexistente têm a mesma recusa. Capacidade já revogada válida retorna confirmação idempotente; não aceita uso em `/me` ou recursos.
- [ ] Repetir comando e harness HTTPS sintético em P7. Não relaxar flags de produção para acomodar o browser de teste.

## A5 — Autorização integral e legado

**Files:** alterar routers/serviços de missões, ciclo, tutoria, progressão, avaliação e usuários; criar `tests/integration/test_resource_authorization.py`, `scripts/provision_legacy_account.py` e teste correspondente.

Routers exatos: `missions/router.py`, `missions/cycle_router.py`,
`tutoring/router.py`, `progression/router.py`, `evaluation/router.py` e
`users/router.py`; serviços homônimos e `missions/cycle_service.py`.

**Consumes:** A1/A4. Serviços continuam recebendo `user_id`, agora derivado da
conta autenticada, nunca de JSON/cabeçalho escolhido pelo cliente.

- [ ] Testar todos os GETs/mutações com contas A/B; comparar 404 alheio/ausente; observar em outra conexão que recusa não prende linha alheia; resposta de stream mantém dono original.
- [ ] Rodar `uv run pytest tests/integration/test_resource_authorization.py -q`; confirmar RED.
- [ ] Filtrar propriedade antes de travar, mantendo releitura após espera e ordem global existente. Remover uso de `USUARIO_UNICO` nos caminhos HTTP de dados; não manter bypass de legado em produção.
- [ ] Implementar provisionamento operacional que recebe dono/e-mail explicitamente, recusa identidade já associada e cria credencial diretamente no legado sem mover histórico. Não executar em produção.
- [ ] Repetir testes de autorização e concorrência existentes; preparar matriz de endpoints revisada antes de P6 retirar Basic.

## A7 — Reservas atômicas de IA

**Files:** criar `ai_usage/{domain,models,service,errors}.py`, `alembic/versions/0014_ai_usage.py`, `tests/integration/test_ai_usage.py`. Executar esta migração antes de `0015`, ainda que A6 possa avançar na lógica pura.

**Types:** `AIRequestKind=chat|evaluation|card_generation`; `AIOutcome=succeeded|failed|unknown|not_dispatched`; `AIObservedUsage(input_tokens:int,output_tokens:int)` não negativos. `AIPolicy` contém limites de chamadas/tokens por dia individual/global, chamadas/tokens globais por minuto, concorrência individual/global e TTL pré-despacho. `AIReservation` contém UUID, estado, replay e estimativa.

Campos de `AIPolicy`: `user_daily_requests`, `global_daily_requests`,
`user_daily_tokens`, `global_daily_tokens`, `global_requests_per_minute`,
`global_tokens_per_minute`, `user_concurrency`, `global_concurrency`,
`reserved_ttl_seconds`, todos inteiros não negativos. Campo necessário igual a
zero desabilita despacho. `AIReservationState` usa
`reserved|dispatching|succeeded|failed|unknown|released`.

```python
reserve_ai_request(session: Session, *, user_id: int, kind: AIRequestKind,
  operation_id: str, fingerprint: str, estimated_input_tokens: int,
  max_output_tokens: int, policy: AIPolicy, clock: Clock) -> AIReservation
mark_ai_dispatched(session: Session, *, reservation_id: UUID, clock: Clock) -> None
finalize_ai_request(session: Session, *, reservation_id: UUID, outcome: AIOutcome,
  observed_usage: AIObservedUsage | None, clock: Clock) -> None
```

- [ ] Testar reserva concorrente individual/global, replay sem incremento, corpo divergente, finalização repetida, liberação antes do despacho e `unknown` conservando estimativa.
- [ ] Rodar `uv run pytest tests/integration/test_ai_usage.py -q`; confirmar RED.
- [ ] Implementar buckets persistidos, reserva e transições condicionais; ordem recursos/usuário → global → individual. Nenhum HTTP/trava de domínio adquirida depois da guarda.
- [ ] Estimar de forma conservadora, nunca anunciar medição exata. `observed_usage=None` conserva estimativa; ausência de configuração segura resulta em 503, excesso em 429 com Retry-After.
- [ ] Repetir comando com conexões reais e os dois vencedores possíveis; zero chamada externa nos caminhos recusados.

## A6 — Recibo absoluto de criação do plano

**Files:** criar `alembic/versions/0015_plan_creation_receipts.py`, `missions/plan_fingerprint.py`, `tests/fixtures/plan_creation_fingerprints.json`, `tests/integration/test_plan_creation_receipt.py`; alterar `missions/{models,cycle_schemas,cycle_service,cycle_router}.py`.

```python
creation_fingerprint(plan: PlanCreate) -> str
read_plan_receipt(session: Session, *, user_id: int,
                  week_start: date) -> PlanCreationReceipt
```

JSON `PlanCreationReceipt={plan_id:int,week_start:date,creation_fingerprint:str|None}`.
SHA-256 de JSON canônico do `PlanCreate` normalizado: chaves ordenadas, UTF-8,
sem espaços e sem normalização Unicode extra; incluir fixtures de caracteres
especiais/inteiros para TypeScript. `0015` tem pai `0014` reservado em A7.

- [ ] Testar semana encerrada, legado nulo, dono alheio, criação pela Kairya, ausência de texto futuro e impressão inalterada após replanejar.
- [ ] Rodar `uv run pytest tests/integration/test_plan_creation_receipt.py -q`; confirmar RED.
- [ ] Gravar impressão imutável em toda criação nova e expor `GET /api/plans/receipt?week_start=YYYY-MM-DD`. Legado não reconstruível fica nulo; não fingir prova de criação.
- [ ] Repetir comando e fixtures compartilhadas com R5. Preservar POST `/plans` e sua unicidade por semana, sem operação fictícia.

## A8 — Chat e avaliação consomem a mesma guarda

**Files:** modificar `tutoring/{service,dependencies}.py` e `evaluation/service.py`; criar `tests/integration/test_ai_consumers.py`.

**Consumes:** A7; resultados continuam nas tabelas da feature. Identidade da
reserva é da tentativa física persistida: `chat:<tutor_message_id>` e
`evaluation:<mission_id>:<attempt>`. Retry explícito depois de falha cria nova
tentativa; replay de resultado pronto não cria reserva/chamada. Não usar só o
ID lógico da pergunta, o que impediria retry legítimo.

- [ ] Testar chat 60/dia preservado, soma chat/avaliação/cards, resultado pronto, nova tentativa explícita e quota recusada sem geração/avaliação ativa órfã.
- [ ] Rodar `uv run pytest tests/integration/test_ai_consumers.py -q`; confirmar RED.
- [ ] Reservar e commit antes de chamar o provedor, registrar despacho antes de sair, finalizar uma vez. Crash depois de despacho conserva `unknown`, sem redispatch automático.
- [ ] Repetir testes do falso Groq e regressões de avaliação/conversa; relógio e transações permanecem observáveis. Recompensa não passa pela guarda.

## A9 — Configuração e entrega revisável

**Files:** criar `tests/unit/test_auth_config.py`; coordenador integra `core/config.py`, `.env.example`, `main.py`, docs e fixtures autenticadas de API/E2E; cada PR tem handoff próprio.

Valores iniciais: sessão idle 604800s/absoluta 2592000s; offline até
`min(agora+86400, validade conhecida)`; verificação 86400s/reset 1800s;
revogação limitada até expiração absoluta da sessão; reserva não despachada
120s. Login 5/min/e-mail e 30/min/origem; cadastro/reenvio/reset 3/h/e-mail e
20/h/origem. Origem vem apenas de proxy confiável configurado.

E-mail desabilitado e limites diário/mensal 0; IA agregada individual 60/dia,
concorrência 1, limites globais/tokens 0 até cota comprovada. Preservar variável
de chat existente. Novas configurações usam prefixo `KAIRYAQUEST_`, validação
estrita e exemplo sem credenciais. Nomear campos por propósito, sem novo provedor
ou modelo configurável. Defaults seguros são testados com `_env_file=None`.

- [ ] Criar testes dos defaults e campos inválidos; executar `uv run pytest tests/unit/test_auth_config.py -q`, inicialmente RED.
- [ ] Adaptar fixtures para sessões reais de contas de teste, sem desvio de autenticação em produção; e-mail/modelo só em fakes de loopback. Implementar configurações e repetir testes.
- [ ] Após preflight, rodar `make check-hooks`, `make check` e `git diff --check`; esperado exit 0, 100% e nenhum skip. Não executar API/E2E em paralelo no mesmo banco.
- [ ] Registrar resultados, revisão independente e estado testado; revisar pacote de diff e segredos. Não executar commit/push ou provisionamento externo nesta autorização.

Todos os comandos acima são planejados; não foram executados como parte da escrita deste plano.
