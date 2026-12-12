# Fase 11 — Robustez para abrir ao público: plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** abrir o cadastro sem que um abusador derrube o app, com fila e cota visíveis na Kairya, contas abandonadas removidas após dois avisos e alertas por e-mail.

**Architecture:** o nginx limita por origem real. A fila da IA vive na memória do único worker, como catraca diante de `reserve_ai_request`. O módulo novo `modules/operations` cuida de avisos, inatividade, alertas e opinião. No front, cota e fila ficam em `shared/ai`.

**Tech Stack:** Python 3.14, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 18, nginx 1.30; React 19, TypeScript, Vite; pytest, Vitest, Playwright, axe-core. **Nenhuma dependência nova.**

**Spec:** `docs/superpowers/specs/2026-12-12-fase11-robustez-design.md`

## Global Constraints

- Base: `main` **depois do PR 10.1**. Alembic `0024` → `0025`. Um PR só. As linhas do código foram lidas em `f325e743`: confira pelo nome do símbolo.
- Chaves JSON e rotas em inglês; interface em pt-BR e en. Toda mutação exige JSON, sessão e CSRF.
- Nginx: `/api` 30 r/s, rajada 300; IA 60 r/min, rajada 40; 100 simultâneas. Origem: IPv4 inteiro ou IPv6 /64.
- Cota 6 por dia de São Paulo. Fila: 3 esperando, 60 s, vez de 10 s.
- Tetos: 50 avulsas abertas, 100 baralhos ativos, 5.000 cartões ativos.
- Inatividade: 335 dias, +23, +7, mínimo de 365. Cadastro não confirmado: 7 dias. Opinião: 1 a 1.000 caracteres, 5 por hora. Resumo de alertas: 1 por hora, 6 por dia.
- Nunca vão para log ou e-mail de alerta: texto de aluno, e-mail, IP, rota com identificador.
- Nenhuma transação aberta durante chamada de rede ou espera na fila.
- Cobertura de 100% nos dois lados, sem diretiva de ignorar. WCAG 2.2 AA, alvos `>= 44px`, `1440x900` e `390x844`.
- Nenhum par mútuo novo em `test_fronteira_dos_modulos.py`.
- **"Rodar"** quer dizer: backend, `TMPDIR=/tmp uv run pytest <arquivos de Test da task> -q --no-cov`; front, `npx vitest run <pastas da task>`. Antes de cada commit de backend, também `uv run mypy src tests alembic`. `check-api` e `check-e2e` nunca em paralelo no mesmo worktree. **Um comando pesado por vez na máquina:** as frentes fazem commit uma de cada vez.
- Proibido tocar: `CONTINUACAO.md`, `compose.override.yaml`, `docs/{INGRESSO_API,HANDOFF}.md`, `docs/skills/`, `AGENTS.md` e worktrees alheios.
- Implementadores e revisores: Opus 5.5 · Medium. Nunca Haiku. Cada task só recebe commit depois dos testes dela e de uma revisão independente.

**Skills por task.** Backend: `superpowers:test-driven-development`. Banco (Tasks 4, 9, 11, 12): `supabase-postgres-best-practices` e `postgresql-code-review`. Telas (Tasks 5, 15 a 18): `/frontend-design:frontend-design`, `/impeccable` e `/ui-ux-pro-max`, dentro do `DESIGN.md`. PR: `/code-review`, `/design-skills:design-critique` e `/security-review`.

## Review Focus

1. O aluno entra na própria conta no instante em que ela seria apagada por inatividade: a conta fica (Task 12).
2. Quem está com o app aberto durante um deploy pede um arquivo que não existe mais: recebe `404`, não HTML guardado por um ano, e vê "Recarregar" (Tasks 2 e 5).
3. A resposta da opinião se perde e o aluno reenvia: uma linha, um e-mail, sem gastar limite (Task 14).
4. O relógio passa da meia-noite com o aluno na fila: entra pela cota nova, e o contador volta a 6 sem recarregar (Tasks 8 e 15).
5. Dividir uma missão em três com 49 abertas: nada muda, e a proposta da Kairya continua disponível para confirmar depois (Task 4).

## Decisões que a leitura do código acrescentou

- **Vazão real.** Uma conversa reserva ~6.150 tokens e o minuto tem 8.000: começa uma por minuto, às vezes duas. Daí os 3 lugares, sem tempo estimado.
- **Quanto a vez precisa.** A fila não recebe número do cliente. `reserve_ai_request` guarda em memória a estimativa do pedido que recusou; sem ela, a fila exige o minuto inteiro livre.
- **`429` curto perto da meia-noite.** Às 23:59:30 o limite diário também dá `Retry-After` de 30 s. Se o cliente entrar na fila, ela responde `refused`.
- **`politica_ia_da_configuracao` muda de lugar.** De `tutoring/` para `ai_usage/dependencies.py`: senão o router da cota criaria par mútuo.
- **`operations` depende de `users` e `privacy`, nunca o contrário.** O `EmailWorker` recebe o despacho de avisos por parâmetro (`when_idle`), ligado em `main.py`.
- **Trava dos tetos.** `FOR NO KEY UPDATE` em `users` serializa a contagem sem bloquear as FKs. Sempre depois das travas de `LOCK_ORDER`.
- **Caminhos dos tetos em cartões:** `create_deck`, `create_cards` (inclui os sugeridos) e `import_deck`. Não existe desarquivar.
- **Vaga vencida.** O PR 10.1 solta reservas vencidas só dentro de `reserve_ai_request`. A leitura de capacidade da fila precisa descontá-las, senão ninguém chega a `ready`.
- **Não verificado:** o `map` do /64 sobre `$binary_remote_addr` e o `$status` em `add_header`. A Task 2 prova com nginx real e traz o plano B.

## Contrato congelado

Vale a partir da Task 1. Mudança aqui exige avisar as quatro frentes.

`GET /api/ai/quota` → `200`:

```json
{"limit": 6, "used": 2, "remaining": 4, "resets_at": "2026-12-13T03:00:00Z", "service_exhausted": false}
```

`POST /api/ai/queue`, corpo `{}`, com CSRF → `200 text/event-stream`. Linhas `: ping` a cada 5 s. O stream acaba depois de qualquer evento que não seja `queued`:

| `event` | `data` | Sentido |
|---|---|---|
| `queued` | `{"ahead": 1}` | Pessoas na frente. Sai ao entrar e quando muda |
| `ready` | `{}` | Refazer a chamada original em até 10 s |
| `timeout` | `{}` | 60 s sem vez, ou outra aba assumiu o lugar |
| `full` | `{}` | Já há 3 esperando |
| `refused` | `{}` | Limite do dia, do aluno ou de todos |

`POST /api/me/feedback`, com CSRF → `201 {"id": "<uuid>", "created_at": "..."}`. Corpo: `{"operation_id": "<uuid>", "body": "1..1000", "screen": "flashcards"}`. `screen`: `headquarters`, `campaigns`, `subjects`, `flashcards`, `journal`, `drafts`, `sessions`.

| Status | `code` | Quando |
|---|---|---|
| 409 | `feedback_operation_reused` | mesmo `operation_id`, outro conteúdo |
| 422 | `limite_de_missoes`, `limite_de_baralhos`, `limite_de_cartoes` | teto atingido |
| 429 | `rate_limited` | só do nginx; corpo `{"detail": "Too many requests", "code": "rate_limited"}` e `Retry-After: 1` |
| 429 | `ai_limit_exceeded` | como hoje; também para quem não tem a vez |
| 503 | `banco_ocupado` | como hoje; também sem conexão com o banco |

## Frentes, donos e conflitos

