# Spec de Design — PR 1: Tutoria Kairya com Groq Free

**Data:** 2026-12-02
**Base de referência:** `origin/main` (`4ee6b516`)
**Destino após aprovação e abertura da branch:** copiar para `docs/superpowers/specs/2026-12-02-groq-free-design.md` na branch `wt/groq-free` (mantido fora de `docs/` na `main` por causa de `tests/unit/test_sem_groq.py`).

---

## 1. Intenção e Motivo

Retirar o uso da API paga da Anthropic (`KAIRYAQUEST_ANTHROPIC_API_KEY`) das falas e avaliações da Kairya e passar a operar sobre o serviço **Groq Free** (`openai/gpt-oss-20b`), preservando todas as garantias de segurança, idempotência, isolamento de contexto, teto diário de turnos e coerência de prazos conquistadas na `main` desde o commit `e476f7be`.

### Objetivos, Não-Objetivos e Anti-Objetivos

- **Objetivos:**
  - Restaurar e atualizar `ProvedorGroq` (`src/kairyaquest/modules/tutoring/groq_provider.py`) com:
    - envio completo de `Turno.sistema` e `Turno.contexto` (pendência 184);
    - leitura de stream na conversa e na avaliação sob `ler_com_prazo` (teto total de parede, pendência P-teto-stream-1);
    - timeouts em fases nomeadas (`connect`, `read`, `write`, `pool`) e prova atualizada em `tests/unit/test_prazos_coerentes.py`;
    - logs `WARNING` saneados de rate-limit HTTP (status + cabeçalhos `retry-after` e `x-ratelimit-*` limitados a 64 caracteres), sem corpo, chave ou texto do estudante.
  - Configurar o modelo fixo `openai/gpt-oss-20b` no endpoint fixo `https://api.groq.com/openai/v1/chat/completions`, sem fallback pago e sem seleção de modelo em produção (decisão Q17).
  - Manter o teto diário configurável (`KAIRYAQUEST_TUTOR_DAILY_TURN_LIMIT`, padrão `60` por dia civil em `America/Sao_Paulo`).
  - Remover o adaptador e a dependência de produção da Anthropic (`anthropic`), migrando também a entrada e o servidor falso do E2E (`e2e_app.py`, `provedor_falso.py`, `falso_do_e2e.py`, `scripts/e2e-env.sh`) para exercitar o `ProvedorGroq` real ponta a ponta.
  - Remover `tests/unit/test_sem_groq.py`, atualizar `.env.example`, `README.md`, `docs/ARCHITECTURE.md`, criar/atualizar `docs/GROQ.md` e adicionar em `AGENTS.md` a referência à regra `.agents/rules/kairyaquest-design-media.md`.
- **Não-objetivos:**
  - Não implementar a ferramenta `propose_plan`, contexto completo do ciclo, atalhos rápidos ou compartilhamento de painel em Campanhas neste PR (ficam exclusivamente no PR 2, Opção A — decisão Q16).
  - Não alterar o esquema do banco nem remover a coluna `tutor_messages.fallback_model` (preserva a compatibilidade histórica da migration `0007` e dados existentes).
- **Anti-objetivos:**
  - Zero fallback pago ou troca automática de modelo.
  - Zero retentativas automáticas no transporte HTTP (`httpx2` sem retry).
  - Zero redirecionamento HTTP (`follow_redirects=False`) e zero herança silenciosa de proxies/chaves do ambiente (`trust_env=False`).
  - Zero vazamento de `KAIRYAQUEST_GROQ_API_KEY`, cabeçalho `Authorization` ou mensagens do estudante em logs, erros ou frontend.

---

## 2. Abordagens Consideradas (Decisões Q16 e Q17)

