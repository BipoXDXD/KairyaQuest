# Fase 8 — Design: exportação dos dados e exclusão da conta

**Data:** 2026-12-11 · **Base:** `main` em `80c39f59` · **Alembic atual:** `0021`
**Estado:** aprovado pelo responsável em 2026-12-11, com política em 7 meses e
registro de exclusões em 8 meses

## 1. Intenção

A política de privacidade em produção promete acesso, portabilidade e exclusão,
mas só por e-mail para `avisos@kairyaquest.io`, com trabalho manual. O login
Google está aberto ao público. A Fase 8 deixa o aluno fazer as duas coisas
sozinho, dentro do app.

### Objetivos

- Baixar, em um clique, um arquivo com todo o histórico de estudo.
- Excluir a conta com confirmação por link de e-mail, pelo mesmo fluxo para
  contas com senha e contas Google.
- Apagar de verdade: no banco ativo resta só um registro mínimo da exclusão,
  sem nome, e-mail ou conteúdo (seção 6.5).
- Deixar a política de privacidade igual ao que o sistema faz.

### Não objetivos

- Reimportar o arquivo exportado.
- Carência, desativação temporária ou restauração da conta.
- Exportação em segundo plano ou por e-mail.
- Excluir só parte dos dados.
- E-mail de "conta excluída" depois do fato: o endereço já foi apagado.
- Traduzir os e-mails transacionais, que hoje são só em pt-BR.

### O que seria fracasso, mesmo funcionando

- Um link aberto por antivírus ou pré-visualização de e-mail apagar a conta.
- A exclusão de um aluno travar a Kairya para os demais.
- Uma tabela criada no futuro ficar de fora da exclusão sem ninguém perceber.
- A política prometer um prazo que os backups não cumprem.

## 2. Abordagens de exclusão

| | Abordagem | Troca |
|---|---|---|
| A | Imediata no app: senha, ou novo login para conta Google | Dois fluxos e mudança no callback do Google |
| **B** | **Link por e-mail, depois exclusão imediata** | Depende do SMTP; pede migration pequena |
| C | Carência de 7 dias | Agendador, estado novo e tela de cancelamento |

**Escolhida pelo responsável: B.** Um fluxo só, uma sessão roubada não basta, e
reaproveita `email_intentions`, `auth_tokens` e o worker de e-mail existentes.

Para a exportação há um caminho sensato: JSON síncrono. Com o volume atual, fila
e armazenamento temporário só criariam outra cópia de dados pessoais.

## 3. O que existe hoje

- `users` é importado por todos os módulos, e `test_fronteira_dos_modulos.py`
  proíbe novos pares mútuos.
- Seis tabelas têm FK para `users` sem cascata: `ai_reservations`,
  `flashcard_operations`, `flashcard_suggestions`, `flashcard_decks`,
  `flashcards`, `flashcard_reviews`; e, entre domínios, `missions → weekly_plans`,
  `flashcard_decks → missions` e `tutor_actions → missions/weekly_plans`.
- `ai_usage_buckets` não tem FK, mas a chave `user:{id}:…` identifica o aluno.
- A vaga `active` do bucket `global` é devolvida por `finalize_ai_request`. Se a
  reserva sumir antes disso, a vaga fica presa para todos.
- `CHECK` de `purpose` em `auth_tokens` e `email_intentions` aceita só
  `email_verification` e `password_reset`.
- `clearOwnerAndQueueRevocation` limpa o IndexedDB de uma conta, mas exige a
  sessão local ativa.

## 4. Experiência

### 4.1 Conta → aba nova "Seus dados"

Quinta aba em `SessionsPage`, com dois painéis.

```text
┌ Baixar seus dados ───────────────────────────────┐
│ Um arquivo JSON com perfil, missões, matérias,   │
│ flashcards, progresso e conversas com a Kairya.  │
│ Rascunhos e revisões ainda não enviados deste    │
│ aparelho não entram.                             │
│ [ Baixar meus dados ]                            │
└──────────────────────────────────────────────────┘
┌ Excluir conta ───────────────────────────────────┐
│ Apaga a conta e todo o histórico. Não dá para    │
│ desfazer. Baixe seus dados antes, se quiser.     │
│ [ Excluir minha conta ]                          │
└──────────────────────────────────────────────────┘
```

"Excluir minha conta" abre o `ConfirmDialog` existente. Ao confirmar, o painel
mostra: "Enviamos um link para **aluno@exemplo.com**. Ele vale por 30 minutos.
Sua conta continua ativa até você confirmar." Nada é apagado nesta etapa.

Offline, os dois botões ficam desativados com a explicação ao lado.

### 4.2 E-mail

