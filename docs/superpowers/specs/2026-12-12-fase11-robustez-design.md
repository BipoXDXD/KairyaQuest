# Fase 11 — Robustez para abrir ao público: design

> Decisões aprovadas em 2026-12-12 (`.claude/handoff/fases11-12-decisoes.md`). O que está marcado **(planejador)** é decisão menor tomada aqui. Código lido em `f325e743`; nada deste desenho foi executado ainda.

## Por quê

O app vai abrir a qualquer pessoa. Hoje um visitante prende conexões sem limite, um aluno gasta a IA de todos, contas abandonadas ficam para sempre e ninguém é avisado quando algo quebra.

## Objetivos

- Um abusador não derruba o app nem gasta a cota dos outros.
- O aluno sabe quantos pedidos tem e espera em fila em vez de receber erro.
- Conta abandonada sai, sempre depois de dois avisos aceitos pelo serviço de e-mail.
- O responsável sabe das falhas sem abrir o servidor.
- Toda falha de tela oferece uma saída.

**Fora do escopo:** IA paga, Redis, mais de um worker, painel administrativo, monitor externo, simulado.

**Seria fracasso:** apagar conta sem aviso; bloquear uma escola inteira por dividir o IP; a fila prender a API; texto de aluno em log.

## 1. Borda (nginx)

**Qual IP o nginx vê.** A porta é publicada em `127.0.0.1:8080`, atrás de Traefik ou Cloudflare. Sem `real_ip`, `$remote_addr` é o do proxy, igual para todos: qualquer limite por IP seria global. O nginx passa a confiar só nas faixas privadas, lê `X-Forwarded-For` de trás para frente e repassa à API apenas o IP resolvido. Com a Cloudflare na frente do Traefik, as faixas dela entram na lista; confere-se na VPS antes do deploy.

| Tráfego | Limite por origem (planejador) | Motivo |
|---|---|---|
| `/api` | 30/s, rajada de 300 sem atraso | o PWA dispara cerca de 10 leituras ao abrir; uma turma de 30 cabe |
| Chamadas de IA e entrada na fila | 1/s, rajada de 40 | uma turma perguntando junto passa; o limite real é por conta |
| Simultâneas em `/api` | 100 | 40 conversas em streaming e folga |
| `/health`, `/ready` | como hoje (503) | teste existente |

- Origem é o IPv4 inteiro ou o /64 do IPv6, no nginx e em `trusted_client_origin`.
- Excesso vira `429` em JSON (`rate_limited`) com `Retry-After: 1`. O `429` da própria API passa intacto.
- Cabeçalho e corpo do cliente: 10 s. Envio: 30 s. Conexão com a API: 5 s. Leitura continua em 90 s, porque a cadeia do modelo (54 s + 30 s) depende dela.
- **Prova:** `make check-proxy` usa o nginx real e troca o `X-Forwarded-For`: origens diferentes não dividem limite, o mesmo /64 divide, 100 leituras juntas passam, o excesso recebe 429 e o streaming chega em pedaços.

**Proxy confiável na subida.** Com `KAIRYAQUEST_AUTH_REQUIRE_TRUSTED_PROXY=true` (fixo no compose de produção), a API não sobe se a lista estiver vazia ou só com loopback. O IP do `web` passa a ser fixo no compose. `X-Forwarded-For` vindo de quem não é confiável gera alerta.

**Banco.** `connect_timeout` de 3 s; falha ao conectar vira `503 banco_ocupado`, não 500. Conexão perdida no meio de uma gravação segue 500: não se sabe se gravou. Migrations esperam trava por no máximo 5 s.

## 2. Fila da Kairya

A Groq dá 8.000 tokens por minuto para todos. Uma pergunta reserva cerca de 6.150 (4.100 de entrada + 2.048 de resposta) e, liquidada, custa cerca de 4.250, ou menos quando o cache da Groq ajuda. **Na prática começa uma pergunta por minuto, às vezes duas.** A fila organiza a espera; não aumenta a vazão.

