# Guarda dos comandos de banco por worktree

Objetivo: fazer `make db-up` e `make db-down` recusarem linked worktrees
antes de qualquer chamada Docker, preservando o comportamento do checkout
principal. Revisão-base atual: `7ac2e3417830914b099331cffe65c80912f2f3b9`.
O patch original foi preparado sobre
`80e4c9c64d1863cf1f362129b38d0f4889c5faff`; seus recibos permanecem históricos.
Manutenção selecionada expressamente pela coordenação a partir das regras
de isolamento do AGENTS e do item de scripts/Makefile da issue #208; não é
uma ampliação da modalidade da interface.

## Contrato e decisões

Os dois alvos passam primeiro por `scripts/check-db-worktree.sh`, sem
argumentos. A guarda exige um checkout Git e compara os caminhos canônicos
do Git específico e do Git comum: iguais permitem o principal; diferentes
recusam o linked. Erro de descoberta e uso incorreto também recusam, com
exit 2 e orientação em stderr. Não depende da branch nem da forma de `.git`;
um principal com `--separate-git-dir`, caminhos com espaços e aliases por
symlink continuam válidos. Consultar a guarda de um subdiretório do principal
também é válido; isso não altera os caminhos relativos das receitas Make.

Somente os subprocessos de descoberta Git isolam `GIT_*` e configuração
global/system. Make e Docker conservam seu contexto. Depois da guarda,
`db-up` mantém a escolha de arquitetura do wrapper e os argumentos
`compose up -d --wait postgres`; `db-down` mantém `compose down`, sem `-v`.
Erros de Docker continuam sendo erros do alvo.

Não há biblioteca, endpoint, migração ou infraestrutura novos. O patch
original sobre `80e4c9c` incluía a atualização transitiva de `cross-spawn`
para 7.1.2. A base atual já incorpora essa correção pelo PR #246: o lock
permanece sem alteração nesta integração. A instalação e os gates da guarda
ainda precisam de validação própria; a evidência do #246 não os aprova.

## Testes e resultados observados

A retomada após a correção da coordenação reconcilia a preparação congelada
com a base atual. Os worktrees antigos e seus logs não foram reescritos.

`tests/unit/test_db_worktree_guard.py` usa Git e Make reais em canários
descartáveis e substitui somente o comando externo Docker. Copia Makefile,
wrapper e, quando existente, guarda reais. Todas as operações Git das fixtures
recebem ambiente separado de `GIT_*` e das configurações do usuário; HOME
permanece original. Temporários e logs ficam na área interna do executor.

Comando executado com `TMPDIR` interno e `PYTHONDONTWRITEBYTECODE=1`:

```sh
python3 -m unittest discover -s tests/unit -p test_db_worktree_guard.py -v
```

- **RED histórico sobre `80e4c9c`:** 3 testes, 2 falhas funcionais, exit 1. Linked `db-up`
  alcançou `docker info` e `compose up`; linked `db-down` alcançou
  `compose down`. O principal passou. A falta do helper não era a asserção.
- **Primeira ampliação:** 15 testes, 2 subfalhas na fixture que chamava de
  “sem repositório” um diretório ainda pertencente ao Git ancestral do
  projeto. A fixture foi corrigida com uma fronteira de metadados ausentes;
  a regra de permitir subdiretórios legítimos e a produção ficaram intactas.
- **GREEN histórico sobre `80e4c9c`:** 18 testes aprovados em 3,550 s, exit 0. Cobrem
  principal/linked, aliases, `.git` arquivo, subdiretório, bare, Git ausente
  ou falhando, metadados inválidos, erros/arquitetura Docker e ambiente
  equivalente ao hook. Sentinelas, índices/config/refs dos canários e o
  canário alheio permanecem iguais; nenhum daemon real foi consultado.
- Ruff lint, Ruff format em verificação e mypy estrito do arquivo novo:
  aprovados na preparação histórica, usando ferramentas já existentes, sem
  instalação. Até a conferência inicial, seus bytes permaneceram iguais;
  esses checks não foram repetidos naquela etapa nem aprovam a nova base.
- **GREEN focado histórico da retomada sobre `7ac2e341`:** 18 testes
  aprovados em 4,456 s, exit 0, sem alteração de teste, guarda ou Makefile.
  O mesmo contrato foi exercitado no novo caminho de integração com
  `TMPDIR` interno, Git/Make dos canários e somente Docker falso. Nenhum
  daemon, banco, browser ou container real foi iniciado.

Recibos históricos: `.superpowers/sdd/2026-12-01-guarda-banco-worktree/b-tests/`,
com `red-initial.log`, `green-first.log` e `green-final.log`. Recibo da
retomada: `.superpowers/sdd/2026-12-01-guarda-banco-worktree/resume-B/focused-M.log`.
O patch de
produção foi congelado pelo autor A antes do GREEN no worktree do autor B;
testes e documentação têm responsabilidade separada da guarda.

## Limites e pendências

Bootstrap, gate completo, nova revisão independente do delta P2-1, hooks
normais e CI desta fatia estão **pendentes**. A revisão inicial apontou o
P2-1 descrito abaixo e não aprovou a integração. O foco acima não executou
banco, container,
Playwright ou cobertura da aplicação, e não torna um PR pronto.

A guarda previne o caminho usual pelos dois alvos, sem resolver a pendência
do bind relativo do Compose nem impedir Docker chamado diretamente. Nenhum
segredo ou `.env` foi copiado. Não houve commit, push ou merge nesta entrega.
A seleção da onda de 20 PRs foi fechada, e o #246 já integra a base atual.
Esta guarda permanece candidata de reserva/onda futura, sem autorização
para merge fora da onda coordenada; base e HEAD exigem revalidação própria.
Novos PRs ficam bloqueados até fechar e integrar todos os PRs existentes;
nenhum PR desta guarda foi aberto.

