# 2026-12-11 — Fase 8, PR 2 (`wt/fase8-exclusao`): exclusão da conta

## Objetivo

Deixar o aluno excluir a própria conta, com senha ou Google, por um link enviado
ao e-mail dela. A exclusão apaga tudo do banco em uso e do navegador em que o link
foi confirmado; resta um registro sem dados pessoais. A política de privacidade
passa a dizer o que o sistema faz. Design e plano:
`docs/superpowers/specs/2026-12-11-fase8-dados-e-conta-design.md` e
`docs/superpowers/plans/2026-12-11-fase8-dados-e-conta-plan.md`.

## Revisão-base

- `main` com o PR 1 (exportação). Este PR leva o Alembic de `0021` a `0022`.

## Decisões (e por quê)

1. **Link por e-mail, depois exclusão imediata.** Um fluxo só para senha e Google,
   e uma sessão roubada não basta. O link vale 30 minutos, contados do pedido.
   Abrir a página não apaga nada: só o botão envia o `POST`.
2. **Uma transação, com ordem de travas fixa** (`LOCK_ORDER` e `ERASE_ORDER` em
   `deletion_service.py`). A auditoria das travas achou dois deadlocks que a ordem
   do design não cobria. Por isso `idempotency_keys` é travada antes de `users`, e
   as linhas do aluno são relidas dentro de um savepoint, até 5 voltas.
3. **O bucket global de IA é travado por último**, para a exclusão de um aluno não
   parar a Kairya dos demais. As reservas em aberto devolvem a vaga; o que já foi
   enviado ao provedor continua contado no total global.
4. **Conta que some no meio de uma requisição vira `401`** (`account_guard`), e só
   quando se confirma que ela não existe mais. Com a conta viva, o erro original
   sobe. A guarda termina antes do primeiro byte de uma resposta em stream. Exceção:
   avaliação e sugestões de flashcards respondem `404` quando a reserva de IA ou a
   missão sumiu com a conta, como fixa `test_ai_consumers.py`.
5. **Reserva de IA ausente só é fim normal se a conta sumiu.** Com a conta viva,
   continua sendo erro.
6. **Repetir a confirmação dá o mesmo sucesso**, pelo hash do token guardado em
   `account_deletions`. Uma resposta perdida na rede não vira "link inválido".
7. **`account_deletions` dura 245 dias** (8 meses), acima dos até 7 meses das cópias
   de segurança. Uma limpeza na subida da API e a cada 24 horas faz o prazo valer
   sem depender de outra exclusão. Ela apaga também os `auth_rate_buckets`
   vencidos, porque um login simultâneo pode recriar o contador da conta excluída.
8. **Pedido limitado só por conta** (3 por hora) e confirmação só por origem, como
   no design.
9. **O aviso diz "Pedido recebido. O link chegará em…"**, e não "Enviamos um link":
   o `202` sai antes do envio.
10. **O navegador apaga os dados da conta mesmo com a sessão vencida.** Outra conta
    ativa fica intacta. As marcas de estudo do `localStorage` saem também quando não
    há conta ativa, para não deixar traço da conta excluída. O sucesso aparece antes
    da limpeza local e nunca depende dela.
11. **A política só afirma criptografia das cópias fora do servidor**, porque o dump
    local não é criptografado. A seção 1 passou a citar as conversas com a Kairya.
12. **Reaplicação após restauração** é `python -m kairyaquest.modules.privacy.reapply`,
    porque a imagem de produção não contém `scripts/`. O runbook restaura em banco
    vazio: `pg_restore --clean` de um dump `0021` sobre a `0022` faria a migration
    falhar. Antes de reabrir o tráfego, ele revoga todas as sessões e apaga os
    `auth_tokens`: uma sessão encerrada depois do dump voltaria a valer.
13. **A política diz que pedir avaliação envia à Groq** as instruções e o critério da
    missão, e o texto e o link entregues. Isso já acontecia em `evaluation/rubric.py` e
    a política não contava.
14. **O `ConfirmDialog` ganhou 16 px de margem no celular.** Ele encostava nas duas
    bordas da tela. Vale para todos os diálogos de confirmação do app.
15. **Sair ou excluir a conta não impede mais a volta pelo Google.** A marca
    `signed_out` barrava qualquer sessão, e só o login por senha a apagava. Agora ela
    guarda o id da sessão encerrada e barra só essa. O defeito também existia na saída
    comum, antes deste PR.
16. **Nenhuma dependência nova.**

## Alterações principais

- **Migration `0022`:** propósito `account_deletion` em `auth_tokens` e
  `email_intentions`; tabela `account_deletions`, sem FK para `users`. O `downgrade`
  recusa se houver registro de exclusão ou linha com o propósito novo.
