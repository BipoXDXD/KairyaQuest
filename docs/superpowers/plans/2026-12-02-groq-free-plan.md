# Kairya com Groq Free Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Execution must happen strictly inside an isolated worktree (`scripts/novo-worktree.sh groq-free`), never on `main`. Do not run `git commit`, `git push`, or merge without explicit authorization from the project owner (`AGENTS.md` §2).

**Goal:** Remover a API paga e o SDK da Anthropic (`KAIRYAQUEST_ANTHROPIC_API_KEY`, `anthropic`) e migrar as conversas, ferramentas e avaliações da Kairya para o serviço **Groq Free** (`openai/gpt-oss-20b` no endpoint fixo da Groq), mantendo segurança, idempotência, teto diário, prazos de parede (`ler_com_prazo`), EM3 (`tool_choice: "auto"` + `strict: True`), servidor falso E2E e 100% de cobertura.

**Architecture:** `Settings` troca a chave da Anthropic por `groq_api_key: SecretStr | None` sem expor override de URL em produção; `get_tutoria()` instancia `ProvedorGroq` com `MODELO_GROQ = "openai/gpt-oss-20b"` e `ENDPOINT_GROQ = "https://api.groq.com/openai/v1/chat/completions"`. `ProvedorGroq` implementa o protocolo `Provedor` via `httpx2.Client` por chamada (`with`, zero retries, `trust_env=False`, `follow_redirects=False`), stream SSE estrito sob `ler_com_prazo` e logs `WARNING` saneados; testes e E2E usam `ServidorGroqFalso` (`/openai/v1/chat/completions`) com guarda anti-rede em `tests/conftest.py` e loopback estrito via `KAIRYAQUEST_E2E_GROQ_URL`.

**Tech Stack:** Python 3.14, FastAPI, Pydantic v2, `httpx2`, `pytest`, Ruff, `mypy --strict`, Playwright (`playwright.config.ts`).

**Spec:** [.superpowers/sdd/2026-12-02-groq-e-campanhas/2026-12-02-groq-free-design.md](.superpowers/sdd/2026-12-02-groq-e-campanhas/2026-12-02-groq-free-design.md)

---

## Global Constraints

- `MODELO_GROQ = "openai/gpt-oss-20b"` e `ENDPOINT_GROQ = "https://api.groq.com/openai/v1/chat/completions"` fixos em `groq_provider.py`; zero campo de override de URL/modelo/fallback em `Settings`.
- `ProvedorGroq`: `CONEXAO_SEGUNDOS = 3.0`, `ESCRITA_SEGUNDOS = 2.0`, `FILA_DO_POOL_SEGUNDOS = 1.0`, `TENTATIVAS = 0`, `MAX_TOKENS_DA_AVALIACAO = 2048`, `reasoning_effort = "low"`, `trust_env=False`, `follow_redirects=False`, cliente aberto e fechado por chamada via `with`.
- Decisão EM3 preservada: `tool_choice = "auto"` e `parallel_tool_calls = False` em `responder` e `avaliar`; `"strict": True` na função da avaliação; abstenção sem ferramenta retorna `None`.
- Decisão 3 aprovada: remover por completo a dependência `anthropic`, `anthropic_provider.py`, `camada3_do_fallback.py` e testes de fallback ativo em tempo real; manter a coluna `tutor_messages.fallback_model`, `MessageRead.fallback_model` e a renderização histórica em `TutorConversation.tsx` (`Fim.substituto = None`).
- Log `WARNING` em `kairyaquest.modules.tutoring.groq_provider`: formato `"Falha HTTP do provedor: status=%d tipo=%s%s"` com allowlist `retry-after`, `x-ratelimit-limit-requests`, `x-ratelimit-limit-tokens`, `x-ratelimit-remaining-requests`, `x-ratelimit-remaining-tokens`, `x-ratelimit-reset-requests`, `x-ratelimit-reset-tokens`, cada valor truncado em 64 chars e `[^A-Za-z0-9._:,+-] -> ?`.
- Gate `make check` 100% verde (cobertura Python 100% branch, `mypy` estrito, Ruff, Vitest 100%, Playwright + axe-core, `check-wheel`, `check-secrets`, `check-handoff` sem tocar `docs/HANDOFF.md`).

## Review Focus

1. Chave legada `KAIRYAQUEST_ANTHROPIC_API_KEY` ou override `KAIRYAQUEST_GROQ_ENDPOINT` no `.env` e `KAIRYAQUEST_GROQ_API_KEY=` vazia/espaços → `Settings` recusa variáveis extras por `extra="forbid"`, e chave vazia/ausente faz `get_tutoria()` retornar `None` sem preencher `_tutoria` (Task 1: `test_config.py`, `test_tutoring_dependencies.py`).
2. Stream em `ProvedorGroq.avaliar()` mantendo a conexão viva com pacotes abaixo do `read` timeout mas excedendo `timeout_segundos` total de parede → `ler_com_prazo` encerra e levanta `TempoEsgotadoError` (Task 2: `test_groq_provider.py`).
3. Stream SSE encerrando sem `[DONE]`, trazendo `x_groq.error`, evento após `finish_reason` ou `arguments` inválidos em `tool_calls` → `ProvedorIndisponivelError` sem emitir `Proposta` (Task 2: `test_groq_provider.py`).
4. Erro HTTP `429`/`401`/`500` com canário no corpo, `Authorization` ou `retry-after` com `\r\n`/espaços/`>64` chars → log `WARNING` trunca em 64 chars, saneia caracteres inválidos e jamais registra corpo ou chave (Task 2: `test_diagnostico_do_provedor.py`).
5. `scripts/e2e-env.sh` ou `e2e_app.py` com `KAIRYAQUEST_E2E_GROQ_URL` apontando para host não-loopback (`https://api.groq.com`, `http://127.0.0.1@api.groq.com`, `http://127.0.0.1.nip.io:8150`) → recusa subir a API antes de abrir banco ou enviar requisição (Task 5: `test_e2e_env.py`, `e2e_app.py`).