| Frente | Worktree | Tasks | Arquivos que só ela toca |
|---|---|---|---|
| A. Borda e limites | `fase11` (junção) | 2 a 6 | `docker/`, `compose.prod.yaml`, `tests/proxy/`, `core/`, `alembic/env.py`, `modules/missions`, `modules/flashcards` exceto `suggestions.py`, `users/{auth_dependencies,account_limits}.py`; no front: `main.tsx`, `shared/api/decode.ts`, `shared/ui`, `features/{missions/api.ts,useCycle.ts,useMissions.ts,useStartMission.ts,useRescheduleMission.ts,useCompleteMission.ts}`, `features/{subjects,campaigns,auth}`, `features/flashcards/api.ts` |
| B. IA | `fase11-ia` | 7 a 9 | `modules/ai_usage`, `modules/tutoring`, `modules/evaluation`, `flashcards/suggestions.py` |
| C. Contas e operação | `fase11-ops` | 10 a 14 | `alembic/versions/0025*`, `modules/operations`, `modules/privacy`, `users/email_*.py` |
| D. Telas | `fase11-web` | 15 a 18 | `shared/ai`, `features/{tutoring,feedback}`, `missions/useRequestEvaluation.ts` e painel de avaliação, `flashcards/SuggestionEditor.tsx`, `app/`, `pages/`, `i18n/messages/phase7Legal.*` |

- **Só a Task 1 e a junção tocam** `main.py`, `core/config.py`, `.env.example`, `frontend/tests/e2e/`, `tests/integration/e2e_app.py`, `shared/i18n/messages/{pt-BR,en}.ts` e `docs/`.
- Textos: A usa `phase11Limits.{pt-BR,en}.ts`; D usa `phase11Robustness.{pt-BR,en}.ts`.
- **Dependências.** Tudo depende da Task 1; entre frentes, nada. D usa fixtures. Dentro delas: 7 → 8; 10 → 11 → 12, 13 e 14; 15 → 16. A Task 9 cria a consulta em `tutoring`, sem editar `missions/service.py`.
- **Junção (Task 19):** ordem `ops`, `ia`, `web` sobre `wt/fase11`.

---

### Task 1: Contrato e preparação

**Files:**
- Create: `modules/ai_usage/router.py`, `modules/operations/{__init__,router,worker,notifications,alerts}.py`, `frontend/src/shared/ai/{quota,queue}.fixture.json`, `frontend/src/features/feedback/contract.fixture.json`, `i18n/messages/phase11{Limits,Robustness}.{pt-BR,en}.ts`
- Modify: `main.py`, `core/{config,errors}.py`, `.env.example`, `tests/conftest.py`, `i18n/messages/{pt-BR,en}.ts`
- Test: `tests/unit/test_config.py`, `test_auth_email_config.py`, `test_auth_email_worker.py`

**Interfaces:**
- Produces, em `core/config.py`:
  - `ConfiguracaoDeIA`: `ai_queue_wait_seconds: InteiroPositivo = 60`, `ai_queue_max_waiting: InteiroPositivo = 3`
  - `ConfiguracaoDeEmail`: `email_reserved_daily: int = 0`, `email_reserved_monthly: int = 0` (`ge=0`, menores que o limite correspondente quando ele for maior que zero)
  - `ConfiguracaoDeAuth`: `auth_require_trusted_proxy: bool = False`
  - `class ConfiguracaoDeOperacao(ConfiguracaoDeAuth)`: `contact_email: str | None`, `alerts_enabled: bool = False`, `retention_enabled: bool = False`; `Settings` passa a herdá-la
  - `Settings.db_connect_timeout_seconds: int = Field(default=3, ge=1)`
- Produces, em `core/errors.py`: `class LimiteAtingidoError(DomainError)` com `codigo: Literal["limite_de_missoes", "limite_de_baralhos", "limite_de_cartoes"]` e `limite: int`
- Produces, em `main.py`: os routers incluídos (vazios), o handler `422` de `LimiteAtingidoError`, `/api/me/feedback` no 422 redigido, e no ciclo de vida `start_operations_worker() -> OperationsWorker | None`, `attach_alert_counter() -> Callable[[], None]` e `start_email_worker(when_idle=dispatch_next_notification)`. Nesta task, as três devolvem `None`, função vazia e `IDLE`

- [ ] **Step 1:** Conferir que a `main` tem a `0024` e o PR 10.1. Se não tiver, parar.
- [ ] **Step 2:** `scripts/novo-worktree.sh fase11`; copiar design e plano; gravar as fixtures com os JSON do contrato.
- [ ] **Step 3: Escrever os testes.**

```python
def test_alertas_ligados_exigem_contato() -> None:
    with pytest.raises(ValidationError, match="contact_email"):
        ConfiguracaoDeOperacao(_env_file=None, alerts_enabled=True)

@pytest.mark.parametrize("ips", [(), ("127.0.0.1",), ("::1",)])
def test_proxy_obrigatorio_recusa_lista_que_nao_serve(ips: tuple[str, ...]) -> None:
    with pytest.raises(ValidationError, match="auth_trusted_proxy_ips"):
        ConfiguracaoDeAuth(_env_file=None, auth_require_trusted_proxy=True, auth_trusted_proxy_ips=ips)
```

  Também: reserva de e-mail igual ao limite é recusada; contato com quebra de linha ou sem `@` é recusado; a ordem de parada é e-mail, operação, limpeza, lembrete, engine; a partida cai com lista de proxy ruim.

- [ ] **Step 4: Rodar e ver falhar.**
- [ ] **Step 5: Implementar, rodar, ver passar.** `tests/conftest.py` desliga alertas e retenção no ambiente.
- [ ] **Step 6: Commit** — `chore(fase11): contrato, configuracao e esqueletos`. Depois criar os outros três worktrees e avançar cada um com `git merge --ff-only wt/fase11`. Se o `AGENTS.md` não estiver no worktree, ler o do checkout principal.

---

# Frente A — Borda e limites

### Task 2: Nginx

**Files:**
- Modify: `docker/nginx.conf`, `tests/proxy/{probe,upstream}.py`, `tests/proxy/compose.yaml`, `tests/unit/test_prazos_coerentes.py`
- Create: `tests/proxy/shell/assets/app-AbCd1234.js` (mais de 1 KB) e um arquivo em `tests/proxy/shell/art/`

**Interfaces:**
- Produces: `X-Forwarded-For` com um único IP, o resolvido, para a API; `429` do contrato; cabeçalhos de cache do design

- [ ] **Step 1: Escrever os testes no `probe.py`.** O contêiner do teste está numa rede privada, então o `X-Forwarded-For` dele é aceito. O upstream ganha `/api/stream` (três pedaços com 300 ms entre eles), `/api/echo-ip` e `/api/slow` (segura 2 s).

```python
def test_origens_diferentes_nao_dividem_limite(self) -> None:
    self.assertIn(429, self.burst("/api/me", 600, client="203.0.113.7"))
    self.assertEqual(self.burst("/api/me", 20, client="203.0.113.8"), {401})

def test_mesmo_prefixo_64_divide_limite(self) -> None:
    self.assertIn(429, self.burst("/api/me", 600, client="2001:db8:1:2::a"))
    self.assertIn(429, self.burst("/api/me", 20, client="2001:db8:1:2:ffff::b"))
    self.assertEqual(self.burst("/api/me", 20, client="2001:db8:1:3::a"), {401})
```

  Também: 100 leituras juntas sem nenhum `429`; `POST /api/tutoring/messages` 60 vezes recebe `429`, e logo depois `GET /api/me` da mesma origem passa; o `429` do nginx segue o contrato e traz os cabeçalhos de segurança; `/api/status/429` mantém o corpo do upstream, sem `Retry-After`; `X-Forwarded-For: 198.51.100.1, 203.0.113.9` chega à API como `203.0.113.9`; o primeiro pedaço de `/api/stream` chega antes do último sair; 101ª simultânea em `/api/slow` recebe `429`; `/health` continua em {200, 503}.

  Cache: asset com hash → `public, max-age=31536000, immutable`; `/assets/nao-existe-AbCd1234.js` → `404` com `private, no-store` e sem o HTML do app; `/art/*` → `public, no-cache`; `/`, `/sw.js`, manifesto e API → `private, no-store`. Gzip: JS com `Accept-Encoding: gzip` vem comprimido e com `Vary`; `/api/me` nunca.