| Decisão | Opções avaliadas | Escolha e motivo |
|---|---|---|
| **Q16 — Organização com Opção A** | (A) 2 PRs em sequência (PR 1 Groq Free, PR 2 Opção A); (B) 1 PR único misturando provedor e produto; (C) Provedor dual Anthropic + Groq | **(A) 2 PRs sequenciais.** Isola risco de transporte/SSE/E2E antes das mudanças de domínio/UI do PR 2, e garante que a Opção A já nasça testada sobre o `ProvedorGroq`. |
| **Q17 — Configuração do modelo Groq** | (A) Modelo fixo `openai/gpt-oss-20b` e endpoint fixo; (B) Modelo configurável via `KAIRYAQUEST_TUTOR_MODEL` | **(A) Modelo e endpoint fixos.** Mantém comportamento determinístico validado para tool calling no Free tier e impede desvio acidental de custo por variável solta. |
| **Escopo do E2E e dependência `anthropic`** | (A) Manter `anthropic` só para E2E antigo vs. (B) Migrar E2E para `ProvedorGroq` + servidor falso OpenAI/Groq SSE e remover `anthropic` | **(B) Migrar E2E para `ProvedorGroq` e remover `anthropic` (escolha de design).** Evita embarcar SDK não usado na imagem Docker de produção e garante que o E2E (inclusive `propose_plan` no PR 2) exercite o adaptador real de produção. |

---

## 3. Arquitetura e Contratos Detalhados

### 3.1 Configuração (`src/kairyaquest/core/config.py` e `.env.example`)

- Em `Settings`:
  - Adicionar `groq_api_key: SecretStr | None = None` (`KAIRYAQUEST_GROQ_API_KEY`).
  - Remover campos específicos da Anthropic e de seleção de modelo/esforço/fallback:
    - `anthropic_api_key`
    - `anthropic_base_url`
    - `tutor_model`
    - `tutor_fallback`
    - `tutor_effort`
    - `evaluation_effort`
  - Manter:
    - `tutor_max_tokens: int = Field(default=2048, ge=1)`
    - `tutor_timeout_seconds: float = Field(default=54, gt=0)`
    - `tutor_history_messages: int = Field(default=20, ge=1)`
    - `tutor_daily_turn_limit: int = Field(default=60, ge=1)`
- Em `Settings.settings_customise_sources`:
  - Preservar a exclusão de `kairyaquest_test_database_url` e `kairyaquest_e2e_port_offset` do `.env` compartilhado; manter `extra="forbid"` para chaves desconhecidas em arquivo `.env`.
- **Guarda anti-rede no `pytest` sem campo de URL em `Settings` (escolha de design):**
  - `Settings` não possui campo de endpoint para o Groq em produção (garantindo que nenhuma configuração externa redirecione a chave real).
  - Em `tests/conftest.py`, a fixture `autouse=True, scope="session"` faz `monkeypatch` de `groq_provider.ENDPOINT_GROQ` para `"http://127.0.0.1:9"` (porta `discard`), bloqueando qualquer chamada acidental à `api.groq.com` mesmo com `KAIRYAQUEST_GROQ_API_KEY` exportada no ambiente ou no `pre-push`.
  - Em `tests/unit/test_config.py`: atualizar `test_variavel_do_provedor_antigo_impede_a_partida` para recusar `KAIRYAQUEST_ANTHROPIC_API_KEY` no `.env` via `extra="forbid"`, e substituir a prova de `anthropic_base_url` por prova de que `Settings` não expõe override de endpoint para o Groq.
- Em `.env.example`:
  - Substituir o bloco da Anthropic por `KAIRYAQUEST_GROQ_API_KEY=` e as 4 variáveis `KAIRYAQUEST_TUTOR_*` mantidas (`MAX_TOKENS=2048`, `TIMEOUT_SECONDS=54`, `HISTORY_MESSAGES=20`, `DAILY_TURN_LIMIT=60`), com comentário explícito de que o endpoint e o modelo são fixos em código e o plano Free depende da conta no console Groq.

### 3.2 Injeção de Dependência (`src/kairyaquest/modules/tutoring/dependencies.py`)