## File Structure

- **Remover:**
  - `src/kairyaquest/modules/tutoring/anthropic_provider.py`
  - `tests/unit/test_sem_groq.py`
  - `tests/unit/anthropic_falso.py`
  - `tests/unit/test_anthropic_provider.py`
  - `tests/unit/test_anthropic_teto_da_avaliacao.py`
  - `tests/integration/test_anthropic_provider.py`
  - `tests/integration/camada3_do_fallback.py`
  - `tests/integration/test_camada3_do_fallback.py`
  - `tests/integration/referencia_do_fallback_real.json`
- **Criar:**
  - `src/kairyaquest/modules/tutoring/groq_provider.py` — adaptador `ProvedorGroq`, `_traduzir_erros`, constantes de prazo/endpoint/modelo e leitura SSE.
  - `tests/unit/test_groq_provider.py` — unidade completa (100% branch) de `ProvedorGroq` com transporte `httpx2.MockTransport`, sem socket real.
  - `tests/integration/test_groq_provider.py` — integração de `ProvedorGroq` contra `ServidorGroqFalso` HTTP real em loopback.
  - `docs/GROQ.md` — guia operacional do Groq Free (sem fallback pago, conta Free, `KAIRYAQUEST_GROQ_API_KEY`).
  - `docs/superpowers/specs/2026-12-02-groq-free-design.md`, `docs/superpowers/plans/2026-12-02-groq-free-plan.md`, `docs/handoff/2026-12-02-groq-free.md`.
- **Modificar:**
  - Dependências & Config: `pyproject.toml`, `uv.lock`, `.env.example`, `src/kairyaquest/core/config.py`, `src/kairyaquest/core/log.py`, `src/kairyaquest/modules/tutoring/dependencies.py`, `src/kairyaquest/modules/tutoring/provider.py`.
  - Fiação de Testes Unitários & Guarda Global: `tests/conftest.py`, `tests/unit/test_config.py`, `tests/unit/test_tutoring_dependencies.py`, `tests/unit/test_prazos_coerentes.py`, `tests/unit/test_traducao_de_erros.py`, `tests/unit/test_diagnostico_do_provedor.py`, `tests/unit/test_log.py`.
  - Servidor Falso, Espião & Integração: `tests/integration/provedor_falso.py`, `tests/integration/falso_do_e2e.py`, `tests/integration/espiao.py`, `tests/integration/conftest.py`, `tests/integration/test_provedor_falso.py`, `tests/integration/test_falso_do_e2e.py`, `tests/integration/test_espiao.py`, `tests/integration/test_evaluation_provider.py`, `tests/integration/test_evaluation_service.py`, `tests/integration/test_evaluation_concorrencia.py`, `tests/integration/test_tutoring_api.py`, `tests/integration/test_tutoring_service.py`, `tests/integration/test_tutoring_max_tokens.py`, `tests/integration/test_tutoring_desconexao.py`, `tests/integration/test_tutoring_delta_nul.py`, `tests/integration/test_tutoring_delta_unicode.py`, `tests/integration/test_textos_persistiveis.py`, `tests/integration/test_idioma_do_turno.py`, `tests/integration/test_tutoring_reagendamento.py`, `tests/integration/test_tutoring_teto_diario.py`, `tests/integration/camada3*.py`, `tests/integration/test_camada3*.py`, `tests/integration/referencia_da_api_real.json`, `tests/integration/referencia_da_avaliacao_real.json`.
  - E2E & Scripts: `scripts/e2e-env.sh`, `scripts/novo-worktree.sh`, `tests/integration/e2e_app.py`, `tests/integration/test_e2e_env.py`, `tests/integration/test_novo_worktree.py`, `frontend/playwright.config.ts`, `frontend/tests/e2e/servers.ts`, `frontend/tests/e2e/teto.ts`, `frontend/tests/e2e/falso.ts`, `frontend/tests/e2e/tutoring.spec.ts`, `frontend/tests/e2e/locale.spec.ts`, `frontend/tests/e2e/axe-transitorios.spec.ts`, `frontend/tests/unit/servers.test.ts`.
  - Documentação & Regras: `README.md`, `docs/ARCHITECTURE.md`, `AGENTS.md`.

---

### Task 1: Dependências, `Settings`, `get_tutoria()` e Guarda Anti-Rede

**Files:**
- Modify: `pyproject.toml:6-19`, `uv.lock`, `.env.example:21-45`, `src/kairyaquest/core/config.py:47-139`, `src/kairyaquest/core/log.py:12-20`, `src/kairyaquest/modules/tutoring/dependencies.py:1-45`, `tests/conftest.py:1-30`
- Delete: `tests/unit/test_sem_groq.py`
- Test: `tests/unit/test_config.py`, `tests/unit/test_tutoring_dependencies.py`, `tests/unit/test_log.py`

**Interfaces:**
- Produces em `src/kairyaquest/core/config.py`: `Settings.groq_api_key: SecretStr | None = None`, mantendo `tutor_max_tokens`, `tutor_timeout_seconds`, `tutor_history_messages`, `tutor_daily_turn_limit` (removendo `anthropic_api_key`, `anthropic_base_url`, `tutor_model`, `tutor_fallback`, `tutor_effort`, `evaluation_effort`).
- Produces em `src/kairyaquest/modules/tutoring/dependencies.py`: `get_tutoria() -> Tutoria | None` (cache `_tutoria` preenchido apenas quando `chave` não é nula nem só espaços; instancia `ProvedorGroq` com `modelo=MODELO_GROQ`).
- Consumes temporariamente até Task 2: manter `MODELO_GROQ = "openai/gpt-oss-20b"` em `groq_provider.py` (criar stub mínimo em Task 2 ou executar Tasks 1 e 2 no mesmo worktree antes de rodar `pytest` global).