- [ ] **Step 2: Rodar e ver falhar:** `TMPDIR=/tmp make check-proxy`
- [ ] **Step 3: Implementar.** As peças que os testes não determinam:

```nginx
set_real_ip_from 127.0.0.0/8; set_real_ip_from 10.0.0.0/8;
set_real_ip_from 172.16.0.0/12; set_real_ip_from 192.168.0.0/16;
real_ip_header X-Forwarded-For;
real_ip_recursive on;
map $binary_remote_addr $client_net {
  "~^(?<net64>[\s\S]{8})[\s\S]{8}$" $net64;
  default $binary_remote_addr;
}
map "$request_method:$uri" $ai_client {
  "~^POST:/api/(tutoring/messages|ai/queue|flashcards/suggestions|missions/\d+/evaluation)$" $client_net;
  default "";
}
map "$status:$uri" $cache_policy {
  "~^(200|304):/assets/[^/]+-[A-Za-z0-9_-]{8}\.(js|css)$" "public, max-age=31536000, immutable";
  "~^(200|206|304):/(art|audio|fonts|icons)/" "public, no-cache";
  default "private, no-store";
}
map "$limit_req_status:$limit_conn_status" $retry_after { "~REJECTED(:|$)" 1; default ""; }
```

  Chave vazia não é limitada. `limit_req_status` e `limit_conn_status 429` só dentro de `/api`: `/health` segue em 503. `error_page 429 @limited` cobre só o erro do nginx, com `proxy_intercept_errors` desligado. Todo `add_header` continua no nível `server`. `location ^~ /assets/ { try_files $uri =404; }`. `gzip off` em `/api`. `worker_connections 1024`. Prazos do design. O bloco `location ^~ /api` mantém a forma que `test_prazos_coerentes.py` lê.

  **Plano B do /64:** expressão sobre `$remote_addr` em texto, com os quatro primeiros grupos; `::` antes do quarto vale como endereço inteiro. Registrar a perda no handoff.

- [ ] **Step 4: Rodar e commit:** `feat(proxy): limites por origem, cache e compressao`

### Task 3: Subida, banco e origem

**Files:**
- Modify: `core/database.py`, `modules/users/auth_dependencies.py`, `alembic/env.py`, `compose.prod.yaml`
- Test: `tests/unit/test_auth_dependencies.py`, `test_banco_ocupado.py`, `test_engine_unica.py`, `test_docker_build.py`, `tests/integration/test_migrations.py`

**Interfaces:**
- Consumes: `auth_require_trusted_proxy`, `db_connect_timeout_seconds`
- Produces:
  - `client_network(address: str) -> str` em `auth_dependencies.py`; `trusted_client_origin` a aplica na saída
  - `create_engine_from_url(..., connect_timeout: int | None = None)`
  - Log `WARNING` com `event="untrusted_proxy"`, uma vez por hora por processo, sem o IP
  - `compose.prod.yaml`: `app_edge` com sub-rede `${KAIRYAQUEST_EDGE_SUBNET:?}`, `web` com `ipv4_address: ${KAIRYAQUEST_WEB_IP:?}`, API com `KAIRYAQUEST_AUTH_REQUIRE_TRUSTED_PROXY: "true"`

- [ ] **Step 1: Escrever os testes**

```python
@pytest.mark.parametrize(("endereco", "rede"), [
    ("203.0.113.7", "203.0.113.7"), ("::ffff:203.0.113.7", "203.0.113.7"),
    ("2001:db8:1:2::a", "2001:db8:1:2::/64"), ("2001:db8:1:2:ffff::b", "2001:db8:1:2::/64"),
    ("unknown", "unknown"),
])
def test_rede_do_cliente(endereco: str, rede: str) -> None:
    assert client_network(endereco) == rede

def test_banco_fora_do_ar_vira_503(cliente_com_banco_em_porta_fechada) -> None:
    resposta = cliente_com_banco_em_porta_fechada.get(ROTA_QUE_CONSULTA_O_BANCO)
    assert (resposta.status_code, resposta.json()["code"]) == (503, "banco_ocupado")
```

  Também: `53300`, `57P01` e `57P03` viram 503; conexão perdida durante `COMMIT` continua 500; nenhum 503 traz a URL do banco; a lista confiável compara o endereço inteiro, não o /64; `X-Forwarded-For` de par não confiável gera um `untrusted_proxy`, e o segundo na mesma hora não; migration contra tabela travada falha com `55P03` em até 6 s e não deixa nada aplicado; `compose.prod.yaml` sem as duas variáveis é recusado por `docker compose config`.

- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar.** Falha ao conectar é `OperationalError` sem SQLSTATE e sem conexão estabelecida; não classificar pelo texto. Se os campos do SQLAlchemy não a separarem do `COMMIT` perdido, marcar no evento `do_connect`. No `env.py`, ouvir `connect` e executar `SET lock_timeout = '5s'` em autocommit; não passar `limites` (ADR 0001).
- [ ] **Step 4: Rodar**, mais `test_tetos_do_banco.py`, `test_sessao_em_utc.py`, **e commit:** `feat(core): proxy confiavel, conexao com prazo e origem por rede`

### Task 4: Tetos e corpo da conclusão

**Files:**
- Modify: `modules/missions/{service,schemas,domain}.py`, `modules/flashcards/service.py`
- Create: `modules/users/account_limits.py` (não em `core/`, que não pode importar `User`)
- Test: `tests/integration/test_limites_da_conta.py`, `test_missions_api.py`, `test_tutor_phase5_tools.py`, `test_ordem_global_das_travas.py`

**Interfaces:**
- Consumes: `LimiteAtingidoError`
- Produces: `MAX_MISSOES_ABERTAS = 50`, `MAX_BARALHOS_ATIVOS = 100`, `MAX_CARTOES_ATIVOS = 5_000`; `travar_conta(session: Session, user_id: int) -> None`; `exigir_espaco(*, usados: int, novos: int, limite: int, codigo: ...) -> None`

- [ ] **Step 1: Escrever os testes**, em PostgreSQL real:

```python
def test_quinquagesima_primeira_aberta_e_recusada(cliente, conta) -> None:
    abrir_missoes(conta, 50)
    resposta = cliente.post("/api/missions", json=corpo())
    assert (resposta.status_code, resposta.json()["code"]) == (422, "limite_de_missoes")
    concluir_uma(conta)
    assert cliente.post("/api/missions", json=corpo()).status_code == 201

def test_duas_abas_na_ultima_vaga(fabrica, conta_com_49) -> None:
    assert sorted(em_paralelo(fabrica, criar)) == ["limite_de_missoes", "ok"]
```

  Também: diária, especial e plano semanal não contam; em andamento conta; dividir em três com 49 abertas é recusado, a original fica igual e a ação da Kairya continua pendente; com 48 passa; reenvio com a mesma `Idempotency-Key` devolve `201` mesmo no teto; importar 200 cartões com 4.900 é recusado inteiro, sem baralho vazio; arquivado não conta; conta com 60 abertas lê, conclui e reagenda; `POST /complete` com campo desconhecido dá `422`.

- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar.** Contar **dentro** da função que grava, depois do replay. `travar_conta` usa `with_for_update(key_share=True)`. A recusa sobe por `LimiteAtingidoError` e desfaz a confirmação da Kairya inteira; não gravar falha na ação.
- [ ] **Step 4: Rodar**, mais `test_missions_concorrencia.py` e `test_flashcards_concurrency.py`, **e commit:** `feat(limites): tetos de missoes, baralhos e cartoes`

### Task 5: Tela de falha geral

**Files:**
- Create: `frontend/src/shared/ui/RootErrorBoundary.tsx`, `RootErrorBoundary.test.tsx`
- Modify: `frontend/src/main.tsx`, `shared/ui/index.ts`

**Interfaces:**
- Produces: `RootErrorBoundary({ children, reload }: { children: ReactNode; reload?: () => void })`; padrão `window.location.reload()`

