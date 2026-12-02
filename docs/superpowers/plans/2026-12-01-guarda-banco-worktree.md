# Guardar comandos de banco por worktree — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Follow the isolated writing areas below.

**Goal:** Recusar `db-up`/`db-down` em linked worktree antes de Docker e preservar os comandos no checkout principal.

**Architecture:** Guarda shell específica chamada pelos dois alvos. Identidade obtida dos metadados Git e caminhos canônicos do checkout, sem depender do nome da branch ou da forma de `.git`. O wrapper Docker genérico e o projeto Compose compartilhado mantêm suas responsabilidades.

**Tech Stack:** Bash/Git/Make; testes de subprocesso Python com unittest, Git canário e Docker substituto.

**Spec:** AGENTS.md §2; docs/QUALITY.md “Primeiro uso após clonar”/§6; item “Scripts e Makefile com vários worktrees” da [issue #208](https://github.com/BipoXDXD/KairyaQuest/issues/208). A coordenação selecionou expressamente esta manutenção em 01/12/2026, após triagem, e autorizou a retomada sobre a nova base.

## Base atual e histórico preservado

A integração desta fatia parte de **`7ac2e3417830914b099331cffe65c80912f2f3b9`**, a `main` atual após o merge do PR #246. Worktree final: `.claude/worktrees/guarda-db-integracao`, branch `codex/guarda-db-integracao`. A frente B valida testes/documentação em `.claude/worktrees/guarda-db-validacao`; cada área tem um escritor por vez.

A preparação anterior sobre `80e4c9c64d1863cf1f362129b38d0f4889c5faff`, seus worktrees, patches e evidências permanecem preservados. O RED funcional mostrou os dois comandos alcançando Docker no linked worktree, com o controle do principal permitido. Os 18 testes aprovados nessa etapa são evidência histórica: não aprovam a composição na base atual. Não repetir o RED inalterado; a frente B executará um GREEN pertinente à nova base.

**Checkpoint posterior na base atual:** o registro `checkpoint-M.json` desta preparação conserva uma rodada focada com os 18 testes aprovados em 4,456 s, exit 0, sobre `7ac2e3417830914b099331cffe65c80912f2f3b9`. Esse foco já foi executado; não é uma execução nova desta retomada nem substitui o gate completo. Repeti-lo somente quando uma mudança ou a composição final exigir nova prova.

O `cross-spawn@7.1.2` já está no lock da base atual. **Este incremento não altera `frontend/package-lock.json`**, não reaplica o patch transitivo anterior e não atualiza outras dependências. A reconciliação de A confirmou que Makefile e helper mantêm os bytes congelados da entrega anterior e que o lock não apresenta diff contra a nova base. Nenhuma mudança adicional no código da guarda foi necessária.

## Global Constraints

- Somente GPT 6.1 Sol/XHigh em implementação, coordenação e revisão; dois autores isolados e revisor diferente dos autores.
- Todo código, worktree, plano, log e temporário fica dentro da raiz original. Não modificar o PR #246 integrado nem as fontes/evidências históricas preservadas.
- Nenhum Compose/banco compartilhado real em reprodução; o contrato usa Docker substituto e repositórios canários com isolamento Git/config.
- O `make check` completo é obrigatório antes de commit. Bootstrap, hooks normais e CI exatos continuam obrigatórios nas etapas correspondentes de publicação/prontidão, somente na janela coordenada. Preparação manual não equivale a bootstrap concluído.
- Cobertura de 100%, zero teste ignorado; não tocar docs/HANDOFF.md, hooks, exclusões, limiares ou scanner.
- Nenhuma biblioteca, endpoint, serviço ou alteração de lock nova. O freeze final tem os sete arquivos próprios deste incremento; o lock da base pode ser conferido separadamente como invariante.
- Regra histórica desta preparação: a seleção dos 20 PRs da onda estava fechada e esta guarda era reserva/onda futura; a pausa anterior encerrou a entrega em checkpoint. **Ordem humana vigente: retomar implementação, integração, revisão e focos locais desta manutenção, sem abrir qualquer novo PR, inclusive esta guarda ou follow-ups, até fechar e mesclar todos os PRs existentes.** O gate completo será agendado pelo coordenador depois da liberação formal da janela pesada ocupada pelo StillOn. Nesta retomada dos autores não há bootstrap, gate pesado, commit, push ou merge; a proibição de novo PR permanece após a validação local.
- O antigo `gate-prep` é um checkpoint pendente e não operacional. Não executá-lo nem tratar sua base histórica como atual; suporte de gate pertence ao coordenador em área separada.

## Review Focus

1. Caminhos com espaços/symlink e `.git` arquivo: descobrir o Git real e comparar diretórios canônicos, sem inferir identidade por branch ou layout do arquivo.
2. Git inexistente, consulta falha ou bare: recusar com stderr útil e exit não zero, sem qualquer chamada Docker ou fallback permissivo.
3. Locators herdados de hook: isolar apenas a descoberta Git da guarda e as fixtures canárias. Não limpar o ambiente global do gate ou dos hooks, que precisam manter o índice legítimo.
4. Permitir o checkout principal e seus subdiretórios, inclusive `--separate-git-dir`; não acrescentar exigência de cwd igual ao toplevel. `make -C` já entra na raiz.
5. No principal, preservar argumentos, arquitetura nativa, retorno do Docker e volume. Não ampliar a guarda para usos legítimos do wrapper Docker genérico.
6. Recusa sem alteração de Git comum, índices, HEADs ou sentinelas. Os testes não operam infraestrutura compartilhada real.

## Task 1 — Contrato e documentação (Sol B)

**Files:** `tests/unit/test_db_worktree_guard.py`; `docs/QUALITY.md`; `AGENTS.md`, somente para alinhar `db-up`/`db-down`; `docs/handoff/2026-12-01-guarda-banco-worktree.md`.

**Interface:** Consumir os alvos reais do Makefile e o helper `scripts/check-db-worktree.sh`, sem argumentos. Exit 0 no principal; o helper usa exit 2 nas recusas e mensagem útil em stderr. Make preserva sua semântica própria de erro.

- Reconciliar os testes/documentos com a base atual, preservando o RED histórico e o isolamento de toda operação Git canária.
- Conferir o GREEN de 18 casos já registrado na base atual: principal/linked, ambos os comandos, espaços/symlink, subdiretório, `.git` arquivo legítimo, falha de identidade, ambiente de hook e sentinelas. Não repetir o foco inalterado nesta frente; uma lacuna real exige caso pertinente com RED/GREEN, e a composição final será validada pelo coordenador.
- Conferir argumentos, arquitetura, retorno e ausência de remoção do volume pelo Docker substituto; sem Docker real.
- Registrar comando, contagem e resultado efetivamente observados. O gate/CI completos continuam pendentes até execução autorizada, sem preencher aprovações futuras.

## Task 2 — Reconciliação da guarda (Sol A)

**Files:** `Makefile`; `scripts/check-db-worktree.sh`; este plano. Não editar testes, AGENTS, QUALITY ou handoff da frente B. Não editar o lock já corrigido na base.

- Conferir a composição do Makefile e os bytes do helper contra a entrega anterior; só mudar código se surgir necessidade concreta.
- Preservar a guarda antes de qualquer Docker nos dois alvos e o isolamento restrito às consultas de identidade.
- Atualizar o plano para a base atual, sem reaplicar dependência ou reciclar evidências de outro HEAD.
- Executar somente conferências leves de sintaxe, diff, hashes e metadados protegidos nesta etapa. Congelar patch/manifesto e devolver a escrita ao integrador.

## Task 3 — Integração e validação final (coordenador)

- Integrar a reconciliação A e testes/docs B por transferência explícita, sem escrita simultânea. Conferir o GREEN existente e os sete paths finais; rodar as regressões necessárias sobre a composição final, sem apresentar evidência histórica como execução nova.
- Obter revisão Sol independente de contrato, regressões, segurança e documentação; resolver os achados antes do freeze final.
- Reconfirmar HEAD/base remotos, índice, árvore e hashes; atualizar manifesto e suporte de execução para a base real. Nenhum runner histórico aprova a composição atual.
- Preparar `.env` sintético com banco/offset próprios e realizar bootstrap na janela autorizada; nunca copiar o `.env` real do usuário.
- Executar o gate completo sobre a composição congelada quando a janela coordenada for liberada e preservar o resultado em checkpoint. Commit normal, pre-push de uma ref e CI push/PR pertencem às etapas posteriores autorizadas de publicação, com revisão vinculada aos SHAs/base finais. Sem bypass, skips ou reutilização dos gates do PR #246.
- **Publicação bloqueada pela ordem vigente acima.** Não abrir PR desta guarda; a orientação anterior de um PR `Refs #208` fica histórica e depende de liberação posterior, além de todos os gates/revisões. Preservar o checkout original e os trabalhos pendentes internos.
