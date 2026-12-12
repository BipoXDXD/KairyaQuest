# Fase 9: lembretes com o app fechado (design)

Data: 2026-12-11. Depende da Fase 8 (PR 2) na `main`. Um PR, com a migration `0023`.

## Por quê

O check-in da Kairya só aparece para quem já abriu o app. Quem esqueceu de estudar é justamente quem não
o vê. A Fase 9 leva o mesmo aviso ao celular e ao computador, com o app fechado.

Público: o responsável e poucos convidados. Sem gasto novo.

## Objetivos

- Um lembrete por dia, no horário que o aluno escolher, se houver algo pendente.
- Ligar, testar e desligar sem sair de Conta → Preferências.
- Nada que identifique o estudo na tela bloqueada.

**Fora do escopo:** e-mail de lembrete, mais de um aviso por dia, texto escrito por IA, fuso diferente de
`America/Sao_Paulo`, lembrete por missão.

**Seria fracasso:** avisar sem nada pendente, avisar em dobro, avisar depois do logout, ou pedir permissão
do navegador sem o aluno ter tocado em nada.

## Abordagens

| | Como | Contra |
|---|---|---|
| **A. Thread na API (escolhida)** | Um `ReminderWorker` no processo da API, como o de e-mail e o de limpeza; olha o banco a cada minuto | Se a API estiver fora no horário, o aviso atrasa |
| B. Cron na VPS | O sistema chama um comando a cada minuto | Peça fora do repositório, sem teste no CI e fácil de esquecer ao trocar de servidor |
| C. Serviço externo (OneSignal) | Terceiro agenda e envia | Entrega dados do aluno a mais uma empresa e cria dependência |

A escolhida repete um padrão que o projeto já opera. O atraso é tratado com uma janela de três horas.

## Regras do lembrete

1. O conteúdo vem de `ler_checkin`, a mesma função da tela. Nenhuma regra de motivo é reescrita.
2. Só `ACTIVE` envia. Pausa, horário silencioso, check-in já dispensado no dia e nada pendente não enviam.
3. Horário: hora cheia de 6 a 22, padrão 19. O worker avalia cada aluno **uma vez por dia**, na hora
   escolhida. Se a API estava fora, avalia quando voltar, até três horas depois e no mesmo dia civil.
4. Essa avaliação encerra o dia, com ou sem envio, e é marcada **antes** dele, em uma transação curta. Nada
   pendente às 19h e missão vencendo às 20h30: o assunto fica para amanhã. Se o processo cair no meio, aquele
   dia fica sem aviso; nunca há aviso em dobro.
   - Ativar o primeiro aparelho ou trocar para uma hora que já passou: começa amanhã.
   - Trocar para uma hora que ainda vem: vale hoje, se o dia ainda não foi encerrado.
5. Falha passageira (`429`, `5xx`, rede) tem até duas novas tentativas na mesma rodada. Depois disso,
   só no dia seguinte.
6. `404` e `410` apagam a inscrição do aparelho (RFC 8030 §7.3; web.dev).
7. O aviso vale por até três horas no serviço de push, e menos se antes disso começar o horário silencioso ou
   acabar o dia. Um celular desligado não recebe o aviso de madrugada. Exceção aceita: se o aluno terminar tudo
   com o celular desligado, o aviso daquele dia ainda pode chegar dentro desse prazo.
8. Só recebe quem abriu o app naquele aparelho nos últimos 30 dias. Abrir o app renova o prazo.

### Textos

Título sempre `Kairya`. O corpo traz só o motivo de maior prioridade, no idioma da conta:

| Motivo | Português | Inglês |
|---|---|---|
| Atrasadas | `{n} missões atrasadas esperando por você.` | `{n} overdue missions are waiting for you.` |
| Diária | `A missão diária de hoje ainda está aberta.` | `Today's daily mission is still open.` |
| Próximas 24 h | `{n} missões vencem nas próximas 24 horas.` | `{n} missions are due in the next 24 hours.` |
| Cartões | `{n} cartões para revisar hoje.` | `{n} cards to review today.` |

Com singular próprio nos casos com contagem. Nunca leva nome de missão, matéria ou baralho.

Tocar abre Flashcards quando o motivo é cartões, e o Quartel-General nos demais. Se o app já estiver
aberto, só traz a janela para a frente, sem navegar, para não perder o que o aluno estava fazendo.

## Ligar e desligar

"Ligado" é ter uma inscrição neste aparelho. Não existe um segundo botão geral no banco, que poderia
discordar do navegador. A pausa que já existe vale para todos os aparelhos.