Assunto: "Confirme a exclusão da sua conta". O corpo diz o que será apagado, traz
o link e orienta quem não pediu a ignorar a mensagem e trocar a senha ou encerrar
as sessões em Conta.

### 4.3 Página `/account/delete`

Pública, no mesmo modelo de `/account/verify-email`: o token vem no fragmento e é
removido da URL na abertura. Funciona em outro aparelho e sem login.

```text
┌ Excluir sua conta ───────────────────────────────┐
│ Ao confirmar, conta e histórico são apagados     │
│ agora. Não dá para desfazer.                     │
│ [ Excluir definitivamente ]  [ Manter a conta ]  │
└──────────────────────────────────────────────────┘
```

- **Abrir a página não apaga nada.** Só o botão envia o `POST`.
- Sucesso: "Sua conta foi excluída", aviso sobre outros aparelhos e link para a
  entrada.
- Link vencido ou inválido: uma única mensagem e o caminho para pedir outro em
  Conta.
- Repetir a confirmação com o link já usado mostra sucesso de novo. Assim, uma
  resposta perdida na rede não vira "link inválido".
- "Manter a conta" leva ao app; o link vence sozinho.

## 5. Contratos HTTP

| Rota | Autenticação | Sucesso | Erros próprios |
|---|---|---|---|
| `GET /api/me/export` | sessão | `200` JSON, `attachment` | `401`, `429` |
| `POST /api/me/deletion-request` | sessão + CSRF | `202 {"status":"accepted"}` | `401`, `403`, `429`, `503 email_unavailable` |
| `POST /api/account-deletion/confirm` | CSRF público + token | `200 {"status":"deleted","account_id":…}` | `400 invalid_auth_token`, `403`, `429` |

- Todas com `Cache-Control: private, no-store`. Corpo JSON sem campos extras.
- O pedido usa só o e-mail da própria conta; nunca aceita e-mail no corpo, então
  não serve para enviar mensagens a terceiros.
- Limites reutilizam `enforce_auth_limits`: 3 por hora por conta para exportar e
  para pedir exclusão; limite por origem na confirmação.
- `503` só quando o envio de e-mail não está configurado. Sem isso, o aluno
  esperaria um link que nunca chega.
- A confirmação limpa os cookies de sessão se pertencerem à conta excluída. Uma
  sessão de **outra** conta no mesmo navegador continua intacta.
- `account_id` volta na resposta para o navegador limpar os dados locais certos.
  Quem tem o token já controla a conta.

## 6. Backend

### 6.1 Módulo novo `modules/privacy`

Importa os modelos dos outros domínios; ninguém o importa além de `main.py`. Isso
mantém as fronteiras acíclicas. `users` ganha só o que já é dele: o propósito
`account_deletion`, o pedido de intenção, o texto do e-mail e a validação do token.

### 6.2 Migration `0022`

- Amplia os dois `CHECK` de `purpose` com `account_deletion`.
- Cria `account_deletions`: `account_id` (UUID, chave), `token_hash` (único) e
  `deleted_at`. Não tem FK para `users`.
- O `downgrade` recusa rodar se houver linha com o propósito novo ou registro de
  exclusão, no padrão da `0021`. Nenhuma FK existente muda.

### 6.3 Token e e-mail

- Validade de 30 minutos, contada do pedido.
- Exige conta `ACTIVE` ao pedir, ao enviar e ao confirmar. As funções atuais
  também aceitam `PENDING_VERIFICATION`; para este propósito, não podem.
- Duas decisões do código atual tratam "não é verificação" como "é redefinição de
  senha" e precisam distinguir os três propósitos: `_eligible`, que hoje
  cancelaria o envio, e `_message`, que mandaria um link de redefinição.
- Trocar ou redefinir a senha muda `security_generation` e invalida o link.
- Um pedido novo não invalida o anterior; todos somem com a conta.

### 6.4 Exclusão

Uma transação. As travas seguem a ordem que o código já usa (credencial; ação →
missão → usuário; usuário → bucket global de IA):

1. Se o hash do token já está em `account_deletions`, devolver o mesmo sucesso.
2. Validar o token, com credencial e token travados.
3. Travar as ações da tutora, depois as missões, depois a linha de `users` com
   `FOR UPDATE`.
4. Apagar explicitamente, dos filhos para os pais, as tabelas com dados do aluno,
   sem depender de cascata. As reservas de IA ainda ficam.
5. Apagar os `auth_rate_buckets` cujas chaves derivam do e-mail ou do `account_id`.
   Os de origem de rede são globais e ficam.
6. Só então travar o bucket global de IA, acertar as reservas e apagá-las, junto
   com os buckets `user:{id}:…`.