- [ ] **Step 1: Atualizar testes de configuração, log e guarda anti-rede para falharem contra o `Settings` atual**

Atualizar:
1. `tests/unit/test_config.py`:
   - Renomear `test_a_chave_da_anthropic_e_opcional` → `test_a_chave_do_groq_e_opcional` verificando `groq_api_key is None`.
   - `test_chave_vazia_no_env_conta_como_ausente`: usar `KAIRYAQUEST_GROQ_API_KEY=\n` → `settings.groq_api_key is None`.
   - `test_a_chave_nao_aparece_na_representacao`: usar `KAIRYAQUEST_GROQ_API_KEY=gsk_segredo_teste\n` → `settings.groq_api_key == SecretStr("gsk_segredo_teste")`, `"gsk_segredo_teste"` ausente em `repr(settings)` e `str(settings)`.
   - `test_padroes_da_tutoria`: remover asserções de `anthropic_base_url`, `tutor_model`, `tutor_fallback`, `tutor_effort`, `evaluation_effort`; manter `tutor_max_tokens == 2048`, `tutor_timeout_seconds == 54`, `tutor_history_messages == 20`, `tutor_daily_turn_limit == 60`, e afirmar `"anthropic_api_key" not in Settings.model_fields` e ausência de qualquer campo `endpoint`/`base_url` do Groq em `Settings.model_fields`.
   - Remover `test_esforco_recusa_valor_fora_da_lista`, `test_o_fallback_da_recusa_desliga_pelo_env`, `test_o_fallback_da_recusa_recusa_valor_que_nao_e_booleano`.
   - Atualizar `test_variavel_do_provedor_antigo_impede_a_partida` para testar `KAIRYAQUEST_ANTHROPIC_API_KEY=qualquer`, `KAIRYAQUEST_TUTOR_MODEL=qualquer`, `KAIRYAQUEST_TUTOR_FALLBACK=false` → todos recusados com `extra_forbidden`.
   - Atualizar `test_o_env_example_traz_os_padroes_da_tutoria` para comparar apenas as 4 variáveis `KAIRYAQUEST_TUTOR_MAX_TOKENS`, `KAIRYAQUEST_TUTOR_TIMEOUT_SECONDS`, `KAIRYAQUEST_TUTOR_HISTORY_MESSAGES`, `KAIRYAQUEST_TUTOR_DAILY_TURN_LIMIT`.
   - Atualizar `test_a_suite_nunca_aponta_para_a_anthropic` → `test_a_suite_nunca_alcanca_o_endpoint_real_do_groq`, verificando `groq_provider.ENDPOINT_GROQ == "http://127.0.0.1:9"` e que mesmo com `KAIRYAQUEST_GROQ_API_KEY="gsk_fake"` exportada o endpoint da suíte permanece `http://127.0.0.1:9`.
2. `tests/unit/test_log.py`: atualizar linha 119 para `"KAIRYAQUEST_TUTOR_MAX_TOKENS=2048\nKAIRYAQUEST_LOG_LEVEL=ERROR\n"`, linha 161 para `("httpx", "httpx2", "httpcore", "sqlalchemy.engine")` e linhas 292-315 para `CHAVE = "gsk-segredo-do-teste-de-log"` com `KAIRYAQUEST_GROQ_API_KEY`.
3. `tests/unit/test_tutoring_dependencies.py`: substituir fixture/testes para `KAIRYAQUEST_GROQ_API_KEY`, verificando `isinstance(tutoria.provedor, ProvedorGroq)`, `tutoria.modelo == MODELO_GROQ`, cache único `_tutoria` apenas quando há chave, repasse de `tutor_max_tokens` (via inspeção ou transporte), `tutor_timeout_seconds`, `tutor_history_messages` e `tutor_daily_turn_limit`.

- [ ] **Step 2: Rodar os testes unitários alvo para confirmar que falham antes da mudança**

Run: `uv run pytest tests/unit/test_config.py tests/unit/test_log.py -q`
Expected: FAIL (`Settings` ainda expõe campos Anthropic e falta `groq_api_key`).

- [ ] **Step 3: Remover `anthropic` de `pyproject.toml`, atualizar `uv.lock`, `.env.example`, `config.py`, `log.py`, `conftest.py` e `dependencies.py`**

1. Abrir worktree isolado no início da execução (`scripts/novo-worktree.sh groq-free`) caso ainda não esteja nele.
2. Em `pyproject.toml`: remover `"anthropic==1.11.0"` de `dependencies`; rodar `uv lock`.
3. Em `.env.example`: substituir bloco da Anthropic por:
   - `# Tutoria (Kairya) pela API do Groq Free (endpoint e modelo openai/gpt-oss-20b fixos no adaptador).`
   - `KAIRYAQUEST_GROQ_API_KEY=` + as 4 variáveis `KAIRYAQUEST_TUTOR_MAX_TOKENS=2048`, `KAIRYAQUEST_TUTOR_TIMEOUT_SECONDS=54`, `KAIRYAQUEST_TUTOR_HISTORY_MESSAGES=20`, `KAIRYAQUEST_TUTOR_DAILY_TURN_LIMIT=60`.
   - Atualizar comentário de `KAIRYAQUEST_LOG_LEVEL` trocando "SDK da Anthropic" por "`httpx2`".