- `get_tutoria() -> Tutoria | None`:
  - Lê `settings.groq_api_key`. Se `None` ou vazio após `.strip()`, retorna `None` **sem** gravar em `_tutoria` (comportamento idêntico ao atual, preservando `test_tutoring_api.py` e `test_tutoring_dependencies.py`).
  - Quando preenchida, cria e guarda em `_tutoria` (cache de módulo para instância única) `Tutoria(provedor=ProvedorGroq(chave=..., max_tokens=settings.tutor_max_tokens, timeout_segundos=settings.tutor_timeout_seconds), historico=settings.tutor_history_messages, turnos_por_dia=settings.tutor_daily_turn_limit, limite=timedelta(seconds=settings.tutor_timeout_seconds), modelo=MODELO_GROQ)`.
  - `MODELO_GROQ = "openai/gpt-oss-20b"` é a única constante usada pelo adaptador e gravada em `mission_evaluations.model`.

### 3.3 Adaptador `ProvedorGroq` (`src/kairyaquest/modules/tutoring/groq_provider.py`)

Baseado na implementação histórica pré-`e476f7be`, atualizado para todas as garantias atuais da `main` (inclusive decisão **EM3**):

1. **Constantes e endpoint:**
   - `MODELO_GROQ = "openai/gpt-oss-20b"`
   - `ENDPOINT_GROQ = "https://api.groq.com/openai/v1/chat/completions"`
   - `CONEXAO_SEGUNDOS = 3.0`, `ESCRITA_SEGUNDOS = 2.0`, `FILA_DO_POOL_SEGUNDOS = 1.0`, `TENTATIVAS = 0`.
   - `MAX_TOKENS_DA_AVALIACAO = 2048`.
   - Construtor:
     ```python
     def __init__(
         self,
         *,
         chave: str,
         max_tokens: int,
         timeout_segundos: float,
         endpoint: str | None = None,
         transporte: httpx2.BaseTransport | None = None,
         espera: Espera = ESPERA_REAL,
     ) -> None:
     ```
     *Nota de segurança:* `Settings` não possui campo para alterar `endpoint`. Quando `endpoint is None`, o adaptador resolve `ENDPOINT_GROQ` em tempo de chamada (permitindo que a guarda de sessão de `tests/conftest.py` bloqueie rede mesmo para instâncias já criadas). O parâmetro explícito `endpoint` existe exclusivamente para o harness de E2E em `tests/integration/e2e_app.py` (com guarda de loopback); em produção `dependencies.py` nunca o informa.

2. **Construção das mensagens (`Turno.sistema` + `Turno.contexto` e EM3):**
   - Ao montar `"messages"` no corpo JSON para a Chat Completions API:
     - O bloco `"system"` combina `turno.sistema` e `turno.contexto` via `"\n\n".join(filter(None, (turno.sistema, turno.contexto)))`, preservando o cabeçalho + JSON único da pendência 184 tanto na conversa quanto na avaliação.
     - As mensagens do histórico seguem `{"role": m.papel, "content": m.texto}`.
   - Demais campos do corpo:
     - `"model": MODELO_GROQ`
     - `"max_completion_tokens": max_tokens`
     - `"reasoning_effort": "low"`
     - `"stream": True`
     - `"parallel_tool_calls": False`
     - `"tool_choice": "auto"` **tanto** em `responder` quanto em `avaliar` (preservando a decisão **EM3** e `tests/integration/test_evaluation_provider.py`: o modelo pode optar por não chamar `record_evaluation`, retornando `None`).
     - `"tools"` no formato OpenAI function calling a partir de `ToolDefinitions` / `Ferramenta`, com `"strict": True` na função da avaliação (`avaliar`) conforme contrato EM3.