7. Apagar `users`, gravar `account_deletions` e confirmar a transação.

O bucket global fica por último porque toda chamada de IA de todos os alunos passa
por ele. Travá-lo durante os `DELETE`s pararia a Kairya para todos.

**Acerto das reservas**, em uma função de `ai_usage`, dona dos contadores:

| Estado | Vaga `active` | Requisição e tokens |
|---|---|---|
| `reserved` | devolve | devolve: nada foi enviado ao provedor |
| `dispatching`, `unknown` | devolve | mantém no total global: já foram enviados |
| terminais | já devolvida | mantém |

**Falhas:** qualquer erro reverte tudo, inclusive o uso do token, e o aluno pode
tentar de novo. Deadlock e limite de espera já viram `503` no app.

**Requisições do mesmo aluno em andamento:**

- Chamada de IA que termina depois da exclusão: o encerramento trata a ausência da
  conta como fim normal, sem `500`, sem recriar linhas e sem devolver a vaga duas
  vezes. Vale para tutoria, avaliação e sugestões de flashcards.
- Gravação comum que esperava a trava: falha por FK para `users` e hoje viraria
  `500`. Passa a responder `401`, como sessão encerrada. Outras violações de
  integridade continuam como estão.

### 6.5 Registro das exclusões

`account_deletions` guarda só um UUID aleatório, o hash de um token já inútil e o
horário. Serve para duas coisas: responder a uma confirmação repetida e reaplicar
exclusões após restaurar um backup. Um log não basta: o do contêiner é rotativo e
some a cada deploy.

As linhas com mais de 8 meses, acima da cópia mais antiga de backup (seção 8), são
apagadas a cada nova exclusão. A política menciona esse registro.
Uma limpeza na subida do app e a cada 24 horas faz o mesmo, para o prazo valer
sem depender de outra exclusão. Ela apaga também os contadores de tentativas
(`auth_rate_buckets`) vencidos.

Também sai um log `account_deleted` com `account_id` e `X-Request-ID`, incluídos na
allowlist. Nunca e-mail, nome ou token.

### 6.6 Exportação

Leitura em uma transação `REPEATABLE READ`, para o arquivo ser um retrato
coerente. Chaves em inglês, datas em ISO 8601 UTC, nome
`kairyaquest-export-AAAA-MM-DD.json`.

```json
{
  "schema_version": 1,
  "exported_at": "2026-12-11T12:00:00Z",
  "account": {}, "preferences": {}, "subjects": [], "weekly_plans": [],
  "missions": [], "progress": {}, "flashcard_decks": [],
  "tutor_conversation": []
}
```

| Entra | Fica fora, e por quê |
|---|---|
| Perfil, e-mail, idioma, datas, provedor e e-mail vinculados | Hash de senha, tokens, sessões e `provider_subject`: segurança |
| Preferências e cosméticos equipados | `ai_*`, operações e idempotência: controle interno |
| Matérias, pré-requisitos e vínculos | Intenções de e-mail e limites: controle interno |
| Planos, missões, evidências, avaliações, foco e reagendamentos | Dispensas de check-in: sem valor de histórico |
| XP e conquistas | Analytics e nível: calculados a partir do que entra |
| Baralhos, cartões, revisões e sugestões, inclusive arquivados | |
| Mensagens com a Kairya e ações propostas | |

IDs entram só para ligar os itens do arquivo entre si. O conteúdo de login é
descrito em `account`, sem segredos.

### 6.7 Guarda contra esquecimento

Um teste percorre o metadata do SQLAlchemy e exige que **toda** tabela esteja
classificada: exportada ou omitida com motivo, e apagada ou global. Tabela nova
sem classificação reprova o gate. Outro teste de integração preenche todas as
tabelas para dois alunos, exclui um e confere zero linhas dele e nenhuma mudança
no outro.

## 7. Frontend

- Aba e painéis em `features/auth`, com componentes de `shared/ui` e textos em
  pt-BR e en. Todo `fetch` passa por `client.ts`.
- Depois da confirmação, o navegador apaga os dados da conta nos cinco stores
  privados e a sessão local dela, se for a ativa, **mesmo com a sessão vencida**.
  Isso pede um método novo em `LocalDatabase`, que também avança a época para
  barrar outras abas.
- As capacidades de saída pendentes são indexadas por sessão, não por conta. Só a
  da sessão local conhecida é removida; as outras não têm dados de estudo.
- As marcas `lastGreeting`, `lastStreak` e `lanternRevealSeen` do `localStorage`
  são do aparelho. São removidas se a conta ativa for a excluída ou se não houver
  conta ativa (sessão já vencida). Com outra conta ativa, ficam. Idioma, som e
  painel permanecem.