- [ ] **Step 1: Escrever os testes.** Falha em `I18nProvider`, em `AudioProvider` e num componente `lazy` cujo import rejeita: em todos aparece `role="alert"` com os dois idiomas, cada um com seu `lang`, e o botão. Clicar chama `reload` uma vez. `<main>` e `<h1>` presentes. `axe` sem violações.
- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar**, por fora de todos os provedores e dentro do `StrictMode`. Não importa `useT`. Textos: "O app encontrou um erro e parou. O que você já enviou continua salvo." / "The app hit an error and stopped. Anything you already sent is saved." Botão: "Recarregar / Reload".
- [ ] **Step 4: Rodar e commit:** `feat(web): tela de falha cobre a moldura`

### Task 6: Leitura conferida da API

**Files:**
- Create: `frontend/src/shared/api/decode.ts`, `decode.test.ts`
- Modify: os arquivos de front da Frente A na tabela de donos, com os testes ao lado; textos dos tetos em `phase11Limits.*` e nos mapas de falha de missões, campanhas e flashcards

**Interfaces:**
- Produces:

```ts
export type Decoder<T> = (value: unknown) => T
export const text: Decoder<string>
export const integer: Decoder<number>
export const flag: Decoder<boolean>
export const instant: Decoder<string>
export const nullable: <T>(inner: Decoder<T>) => Decoder<T | null>
export const oneOf: <const T extends string>(...values: T[]) => Decoder<T>
export const listOf: <T>(inner: Decoder<T>) => Decoder<T[]>
export const object: <T extends object>(shape: { [K in keyof T]-?: Decoder<T[K]> }) => Decoder<T>
export function decodeResponse<T>(decoder: Decoder<T>, value: unknown): T
```

- [ ] **Step 1: Escrever os testes de `decode.ts`**

```ts
it('aceita campo a mais e o descarta', () => {
  expect(decodeResponse(object({ id: integer }), { id: 1, novo: true })).toEqual({ id: 1 })
})
it.each([null, [], 'x', {}, { id: '1' }, { id: 1.5 }, { id: NaN }])('recusa %j', (value) => {
  expect(() => decodeResponse(object({ id: integer }), value)).toThrowError(
    expect.objectContaining({ kind: 'format' }),
  )
})
```

  Também: a mensagem do erro nunca contém o valor recebido; `nullable` não aceita `undefined`; `__proto__` no JSON não altera o resultado.

- [ ] **Step 2: Escrever um teste por leitura convertida:** a resposta de exemplo passa; sem um campo obrigatório, leva à tela de erro que já existe. Conclusão de missão com resposta inválida: a operação **continua pendente** e o reenvio usa o mesmo `operation_id`.
- [ ] **Step 3: Rodar e ver falhar.**
- [ ] **Step 4: Implementar.** `requestJson<unknown>` mais `decodeResponse`. Não mexer em `parseProgress.ts`, `remindersApi.ts` nem `codecs.ts`. `client.ts` fica para a junção.
- [ ] **Step 5: Rodar e commit:** `feat(web): confere o formato das respostas da API`

---

# Frente B — IA

### Task 7: Cota

**Files:**
- Create: `modules/ai_usage/{dependencies,schemas}.py`
- Modify: `modules/ai_usage/{router,service}.py`, `modules/tutoring/{dependencies,service}.py`, `modules/evaluation/service.py`, `modules/flashcards/suggestions.py`, imports de `politica_ia_da_configuracao`
- Test: `tests/integration/test_ai_quota.py`, `test_ai_usage.py`, `test_ai_consumers.py`, `tests/unit/test_ai_config.py`

**Interfaces:**
- Produces:
  - `politica_ia_da_configuracao(config: ConfiguracaoDeIA) -> AIPolicy` e `get_quota_policy() -> AIPolicy` em `ai_usage/dependencies.py`
  - `TYPICAL_REQUEST_TOKENS = 6_150`
  - `read_quota(session: Session, *, user_id: int, policy: AIPolicy, clock: Clock) -> QuotaRead`
  - `finalize_ai_request(..., refund_user_request: bool = False)`; `True` só vale com `FAILED` e consumo ausente ou zero, senão `ValueError`

- [ ] **Step 1: Escrever os testes**

```python
def test_os_tres_usos_dividem_seis(cliente, relogio) -> None:
    conversar(cliente, 3); avaliar(cliente, 2); sugerir_cartoes(cliente, 1)
    assert cliente.get("/api/ai/quota").json() == {
        "limit": 6, "used": 6, "remaining": 0,
        "resets_at": "2026-12-13T03:00:00Z", "service_exhausted": False,
    }
    assert conversar_uma(cliente).status_code == 429

def test_reserva_da_vespera_nao_gasta_o_dia_novo(cliente, relogio) -> None:
    relogio.em("2026-12-12T23:59:50-03:00"); pedido = reservar()
    relogio.em("2026-12-13T00:00:10-03:00"); liquidar(pedido)
    assert cliente.get("/api/ai/quota").json()["used"] == 0
```

  Também: chaves iguais às da fixture; reenvio de pergunta respondida não gasta; não despachada devolve; falha do provedor antes do primeiro pedaço devolve o pedido ao aluno e mantém o global; com um pedaço recebido, não devolve; cancelamento do aluno não devolve; `UNKNOWN` não devolve; liquidar duas vezes não devolve duas; `service_exhausted` quando uma pergunta típica não cabe no dia global; ler não grava linha; IA não configurada: `limit: 0` e `service_exhausted: true`; sem sessão `401`; `remaining` nunca negativo.

- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar.** Leitura de dois buckets, sem trava. A devolução entra na transação da liquidação.
- [ ] **Step 4: Rodar**, mais `test_tutoring_teto_diario.py`, `test_evaluation_service.py`, `test_flashcard_suggestions.py` e `test_fronteira_dos_modulos.py`, **e commit:** `feat(ai): cota diaria visivel`

### Task 8: Fila

**Files:**
- Create: `modules/ai_usage/queue.py`
- Modify: `modules/ai_usage/{service,router,dependencies}.py`
- Test: `tests/unit/test_ai_queue.py`, `tests/integration/test_ai_queue_api.py`

**Interfaces:**
- Produces:

```python
class Capacity(StrEnum): AVAILABLE; BUSY; DAILY_LIMIT

@dataclass(frozen=True)
class QueueEvent:
    kind: Literal["queued", "ready", "timeout", "full", "refused"]
    ahead: int | None = None

class AIQueue:
    def __init__(self, *, max_waiting: int, wait_seconds: float, turn_seconds: float = 10,
                 poll_seconds: float = 1, monotonic: Callable[[], float] = time.monotonic) -> None: ...
    def remember_need(self, user_id: int, tokens: int) -> None: ...
    def may_start(self, user_id: int) -> bool: ...
    def started(self, user_id: int) -> None: ...
    def wait(self, user_id: int, check: Callable[[int | None], Awaitable[Capacity]]) -> AsyncIterator[QueueEvent]: ...

def read_capacity(session: Session, *, user_id: int, tokens: int, policy: AIPolicy, clock: Clock) -> Capacity
def get_ai_queue() -> AIQueue
```

- [ ] **Step 1: Escrever os testes da classe**, com relógio e verificação falsos:

```python
async def test_ordem_de_chegada(fila, capacidade) -> None:
    ana, bia = entrar(fila, 1), entrar(fila, 2)
    assert await proximo(ana) == QueueEvent("queued", 0)
    assert await proximo(bia) == QueueEvent("queued", 1)
    capacidade.abrir()
    assert await proximo(ana) == QueueEvent("ready")
    assert not fila.may_start(2)
    fila.started(1)
    assert await proximo(bia) == QueueEvent("queued", 0)
```

  Também: quarto recebe só `full`; 60 s dá `timeout` e libera o lugar; a vez não usada em 10 s passa ao próximo; fechar o gerador em qualquer ponto antes de `ready` tira da fila, e depois de `ready` mantém a vez; segunda aba do mesmo aluno assume o lugar e a posição, e a primeira recebe `timeout`; `DAILY_LIMIT` dá `refused`; exceção na verificação libera o lugar; só o primeiro chama `check`; fila vazia deixa qualquer um começar.