3. **Timeouts, ciclo de vida de cliente e leitores com prazo (`ler_com_prazo`):**
   - Cada chamada abre e fecha seu próprio `httpx2.Client(timeout=self._timeout_cliente, transport=self._transporte, trust_env=False, follow_redirects=False)` via `with` (sem pool vazado entre threads e com fechamento imediato no cancelamento SSE).
   - `self._timeout_cliente = httpx2.Timeout(connect=CONEXAO_SEGUNDOS, read=timeout_segundos, write=ESCRITA_SEGUNDOS, pool=FILA_DO_POOL_SEGUNDOS)`, `self._teto_da_avaliacao = timeout_segundos` e `TENTATIVAS = 0` ficam acessíveis para auditoria direta em `tests/unit/test_prazos_coerentes.py`.
   - `responder(turno)` emite `Delta`, `Proposta` (somente após `finish_reason == "tool_calls"` e `[DONE]` com JSON válido de objeto `dict` e nome não vazio) e `Fim(parada, substituto=None)`.
   - `avaliar(turno, ferramenta)` envolve o stream em `ler_com_prazo(self._eventos(...), teto_segundos=self._timeout, espera=self._espera, rotulo=ROTULO_DA_AVALIACAO)`, garantindo teto total de parede mesmo com eventos lentos/pings (pendência P-teto-stream-1). Retorna a entrada somente quando há `Fim`, `finish_reason == "tool_calls"`, exatamente 1 chamada e `nome == ferramenta.nome`; resposta sem ferramenta (`stop`), com outra ferramenta, múltipla, `length` ou `content_filter` retorna `None`.

4. **Validação estrita do stream e mapeamento de falhas:**
   - Esquema Pydantic para fragmentos SSE: `_Fragmento(model: Literal["openai/gpt-oss-20b"], choices: list[_Escolha], x_groq: _Metadados | None)`.
   - Recusa: `choice.delta.refusal` ou `finish_reason == "content_filter"` → `Fim(Parada.RECUSADA)`.
   - Corte: `finish_reason == "length"` → `Fim(Parada.CORTADA)`.
   - Erro no meio do stream (`x_groq.error`), JSON inválido, evento após `finish_reason`, ausência de `[DONE]` ou ausência de `finish_reason` → `ProvedorIndisponivelError`.
   - `httpx2.TimeoutException` → `TempoEsgotadoError`.
   - `httpx2.HTTPStatusError`: registra `WARNING` em `kairyaquest.modules.tutoring.groq_provider` apenas com `status=%d tipo=%s` e os cabeçalhos da allowlist (`retry-after`, `x-ratelimit-limit-requests`, `x-ratelimit-limit-tokens`, `x-ratelimit-remaining-requests`, `x-ratelimit-remaining-tokens`, `x-ratelimit-reset-requests`, `x-ratelimit-reset-tokens`), saneados para até 64 chars e `[^A-Za-z0-9._:,+-] -> ?`; nunca registra corpo, chave, `Authorization` ou texto do turno.

5. **Compatibilidade de `fallback_model`:**
   - Como o Groq Free não tem fallback pago, `Fim.substituto` é sempre `None` e novas respostas gravam `fallback_model=None`.
   - A coluna `tutor_messages.fallback_model` no Postgres, o campo `MessageRead.fallback_model` e a renderização histórica em `TutorConversation.tsx` permanecem intactos (zero mudança destrutiva de banco/frontend).

### 3.4 Limpeza de Anthropic e Migração do E2E

- **Código e dependências de produção:**
  - Remover `anthropic` de `[project].dependencies` em `pyproject.toml` e atualizar `uv.lock` (`uv lock`).
  - Remover `src/kairyaquest/modules/tutoring/anthropic_provider.py` e atualizar `src/kairyaquest/modules/tutoring/provider.py` (docstrings sem citar Anthropic), `docs/ARCHITECTURE.md` e `README.md` §6.
  - Criar `docs/GROQ.md` documentando que a conta Groq precisa permanecer no **plano Free** (sem método de pagamento/upgrade), que a aplicação nunca garante o plano via parâmetro da API e como configurar `KAIRYAQUEST_GROQ_API_KEY`.