- Se outra conta estiver aberta no navegador, ela não é afetada.
- Se a limpeza local falhar, a tela confirma a exclusão no servidor e orienta a
  limpar os dados do site. Nunca diz que a exclusão falhou.
- **Outros aparelhos** não podem ser limpos a distância. Os dados offline ficam
  bloqueados em até 24 horas, mas continuam gravados até o aluno limpar o site. A
  tela de sucesso e a política dizem isso.
- `/account/delete` entra em `APP_PATHS`, no `AccountGate` e nas rotas públicas.

## 8. Política de privacidade e backups

A política passa a descrever os dois botões em Conta, mantém o e-mail como canal
alternativo e informa os prazos abaixo, com nova data de revisão.

| Cópia | Hoje | Proposta |
|---|---|---|
| Dumps do KairyaQuest na VPS, a cada 6 h | Nunca apagados (112 desde 15/11) | Manter 30 dias |
| Backup completo da VPS | 7 dias local; Backblaze B2 com cópias mensais por 6 meses, criptografadas | Não mexer; é compartilhado com outros projetos |

Os prazos se somam: um dump de até 30 dias pode entrar na cópia mensal, que dura 6
meses. A cópia mais antiga tem, portanto, cerca de 7 meses.

Texto proposto: cópias de segurança podem conservar os dados por até 7 meses. As
que ficam fora do servidor são criptografadas (os dumps na VPS não são). Todas são
usadas só para recuperação de desastre e depois são descartadas.

**Restauração:** voltar um dump antigo ressuscitaria contas excluídas. Antes de
restaurar, copia-se `account_deletions` do banco atual ou, se ele se perdeu, do dump
mais recente. Depois, e antes de reabrir o tráfego, um script idempotente reaplica
as exclusões com a mesma função do app. Em perda total, podem escapar só as
exclusões feitas depois do último dump, no máximo 6 horas; o log cobre o que
restar dele. O passo a passo entra em `docs/deploy/production.md`.

A retenção de 30 dias apaga arquivos em produção. É um passo operacional separado,
com lista do que será apagado e **autorização própria**. A política nova só é
publicada com a retenção ativa.

## 9. Segurança

| Risco | Resposta |
|---|---|
| Sessão roubada | Excluir exige acesso ao e-mail; exportar mostra só o que a sessão já lia |
| Pré-visualização de link | Token no fragmento, que não chega ao servidor; `GET` nunca apaga |
| CSRF | Origem e token CSRF, como nas demais mutações |
| Token adivinhado ou reutilizado | Token aleatório, guardado só como hash, 30 min, limite por origem; repetir não tem efeito novo |
| Acesso a dados alheios | `user_id` vem da sessão ou do token, nunca da requisição |
| Envio abusivo de e-mail | 3 por hora por conta, só para o próprio endereço |
| Vazamento em log | Só `account_id`; nada do conteúdo exportado |

Excluir e recriar a conta zera a cota diária de IA do aluno. É aceitável: o limite
global continua valendo e a conta nova exige e-mail verificado.

## 10. Verificação

- Integração em PostgreSQL 18: exclusão completa com dois alunos; token vencido,
  repetido, de outro propósito e após troca de senha; falha no meio reverte tudo;
  duas confirmações simultâneas; exclusão durante chamada de IA com a vaga global
  conferida antes e depois; exclusão concorrente com conclusão de missão; IA de
  outro aluno sem espera durante os `DELETE`s; gravação concorrente com `401`;
  reaplicação após restauração; `upgrade` e `downgrade` da `0022`.
- Exportação: conteúdo completo, sem segredos, isolada por conta, conta vazia.
- Frontend: estados das telas, offline, erro, limpeza local com e sem sessão.
- E2E em `1440x900` e `390x844`: baixar; pedir, abrir o link, confirmar e não
  conseguir mais entrar; `axe-core` sem violações; alvos de toque `>= 44px`.
- `make check` completo e revisões de código, design e segurança.

## 11. Entrega

1. **PR 1 — exportação:** módulo `privacy`, rota, aba "Seus dados" e guarda de
   classificação das tabelas. Sem migration.
2. **PR 2 — exclusão:** migration `0022`, e-mail, confirmação, limpeza local,
   política, script de reaplicação e runbook.
3. **Operação:** retenção de 30 dias e deploy, cada um com autorização.

Commit, push, merge e mudanças na VPS seguem a regra de autorização do `AGENTS.md`.

## 12. Fica a critério de quem implementa

Nomes internos, divisão dos arquivos, formato exato de cada item do JSON dentro da
tabela da seção 6.6, textos finais nos dois idiomas e disposição visual dentro do
`DESIGN.md`. Nenhuma dependência nova é esperada.