| Abordagem | A favor | Contra |
|---|---|---|
| **A. Memória da API + SSE (escolhida)** | Espera é corrotina: sem thread nem conexão presa. Fechar a aba encerra o stream e libera o lugar | Reinício perde a fila; vale para um worker, que é o caso |
| B. Tabela no PostgreSQL + consultas repetidas | Sobrevive a reinício, serve vários workers | Escrita a cada segundo por aluno, limpeza de abandonados, mais estado para uma espera de 60 s |
| C. O cliente repete pelo `Retry-After` | Sem servidor | Sem ordem: ganha quem tiver sorte; rajada no virar do minuto |

**Como funciona**

1. A chamada normal vai primeiro. Só o `429` curto (por minuto ou simultaneidade) leva à fila.
2. `POST /api/ai/queue` abre um stream: `queued` com quantos estão na frente, `ready`, `timeout`, `full` ou `refused`.
3. Só o primeiro da fila consulta a capacidade, uma vez por segundo, em leitura curta. Nenhuma conexão fica aberta entre consultas.
4. Com `ready`, o aluno tem 10 s para refazer a mesma chamada. Enquanto isso, quem não tem a vez recebe `429`, mesmo entrando direto: ninguém fura.
5. Um lugar por aluno; entrar em outra aba substitui a anterior. Batimento a cada 5 s. Cancelar, fechar a aba ou cair a rede libera o lugar.

**Três esperando, no máximo (planejador).** Com uma pergunta por minuto, uma fila longa só prometeria o que não cumpre em 60 s. O quarto é avisado na hora, com a pergunta guardada. Conversa, avaliação e sugestão de cartões usam a mesma fila.

**Na conversa**

```text
│ Você: Como reviso função quadrática?           │
│ ┌────────────────────────────────────────────┐ │
│ │ A Kairya está atendendo outra pessoa.      │ │
│ │ 1 pessoa na sua frente. Espera até 1 min.  │ │
│ │                                 [Cancelar] │ │
│ └────────────────────────────────────────────┘ │
```

| Situação | pt-BR | en |
|---|---|---|
| Próximo | Você é o próximo. | You’re next. |
| Prazo ou fila cheia | A Kairya está muito ocupada agora. Sua pergunta ficou guardada. | Kairya is very busy right now. Your question is saved. |
| Botão | Tentar de novo | Try again |
| Cancelado | Você saiu da fila. Sua pergunta ficou guardada. | You left the queue. Your question is saved. |

Sem contagem regressiva nem barra: só a posição é verdade, anunciada com `aria-live="polite"`.

## 3. Seis perguntas por dia

- **Conta:** cada pedido novo enviado à IA: pergunta, avaliação ou sugestão de cartões. Todos já somam no mesmo contador (`ai_usage_buckets`, `user:{id}:day:{data}`); nada novo no banco.
- **Não conta:** reenvio que devolve resposta pronta, pedido recusado, tempo na fila.
- **Devolve ao aluno:** falha do provedor sem nenhum conteúdo recebido (planejador). O total global não é devolvido, porque a Groq pode ter contado. Cancelar depois de enviado não devolve: senão bastaria cancelar para não gastar.
- **Virada:** meia-noite de São Paulo, como já é. Um pedido das 23:59 conta no dia em que foi feito.
- **Tetos de tokens ficam.** 200 mil por dia dão cerca de 51 perguntas para todos: nove alunos usando as seis esgotam o dia. A tela separa "os seus acabaram" de "acabou para todos".

`GET /api/ai/quota` → `{limit, used, remaining, resets_at, service_exhausted}`. A tela lê ao abrir, ao voltar à aba, depois de cada pedido e em `resets_at`. Se a leitura falhar, o contador some e a conversa segue: quem decide é o servidor.

| Situação | pt-BR | en |
|---|---|---|
| Contador | Restam {n} de 6 pedidos à Kairya hoje | {n} of 6 Kairya requests left today |
| Ajuda | Perguntas, avaliações e sugestões de cartões contam. | Questions, reviews and card suggestions count. |
| Acabou | Seus 6 pedidos de hoje acabaram. Voltam à meia-noite de Brasília. | You’ve used today’s 6 requests. They return at midnight, Brasília time. |
| Acabou para todos | A Kairya chegou ao limite de hoje para todos. Ela volta à meia-noite de Brasília. | Kairya reached today’s limit for everyone. She’s back at midnight, Brasília time. |