- **Testes unitários e de integração:**
  - Remover `tests/unit/test_sem_groq.py`, `tests/unit/anthropic_falso.py`, `tests/unit/test_anthropic_provider.py`, `tests/unit/test_anthropic_teto_da_avaliacao.py` e `tests/integration/test_anthropic_provider.py`.
  - Remover `tests/integration/camada3_do_fallback.py`, `tests/integration/test_camada3_do_fallback.py` e `tests/integration/referencia_do_fallback_real.json` (sem fallback pago no Groq Free), bem como os testes de `fallback_model` gerado em tempo real pelo servidor falso em `test_tutoring_api.py` e `test_tutoring_service.py` (mantendo testes de exibição/leitura de linhas históricas com `fallback_model`).
  - Migrar para `ProvedorGroq` / `httpx2` os testes de adaptador e diagnóstico: `tests/unit/test_traducao_de_erros.py`, `tests/unit/test_diagnostico_do_provedor.py`, `tests/integration/espiao.py` + `tests/integration/test_espiao.py` e `tests/integration/test_evaluation_provider.py` (preservando asserções de EM3).
  - Criar/restaurar `tests/unit/test_groq_provider.py` e `tests/integration/test_groq_provider.py` cobrindo streaming SSE, `Turno.contexto`, `tool_calls`, recusa (`refusal` / `content_filter`), corte (`length`), timeouts de parede e `httpx2.TimeoutException`, erros HTTP sem vazamento de canário no log, e `avaliar` sob `ler_com_prazo`.
  - Atualizar `tests/unit/test_prazos_coerentes.py` para auditar `ProvedorGroq` e remover `anthropic._constants`.
  - Atualizar `tests/unit/test_config.py` e `tests/unit/test_tutoring_dependencies.py` para `KAIRYAQUEST_GROQ_API_KEY`, cache de `Tutoria` não-nula e ausência de endpoint configurável em `Settings`.
  - Atualizar scripts opcionais `camada3*.py` restantes e seus testes (`tests/integration/test_camada3*.py`) para usar `ProvedorGroq` / formato SSE OpenAI-Groq, sem chamadas pagas no gate.
- **E2E (`tests/integration/e2e_app.py`, `provedor_falso.py`, `falso_do_e2e.py`, `scripts/e2e-env.sh`, `frontend/playwright.config.ts`):**
  - Substituir o protocolo HTTP falso da Anthropic (`/v1/messages`) pelo protocolo Chat Completions SSE (`/openai/v1/chat/completions`), usando a variável exclusiva de E2E `KAIRYAQUEST_E2E_GROQ_URL` (definida pelo `playwright.config.ts` e fora de `Settings`).
  - `scripts/e2e-env.sh` valida o banco `_test` e verifica que `KAIRYAQUEST_E2E_GROQ_URL` aponta para loopback (`127.0.0.1`, `localhost`, `::1`) antes de exportar `KAIRYAQUEST_GROQ_API_KEY="e2e-chave-ficticia"`.
  - `e2e_app.py` lê `KAIRYAQUEST_E2E_GROQ_URL`, valida loopback novamente e injeta `ProvedorGroq(..., endpoint=url_em_loopback)` via `dependency_overrides[get_tutoria]`.
  - Em `frontend/tests/e2e/tutoring.spec.ts`, `evaluation.spec.ts` e `falso.ts`: adaptar o formato de roteiro do falso para tool calls/delta/refusal/length/http_status do Groq; substituir o cenário E2E de `fallback` por cenário de recusa sem fallback pago (`resposta_recusada`), mantendo testes de componente/unidade para exibição de linhas históricas com `fallback_model` já gravado.

### 3.5 Documentação de Regra do Workspace

- Atualizar `AGENTS.md` com referência curta a `.agents/rules/kairyaquest-design-media.md` como regra complementar de design, mídia, voz e provedor Groq Free.

---

## 4. Critérios de Aceitação e Verificação

1. `make check` completo aprovado (`exit 0`) no worktree isolado `wt/groq-free`, incluindo:
   - `check-handoff`, `check-supply-chain-npm`, `check-web` (100% cobertura), `check-api` (`uv lock --check`, Ruff, mypy estrito, pytest 100% cobertura sem `skip`), `check-proxy`, `check-e2e` (Playwright + axe-core), `check-secrets` (Gitleaks) e `check-wheel`.
2. Nenhuma referência residual a `KAIRYAQUEST_ANTHROPIC_API_KEY` ou dependência `anthropic` em `src/` ou `pyproject.toml`.
3. Revisão independente somente leitura (`self`) aprovada no diff final antes de commit/PR.