- [ ] **Step 2: Escrever os testes da rota e da reserva:**
  - Três esperando por 2 s: `engine.pool.checkedout() == 0` fora das consultas, e o total de threads não cresce com a fila.
  - Todas as vagas ocupadas por reservas vencidas: a fila dá `ready`.
  - Minuto cheio: direto dá `429`; fila dá `queued`; com o minuto virado dá `ready`; refazer com o mesmo `client_message_id` responde. Entre `ready` e o uso, outro aluno recebe `429` mesmo com capacidade.
  - Replay de resposta pronta passa com a fila cheia.
  - Cota do dia esgotada: `refused`. Virada da meia-noite durante a espera: `ready`, e conta no dia novo.
  - Cliente desconecta: o lugar some em até 1 s.
  - Sem sessão `401`; sem CSRF `403`; corpo com campo a mais `422`; `Cache-Control: private, no-store`.
- [ ] **Step 3: Rodar e ver falhar.**
- [ ] **Step 4: Implementar.**
  - Estado sob um `threading.Lock`, sempre por instantes e nunca através de `await`.
  - `check` roda em `anyio.to_thread.run_sync`, com sessão aberta e fechada ali dentro. Sem necessidade lembrada, `tokens` é `policy.global_tokens_per_minute`.
  - `read_capacity` usa a mesma lista de limites de `_check_limits`, extraída e não copiada, sem trava e sem log. Vagas com reserva vencida contam como livres.
  - Em `reserve_ai_request`: replay, `_check_limits`, depois `may_start`. Recusa curta chama `remember_need`. Sem a vez: `AILimitExceededError(limit="queue", retry_after=<até o fim do minuto>)`. Reserva aceita chama `started`.
  - A rota é `async def`. A sessão de banco da autenticação fecha antes do stream (`scope="function"` de `Authenticated`).
- [ ] **Step 5: Rodar**, mais `test_tutoring_leitores_vivos.py` e `test_tutoring_desconexao.py`, **e commit:** `feat(ai): fila de espera com ordem de chegada`

### Task 9: Turno sem todas as avulsas

**Files:**
- Modify: `modules/tutoring/service.py`
- Test: `tests/integration/test_tutoring_service.py`

**Interfaces:**
- Produces: `ler_avulsas_abertas(session: Session, user_id: int) -> list[Mission]`, com `MAX_AVULSAS_NO_CONTEXTO = 60`

- [ ] **Step 1: Escrever os testes.** Com 500 concluídas e 3 abertas, o turno tem as mesmas 3, na mesma ordem (`deadline`, `id`), e nenhuma linha concluída é lida. Zero consultas extras para evidência, avaliação, reagendamentos ou foco: contar com o espião de consultas de `test_missions_listagem_consultas.py`. Para até 60 abertas, o texto do turno é idêntico ao de hoje.
- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar** a consulta com `state != CONCLUIDA`, `limit` e relacionamentos com `raiseload`. Se `EXPLAIN` com 500 linhas pedir índice, parar e avisar: a única migration é a `0025`, da Frente C.
- [ ] **Step 4: Rodar e commit:** `perf(tutoring): turno le so as avulsas abertas`

---

# Frente C — Contas e operação

### Task 10: Migration `0025`, modelos e privacidade

**Files:**
- Create: `alembic/versions/0025_phase11_operations.py`, `modules/operations/{domain,models}.py`
- Modify: `modules/privacy/{classification,deletion_service,export_service}.py`, `tests/integration/conta_completa.py`. O import dos modelos em `alembic/env.py` é a única linha desta frente naquele arquivo
- Test: `tests/integration/test_operations_migration.py`, `test_account_export.py`, `test_account_deletion.py`, `tests/unit/test_privacy_classification.py`

**Interfaces:**
- Produces: três tabelas.

| Tabela | Colunas |
|---|---|
| `user_feedback` | `id uuid` PK · `user_id` FK `CASCADE` · `operation_id uuid` · `body text` CHECK `char_length BETWEEN 1 AND 1000` · `screen text` CHECK da lista · `created_at`. UNIQUE (`user_id`, `operation_id`) |
| `notification_emails` | `id uuid` PK · `kind text` CHECK · `dedupe_key text` UNIQUE · `user_id` FK `CASCADE` nulo · `feedback_id` FK `CASCADE` nulo · `state text` CHECK, com os valores de `EmailIntentionState` · `attempts smallint` · `created_at` · `available_at` · `lease_id uuid` nulo · `lease_expires_at` nulo · `sent_at` nulo · `last_error_code text` nulo. CHECK: alerta sem dono; os outros com dono; `sent` exige `sent_at` |
| `alert_counters` | `id bigint identity` PK · `signal text` CHECK · `hour_start` · `count integer` CHECK `> 0` · `reported_in uuid` FK `notification_emails`, `SET NULL`. Índice único parcial (`signal`, `hour_start`) `WHERE reported_in IS NULL` |

  - Instantes em `timestamptz`. Índices nas FKs e um parcial de despacho em `notification_emails (available_at)` `WHERE state IN ('pending','sending')`
  - `class NotificationKind(StrEnum)`: `RETENTION_FIRST`, `RETENTION_SECOND`, `ALERT_DIGEST`, `FEEDBACK`; `class Signal(StrEnum)` com os seis do design
  - Exportação: `feedback[]` com `body`, `screen`, `created_at`

- [ ] **Step 1: Escrever os testes.** Sobe e desce com tabelas vazias; `downgrade` recusa com `RuntimeError` se houver opinião ou aviso; paridade com os modelos; cada CHECK recusa o valor inválido. `conta_completa` grava uma opinião e um aviso: exportação traz só a opinião, exclusão apaga os dois. `alert_counters` é `GLOBAL`.

```python
def test_avisos_saem_antes_das_opinioes() -> None:
    assert ERASE_ORDER.index("notification_emails") < ERASE_ORDER.index("user_feedback")
    assert ERASE_ORDER.index("user_feedback") < ERASE_ORDER.index("users")
```

- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar.** DDL congelado, sem importar modelos. `LOCK_ORDER` não muda: nenhum fluxo trava estas linhas e depois espera `users`; provar com exclusão e opinião nova simultâneas.
- [ ] **Step 4: Rodar**, mais `test_paridade_geral_do_esquema.py` e `test_account_deletion_concorrencia.py`, **e commit:** `feat(operations): tabelas de opiniao, avisos e alertas`

### Task 11: Despacho dos avisos

**Files:**
- Modify: `modules/operations/notifications.py`, `modules/users/{email_delivery,email_worker}.py`
- Create: `modules/operations/messages.py`
- Test: `tests/integration/test_operations_notifications.py`, `test_auth_email_delivery.py`, `tests/unit/test_operations_messages.py`, `test_auth_email_worker.py`

**Interfaces:**
- Consumes: `EmailSender`, `EmailMessage`, `DeliveryState`, `DispatchResult`
- Produces:
  - `reserve_email_budget(session, config, now, *, keep_daily: int = 0, keep_monthly: int = 0) -> None` (era `_reserve_budget`); ao esgotar, log `WARNING` `event="email_budget_exhausted"`, uma vez por janela
  - `EmailWorker(..., when_idle: Callable[..., DispatchResult] | None = None)`, chamado só quando a fila de conta devolve `IDLE`
  - `enqueue(session, *, kind: NotificationKind, dedupe_key: str, user_id: int | None = None, feedback_id: UUID | None = None, clock: Clock) -> UUID | None`; `None` se a chave já existe
  - `dispatch_next_notification(factory, sender, *, config: ConfiguracaoDeOperacao, clock) -> DispatchResult`
  - `messages.retention_message(kind, *, name: str, deletion_day: date, language: Idioma, origin: str) -> tuple[str, str]`, `messages.feedback_message(...)` e `messages.digest_message(...)`

