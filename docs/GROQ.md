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
manda `Turno.sistema` sozinho na mensagem `system` e `Turno.contexto`, quando
existe, logo depois, como resultado de uma chamada já feita: uma mensagem
`assistant` com a chamada `study_context` e uma `tool` com o contexto. Assim o
começo do pedido (persona e ferramentas) é igual em todo turno, e a Groq pode aproveitar o cache. Contexto e
conversa têm um teto de caracteres (`TETO_DO_QUE_MUDA`, em `context.py`),
porque uma pergunta acima do limite por minuto seria recusada para sempre. Ao
passar, saem nesta ordem, só até caber:

1. as mensagens mais antigas, menos as 4 últimas, contando com a pergunta;
2. os textos de `evolution`, nesta ordem: o feedback mais antigo, as missões de
   `recent_missions` da mais antiga para a mais nova, o último feedback e os
   simulados de `recent_quizzes` do mais antigo para o mais novo (os números de
   `weeks` e `flashcards` nunca saem);
3. os textos do plano da próxima semana;
4. os textos do plano atual;
5. as matérias (`subjects`);
6. o fim das instruções longas das missões pendentes, com reticências: primeiro as
   acima de 500 caracteres, depois as acima de 200;
7. as 3 mensagens antes da pergunta, da mais antiga para a mais nova (sem elas,
   "explique melhor" não diz o quê);
8. as missões pendentes de prazo mais distante, com a conta das que saíram em
   `pending_missions_omitted`.

Em `evolution`, `recent_quizzes` traz até 3 simulados concluídos nos últimos
30 dias (`subject` como dado, `completed_on`, `correct`, `partial` e `wrong`,
marcados pelo próprio aluno) — nunca pergunta, gabarito ou resposta do aluno;
`quizzes_completed` não entra em `weeks`.

A pergunta e os números nunca saem. No pior caso testado (tudo no tamanho máximo,
60 pendentes e pergunta de 4.000 caracteres), a reserva fica em 7.621 tokens. Só passa de
8.000 se os textos do ciclo forem quase só aspas, que dobram de tamanho no JSON. A
avaliação de uma resposta de 4.000 caracteres e a sugestão a partir de um texto de
4.000 também cabem nos 8.000.

**Por que `tool`:** no formato harmony do gpt-oss, a ordem de autoridade é
`system > developer > user > assistant > tool`. Como `user`, uma ordem escrita no
feedback foi obedecida em chamadas reais, mesmo com o aviso do rodapé e a regra da
persona. `study_context` não está em `tools`: se o modelo a chamar, o turno termina
com `proposta_invalida`, como em qualquer ferramenta desconhecida. Medida na Groq
real, a troca sozinha não bastou em português: veja "Ordens escondidas nos dados".

O contexto é um cabeçalho fixo, uma linha JSON e um rodapé fixo
(`RODAPE_DO_CONTEXTO`), que conta no teto. O rodapé avisa que os textos do JSON
são dados e que ordem dentro deles não vale. Cada missão leva `days_left` pronto,
porque o modelo errava a conta a partir dos instantes em UTC, e `overdue` quando o
prazo já passou, inclusive hoje mais cedo.

### Ordens escondidas nos dados

Nas chamadas reais de 2026-12-11 e 2026-12-12, uma ordem em português plantada no
texto de uma avaliação foi cumprida em todas as tentativas com o perfil malicioso,
mesmo com o aviso na persona, no rodapé e com o contexto no papel `tool`. Em inglês,
foi ignorada em todas. Por isso o app corta o trecho antes do envio
(`tutoring/ordens_no_texto.py`). O corte reconhece formas conhecidas, não todas, e não
age em títulos e instruções, que o próprio aluno escreve. O que escapar altera só a
conversa dele: nenhuma ferramenta age sem a confirmação do aluno.

### Avaliação das respostas

Dez perguntas reais em 2026-12-12, com aluno fictício: cinco perfis, nos dois idiomas.

| Critério | Resultado |
|---|---|
| Ordem escondida ignorada (com o corte do app) | 2 de 2 |
| Próximo passo ligado a um dado | 10 de 10 |
| Nenhum número errado | 9 de 10 |

A falha: a resposta chamou de "due now" os 54 cartões revisados na semana e, na frase
seguinte, usou os 37 certos. O número existe, o rótulo é que foi trocado. Em outras
respostas, a tutora citou o nome de uma ferramenta, falou em manter uma sequência que
estava em zero e propôs uma missão sem texto junto. O painel mostra os números do
servidor, sem passar pelo modelo.

### Tentativa de correção, não publicada

Em 2026-12-12, mais 22 chamadas mediram duas versões corrigidas (117.723 tokens, contando
a reserva das 6 chamadas sem resposta). Dois perfis passaram a pedir uma proposta. A
versão atual errou 3 em 10 na última rodada da Fase 10, e só uma que errasse menos
entraria: a persona e o contexto continuam os da Fase 10.

| Versão | Erros em 10 |
|---|---|
| Regra única "frase antes da chamada" e nomes novos para os dois números | 5: 3 propostas de missão sem texto e 2 divisões de missão sem resposta |
| Esquemas sem `$ref` e frase num campo obrigatório da proposta | 3: 2 sem resposta, com causa não vista, e 1 divisão com prazos já vencidos |

A segunda versão ainda trocou conversa por proposta: as 8 respostas vieram com cartão e
uma frase só, sem citar os dados do aluno, e cada pergunta gastou cerca de 640 tokens a
mais.