## Retomada autorizada em 1º de dezembro

A orientação posterior da coordenação retoma a finalização local desta
manutenção, com dois autores em áreas isoladas, sem liberar abertura de PR.
Um autor fecha Makefile, guarda e plano; o outro confere os casos de erro,
isolamento e documentação. A conferência inicial dos 18 casos não encontrou
o defeito de confinamento de `TMPDIR` posteriormente apontado pela revisão
independente. Sua conclusão de ausência de lacuna fica superada pelo P2-1
e pela correção abaixo. O resultado de 4,456 s acima permanece histórico;
não aprova os novos bytes da fixture nem foi repetido na conferência documental.

A composição dos sete arquivos recebeu os focos registrados abaixo e ainda
precisa de nova revisão independente do delta por outro autor.
O `make check` completo continua obrigatório antes de commit, inclusive para
a documentação, e será agendado após a liberação da janela pesada. Nenhum
resultado parcial aprova hooks, CI ou publicação. A próxima pendência, 130,
permanece em planejamento separado; esta fatia não troca o runner do CI.


## Composição local anterior à correção P2-1

Os sete arquivos foram combinados pelo integrador após devolução explícita
das áreas A/B, ainda sobre `7ac2e3417830914b099331cffe65c80912f2f3b9`.
Uma única nova regressão focada no worktree de integração executou os
18 testes em 4,209 s, exit 0, com Git/Make reais canários e somente Docker
falso. Ruff lint, Ruff format em verificação, mypy estrito do arquivo,
`bash -n` do helper e `git diff --check` foram executados e aprovados.
Log e comandos: `.superpowers/sdd/2026-12-01-guarda-banco-worktree/retomada-20261201/`.
Esta prova focada é histórica e não cobre o P2-1; a execução de 21 casos
abaixo valida a fixture corrigida. Nova revisão integrada e gate completo
permanecem pendentes até seus próprios resultados. O make check será
agendado após transferência
da janela pesada, antes de qualquer commit; nenhum novo PR foi aberto.
A próxima pendência130 recebe planejamento separado, sem mudar o runner.

## Correção P2-1 — confinamento dos temporários

A revisão independente encontrou que `setUp` aceitava um `TMPDIR` externo
antes de criar os canários. O autor B corrigiu exclusivamente a fixture e
suas regressões em `tests/unit/test_db_worktree_guard.py`: o caminho canônico
só pode usar um override dentro da raiz do próprio worktree. Um `TMPDIR`
alheio usa o scratch interno; se o scratch padrão sair da raiz por symlink,
a fixture recusa antes de criar diretórios. Um caminho interno à pasta
original, mas fora deste worktree, também usa o fallback da própria árvore.
Não há caminho pessoal fixo nem nova descoberta Git; o isolamento Git e os
comandos de produção permanecem intactos.

O autor B executou REDs reais: o `TMPDIR` alheio recebia um canário fora do
checkout simulado, e o symlink do scratch padrão não gerava a recusa exigida.
O override interno já passava. Checkout, alheio e symlink foram simulados
inteiramente dentro da pasta original; nenhum teste escreveu em `/tmp` real.
O GREEN confere o destino interno e o snapshot do canário alheio intacto.

**Primeiro GREEN da correção, histórico e atribuído ao autor B:** 21 testes
aprovados em 4,347 s,
exit 0, na mesma base `7ac2e341`: os 18 casos anteriores mais três regressões
de confinamento. Ruff lint, Ruff format em verificação e mypy estrito do
arquivo foram executados novamente e aprovados; o delta também passou na
conferência de whitespace. Comandos e saídas preservados em
`.superpowers/sdd/2026-12-01-guarda-banco-worktree/retomada-20261201/fix-1/`,
incluindo `red.log`, `red-symlink.log`, `green.log` e `static-results.json`.
Esta atualização documental não repetiu os testes.

A conferência de compatibilidade posterior do integrador identificou que
`scripts/novo-worktree.sh` cria `.superpowers/sdd` como symlink para o ledger
do principal. Essa topologia é legítima; o scratch privado da fixture agora
fica em `.superpowers/db-guard-tmp`, fora do `sdd` compartilhado. Um RED
específico comprovou que a primeira correção bloqueava essa topologia.
A regressão de escape por symlink passou a redirecionar `.superpowers`, o
componente realmente usado pelo scratch; continua exigindo recusa antes de
qualquer criação alheia. O teste da topologia legítima exige canário dentro
do próprio checkout e snapshot do ledger alheio intacto.

**GREEN final atribuído ao autor B:** 22 testes aprovados em 4,460 s,
exit 0, após a mudança do scratch: os 18 casos anteriores mais quatro casos
de confinamento/topologia. Ruff lint, Ruff format em verificação e mypy
estrito do arquivo também foram executados e aprovados nessa versão.
Os recibos anteriores não foram sobrescritos; RED e GREEN finais ficam em
`fix-1/ledger-compat/` no mesmo diretório de evidências. Nenhum Docker real,
banco, bootstrap ou gate completo foi executado nessas correções.

O manifesto anterior `312d6764` é histórico. Root deve congelar os bytes
finais, inclusive este handoff, e obter a nova revisão independente antes
do gate completo. Nenhum foco aprova bootstrap, hooks, CI ou publicação.
Novos PRs continuam bloqueados; nenhum PR desta manutenção foi aberto.