- [ ] **Step 1: Escrever os testes**

```python
def test_cadastro_passa_na_frente(fabrica, remetente) -> None:
    enfileirar_aviso(); cadastrar("nova@example.com")
    assert tipos_enviados(remetente, rodadas=2) == ["verificacao", "aviso"]

def test_avisos_param_antes_do_teto(fabrica, remetente) -> None:
    gastar_do_dia(30)  # limite 50, reserva 20
    assert despachar_aviso() is DispatchResult.UNCONFIGURED
    assert despachar_conta() is DispatchResult.SENT
```

  Também: ordem entre avisos é inatividade, alerta, opinião; dois consumidores enviam uma vez; lease vencida tenta de novo; `sent_at` só com `ACCEPTED`; falha passageira reagenda, permanente ou terceira tentativa vira `FAILED`; conta apagada durante o envio não quebra a gravação; sem transação aberta na chamada; conta sem credencial vira `CANCELLED`; nenhum log traz destinatário.

  Mensagens: assunto sem CR, LF ou NUL para qualquer opinião; controles e U+202A–202E, U+2066–2069 saem do corpo, e `\n` fica; `<script>` aparece como texto; sem `Reply-To`.

- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar.** `deletion_day` sai do instante do despacho (+30 ou +7 dias, em São Paulo). Textos de inatividade:
  - pt, assunto `Sua conta no KairyaQuest será apagada em {dia}`; corpo: `Olá, {nome}. Faz quase um ano que você não entra no KairyaQuest. Se você não entrar até {dia}, apagaremos a conta e tudo o que está nela. Para manter, basta entrar: {origem}. Se não quer mais a conta, não precisa fazer nada.`
  - en, assunto `Your KairyaQuest account will be deleted on {day}`; corpo: `Hi {name}. You haven’t signed in to KairyaQuest for almost a year. If you don’t sign in by {day}, we’ll delete the account and everything in it. To keep it, just sign in: {origin}. If you no longer want the account, there’s nothing to do.`
  - Opinião: assunto `[KairyaQuest] Opinião: {tela}`.
- [ ] **Step 4: Rodar e commit:** `feat(operations): avisos por e-mail sem tomar o lugar do cadastro`

### Task 12: Inatividade

**Files:**
- Create: `modules/operations/retention.py`
- Modify: `modules/operations/worker.py`
- Test: `tests/integration/test_operations_retention.py`, `tests/unit/test_operations_worker.py`

**Interfaces:**
- Consumes: `enqueue`, `erase_account`, `AccountDeletion`, `log_account_deleted`
- Produces:
  - `FIRST_NOTICE_AFTER = timedelta(days=335)`, `SECOND_NOTICE_AFTER_FIRST = timedelta(days=23)`, `ERASE_AFTER_SECOND = timedelta(days=7)`, `INACTIVE_AFTER = timedelta(days=365)`, `UNCONFIRMED_AFTER = timedelta(days=7)`, `MAX_FIRST_NOTICES_PER_ROUND = 20`
  - `run_retention_round(factory, *, config: ConfiguracaoDeOperacao, can_email: bool, clock) -> RetentionSummary`
  - `erase_if_still_inactive(session, user_id: int, *, abuse_secret: bytes, clock) -> UUID | None`
  - `class OperationsWorker(factory, *, config, clock=system_now, wait=...)`: alertas a cada 60 s, retenção ao subir e a cada 24 h, cada parte isolada

- [ ] **Step 1: Escrever os testes**, com relógio falso:

```python
def test_caminho_inteiro(palco) -> None:
    palco.ultimo_acesso("2026-01-01T12:00:00Z")
    palco.rodar_em("2026-12-01"); assert palco.avisos() == []
    palco.rodar_em("2026-12-02T12:00:00Z"); palco.aceitar()
    palco.rodar_em("2026-12-25T12:00:00Z"); palco.aceitar()
    palco.rodar_em("2026-12-31T12:00:00Z"); assert palco.existe()
    palco.rodar_em("2027-01-01T12:00:00Z"); assert not palco.existe()
    assert palco.registro_de_exclusao() == f"inactive:{palco.account_id}"

def test_voltar_entre_os_avisos_recomeca(palco) -> None:
    palco.com_os_dois_avisos_aceitos(); palco.entrar()
    palco.avancar(days=40)
    assert palco.existe() and palco.avisos_do_periodo_atual() == []
```

  Também:
  - Primeiro aviso falhou: o segundo nunca sai e a conta fica, por mais que o tempo passe; no dia seguinte a linha volta a `PENDING`.
  - Aviso aceito com 5 dias de atraso: a exclusão atrasa junto e nunca vem antes da data escrita no e-mail.
  - Entrada simultânea à exclusão, nas duas ordens, com o `Palco` da Fase 8: ou a entrada vence e a conta fica, ou ela recebe `401` e a conta sumiu inteira; nunca `40P01`.
  - Estreia: 400 dias sem acesso e nenhum aviso recebe o primeiro, e a exclusão só vem 30 dias depois.
  - Só Google recebe os dois. Sem sessão vale `created_at`. `LEGACY` e `DISABLED` nunca.
  - E-mail desligado, `retention_enabled=false` ou sem `auth_abuse_secret`: nada muda.
  - 25 elegíveis: 20 avisos na rodada, os mais antigos primeiro.
  - Cadastro pendente: fica aos 6 dias; sai aos 7; fica se houver confirmação ainda válida; confirmado no meio da rodada fica; registro `unconfirmed:<account_id>`.
  - Uma conta que falha não impede a próxima.

- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar.** Acesso: `max(auth_sessions.last_seen_at)`, com `users.created_at` de reserva. `dedupe_key`: `retention-1:{account_id}:{acesso em ISO}` e `retention-2:…`: acesso novo muda a chave e invalida os avisos. Antes de apagar, travar `user_credentials` com `FOR UPDATE`, a mesma trava de `authenticate_session`, e reler acesso, estado e os dois `sent_at`. Uma transação por conta; `log_account_deleted` só depois do commit. `identifiers` como em `privacy/reapply.py`.
- [ ] **Step 4: Rodar**, mais `test_account_deletion_reapply.py`, **e commit:** `feat(operations): apaga conta abandonada depois de dois avisos`

### Task 13: Alertas

**Files:**
- Modify: `modules/operations/{alerts,worker}.py`
- Test: `tests/unit/test_operations_alerts.py`, `tests/integration/test_operations_digest.py`

**Interfaces:**
- Produces:
  - `signal_of(record: logging.LogRecord) -> Signal | None`
  - `class AlertCounter(logging.Handler)`, com `drain() -> dict[tuple[Signal, datetime], int]` e `restore(counts) -> None`
  - `store_counts(session, counts, *, clock) -> None`; `enqueue_digest(session, *, clock) -> UUID | None`

- [ ] **Step 1: Escrever os testes**

```python
@pytest.mark.parametrize(("campos", "sinal"), [
    ({"event": "http_request_completed", "status": 500}, Signal.HTTP_5XX),
    ({"event": "http_request_completed", "status": 404}, None),
    ({"event": "ai_limit_exceeded", "limit": "global_daily_tokens"}, Signal.AI_EXHAUSTED),
    ({"event": "ai_limit_exceeded", "limit": "global_tokens_per_minute"}, None),
    ({"event": "email_budget_exhausted"}, Signal.EMAIL_BUDGET),
    ({"event": "email_dispatch_failed"}, Signal.EMAIL_FAILED),
    ({"event": "privacy_cleanup_failed"}, Signal.WORKER_FAILED),
    ({"event": "reminder_failed"}, Signal.WORKER_FAILED),
    ({"event": "untrusted_proxy"}, Signal.UNTRUSTED_PROXY),
    ({}, None),
])
def test_sinal(campos: dict[str, object], sinal: Signal | None) -> None: ...
```

  Também: 1.000 erros em 10 minutos geram um e-mail com `1000`; novo erro 59 minutos depois espera, aos 60 sai; sétimo do dia de São Paulo espera o dia seguinte e chega com a soma; envio `FAILED` devolve as contagens ao próximo resumo, sem somar duas vezes; banco fora do ar: `restore` guarda e a rodada seguinte grava; o corpo só contém sinal, número e hora, mesmo com rota e conta no registro; `emit` não abre conexão nem lança; falha do próprio alerta não gera laço; desligado, sem handler; a parada grava o que sobrou.

- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar.** `store_counts` usa `INSERT … ON CONFLICT` no índice parcial. `enqueue_digest` trava as linhas não avisadas, ou cujo aviso ficou `FAILED`, e aponta `reported_in` na mesma transação. `dedupe_key`: `alerts:{hora UTC}`. Aviso de alerta que termina `FAILED` registra `ERROR` com `event="alert_digest_failed"`, fora da tabela de sinais. Contagens e avisos de alerta ou opinião encerrados há 90 dias saem na rodada diária.
- [ ] **Step 4: Rodar e commit:** `feat(operations): resumo de alertas por e-mail`

### Task 14: Rota da opinião

**Files:**
- Create: `modules/operations/{feedback,schemas,errors}.py`
- Modify: `modules/operations/router.py`
- Test: `tests/integration/test_feedback_api.py`, `test_resource_authorization.py`

**Interfaces:**
- Consumes: `enqueue`, `enforce_account_limit(..., purpose="feedback", limit=5)`
- Produces: `save_feedback(session, *, user_id: int, data: FeedbackCreate, clock) -> FeedbackRead`; `FeedbackOperationReusedError`

- [ ] **Step 1: Escrever os testes**

```python
def test_reenvio_nao_duplica_nem_gasta_limite(cliente) -> None:
    primeira = cliente.post(ROTA, json=corpo(OP))
    for _ in range(10):
        assert cliente.post(ROTA, json=corpo(OP)).json() == primeira.json()
    assert contar("user_feedback") == contar("notification_emails") == 1
```

  Também: sexta nova na hora `429`; mesma operação com outro texto `409`; só espaços, 1.001 caracteres, NUL e tela fora da lista `422`, sem devolver o texto; dois envios simultâneos da mesma operação gravam um; sem contato configurado grava a opinião e nenhum aviso; sem sessão `401`; sem CSRF `403`; texto nunca aparece no log.

- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar.** Procurar a operação **antes** de consumir o limite. Opinião e aviso na mesma transação, `dedupe_key` `feedback:{id}`. O handler do `409` é registrado no app de teste; a junção o leva a `main.py`.
- [ ] **Step 4: Rodar e commit:** `feat(operations): recebe opiniao do aluno`

---

# Frente D — Telas

### Task 15: Cota e fila no cliente

**Files:**
- Create: `frontend/src/shared/ai/{quotaApi,useAiQuota,aiQueue}.ts`, `QuotaLine.tsx`, `QueueNotice.tsx`, `index.ts` e testes

**Interfaces:**
- Consumes: fixtures da Task 1, `postStream`, `requestJson<unknown>`
- Produces:

```ts
export interface AiQuota { limit: number; used: number; remaining: number; resets_at: string; service_exhausted: boolean }
export function useAiQuota(scope: SessionScope): { quota: AiQuota | null; refresh: () => void }
export class AiQueueError extends Error { readonly reason: 'timeout' | 'full' | 'refused' }
export function withAiTurn<T>(call: () => Promise<T>, options: {
  scope: SessionScope; signal: AbortSignal; onWaiting: (ahead: number) => void
}): Promise<T>
export function QuotaLine(props: { quota: AiQuota | null }): ReactElement | null
export function QueueNotice(props: { ahead: number; onCancel: () => void }): ReactElement
```

- [ ] **Step 1: Escrever os testes**

```ts
it('entra na fila só depois do 429 curto e refaz uma vez', async () => {
  const call = vi.fn().mockRejectedValueOnce(aiLimit(20)).mockResolvedValueOnce('ok')
  queue.emits({ event: 'queued', data: { ahead: 1 } }, { event: 'ready', data: {} })
  await expect(withAiTurn(call, options)).resolves.toBe('ok')
  expect(options.onWaiting).toHaveBeenCalledWith(1)
  expect(call).toHaveBeenCalledTimes(2)
})
```

  Também: `429` diário não entra; `rate_limited` não entra; outro erro passa direto; segundo `429` depois de `ready` volta à fila uma vez e depois falha com `timeout`; stream que cai, evento desconhecido ou `ahead` inválido viram `timeout`; abortar fecha o stream e não chama `call`; sem internet não entra.

  Cota: leitura falha → `null` e nada na tela; atualiza ao voltar à aba e em `resets_at`, com um só temporizador; `limit: 0` não mostra contador; troca de conta não mostra a cota anterior. `QuotaLine`: 4, 1, 0 e `service_exhausted`, nos dois idiomas, com singular. `QueueNotice`: `ahead` 0 diz "Você é o próximo."; anúncio em `role="status"`; Cancelar com `min-h-11`; `axe`.

- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar.** Reusar `isDailyWait` para separar o limite do dia. `frontend/src/shared/ai` não importa `features`. Leitores provisórios no estilo de `remindersApi.ts`, até a junção. Textos exatos do design em `phase11Robustness.*`.
- [ ] **Step 4: Rodar e commit:** `feat(web): cota e fila da Kairya`

### Task 16: Conversa, avaliação e cartões

**Files:**
- Modify: `features/tutoring/{useTutorConversation,messageFailure,types,checkInApi,useDecideAction,useTutorStatus}.ts`, `TutorConversation.tsx`, `features/missions/useRequestEvaluation.ts`, o painel que o usa, `features/flashcards/SuggestionEditor.tsx`

**Interfaces:**
- Consumes: Task 15
- Produces: `SendState` ganha `{ status: 'queued'; ahead: number }`; ação `cancelWaiting()`

- [ ] **Step 1: Escrever os testes.**
  - Conversa: 429 curto → aviso com posição → `ready` → resposta, com o **mesmo** `client_message_id`. Cancelar: texto no campo e "Você saiu da fila…" anunciado. Prazo ou fila cheia: pergunta visível com "Tentar de novo". Recarregar no meio da espera: a pergunta volta.
  - Desmontar ou trocar de conta na espera fecha o stream da fila.
  - Cota zero: campo legível, enviar desabilitado, texto de volta à meia-noite. Cota não lida: enviar continua habilitado.
  - `refresh()` depois de resposta, falha e `429`.
  - Evento de chat com dados inválidos (`delta` sem texto, `done` sem mensagem, proposta malformada) → `UNKNOWN_RESULT`, sem exceção solta e com reenvio no mesmo id. 
  - Avaliação e sugestão: fila, cancelar e contador; a entrega ou o texto de origem nunca se perdem. Avaliação mantém 105 s **depois** da fila, sem contar a espera.
- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar.** Na conversa, `withAiTurn` envolve a abertura do stream até o primeiro evento; o resto da leitura não muda. `QuotaLine` fica entre o contador de caracteres e o botão, sem rolagem horizontal em `390x844`.
- [ ] **Step 4: Rodar e commit:** `feat(web): fila e contador nos tres usos da Kairya`

### Task 17: Enviar opinião

**Files:**
- Create: `features/feedback/{FeedbackDialog.tsx,feedbackApi.ts,index.ts}` e testes
- Modify: `app/{SideNav,AppShell}.tsx`

**Interfaces:**
- Produces: `FeedbackDialog({ open, screen, scope, onClose }: { open: boolean; screen: Area; scope: SessionScope; onClose: () => void })`; `sendFeedback(body: { operation_id: string; body: string; screen: Area }, scope: SessionScope): Promise<FeedbackRead>`