4. Em `src/kairyaquest/core/config.py`: adicionar `groq_api_key: SecretStr | None = None`, remover `anthropic_api_key`, `anthropic_base_url`, `tutor_model`, `tutor_fallback`, `tutor_effort`, `evaluation_effort` e atualizar docstrings.
5. Em `src/kairyaquest/core/log.py`: atualizar comentário item 2 (`httpx`/`httpx2` em vez de SDK da Anthropic).
6. Em `src/kairyaquest/modules/tutoring/dependencies.py`: trocar import para `ProvedorGroq` e `MODELO_GROQ` (criado na Task 2), usar `settings.groq_api_key`, guardar em `_tutoria` só quando preenchida.
7. Em `tests/conftest.py`: substituir fixture por `_nenhum_teste_alcanca_a_api_real_do_groq()` (`autouse=True, scope="session"`) fazendo `monkeypatch` de `groq_provider.ENDPOINT_GROQ` para `"http://127.0.0.1:9"`.
8. Deletar `tests/unit/test_sem_groq.py`.

- [ ] **Step 4: Validar Task 1 (com `groq_provider.py` criado na Task 2)**

Nota: `dependencies.py` e `tests/conftest.py` importam `groq_provider`; executar verificação conjunta ao final da Task 2.

---

### Task 2: Adaptador `ProvedorGroq` e Testes Unitários

**Files:**
- Create: `src/kairyaquest/modules/tutoring/groq_provider.py`
- Delete: `src/kairyaquest/modules/tutoring/anthropic_provider.py`
- Modify: `src/kairyaquest/modules/tutoring/provider.py:1-5`
- Create: `tests/unit/test_groq_provider.py`
- Delete: `tests/unit/anthropic_falso.py`, `tests/unit/test_anthropic_provider.py`, `tests/unit/test_anthropic_teto_da_avaliacao.py`
- Modify: `tests/unit/test_prazos_coerentes.py`, `tests/unit/test_traducao_de_erros.py`, `tests/unit/test_diagnostico_do_provedor.py`

**Interfaces:**
- `MODELO_GROQ = "openai/gpt-oss-20b"`
- `ENDPOINT_GROQ = "https://api.groq.com/openai/v1/chat/completions"`
- `CONEXAO_SEGUNDOS = 3.0`, `ESCRITA_SEGUNDOS = 2.0`, `FILA_DO_POOL_SEGUNDOS = 1.0`, `TENTATIVAS = 0`, `MAX_TOKENS_DA_AVALIACAO = 2048`
- `ProvedorGroq.__init__(self, *, chave: str, max_tokens: int, timeout_segundos: float, endpoint: str | None = None, transporte: httpx2.BaseTransport | None = None, espera: Espera = ESPERA_REAL) -> None`
- `ProvedorGroq.modelo -> str` (propriedade retornando `MODELO_GROQ`)
- `ProvedorGroq.responder(self, turno: Turno) -> Generator[EventoDoProvedor]`
- `ProvedorGroq.avaliar(self, turno: Turno, ferramenta: Ferramenta) -> dict[str, Any] | None`
- `_traduzir_erros() -> Iterator[None]` (context manager mantendo a assinatura de teste de `test_traducao_de_erros.py` e `test_diagnostico_do_provedor.py`)

- [ ] **Step 1: Escrever testes falhando em `tests/unit/test_groq_provider.py`, `test_traducao_de_erros.py`, `test_diagnostico_do_provedor.py` e `test_prazos_coerentes.py`**

1. `tests/unit/test_groq_provider.py` deve cobrir 100% dos ramos:
   - Construção do corpo: `messages[0] == {"role": "system", "content": "\n\n".join(filter(None, (turno.sistema, turno.contexto)))}`, `model == "openai/gpt-oss-20b"`, `max_completion_tokens`, `reasoning_effort == "low"`, `stream is True`, `parallel_tool_calls is False`, `tool_choice == "auto"` (inclusive em `avaliar()` — decisão EM3!), `"strict": True` somente na função de `avaliar()`.
   - Streaming SSE normal (`Delta`, `[DONE]` emitindo `Fim(Parada.TERMINOU, substituto=None)`).
   - `tool_calls` fragmentado em múltiplos deltas (`name` no 1º chunk, `arguments` em chunks seguintes) → `Proposta(nome, entrada)` emitida **apenas** após `[DONE]`; argumentos não-JSON, não-objeto (ex.: `[1, 2]`) ou `nome` vazio → `ProvedorIndisponivelError`.
   - `refusal` (`choice.delta.refusal`) e `finish_reason == "content_filter"` → descarta `Proposta` e emite `Fim(Parada.RECUSADA)`.
   - `finish_reason == "length"` → `Fim(Parada.CORTADA)`.
   - `choices == []` antes de `[DONE]` → ignorado; `x_groq.error` → `ProvedorIndisponivelError`; evento com `choices` após `finish_reason` → `ProvedorIndisponivelError`; stream sem `[DONE]` ou sem `finish_reason` antes de `[DONE]` → `ProvedorIndisponivelError`.
   - `avaliar()`: retorna `dict` se `finish_reason == "tool_calls"`, `len == 1` e `nome == ferramenta.nome`; retorna `None` quando modelo abstém (`finish_reason == "stop"`), quando `finish_reason == "length"`, quando chama outra ferramenta ou quando chama múltiplas ferramentas; levanta `TempoEsgotadoError` via `ler_com_prazo` usando relógio/espera fakes se stream exceder parede mesmo emitindo chunks no intervalo; fecha cliente no `finally` em erro ou `close()` antecipado.