O contador fica em texto, junto do botão de enviar, nas três telas. O turno da conversa passa a buscar no banco só as avulsas abertas (até 60), sem carregar as concluídas.

## 4. Contas

**Tetos:** 50 missões avulsas abertas, 100 baralhos ativos, 5.000 cartões ativos. Missões do plano semanal não contam (planejador). Contagem com a conta travada, cobrindo criar, dividir, importar e confirmar proposta da Kairya. Quem já passou mantém tudo; só não cria mais. Resposta `422` com código próprio e texto que diz o que fazer.

**Inatividade**

- **Acesso** é qualquer uso autenticado: `max(auth_sessions.last_seen_at)`, que já é gravado a cada pedido. Sem sessão, vale `created_at`. Usar só offline não conta.
- **Aviso 1** aos 335 dias. **Aviso 2** 23 dias depois do aceite do primeiro. **Exclusão** só com os dois aceitos, 7 dias após o segundo e 365 dias sem acesso.
- A data escrita no e-mail é calculada no envio, então nunca se apaga antes da data prometida.
- **Voltou:** o aviso pertence a um período de inatividade. Acesso novo muda o período, e os avisos antigos deixam de valer. Na hora de apagar, tudo é reconferido com a credencial travada, a mesma trava da entrada.
- **Envio falhou:** o prazo não anda. A linha é tentada de novo no dia seguinte. E-mail desligado: não avisa e não apaga.
- **"Entregue"** é aceito pelo serviço de e-mail. Devolução posterior (caixa inexistente) não é detectada.
- **Estreia:** conta já vencida recebe os dois avisos antes; ninguém sai em menos de 30 dias.
- **Só Google:** tem credencial com `delivery_email` e recebe igual. **Legada** e **desativada** ficam fora.
- **Apagar** usa `erase_account`, da Fase 8, e grava `account_deletions`, para um backup antigo não ressuscitar a conta.
- **Cadastro não confirmado:** sai em 7 dias, sem aviso, se não houver link de confirmação ainda válido.

**E-mail.** Limite de 50/dia e 1.000/mês, em janelas UTC já existentes. Cadastro e senha têm prioridade: os avisos só saem com a fila de conta vazia e param antes, deixando 20/dia e 300/mês reservados (planejador). Entre avisos: inatividade, alerta, opinião.

**Política (trechos novos, pt-BR)**

- *Retenção:* "Se você ficar 12 meses sem entrar, apagamos a conta e tudo o que está nela. Antes disso, enviamos dois e-mails: um com 30 e outro com 7 dias de antecedência. Entrar uma vez cancela a exclusão. Cadastros sem e-mail confirmado são apagados depois de 7 dias."
- *Serviços:* "O Zoho Mail envia os e-mails de confirmação, senha, exclusão e aviso de conta sem uso, e recebe as opiniões que você nos manda."
- *Opinião:* "Guardamos o texto, a tela de onde você escreveu e a data. Uma cópia chega ao nosso e-mail, identificada pelo número da sua conta. A conversa com a Kairya não vai junto. Excluir a conta apaga o texto do app, mas não a cópia já recebida: peça por {e-mail}."

## 5. Resumo de alertas

| Sinal | De onde vem |
|---|---|
| `http_5xx` | `http_request_completed` com status 500 ou mais |
| `ai_exhausted` | `ai_limit_exceeded` com limite global do dia |
| `email_budget` | evento novo; hoje só aparece em DEBUG |
| `email_failed`, `worker_failed` | falhas do envio, da limpeza e dos lembretes |
| `untrusted_proxy` | evento novo do item 1 |

Um `logging.Handler` conta em memória, sem tocar no banco. Uma thread grava as somas por hora a cada minuto. Se houver algo novo e a última mensagem tiver mais de uma hora, sai **um** e-mail só com sinal, quantidade e horário: nada de rota, conta ou texto. Teto de 6 por dia (planejador), para uma pane não gastar a cota de e-mail.