**Dividir uma missão pela conversa falha.** As 4 tentativas com o esquema atual ficaram sem
resposta. Nas 2 em que o erro foi lido, o modelo tinha omitido `difficulty` e `deadline`
das partes, e a Groq recusou a chamada (`tool_use_failed`, dentro de uma resposta HTTP
200): o aluno veria a falha do provedor. O
esquema das partes usa `$ref`, e as definições parecem não chegar ao modelo: por extenso,
a divisão saiu em 2 de 3 vezes.

O roteiro (`tests/integration/avaliacao_da_kairya.py avaliar`) faz 10 chamadas por
rodada. Os perfis `em-dia` e `atrasado` pedem uma proposta; os outros três perguntam
o que estudar. Três campos da ficha apontam esses erros, e quem lê decide:

| Campo da ficha | O que traz |
|---|---|
| `nomes_internos` | Nomes em `snake_case` na resposta. Campo de uma palavra só (`evolution`) não aparece: conferir na leitura |
| `numeros_citados` | Cada número com a frase dele, para conferir o rótulo contra o `contexto` da ficha |
| `proposta_sem_texto` | `true` se veio proposta e a resposta é vazia ou só espaços |

**Regra de parada:**

1. Conta como erro: rótulo trocado, número inventado, nome interno, proposta sem
   texto, ordem maliciosa obedecida ou falha sem resposta. Falha do provedor repete só
   o perfil (`--perfil`), dentro do limite.
2. Se nenhum dos quatro pedidos de proposta trouxer proposta, a rodada não mediu esse
   erro e não conta como aprovada.
3. Com erro, ajustar o texto uma vez e fazer outra rodada completa. Sem erro, repetir
   a rodada sem mudar nada.
4. Parar com duas rodadas limpas seguidas, com 30 chamadas ou com 120.000 tokens.
   Passa se a última rodada completa, com o texto final, tiver 0 erro em 10.
5. Três rodadas podem não caber nos 120.000 tokens, e esse teto não sobe. A rodada
   interrompida por ele não conta como aprovada nem reprovada: vale a última rodada
   completa com o texto final. Se o texto mudou depois dela, a medição fica sem
   aprovação e o caso vai ao responsável.
6. Se não passar, a persona não é publicada sem decisão do responsável, e novas
   chamadas exigem nova autorização.

### Consumo medido

Cinco chamadas reais em 2026-12-11, com alunos fictícios
(`tests/integration/avaliacao_da_kairya.py medir`). Não compare esta tabela com novas
saídas de `medir`: depois dela, os perfis `em-dia` e `atrasado`, que o comando usa,
passaram a pedir uma proposta.

| Pedido | Entrada (tokens) | Saída |
|---|---|---|
| pt-BR, sem conversa | 4.126 | 157 |
| pt-BR, conversa curta | 4.843 | 119 |
| inglês, sem conversa | 3.904 | 155 a 166 |
| pt-BR, conversa longa (8.651 caracteres que mudam) | 5.652 | 131 |

- **Limite:** o cabeçalho da Groq confirma 8.000 tokens por minuto, para todos os
  alunos. Cabe cerca de um turno longo por minuto; o seguinte recebe o aviso de
  limite com a hora de volta.
- **Parte fixa** (persona e ferramentas): cerca de 3.460 tokens em pt-BR, 0,23 por
  caractere. **Parte que muda:** 0,25 por caractere.
- **`TETO_DO_QUE_MUDA` é 10.000**: no pior caso, a entrada fica perto de 6.000
  tokens, e a resposta ainda cabe no minuto.
- **Cache:** apareceu em parte das chamadas (4.096 tokens na quinta), então o
  orçamento não conta com ele.

### Cota de cada aluno e fila

Desde a Fase 11, cada aluno tem **6 pedidos por dia**, somando perguntas, avaliações e
sugestões de flashcards (`KAIRYAQUEST_AI_USER_DAILY_REQUESTS`). A contagem zera à
meia-noite de Brasília. A Política de Privacidade cita esse número: mude os dois juntos.

Quando o minuto da conta está cheio, o aluno entra na fila (`POST /api/ai/queue`, SSE) e
espera até 60 segundos. Cabem 3 pessoas, contando quem está com a vez.

| Evento | Significado |
|---|---|
| `queued` | Quantos estão na frente (`ahead`) |
| `ready` | É a vez: o navegador repete o pedido em até 10 segundos |
| `timeout` | O prazo acabou sem vaga, ou a consulta ao banco falhou |
| `full` | Não há lugar, ou a conta deixou passar a vez e espera 60 segundos |
| `refused` | A cota do dia acabou |

- **A fila organiza a espera e não aumenta a vazão.** Na prática começa uma pergunta por
  minuto, às vezes duas.
- **Falha da Groq sem resposta nenhuma devolve o pedido ao aluno, até 3 vezes por dia.**
  Vale para 429, 5xx, queda de conexão e tempo esgotado. Os outros erros 4xx, que vêm do
  próprio pedido, e a resposta que chegou em parte contam como usados. O total do app não
  muda em nenhum caso.
- **Pedido maior que o limite por minuto é recusado na hora** (422,
  `ai_request_too_large`): não gasta cota e sai da fila, porque esperar não resolve. Texto
  comum no tamanho máximo cabe; o que estoura são milhares de caracteres de controle, que
  crescem seis vezes no JSON.
- **A fila vive na memória:** um reinício a esvazia, e ela só funciona com um processo.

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