2. `tests/unit/test_traducao_de_erros.py`: testar `_traduzir_erros()` para `httpx2.TimeoutException`, `httpx2.HTTPStatusError`, `httpx2.TransportError`, `ValidationError`, `ValueError` e passagem intacta de `GeneratorExit` e exceções não relacionadas (ex.: `KeyError` / `RuntimeError` que não sejam `ValueError` de payload).
3. `tests/unit/test_diagnostico_do_provedor.py`: migrar para `httpx2.HTTPStatusError` (status 400, 401, 403, 404, 429, 500, 424), verificando logger `"kairyaquest.modules.tutoring.groq_provider"`, allowlist `LIMITES_DO_GROQ` (`retry-after`, `x-ratelimit-limit-requests`, `x-ratelimit-limit-tokens`, `x-ratelimit-remaining-requests`, `x-ratelimit-remaining-tokens`, `x-ratelimit-reset-requests`, `x-ratelimit-reset-tokens`), sanitização `[^A-Za-z0-9._:,+-] -> ?` e truncamento em `64` chars, sem vazar `PRIVADOS` (`Authorization`, URL, corpo).
4. `tests/unit/test_prazos_coerentes.py`: remover `anthropic` / `anthropic._constants`, instanciar `ProvedorGroq`, calcular `_pior_caso_do_cliente_ms` usando `(timeout.connect + timeout.read + timeout.write + timeout.pool) * (1 + TENTATIVAS) * 1000` sobre `provedor._timeout_cliente` e validar `TENTATIVAS == 0`, `_fases_fora_da_leitura_ms()` e `provedor._teto_da_avaliacao`.

- [ ] **Step 2: Rodar testes unitários para confirmar falha antes da implementação**

Run: `uv run pytest tests/unit/test_groq_provider.py tests/unit/test_traducao_de_erros.py tests/unit/test_diagnostico_do_provedor.py tests/unit/test_prazos_coerentes.py -q`
Expected: FAIL (`ModuleNotFoundError: No module named 'kairyaquest.modules.tutoring.groq_provider'`).

- [ ] **Step 3: Implementar `src/kairyaquest/modules/tutoring/groq_provider.py` e remover arquivos Anthropic**

1. Implementar `groq_provider.py` com:
   - Modelos Pydantic `_Funcao`, `_Chamada`, `_Delta`, `_Escolha`, `_Metadados`, `_Fragmento(model: Literal["openai/gpt-oss-20b"], choices: list[_Escolha], x_groq: _Metadados | None = None)`.
   - `@contextmanager def _traduzir_erros() -> Iterator[None]:` tratando `httpx2.TimeoutException -> TempoEsgotadoError`, `(httpx2.HTTPError, ValidationError, ValueError) -> ProvedorIndisponivelError`, logando `WARNING` com `_descrever_limites(erro.response.headers)` apenas em `httpx2.HTTPStatusError` (nunca logando corpo, headers fora da allowlist ou `Authorization`).
   - `_eventos(...)` resolvendo destino `ENDPOINT_GROQ if self._endpoint is None else self._endpoint`, abrindo e fechando `httpx2.Client(timeout=self._timeout_cliente, transport=self._transporte, trust_env=False, follow_redirects=False)` dentro de `with`. Nota de cobertura 100% branch: manter apenas os ramos necessários e exercitados em `test_groq_provider.py` (evitar branches mortos em `_PARADAS` ou `tool_calls`).
   - `responder(turno)`: ferramentas `create_mission` e `reschedule_mission`, `forcar` removido (sempre `tool_choice="auto"`, `parallel_tool_calls=False`).
   - `avaliar(turno, ferramenta)`: `"strict": True` na definição da ferramenta, `max_tokens=MAX_TOKENS_DA_AVALIACAO`, `tool_choice="auto"`, `parallel_tool_calls=False`, stream envolvido em `ler_com_prazo(self._eventos(...), teto_segundos=self._teto_da_avaliacao, espera=self._espera, rotulo=ROTULO_DA_AVALIACAO)` com `try ... finally: eventos.close()`, exigindo `Fim`, `finish_reason == "tool_calls"`, `len == 1` e `nome == ferramenta.nome`.
2. Atualizar `src/kairyaquest/modules/tutoring/provider.py` trocando menções "Anthropic" por "provedor" nas docstrings e remover `anthropic_provider.py`, `anthropic_falso.py`, `test_anthropic_provider.py`, `test_anthropic_teto_da_avaliacao.py`.

- [ ] **Step 4: Rodar os testes unitários da Task 1 e Task 2 com cobertura e tipagem**

Run: `uv run pytest tests/unit/ --cov=kairyaquest.modules.tutoring.groq_provider --cov=kairyaquest.modules.tutoring.dependencies --cov=kairyaquest.core.config --cov-branch --cov-report=term-missing -q && uv run mypy src/kairyaquest/core src/kairyaquest/modules/tutoring tests/unit`
Expected: PASS (100% cobertura em `groq_provider.py`, `dependencies.py`, `config.py`; zero erros no `mypy`).

---

### Task 3: Servidor Falso Groq SSE, `falso_do_e2e.py`, `espiao.py` e `tests/integration/conftest.py`

**Files:**
- Modify: `tests/integration/provedor_falso.py`, `tests/integration/falso_do_e2e.py`, `tests/integration/espiao.py`, `tests/integration/conftest.py`
- Test: `tests/integration/test_provedor_falso.py`, `tests/integration/test_falso_do_e2e.py`, `tests/integration/test_espiao.py`

**Interfaces:**
- `tests/integration/provedor_falso.py`:
  - `MODELO_DO_FALSO = "openai/gpt-oss-20b"`
  - `APOS_O_PRIMEIRO_PEDACO = 1` (logo após o 1º fragmento `delta.content`)
  - `MotivoDeParada = Literal["stop", "tool_calls", "length", "content_filter"]`
  - `Roteiro(blocos=(), status_http=200, cortar_apos_eventos=None, atrasar_evento=None, atrasar_cabecalhos=0.0, retry_after=None, segurar_apos_eventos=None, stop_reason=None, refusal=False, sobrecarregar_apos_primeiro_texto=False)`
  - `ServidorGroqFalso` atendendo `POST /openai/v1/chat/completions`, validando `Authorization` (`Bearer ...`) e emitindo linhas SSE `data: {...}\n\n` + `data: [DONE]\n\n`
  - `Recebida.cabecalho_autorizacao`, `Recebida.contexto_do_turno` e `Recebida.dados_do_contexto` lendo `"messages"[0]["content"]` (particionado por `CABECALHO_DO_CONTEXTO`)