| Situação | O que acontece |
|---|---|
| Aluno toca em ativar | Navegador pede permissão, cria a inscrição e a API grava |
| Desligar neste aparelho | Remove no navegador e na API |
| Desligar um aparelho a partir de outro | A API apaga. Quando ele abrir o app, descobre que foi desligado e não religa |
| Sair da conta | Para na hora: o worker ignora inscrição de sessão revogada |
| Trocar a senha ou encerrar outras sessões | Para nos outros aparelhos; volta quando entrarem de novo |
| Sessão vence por falta de uso | Continua, até os 30 dias da regra 8 |
| Outra conta entra no mesmo navegador | O aviso da conta anterior é desligado |
| Excluir a conta | Tudo apagado |
| Sexto aparelho | Substitui o que está há mais tempo sem abrir, que passa a constar como desligado |

O front guarda localmente a conta e o `id` do aparelho. Ao abrir o app com essa conta, no máximo uma vez por
dia e sempre que a sessão ou a inscrição mudar, **renova** pelo `id`: atualiza a sessão, os 30 dias e a inscrição
trocada pelo navegador. Renovar nunca cria: se a API responde `404`, o front limpa o registro local e a inscrição do
navegador, e a tela volta a "Ativar neste aparelho". Só o toque do aluno ativa.

## Tela

Seção **Lembretes** em Conta → Preferências, acima do formulário atual de cobrança. Visual e componentes do
projeto (`Panel`, `Field`, `Button`, `StatusLine`); nada de nova linguagem visual.

```
Lembretes
A Kairya avisa uma vez por dia, só se houver algo pendente.

[ Ativar neste aparelho ]

── depois de ativar ─────────────────────────────
Ativo neste aparelho.

Horário   [ 19:00 v ]
Na tela bloqueada aparece só a quantidade, sem nomes.

Aparelhos
iPhone ou iPad, aberto hoje (este)         [Desligar]
Mac, aberto há 3 dias                      [Desligar]

[ Enviar um teste ]
```

Trocar o horário salva na hora, com confirmação na `StatusLine`. Estados:

- **iPhone ou iPad fora da Tela de Início:** três passos (Compartilhar, Adicionar à Tela de Início, abrir por
  lá) no lugar do botão. Exige iOS 16.4.
- **Permissão negada:** explica que a liberação é nas configurações do navegador.
- **Navegador sem suporte**, **sem internet** e **erro ao ativar:** mensagem própria e o que fazer.
- **Pausado**, ou **horário dentro da janela silenciosa:** avisa que nada será enviado e por quê.
- **Servidor sem chaves configuradas:** a seção não aparece.

O banner de check-in ganha uma linha, uma única vez por conta: "Quer que eu avise com o app fechado?", com
`Configurar` e `Agora não`. Não aparece para quem já ativou nem quando o servidor não tem chaves.