**Se o e-mail falha:** as contagens continuam marcadas como não avisadas e entram no próximo resumo, e o log recebe `ERROR`. Se a cota acabou, o aviso sai no dia seguinte. Com a API ou a VPS fora do ar, ninguém avisa.

**Destino:** `avisos@kairyaquest.io`, o contato que o app já publica (`LegalPages.tsx` e `legal.contact.email`). Passa a existir também na configuração do servidor.

## 6. Opinião

Botão "Enviar opinião" na navegação, em todas as telas com sessão. Diálogo nativo, um campo, contador de 1.000 caracteres e a frase "Vai junto: a tela {tela}. A conversa com a Kairya não vai."

- `user_feedback`: texto de 1 a 1.000, tela de uma lista fixa, `operation_id` único por conta. Entra na exportação e na exclusão.
- 5 por hora por conta. Reenvio da mesma operação devolve o mesmo resultado sem gastar limite.
- E-mail em texto puro. Assunto fixo com a tela da lista, nunca com texto do aluno. Caracteres de controle e de inversão de direção saem do corpo. Sem HTML e sem `Reply-To`; identifica a conta pelo `account_id`.
- Sem internet, não envia, e o texto permanece no diálogo.

## 7. Telas

- **Falha geral.** Um limite externo em `main.tsx` cobre moldura, idioma e áudio. Mensagem curta em pt-BR e en ao mesmo tempo, sem depender do sistema de idiomas, e o botão "Recarregar / Reload".
- **Cache.** `/assets/` com hash e status 200: um ano, `immutable`. Arte, áudio, fontes e ícones, que não têm hash: guardam e revalidam. HTML, `sw.js`, manifestos, 404 e API: `private, no-store`, como hoje.
- **Compressão.** gzip em JS, CSS, SVG, HTML e manifesto. Desligada em `/api`, por causa do streaming e do ataque BREACH.
- **Validação.** `shared/api/decode.ts`, sem biblioteca: o projeto já tem quatro leitores manuais nesse estilo. Campo a mais é aceito; campo ausente ou de tipo errado vira `ApiError` de formato, com a tela de erro que já existe. Evento inválido no chat vira "resultado desconhecido", em que reenviar não duplica.

**Referências (Mobbin):** [Qatalog](https://mobbin.com/screens/f53931fd-7ada-492d-877d-118a5de477a9), estado e Cancelar numa faixa só; [Claude iOS](https://mobbin.com/screens/e4c51fae-e8b6-4e42-8a4c-23d1ec12b06a), limite e hora da volta junto do campo; [Pi](https://mobbin.com/screens/abd93555-e5cb-48bb-8560-644d1c25aad4), opinião com 0/1000 e aviso do que vai junto.

## Banco

Migration `0025`, depois da `0024` do PR 10.1. Três tabelas: `user_feedback`, `notification_emails`, `alert_counters`. Nenhuma tabela existente é alterada.

## Como se prova que funciona

- Nginx real em `check-proxy`; PostgreSQL real nos tetos, na fila, na retenção e nos avisos.
- Fila: 3 esperando com zero conexão e zero thread presas; ordem mantida; aba fechada sai.
- Retenção com relógio falso: voltou entre avisos, envio falhou, entrou no instante da exclusão, só Google, estreia.
- Playwright nos dois tamanhos, com axe: fila, contador, opinião e falha geral.
- Na VPS: esgotar o limite de uma rede não afeta outra.

**Fica com quem constrói:** nomes internos, ícone da opinião e textos menores, dentro do `DESIGN.md`.

## Para o responsável

1. **Vazão da fila.** Com 60 s de espera, quase sempre só o primeiro da fila é atendido. Subir para 120 s atenderia cerca de dois. Mantidos os 60 s aprovados.
2. **`avisos@kairyaquest.io` precisa ser lida por alguém:** passa a receber alertas e opiniões.
3. **Responder opiniões.** O e-mail leva só o número da conta. Incluir o endereço do aluno facilitaria responder, com mais dado pessoal na caixa. Proposta: não incluir.