- `tests/integration/falso_do_e2e.py`:
  - `_OPCOES` sem `"fallback"` e com `"refusal"`, usando `ServidorGroqFalso`
  - Extrai `api_key` do header `Authorization` (`Bearer ...`) para `/_control/requests` (mantendo o contrato `{ api_key, body }` consumido por `frontend/tests/e2e/falso.ts`!)
- `tests/integration/espiao.py`:
  - `provedor_espionado(*, chave: str, endpoint: str, max_tokens: int, timeout_segundos: float) -> tuple[ProvedorGroq, Espiao]`

- [ ] **Step 1: Atualizar os testes do falso, controle E2E e espião para o formato OpenAI/Groq SSE**

Atualizar `test_provedor_falso.py`, `test_falso_do_e2e.py` e `test_espiao.py` removendo `Substituicao`/blocos Anthropic `thinking`/`fallback`, testando `POST /openai/v1/chat/completions`, `data: [DONE]`, `x_groq.error`, `refusal`, `stop_reason` (`"stop"`, `"tool_calls"`, `"length"`, `"content_filter"`), rejeição de campo desconhecido (`fallback`) em `roteiro_do_json`, e `provedor_espionado` retornando `ProvedorGroq`.

- [ ] **Step 2: Rodar os 3 arquivos de teste para confirmar falha**

Run: `uv run pytest tests/integration/test_provedor_falso.py tests/integration/test_falso_do_e2e.py tests/integration/test_espiao.py -q`
Expected: FAIL.

- [ ] **Step 3: Implementar `ServidorGroqFalso`, atualizar `falso_do_e2e.py`, `espiao.py` e `tests/integration/conftest.py`**

1. Reescrever `tests/integration/provedor_falso.py` usando modelos Pydantic/JSON OpenAI Chat Completions SSE sem depender de `anthropic`, mantendo semântica de `cortar_apos_eventos`, `segurar_apos_eventos`, `atrasar_evento`, `atrasar_cabecalhos`, `sobrecarregar_apos_primeiro_texto` (`x_groq.error`), `refusal` (`delta.refusal`), e cabeçalho `retry-after`. Alias opcional `TratadorDoFalso` mantido.
2. Em `tests/integration/falso_do_e2e.py`: remover `_OPCOES_DO_FALLBACK` e `_substituicao`; ler `"refusal"` booleano estrito; gravar `api_key` extraído de `chamada.cabecalhos.get("authorization", "").removeprefix("Bearer ")`.
3. Em `tests/integration/espiao.py`: substituir `ProvedorAnthropic` por `ProvedorGroq(chave=chave, max_tokens=max_tokens, timeout_segundos=timeout_segundos, endpoint=endpoint, transporte=Espiao(httpx2.HTTPTransport()))`.
4. Em `tests/integration/conftest.py`: trocar fixture `falso -> ServidorGroqFalso` e `tutoria` instanciando `ProvedorGroq(chave="gsk-teste", max_tokens=256, timeout_segundos=prazo_do_provedor, endpoint=falso.url)`.

- [ ] **Step 4: Rodar os testes do falso, falso E2E e espião**

Run: `uv run pytest tests/integration/test_provedor_falso.py tests/integration/test_falso_do_e2e.py tests/integration/test_espiao.py -q && uv run mypy tests/integration/provedor_falso.py tests/integration/falso_do_e2e.py tests/integration/espiao.py tests/integration/conftest.py`
Expected: PASS.

---

### Task 4: Migração dos Testes de Integração e Scripts Camada 3

**Files:**
- Create: `tests/integration/test_groq_provider.py`
- Delete: `tests/integration/test_anthropic_provider.py`, `tests/integration/camada3_do_fallback.py`, `tests/integration/test_camada3_do_fallback.py`, `tests/integration/referencia_do_fallback_real.json`
- Modify: `tests/integration/test_evaluation_provider.py`, `tests/integration/test_evaluation_service.py`, `tests/integration/test_evaluation_concorrencia.py`, `tests/integration/test_tutoring_api.py`, `tests/integration/test_tutoring_service.py`, `tests/integration/test_tutoring_max_tokens.py`, `tests/integration/test_tutoring_desconexao.py`, `tests/integration/test_tutoring_delta_nul.py`, `tests/integration/test_tutoring_delta_unicode.py`, `tests/integration/test_textos_persistiveis.py`, `tests/integration/test_idioma_do_turno.py`, `tests/integration/test_tutoring_reagendamento.py`, `tests/integration/test_tutoring_teto_diario.py`, `tests/integration/camada3.py`, `tests/integration/camada3_da_avaliacao.py`, `tests/integration/camada3_da_conclusao_tardia.py`, `tests/integration/camada3_do_reagendamento.py`, `tests/integration/test_camada3.py`, `tests/integration/test_camada3_da_avaliacao.py`, `tests/integration/test_camada3_da_conclusao_tardia.py`, `tests/integration/test_camada3_do_reagendamento.py`, `tests/integration/referencia_da_api_real.json`, `tests/integration/referencia_da_avaliacao_real.json`

**Interfaces:**
- Todos os testes de integração usam `ServidorGroqFalso`, `ProvedorGroq`, `stop_reason` `"stop" | "tool_calls" | "length" | "content_filter"` e header `Authorization: Bearer <chave>`.

- [ ] **Step 1: Escrever/atualizar `tests/integration/test_groq_provider.py` e remover testes de fallback ativo**