- **Backend:** `modules/privacy/{models,deletion_service,schemas,cleanup,cleanup_worker,reapply}.py`
  e as rotas `POST /api/me/deletion-request` e `POST /api/account-deletion/confirm`;
  token, e-mail, limites e `account_guard` em `modules/users`; acerto das reservas em
  `modules/ai_usage`; fim tardio dos turnos em `modules/tutoring`; `account_id` na
  allowlist de `core/log.py`; limpeza no lifespan de `main.py`.
- **Frontend:** painel e diálogo em Conta → Seus dados, página pública
  `/account/delete`, `purgeAccount` em `localDatabase.ts`, `deviceMarks.ts`, textos em
  `phase8Privacy` e política em `phase7Legal`, nos dois idiomas. `sessionTask.ts`
  passou a conter a lógica comum ao download e ao pedido de exclusão.
- **Testes:** exclusão completa, corridas reais, reaplicação, limpeza, rotas e telas;
  `phase8-data-account.spec.ts` com o fluxo inteiro. O login Google falso do E2E foi
  para `tests/e2e/auth.ts`, usado também por `phase6-auth-desktop-mobile.spec.ts`.
- **Documentação:** `docs/ARCHITECTURE.md` (módulo `privacy`) e
  `docs/deploy/production.md` (proxy confiável, retenção, restauração, rollback e
  limpeza).

## Comandos e resultados

Por parte, cada uma no próprio worktree, antes da montagem deste PR:

- Rotas, com a exclusão aplicada: 41 arquivos de `pytest` focados e afetados, 1100
  aprovados.
- Exclusão: corridas com o código de produção dos dois lados e espera confirmada por
  `pg_blocking_pids`, nas duas ordens, contra conclusão de missão, confirmação da
  Kairya, criação de cartões, vínculo de matéria e criação de missão com chave vencida.
- Limpeza e worker: 15 aprovados, e mais 3 rodadas iguais.
- Painel e política: `vitest` em 96 arquivos, 1614 aprovados. Página do link e limpeza
  local: 30 arquivos, 572 aprovados.
- Ruff, `mypy --strict`, ESLint, Prettier e `tsc -b`: limpos.

Com tudo junto:

- `playwright test phase8-data-account phase6-auth-desktop-mobile phase7-legal-and-areas --repeat-each=2`,
  sobre o build de produção e a API com a `0022`: 9 cenários, 18 execuções aprovadas.
  - Conta com senha, em `1440x900` e `390x844`, com e-mail longo: pedir, abrir o link sem
    apagar nada, confirmar, IndexedDB sem dados da conta e login recusado. Painel, diálogo,
    confirmação e sucesso com zero violações no axe, alvos de 44px e nada fora da largura.
  - Conta Google: o mesmo link exclui, e entrar de novo com o mesmo Google cria outra
    conta, vazia.
  - Outra conta aberta no navegador: a do link some; a outra segue logada, com os dados
    locais idênticos.
- `playwright test` de `phase8`, `phase6-auth`, `phase7-legal`, `pwa` e `flashcards`, já
  com as correções das revisões: 15 aprovados. Sair ou excluir a conta e voltar pelo
  Google, no mesmo navegador, falhava antes da correção.
- `make check-web`: 4588 testes, cobertura de 100%. Na primeira rodada, dois testes
  estouraram a espera com a máquina sobrecarregada; isolados e na segunda rodada, passaram
  sem mudança de código.
- `make check` completo: executado pelo hook do próprio commit; o commit só existe
  porque ele passou.
- O primeiro push foi barrado: cobertura de 99,94%, com 4199 testes aprovados. O ramo de
  disputa no `INSERT` de `flashcards/sync.py`, anterior a este PR, só era coberto quando
  dois pedidos se encontravam por sorte. `test_flashcards_concurrency.py` agora força o
  encontro, com a espera confirmada pelo PostgreSQL. O código da sincronização não mudou.

### Ensaio de restauração

Blocos extraídos do próprio `docs/deploy/production.md` e executados no PostgreSQL 18
local, em bancos descartáveis. A parada e a subida dos contêineres foram só impressas.

| Cenário | Resultado |
|---|---|
| Banco atual responde, dump `0022` | 3 contas excluídas voltaram com o dump; a reaplicação apagou as 3 e, na segunda vez, 0 |
| Perda total, registro tirado do dump mais recente | apagou 2; a excluída depois desse dump só saiu quando incluída a partir do log |
| Dump pré-deploy `0021`, banco atual `0022` | apagou 1, depois 0; esquema em `0022` |
| Dump truncado, com o passo do registro repetido por engano | a comparação barrou com `faltam 3`; com o registro certo, `faltam 0` |
| Novo incidente depois de reabrir o tráfego | a retomada se recusou a apagar o banco em uso; nenhuma conta excluída voltou |
| Sessão revogada depois do dump, com banco atual e em perda total | voltou a ser aceita com o dump; o passo novo revogou 3 sessões e apagou 2 tokens, e ela foi recusada; contas e missões intactas |
| Desfazer a restauração | conta excluída no intervalo foi reaplicada; em perda total, recusado |
| Downgrade da `0022` | recusado com registro ou linha do propósito novo; aceito depois da limpeza descrita no runbook |

