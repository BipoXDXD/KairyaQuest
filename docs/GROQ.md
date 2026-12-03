# Kairya com Groq Free

A conversa e a avaliação da Kairya usam exclusivamente o modelo
`openai/gpt-oss-20b` na API da Groq, pelo endpoint fixo
`https://api.groq.com/openai/v1/chat/completions`. A aplicação não usa SDK da
Anthropic, não seleciona outro modelo em produção e não faz fallback pago
quando ocorre erro ou recusa. Nenhuma assinatura dos agentes de programação é
usada para atender a tutora.

## Configurar

1. Mantenha sua organização no **plano Free** no console da Groq, sem método de
   pagamento nem upgrade automático.
2. Crie uma chave em [Groq API Keys](https://console.groq.com/keys).
3. Preencha `KAIRYAQUEST_GROQ_API_KEY` no `.env` local ou no arquivo privado de
   ambiente da API em produção. Nunca versione a chave e nunca a exponha no
   frontend, em variáveis `VITE_*` ou em logs.
4. Reinicie a API para carregar a configuração. Confira `/api/tutoring/status`
   (`{"available": true}`) e valide conversa e avaliação com acesso
   autenticado. O `/status` comprova apenas presença da chave em `Settings`, não
   validade da credencial nem cota disponível.

### Variáveis e parâmetros fixos

- **Modelo fixo:** `openai/gpt-oss-20b` (`MODELO_GROQ` em
  `src/kairyaquest/modules/tutoring/groq_provider.py`).
- **Endpoint fixo:** `https://api.groq.com/openai/v1/chat/completions`
  (`ENDPOINT_GROQ` em `groq_provider.py`). `Settings` (`src/kairyaquest/core/config.py`)
  não expõe campo de endpoint/base URL nem de seleção de modelo para o Groq.
- **Rejeição de variáveis legadas (`extra="forbid"`):** variáveis antigas como
  `KAIRYAQUEST_ANTHROPIC_API_KEY`, `KAIRYAQUEST_ANTHROPIC_BASE_URL`,
  `KAIRYAQUEST_TUTOR_MODEL`, `KAIRYAQUEST_TUTOR_FALLBACK`,
  `KAIRYAQUEST_TUTOR_EFFORT` e `KAIRYAQUEST_EVALUATION_EFFORT` são recusadas na
  leitura do `.env`.
- **Configurações da tutoria aceitas em `Settings`:**
  - `KAIRYAQUEST_GROQ_API_KEY`: chave secreta (`SecretStr | None`); vazia ou
    ausente deixa Kairya indisponível (`get_tutoria()` retorna `None` sem
    gravar em cache) enquanto o restante do produto funciona normalmente.
  - `KAIRYAQUEST_TUTOR_MAX_TOKENS` (padrão `2048`): teto de saída da conversa
    (`max_completion_tokens`, compartilhado com `reasoning_effort="low"`). A
    avaliação usa a constante `MAX_TOKENS_DA_AVALIACAO = 2048`.
  - `KAIRYAQUEST_TUTOR_TIMEOUT_SECONDS` (padrão `54`): espera por leitura
    (`read`) entre chunks e também o teto total de parede da avaliação sob
    `ler_com_prazo`. Somada às fases fixas (`CONEXAO_SEGUNDOS = 3.0`,
    `ESCRITA_SEGUNDOS = 2.0`, `FILA_DO_POOL_SEGUNDOS = 1.0`, `TENTATIVAS = 0`),
    mantém o pior caso (60 s) dentro do `proxy_read_timeout` do Nginx (90 s)
    com folga do órfão (30 s).
  - `KAIRYAQUEST_TUTOR_HISTORY_MESSAGES` (padrão `20`): janela de mensagens
    históricas enviadas ao modelo.
  - `KAIRYAQUEST_TUTOR_DAILY_TURN_LIMIT` (padrão `60`): teto diário de chamadas
    ao modelo por dia civil em `America/Sao_Paulo` (reenvios inclusive).

O adaptador envia `stream=True`, `reasoning_effort="low"`,
`parallel_tool_calls=False`, `tool_choice="auto"` (inclusive em `avaliar()`,
com `"strict": True` na definição da ferramenta, preservando a decisão EM3) e
combina `Turno.sistema` e `Turno.contexto` na primeira mensagem `system`.

## Exigência operacional de gratuidade e tratamento de falhas

**A chave e o nome do modelo não garantem o plano da conta.** A API de Chat
Completions não oferece parâmetro para exigir faturamento gratuito. Se a
organização titular no console Groq for migrada para um plano pago, o mesmo
endpoint passa a gerar cobrança. A garantia de custo zero depende de manter a
organização no plano Free no console Groq; a aplicação não altera plano, não
compra cota e não cadastra cobrança. Consulte
[Billing FAQs](https://console.groq.com/docs/billing-faqs) e
[Rate Limits](https://console.groq.com/docs/rate-limits).

- **Zero fallback pago:** `Fim.substituto` é sempre `None` e novas respostas
  persistem `fallback_model = null` (a coluna `tutor_messages.fallback_model`
  e a exibição histórica de registros antigos seguem preservadas sem alteração
  de esquema).
- **Zero retentativas, redirects ou proxy do ambiente:** `ProvedorGroq` abre e
  fecha um `httpx2.Client` por chamada com `TENTATIVAS = 0`,
  `trust_env=False` e `follow_redirects=False`.
- **Logs saneados:** em `httpx2.HTTPStatusError`, o logger
  `kairyaquest.modules.tutoring.groq_provider` registra `WARNING` somente com
  `status`, tipo da exceção e cabeçalhos da allowlist (`retry-after` e
  `x-ratelimit-*`), limitados a 64 caracteres e caracteres fora de
  `[A-Za-z0-9._:,+-]` substituídos por `?` — nunca corpo, chave,
  `Authorization` ou texto do turno.
- **Idempotência e autorização:** `Proposta` só é emitida após
  `finish_reason == "tool_calls"` e `[DONE]` com JSON válido de objeto (`dict`)
  e nome de ferramenta preenchido; criações, reagendamentos e avaliações
  continuam passando por validação de esquema, confirmação explícita e regras
  de domínio/XP no backend.

## Guarda anti-rede e E2E

- **Suíte Python (`tests/conftest.py`):** uma fixture de sessão (`autouse=True`)
  sobrescreve `groq_provider.ENDPOINT_GROQ` para `"http://127.0.0.1:9"` (porta
  `discard`). Como `ProvedorGroq` resolve `ENDPOINT_GROQ` em tempo de chamada
  quando `endpoint is None`, nenhum teste unitário ou de integração alcança
  `api.groq.com` mesmo se `KAIRYAQUEST_GROQ_API_KEY` estiver exportada no
  ambiente ou no `pre-push`.
- **E2E (`KAIRYAQUEST_E2E_GROQ_URL`):** os testes Playwright usam o servidor
  falso local (`ServidorGroqFalso` em `/openai/v1/chat/completions`) via
  `tests/integration/e2e_app.py` (entrada exclusiva de teste, fora do pacote
  de produção). `scripts/e2e-env.sh` e `e2e_app.py` exigem
  `KAIRYAQUEST_E2E_GROQ_URL` apontando estritamente para loopback
  (`127.0.0.1`, `localhost` ou `::1`) antes de subir a API com
  `KAIRYAQUEST_GROQ_API_KEY="e2e-chave-ficticia"`.