1. Criar `tests/integration/test_groq_provider.py` (cobrindo `ProvedorGroq` contra `ServidorGroqFalso` HTTP real: delta/tool_calls/length/content_filter/refusal/timeout/connection error/429 warning sem vazar chave/`Authorization`, e `avaliar` sob `ler_com_prazo`).
2. Atualizar `test_tutoring_api.py`: remover `test_get_tutoria_leva_o_modelo_configurado`, `test_get_tutoria_leva_o_fallback_configurado`, `test_get_tutoria_sem_a_variavel_nao_pede_fallback` e cenário de `fallback_model` gravado em tempo real via servidor falso (manter teste explícito provando leitura histórica de `TutorMessage(fallback_model="modelo-historico")` via `GET /api/tutoring/messages`); atualizar `stop_reason` para `"length"` (corte) e `"content_filter"` (recusa), checagem de chave via `falso.recebidas[0].cabecalhos["authorization"] == f"Bearer {SEGREDO}"`.
3. Atualizar `test_tutoring_service.py`: trocar `"max_tokens"`/`"model_context_window_exceeded"`/`"refusal"` para `"length"`/`"content_filter"`/`refusal=True`, remover seção de fallback ativo (`SUBSTITUTO`), mantendo asserção de `fallback_model is None` em novas respostas.
4. Atualizar `test_evaluation_provider.py` (preservando os testes de abstenção **EM3**), `test_evaluation_service.py`, `test_evaluation_concorrencia.py` (remover argumento `fallback=True`), `test_tutoring_max_tokens.py` (usar `ProvedorGroq` e `stop_reason="length"` sem `x-stainless-retry-count`), `test_tutoring_desconexao.py`, `test_tutoring_delta_nul.py`, `test_tutoring_delta_unicode.py`, `test_textos_persistiveis.py`, `test_idioma_do_turno.py`, `test_tutoring_reagendamento.py`, `test_tutoring_teto_diario.py`.
5. Atualizar scripts/testes `camada3*.py` para `ProvedorGroq`, sequência de chunks SSE Groq (`chunk:text`, `chunk:tool_calls`, `chunk:finish:stop`, `done`), atualizar `referencia_da_api_real.json` e `referencia_da_avaliacao_real.json`, e deletar os 4 arquivos de fallback/anthropic.

- [ ] **Step 2: Rodar `make check-api` completo (inclui `uv lock --check`, Ruff, mypy estrito e pytest 100% cobertura)**

Run: `make check-api`
Expected: PASS (`100%` cobertura branch em `src/kairyaquest`, Ruff e mypy estrito verdes, zero skipped).

---

### Task 5: Fiação do E2E (`e2e-env.sh`, `e2e_app.py` e Playwright)

**Files:**
- Modify: `scripts/e2e-env.sh:1-103`, `scripts/novo-worktree.sh:19-76`, `tests/integration/e2e_app.py:1-55`, `tests/integration/test_e2e_env.py`, `tests/integration/test_novo_worktree.py:55-62,300-395`, `frontend/playwright.config.ts:75-125`, `frontend/tests/e2e/servers.ts:95-112`, `frontend/tests/e2e/teto.ts:20-35`, `frontend/tests/e2e/falso.ts:1-72`, `frontend/tests/e2e/tutoring.spec.ts:95-475`, `frontend/tests/e2e/locale.spec.ts:135-150`, `frontend/tests/e2e/axe-transitorios.spec.ts:490-505`, `frontend/tests/unit/servers.test.ts:130-145`

**Interfaces:**
- Variável exclusiva de E2E (fora de `Settings`): `KAIRYAQUEST_E2E_GROQ_URL` definida pelo `playwright.config.ts` / `teto.ts` / teste `test_e2e_env.py` apontando para loopback (`http://127.0.0.1:<port>`).
- `scripts/e2e-env.sh`: lê `os.environ.get("KAIRYAQUEST_E2E_GROQ_URL", "")`, recusa vazio ou host fora de `{"127.0.0.1", "localhost", "::1"}`, exporta `KAIRYAQUEST_DATABASE_URL` e `KAIRYAQUEST_GROQ_API_KEY="e2e-chave-ficticia"`.
- `tests/integration/e2e_app.py`: `_url_do_falso()` lê `os.environ["KAIRYAQUEST_E2E_GROQ_URL"]`, valida loopback, injeta `ProvedorGroq(chave="e2e-chave-ficticia", max_tokens=settings.tutor_max_tokens, timeout_segundos=settings.tutor_timeout_seconds, endpoint=url_loopback)` em `app_de_producao.dependency_overrides[get_tutoria]`.
- `frontend/tests/e2e/falso.ts`: exporta `APOS_O_PRIMEIRO_PEDACO = 1`; `RoteiroDoFalso` com `stop_reason?: 'stop' | 'tool_calls' | 'length' | 'content_filter'` e `refusal?: boolean` (sem `fallback`).

- [ ] **Step 1: Atualizar `test_e2e_env.py`, `test_novo_worktree.py` e `frontend/tests/unit/servers.test.ts` para falhar contra a fiação antiga**

1. `tests/integration/test_e2e_env.py`: validar `KAIRYAQUEST_E2E_GROQ_URL` (ausente, externa, `user@api.groq.com`, `127.0.0.1.nip.io`) → recusa subir; válida → `KAIRYAQUEST_GROQ_API_KEY == "e2e-chave-ficticia"`.
2. `tests/integration/test_novo_worktree.py`: remover linha `KAIRYAQUEST_TUTOR_MODEL`, trocar `KAIRYAQUEST_ANTHROPIC_API_KEY` por `KAIRYAQUEST_GROQ_API_KEY` (lines 308, 386).
3. `frontend/tests/unit/servers.test.ts`: trocar `KAIRYAQUEST_ANTHROPIC_BASE_URL` por `KAIRYAQUEST_E2E_GROQ_URL`.