A listagem dos dumps vencidos foi ensaiada; a remoção (`-delete`), não.

### Reviews do PR

- `/code-review`: 1 importante, o login pelo Google barrado depois de excluir a conta;
  corrigido com teste de ponta a ponta, junto do mesmo defeito na saída comum. 3 menores,
  corrigidos.
- `/security-review`: nada crítico ou alto. 1 médio (exemplo do proxy confiável no guia) e
  3 baixos, corrigidos.
- `/design-critique`: nada de severidade 3 ou 4. De 5 achados de severidade 2, 4
  corrigidos; a ordem dos botões da confirmação segue o design aprovado. Os de severidade
  1 que ficaram estão nas pendências 7 a 10.

## Riscos aceitos

- **Marca antiga de saída:** navegadores que saíram de uma conta Google sem conexão com o
  servidor antes desta versão não guardam o id da sessão. Se o cookie ainda valer, o app
  pode reabrir essa sessão uma vez depois da atualização. Manter o bloqueio impediria
  esses alunos de voltar a entrar pelo Google.
- **Restaurar um dump traz de volta as senhas daquela data**, inclusive as trocadas por
  suspeita de roubo. O guia avisa; não há passo automático.
- **Deadlock raro vira `503`**, sem perda de dados: `revoke_all_sessions` e a limpeza
  de chaves vencidas em `criar_com_chave` não ordenam as linhas que travam.
- **Perda total do banco:** escapam da reaplicação as exclusões feitas depois do dump
  mais recente, no máximo 6 horas. O log cobre o que restar dele.
- **Outros aparelhos** não são limpos a distância. Os dados offline ficam bloqueados em
  até 24 horas. A tela de sucesso e a política dizem isso.
- **Sessão local já vencida:** a capacidade de saída dela fica no navegador, sem dados
  de estudo.
- Repetir um link usado gera outro `account_deleted` no log, com o mesmo `account_id`.
  Contar exclusões pelo log exige ids distintos.
- Se a conta some entre a autenticação e o pedido, a rota responde `202` e nada é
  enviado.
- Uma confirmação que falha com `500` conta no limite por origem.
- Excluir e recriar a conta zera a cota diária de IA do aluno. O limite global continua.

## Pendências

Antes do deploy, cada uma com autorização própria quando mexer em produção:

- **P-fase8-exclusao-1:** conferir `KAIRYAQUEST_AUTH_TRUSTED_PROXY_IPS` em produção. O
  guia mandava confiar em `127.0.0.1` e foi corrigido: o valor é o IP do contêiner `web`,
  que o `compose.prod.yaml` não fixa. Sem ele na lista, todos os alunos dividem um único
  limite por origem, e um anônimo bloqueia as confirmações de exclusão.
- **P-fase8-exclusao-2:** conferir a pasta e o nome dos dumps, que o runbook supõe serem
  `backups/kq-*.dump`, e o espaço em disco: a restauração mantém dois bancos.
- **P-fase8-exclusao-3:** ativar a retenção de 30 dias dos dumps. Sem ela, o prazo de 7
  meses da política é falso, e o PR não pode ir para produção.

No merge:

- **P-fase8-exclusao-4:** a data de revisão da política (`legal.updated`, nos dois
  idiomas) é 11 de dezembro de 2026. Se o merge for em outro dia, ajustar.

Depois:

- **P-fase8-exclusao-5:** `VerifyEmail.tsx` e `PasswordReset.tsx` só leem o token na
  abertura. Um segundo link aberto na mesma aba fica na URL e a tela não muda. A página
  de exclusão já trata isso; as duas não foram alteradas.
- **P-fase8-exclusao-6:** o prazo de 245 dias é uma constante só, mas a comparação está
  escrita em `cleanup.py` e em `deletion_service.py`.
- **P-fase8-exclusao-7:** "Abrir Conta" cai em Perfil, não em Seus dados.
- **P-fase8-exclusao-8:** "Enviar link", no diálogo do pedido, tem o mesmo vermelho da
  exclusão de fato.
- **P-fase8-exclusao-9:** no celular, "Excluindo…" faz o outro botão mudar de linha.
- **P-fase8-exclusao-10:** o e-mail de suporte na mensagem de erro não é um link `mailto:`.
