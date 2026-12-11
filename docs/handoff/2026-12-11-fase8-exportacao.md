# 2026-12-11 — Fase 8, PR 1 (`wt/fase8-exportacao`): exportação dos dados do aluno

## Objetivo

Dar ao aluno, sem e-mail nem trabalho manual, um arquivo JSON com tudo o que a
conta gravou: aba **Seus dados** em Conta e rota `GET /api/me/export`. A
exclusão da conta fica para o PR 2. Design e plano:
`docs/superpowers/specs/2026-12-11-fase8-dados-e-conta-design.md` e
`docs/superpowers/plans/2026-12-11-fase8-dados-e-conta-plan.md`.

## Revisão-base

- `main` em `80c39f59` (PR #264, Fase 7). Sem migration: o Alembic segue em `0021`.

## Decisões (e por quê)

1. **Toda tabela e coluna é classificada** em `modules/privacy/classification.py`:
   sai no arquivo ou fica fora com motivo. Uma coluna nova sem classificação
   reprova o teste, para o arquivo não ficar incompleto em silêncio.
2. **O arquivo é um retrato coerente:** uma transação `REPEATABLE READ`, com uma
   consulta por tabela. Sessão com transação já aberta é recusada, porque o
   isolamento seria ignorado.
3. **Limite de 3 exportações por hora, só por conta** (`enforce_account_limit`).
   Alunos na mesma rede dividem o IP, e um limite por origem bloquearia a turma.
   As rotas de login e cadastro continuam com os dois limites.
4. **O download vive fora da seção da tela** (`features/auth/accountExport.ts`).
   Trocar de aba ou de área não perde o pedido nem libera um segundo. Ao voltar,
   o botão aparece ocupado, com a explicação ao lado. O estado é por sessão.
5. **O download conta como atividade** (`activity.tryStart`): a atualização do app
   espera ele terminar, mesmo com a aba fechada.
6. **Prazo de 60 s**, contra 20 s de uma leitura comum e abaixo dos 90 s do nginx.
   `requestText` ganhou `timeoutMs` opcional. Prazo esgotado tem texto próprio.
7. **A URL do Blob só é revogada 60 s depois do clique**, também na exportação de
   baralhos. Revogar na mesma tarefa pode perder o arquivo em navegadores que o
   leem depois (suspeita: Safari antigo e PWA no iOS, não reproduzido aqui). Por
   isso mudou a asserção de `DeckImportExportPanel.test.tsx`, que exigia a
   revogação imediata. Se o clique falhar, a URL é revogada na hora.
8. **Offline e atualização do app têm explicações diferentes**, porque `readOnly`
   na página significa atualização em andamento, que também ocorre online.
9. **Nenhuma dependência nova.**

## Alterações principais

- **Backend:** `modules/privacy/{classification,export_service,router}.py`;
  `main.py`; `enforce_account_limit` em `modules/users/auth_dependencies.py`.
- **Frontend:** `features/auth/{accountExport,privacyApi}.ts`,
  `features/auth/DataPrivacySection.tsx`, quinta aba em `pages/AccountPages.tsx`,
  `shared/lib/{downloadFile,attachmentFilename}.ts` (também usados em
  `features/flashcards`), textos em `phase8Privacy.{pt-BR,en}.ts`.
- **Testes:** `test_account_export.py`, `test_account_export_api.py`,
  `test_privacy_classification.py`, a fábrica `conta_completa.py`, os testes
  unitários do frontend e `phase8-data-account.spec.ts`. Em `Pages.test.tsx` e
  `phase7-legal-and-areas.spec.ts`, a tecla `End` passou a chegar em Seus dados.
- **Documentação:** `docs/ARCHITECTURE.md`, design e plano da fase.

## Comandos e resultados

Executados nesta branch antes do commit que traz este arquivo:

- `npx vitest run src/features/auth src/features/flashcards src/shared src/pages src/test src/app`:
  111 arquivos, 1686 testes aprovados.
- `pytest` da exportação, das rotas que usam `enforce_auth_limits`, das fronteiras
  entre módulos, da classificação e dos prazos: 289 aprovados.
- `playwright test phase8-data-account phase7-legal-and-areas phase3-retention-prefs-import`:
  8 aprovados. O cenário novo baixa o arquivo do backend real em `1440x900` e
  `390x844`, confere `schema_version`, e-mail e `account_id`, alvos de 44px,
  nenhum elemento do painel fora da largura e zero violações no axe.
- ESLint, Prettier, `tsc -b`, Ruff e `mypy --strict`: limpos.
- `make check` completo: executado pelo hook do próprio commit; o commit só existe
  se ele aprovar.

Reviews do PR:

- `/code-review`: 1 achado importante (revogação da URL do Blob) e 2 menores (prop
  `account` sem uso e risco do prazo em rede lenta), todos tratados neste commit.
- `/security-review`: sem achados.
- `/design-critique`: sem achado de severidade 3 ou 4 em `1440x900` e `390x844`. O
  de severidade 2 está em Pendências.

## Riscos aceitos

- Um link externo pode disparar o `GET` com a sessão do aluno e gastar uma das
  três tentativas dele. Nenhum dado vaza: quem recebe o arquivo é o próprio aluno.
- O arquivo é montado em memória, no servidor e no navegador, sem medição com
  conta grande.
- O prazo de 60 s também cobre a transferência do corpo, e o nginx não comprime a
  resposta. Uma conta grande em rede lenta pode esgotar o prazo. Não foi medido.

## Pendências

- **P-fase8-exportacao-1:** o `AGENTS.md` (local, fora do Git) lista os módulos do
  backend sem `privacy`. Não foi tocado neste PR; falta incluir.
- **P-fase8-exportacao-2:** exclusão da conta, política de privacidade e prazo dos
  backups entram no PR 2.
- **P-fase8-exportacao-3:** no celular (`390x844`), antes de rolar a página, o botão
  flutuante "Falar com a Kairya" e a barra inferior cobrem parte do botão "Baixar
  meus dados". Rolar resolve. É o comportamento do shell em todas as abas, e não
  nasceu neste PR (revisão de design, severidade 2).