- [ ] **Step 2: Rodar os testes de ambiente e frontend unitários para confirmar falha**

Run: `uv run pytest tests/integration/test_e2e_env.py tests/integration/test_novo_worktree.py -q && cd frontend && npm run test:coverage -- src/ features/ tests/unit/servers.test.ts`
Expected: FAIL nos testes alterados.

- [ ] **Step 3: Atualizar `scripts/e2e-env.sh`, `novo-worktree.sh`, `e2e_app.py` e specs E2E Playwright**

1. `scripts/e2e-env.sh`: validar `KAIRYAQUEST_E2E_GROQ_URL` (ausente ou fora de `{"127.0.0.1", "localhost", "::1"}` recusa) e exportar `KAIRYAQUEST_GROQ_API_KEY="e2e-chave-ficticia"`.
2. `scripts/novo-worktree.sh`: atualizar comentários citando `KAIRYAQUEST_ANTHROPIC_API_KEY` e "falso da Anthropic" para "Groq" / "falso".
3. `tests/integration/e2e_app.py`: substituir `ProvedorAnthropic` por `ProvedorGroq(..., endpoint=url)`.
4. `frontend/playwright.config.ts` e `frontend/tests/e2e/teto.ts`: passar `KAIRYAQUEST_E2E_GROQ_URL: FALSO_URL` em vez de `KAIRYAQUEST_ANTHROPIC_BASE_URL`.
5. `frontend/tests/e2e/falso.ts`, `tutoring.spec.ts`, `locale.spec.ts`, `axe-transitorios.spec.ts`, `servers.ts`: usar `APOS_O_PRIMEIRO_PEDACO = 1`, `stop_reason: 'length'` / `'content_filter'` / `refusal: true`, e no cenário `(h)` de `tutoring.spec.ts` comprovar que a recusa não aciona fallback pago (`fallback_model === null`, zero `tutor-message-fallback` em novas respostas, mantendo teste de componente para exibição histórica em `TutorConversation.test.tsx`).

- [ ] **Step 4: Rodar `make check-api` e `make check-e2e` para validar ponta a ponta real**

Run: `make check-api && make check-e2e`
Expected: PASS (`check-api` + todos os specs Playwright e `axe-core` verdes).

---

### Task 6: Documentação, Referência de Regra e Handoff do PR 1

**Files:**
- Create: `docs/GROQ.md`, `docs/superpowers/specs/2026-12-02-groq-free-design.md`, `docs/superpowers/plans/2026-12-02-groq-free-plan.md`, `docs/handoff/2026-12-02-groq-free.md`
- Modify: `README.md`, `docs/ARCHITECTURE.md`, `AGENTS.md`

- [ ] **Step 1: Criar `docs/GROQ.md` e copiar spec/plano para `docs/superpowers/` na branch `wt/groq-free`**

Documentar em `docs/GROQ.md`: modelo fixo `openai/gpt-oss-20b`, endpoint fixo `https://api.groq.com/openai/v1/chat/completions`, exigência operacional de manter a organização no plano Free no console Groq, zero fallback pago, variáveis `KAIRYAQUEST_GROQ_API_KEY` e `KAIRYAQUEST_TUTOR_*`, e modelo E2E via `KAIRYAQUEST_E2E_GROQ_URL`.

- [ ] **Step 2: Atualizar `README.md`, `docs/ARCHITECTURE.md`, `AGENTS.md` e criar `docs/handoff/2026-12-02-groq-free.md`**

1. `README.md`: trocar menções à Anthropic em §6/§14 por Groq Free (`KAIRYAQUEST_GROQ_API_KEY`, `docs/GROQ.md`), removendo menções a fallback de modelo pago.
2. `docs/ARCHITECTURE.md`: atualizar referências a `anthropic_provider.py` → `groq_provider.py`, decisão P-prazo-medido-1/EM3 e lista de arquivos de `modules/tutoring/`.
3. `AGENTS.md`: adicionar nota curta apontando `.agents/rules/kairyaquest-design-media.md` como regra complementar de design, mídia, voz e provedor Groq Free.
4. `docs/handoff/2026-12-02-groq-free.md`: registrar objetivo, revisão-base (`origin/main` `4ee6b516`), decisões (Q16, Q17, remoção completa de `anthropic` + fallback ativo), arquivos alterados, motivo de alteração de contrato (`KAIRYAQUEST_ANTHROPIC_API_KEY` → `KAIRYAQUEST_GROQ_API_KEY`), comandos executados e pendências/limitações. Nunca tocar `docs/HANDOFF.md`.

---

### Task 7: Gate Completo e Revisão Independente

**Files:**
- Verify: todos os arquivos alterados na branch `wt/groq-free`

- [ ] **Step 1: Verificar ausência de referências residuais em produção**

Run: `rg "KAIRYAQUEST_ANTHROPIC|anthropic" src/ pyproject.toml .env.example`
Expected: nenhuma saída (exit 1 do `rg` por zero ocorrências).

- [ ] **Step 2: Executar o gate completo do repositório**

Run: `make check`
Expected: exit 0 (`check-handoff`, `check-supply-chain-npm`, `check-web`, `check-api`, `check-proxy`, `check-e2e`, `check-secrets`, `check-wheel` todos verdes, sem `skip`).

- [ ] **Step 3: Revisão independente somente leitura e solicitação de autorização**

Acionar subagente independente somente leitura (`revisor` / `self`) sobre `git diff origin/main...HEAD` para confirmar aderência às regras, ausência de vazamentos, cobertura e qualidade. Só após aprovação do revisor e confirmação explícita do proprietário fazer `git add <arquivo>`, `git commit`, `git push origin wt/groq-free` e abrir o PR.