Referências: horário único e simples do [Uxcel](https://mobbin.com/screens/4f92b924-44f1-4ae3-80f7-6ba30a68875b);
exemplo do aviso e faixa de horário do [Vocabulary](https://mobbin.com/screens/94f097c3-ce52-4245-904d-d424ae8d57e5);
lista do que está ativo do [Udemy](https://mobbin.com/screens/2d12d2a8-003f-4b02-abf2-b7a73774d206).
Descartado o horário por dia da semana do [Coursera](https://mobbin.com/screens/01e8e3a8-2bfa-449e-81ca-f52550dc1e5b):
sete controles para uma decisão.

## Backend

Módulo novo `modules/reminders`. Importa `tutoring` (check-in) e `users`; nenhum dos dois o importa.

### Tabelas

`reminder_settings`: uma linha por aluno, criada no primeiro uso.

| Coluna | Regra |
|---|---|
| `user_id` | PK, FK `users` com `ON DELETE CASCADE` |
| `reminder_hour` | `smallint`, 6 a 22, padrão 19 |
| `last_run_on` | `date` anulável: dia civil já processado |
| `offer_dismissed_at` | `timestamptz` anulável |
| `updated_at` | `timestamptz` |

`push_subscriptions`: uma linha por aparelho.

| Coluna | Regra |
|---|---|
| `id` | `uuid`, PK |
| `user_id` | FK `users` com `ON DELETE CASCADE`, indexada |
| `session_id` | FK `auth_sessions` com `ON DELETE CASCADE`, indexada |
| `endpoint` | `text`, único, até 1024 caracteres |
| `p256dh`, `auth_secret` | `bytea`, 65 e 16 bytes |
| `platform` | `ios`, `android`, `macos`, `windows`, `linux` ou `other` |
| `created_at`, `last_opened_at` | `timestamptz` |

Com poucos alunos, a busca por horário usa a própria PK; índice extra só com medida que o justifique.

### Rotas

Todas em `/api/me/reminders`, com sessão; as que alteram exigem CSRF. Leitura com `private, no-store`.

| Rota | Faz |
|---|---|
| `GET` | Disponibilidade, chave pública, horário, se a oferta deve aparecer e aparelhos |
| `PATCH` | Muda o horário ou dispensa a oferta |
| `POST /devices` | Ativa este aparelho; devolve o `id` |
| `PATCH /devices/{id}` | Renova sessão, prazo e inscrição; nunca cria |
| `DELETE /devices/{id}` | Desliga um aparelho; de outra conta ou inexistente, o mesmo `404` |
| `POST /devices/{id}/test` | Envia um aviso de teste |

Ativar e testar têm limite próprio de 10 por hora por conta cada um. `enforce_account_limit`, da Fase 8, hoje usa
sempre o limite de e-mail (3 por hora) e passa a aceitar o limite como parâmetro, sem mudar quem já a chama. O
`endpoint` nunca volta na resposta. Se, ao ativar, ele já pertence a outra conta, passa para a atual: é o mesmo
navegador.

### Envio

- Criptografia com `http-ece` (RFC 8291) e assinatura com `py-vapid`; transporte com `httpx2`. Versões fixadas
  com tempo de uso, não a publicada hoje. `pywebpush` foi descartado por trazer `requests` e `aiohttp`.
- **SSRF:** o endereço vem do navegador. Só `https`, porta 443, sem usuário na URL, sem redirecionamento, com
  `trust_env=False` e tempo limite de 10 s, e só para hosts conhecidos: `fcm.googleapis.com`,
  `*.push.apple.com` e o da Mozilla. O da Microsoft entra se a documentação oficial o confirmar. A lista é
  conferida no cadastro e de novo no envio.
- `TTL` conforme a regra 7, `Topic` fixo (um aviso não entregue é substituído pelo seguinte).
- Nenhuma transação aberta durante a chamada de rede.
- Log: contagem, desfecho e status. Nunca endereço, chaves ou texto.

Configuração: `KAIRYAQUEST_PUSH_ENABLED`, `KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY` e
`KAIRYAQUEST_PUSH_CONTACT_URL` (o endereço do site, para não expor e-mail). Ligado sem chave válida, a API não
sobe. Desligado, o worker não inicia e o resto funciona igual: o deploy é seguro antes das chaves.

### Service worker

Ganha `push` e `notificationclick`. Todo `push` mostra um aviso, mesmo com conteúdo inválido (texto genérico):
o WebKit revoga inscrição de quem recebe e não mostra. O destino do toque vem de uma lista fixa de caminhos.
Nada é gravado em cache.

### Privacidade

- Exportação: horário, plataforma, data de criação e última abertura. `endpoint` e chaves ficam fora, porque
  permitem enviar avisos.
- Exclusão: as duas tabelas entram em `LOCK_ORDER`/`ERASE_ORDER` conforme a regra da Fase 8.
- A limpeza diária apaga inscrição sem abertura há 30 dias. A de sessão revogada só deixa de ser usada, para
  voltar quando o aluno entrar de novo no aparelho.
- Política, nos dois idiomas: o aviso passa pelo serviço do navegador (Google, Apple, Mozilla ou Microsoft),
  com conteúdo criptografado, e como desligar.

## Como se prova que funciona

- `pytest` com PostgreSQL real: regras 1 a 8, aparelho desligado à distância que reabre o app, dois workers ao mesmo tempo, logout e exclusão durante o envio,
  hosts recusados. A mensagem é descriptografada no teste com uma chave de aparelho criada ali.
- Vitest com 100%: cada estado da seção, service worker e renovação na abertura.
- Playwright: ativar, testar e desligar, em 390x844 e desktop, com axe. O serviço de push do navegador é
  simulado.
- **Só o responsável prova:** a chegada real em um iPhone e em um computador, depois do deploy, com
  "Enviar um teste". O lembrete só é anunciado como pronto depois disso.

## Fica com quem constrói

Nomes internos, divisão dos arquivos, intervalo do worker (perto de um minuto), intervalo entre tentativas,
textos dos estados de erro e nome da chave local.