- [ ] **Step 1: Escrever os testes.** Abre em todas as áreas e envia a tela aberta. Foco entra no campo e volta ao botão. Esc fecha e mantém o rascunho enquanto o app estiver aberto; trocar de conta o descarta. Enviar com 0 ou só espaços fica desabilitado; contador `0/1000` ligado por `aria-describedby`; não corta o texto colado acima do limite, avisa. Falha mantém texto **e** `operation_id`; editar depois de falha gera outro. Sucesso: "Opinião enviada. Obrigada por ajudar a melhorar o app." em `role="status"`. `429`, `422` e sem internet com texto próprio. Aviso do que vai junto sempre visível. `axe`.
- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar** com `<dialog>` nativo, no padrão de `ConfirmDialog`. No desktop, botão no fim do trilho; no celular, na linha de Rascunhos e Conta. A dobra de `layout.spec.ts` em `1440x900` não pode mudar.
- [ ] **Step 4: Rodar e commit:** `feat(web): enviar opiniao`

### Task 18: Política

**Files:**
- Modify: `i18n/messages/phase7Legal.{pt-BR,en}.ts`, `pages/LegalPages.tsx` e testes

- [ ] **Step 1: Escrever os testes.** Nos dois idiomas, a política contém: 12 meses, 30 e 7 dias, 7 dias para cadastro não confirmado, "entrar uma vez cancela", os usos do Zoho Mail, a opinião e a cópia que não some. `legal.updated` traz o dia do merge. O `mailto` continua `avisos@kairyaquest.io`. Os termos dizem 6 pedidos por dia.
- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Escrever os textos** do design e a versão em inglês; a frase antiga sobre o Zoho sai.
- [ ] **Step 4: Rodar e commit:** `docs(legal): inatividade, opiniao e avisos na politica`

---

# Junção

### Task 19: Unir as frentes e E2E

**Files:**
- Modify: `main.py`, `shared/api/client.ts`, `tests/integration/e2e_app.py`, `scripts/e2e-env.sh`, `tests/integration/test_e2e_env.py`, `frontend/tests/e2e/ui-states.spec.ts`
- Create: `frontend/tests/e2e/phase11-robustness.spec.ts`

**Interfaces:**
- Produces, só no app de E2E: `PUT /_e2e/ai-minute` (`{"full": true}` enche o minuto global; `false` esvazia) e alertas e retenção desligados

- [ ] **Step 1: Mesclar** `wt/fase11-ops`, `wt/fase11-ia` e `wt/fase11-web`, nesta ordem. Conflito indica arquivo fora do dono: resolver e anotar no handoff. Registrar o handler do `409`.
- [ ] **Step 2: Fechar a validação.** `requestJson`, `postJson`, `patchJson`, `putJson` e `deleteJson` perdem o genérico e devolvem `Promise<unknown>`: o `tsc` aponta qualquer leitura esquecida. Trocar os leitores provisórios de `shared/ai` por `decode.ts`.
- [ ] **Step 3: Conferir a cadeia:** pytest sobe o ciclo de vida com envio falso, provoca um 500, recebe um resumo e para sem thread sobrando.
- [ ] **Step 4: Escrever o E2E** em `390x844` e `1440x900`:
  - Minuto cheio → perguntar → "Você é o próximo." → esvaziar → resposta → contador cai de 6 para 5.
  - Na fila, Cancelar mantém a pergunta; fechar a página libera o lugar para outra conta.
  - Seis pedidos → aviso; relógio na meia-noite → volta a 6 sem recarregar.
  - Opinião enviada de Flashcards; exportação da conta contém o texto.
  - Arquivo de tela `lazy` respondendo 404 → tela de falha → Recarregar funciona.
  - `axe-core` sem violações em cada estado; alvos `>= 44px`; sem rolagem horizontal.
- [ ] **Step 5: Rodar** `TMPDIR=/tmp make check-e2e`. Specs antigas passam sem mudar expectativa; a cota do ambiente de E2E continua 100, menos na spec nova. Commit: `test(e2e): robustez de ponta a ponta`

### Task 20: Runbook, handoff, gate, reviews e PR

**Files:**
- Modify: `docs/deploy/production.md`, `docs/GROQ.md`, `docs/ARCHITECTURE.md`, `DESIGN.md` (item da Fase 11 com as três referências)
- Create: `docs/handoff/<data>-fase11.md`

- [ ] **Step 1: Escrever o runbook:** variáveis abaixo; IP fixo do `web`; o que fazer em cada alerta; como desligar alertas e retenção; rollback (a imagem anterior ignora as tabelas novas, e a exclusão as apaga pela cascata).
- [ ] **Step 2: Ensaiar em imagem local** a subida com proxy ausente (recusa) e correto.
- [ ] **Step 3: Escrever o handoff:** vazão medida, divergências do design, resultado do /64 e pendências. `modules/operations` ausente da lista do `AGENTS.md` fica como pendência.
- [ ] **Step 4: Rodar** `TMPDIR=/tmp make check`. Expected: todos os alvos aprovados.
- [ ] **Step 5: Rodar** `/code-review`, `/design-skills:design-critique` e `/security-review` (falsificação de origem, fila, exclusão automática, injeção em e-mail). Corrigir com teste antes.
- [ ] **Step 6: Push só de `wt/fase11`, PR, CI verde e merge**, conforme a autorização vigente.

---

# Operação — depois do merge

**Variáveis novas ou alteradas na VPS**

| Variável | Valor |
|---|---|
| `KAIRYAQUEST_AI_USER_DAILY_REQUESTS` | `6` (o runbook traz 60) |
| `KAIRYAQUEST_AI_QUEUE_WAIT_SECONDS` / `_MAX_WAITING` | `60` / `3` |
| `KAIRYAQUEST_EMAIL_DAILY_LIMIT` / `_MONTHLY_LIMIT` | `50` / `1000` (conferir os atuais) |
| `KAIRYAQUEST_EMAIL_RESERVED_DAILY` / `_MONTHLY` | `20` / `300` |
| `KAIRYAQUEST_CONTACT_EMAIL` | `avisos@kairyaquest.io` |
| `KAIRYAQUEST_ALERTS_ENABLED`, `KAIRYAQUEST_RETENTION_ENABLED` | `false` no deploy; `true` no Step 4 |
| `KAIRYAQUEST_DB_CONNECT_TIMEOUT_SECONDS` | `3` |
| `KAIRYAQUEST_EDGE_SUBNET`, `KAIRYAQUEST_WEB_IP` | os que a rede já usa, lidos com `docker network inspect` |
| `KAIRYAQUEST_AUTH_TRUSTED_PROXY_IPS` | `["<KAIRYAQUEST_WEB_IP>"]` |

`KAIRYAQUEST_LOG_LEVEL` precisa ser `INFO`: os 5xx vêm de uma linha desse nível.

- [ ] **Step 1: Conferir antes:** arquivo de ambiente que a produção lê; quem está na frente (Traefik, Cloudflare ou as duas). Se o IP do aluno não chegar em `X-Forwarded-For`, parar: o limite valeria para todos juntos.
- [ ] **Step 2: Deploy**, fora de 00:00–01:00 BRT: `pg_dump`, digests anotados, `alembic upgrade head`, `api` e `web`. Fixar a sub-rede recria a rede: indisponibilidade curta. Conferir `/ready`, `0025` e os cabeçalhos de cache.
- [ ] **Step 3: Provar a origem:** de uma rede, 600 pedidos rápidos em `/api/auth/providers` até o `429`; de outra rede, no mesmo instante, `200`. Se a segunda também receber `429`, voltar a imagem `web` anterior.
- [ ] **Step 4: Ligar** alertas e retenção e recriar a API. Antes, contar quantas contas receberiam o primeiro aviso e quantos cadastros pendentes sairiam na primeira rodada. Se houver algum, avisar o responsável.
- [ ] **Step 5: Conferir** um envio de opinião com conta de teste até a caixa de contato, e a cota com até 3 chamadas reais, dentro das 30 autorizadas.
