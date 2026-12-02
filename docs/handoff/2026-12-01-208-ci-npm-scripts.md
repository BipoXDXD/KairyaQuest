# #208 — scripts automáticos na instalação npm do CI

Revisão-base: `7ac2e3417830914b099331cffe65c80912f2f3b9`.

## Objetivo e escopo

Tratar a pendência de manutenção da #208, item 314: os passos de instalação
npm dos jobs `check-web` e `check-e2e` não explicitam a supressão de scripts
automáticos. A fatia selecionada alinha esses dois passos ao comando já usado
pelo job de supply chain e pelo build da imagem web.

## Decisões

- Usar `npm ci --ignore-scripts --no-audit --no-fund` nos dois passos.
  As opções se aplicam à instalação, sem configuração global de npm.
- `--ignore-scripts` suprime scripts automáticos. Comandos explícitos como
  `npm run build` continuam executando o script pedido; sob essa opção,
  seus pre/post seriam suprimidos. A opção nesta fatia fica somente no
  comando `npm ci`, preservando as chamadas posteriores.
  Fonte: [npm 12 — ignore-scripts](https://docs.npmjs.com/cli/v12/commands/npm-ci/#ignore-scripts).
- `--no-audit` evita o envio de auditoria por aquela chamada e `--no-fund`
  retira a mensagem de financiamento. O scanner obrigatório do alvo
  `check-supply-chain-npm` continua independente.
  Fontes: [audit](https://docs.npmjs.com/cli/v12/commands/npm-ci/#audit) e
  [fund](https://docs.npmjs.com/cli/v12/commands/npm-ci/#fund).
- O lock atual contém `hasInstallScript` em `fsevents@2.3.3`, opcional e
  restrito a Darwin. Essa evidência corrige a premissa histórica de lock
  sem scripts; a fatia não introduz allowlist de dependências.
- O npm local consultado foi `12.2.3`, cuja política também inclui
  `allowScripts`. O workflow configura Node `24`; a versão exata do npm
  no runner não foi verificada. Ausência da flag não prova exploração.

## Alterações e evidências

- Os dois passos de instalação agora usam
  `npm ci --ignore-scripts --no-audit --no-fund`. O delta do workflow
  contém somente essas duas linhas; os 12 jobs foram preservados.
- O teste contratual integrado lê o YAML e os argumentos dos dois passos
  nominais, exigindo diretório `frontend` e o comando canônico. Comentário,
  echo, heredoc, flag falsa ou de outro comando não aprovam a instalação.
  Ausência, duplicidade, tipos errados e formas não suportadas reprovam.
- O loader seguro já integra o pre-commit do grupo dev, travado no lock.
  Reutilizá-lo evita acrescentar pacote ou ler YAML por substring. Como
  esse pacote não publica stubs, a fronteira usa importlib da biblioteca
  padrão com `Callable[[str], object]` e valida a estrutura retornada;
  não foi adicionado type-ignore nem alterada a configuração do mypy.
- A leitura aceita somente a forma estática prevista: regex pequena antes
  de shlex, flags literais e continuação entre argumentos. CR decodificado
  é recusado; filtros removem apenas espaço/tab e separam apenas LF. O
  loader normaliza legitimamente CRLF físico do YAML, coberto por um
  positivo próprio. Isso não é um interpretador geral de Bash nem prova
  comandos indiretos ou outros jobs.
- A inspeção inicial confirmou a branch `codex/ci-npm-scripts` na
  revisão-base acima, sem alterações, e `run: npm ci` nas linhas 66 e 172.

## Validação e limites atuais

- RED observado na entrega do autor de testes: `python -B -m pytest
  tests/unit/test_npm_ci_workflow.py -q --trace-config`, com diretórios
  temporários/cache e JUnit internos. Resultado atribuído a B: 34 casos,
  32 aprovados e duas falhas por falta de `--ignore-scripts` nos jobs
  `check-web`/`check-e2e`; zero erros ou testes ignorados. O YAML antes e
  depois dessa execução tinha SHA-256
  `d79fb5a16b299306c684cc5fb9659a8fc79b5d41543fe640185a5d7dff2bd1c5`.
- Essa primeira rodada é histórica. Após contraprovas léxicas, Ruff,
  formatação e mypy, o RED do teste final teve **39 aprovados e duas
  falhas dos jobs**, zero erros/skips, contra o mesmo YAML sem flags.
- Depois da transferência controlada de A, B executou o mesmo teste:
  **41 aprovados**, zero falhas/erros/skips e stderr vazio. Teste e YAML
  tiveram hashes idênticos antes/depois; o teste não mudou entre esse
  RED final e o GREEN. Só o conftest comum, sem banco, foi carregado.
- Contraprovas preservadas recusam falsas aprovações por comentário
  colado, continuação dentro de aspas ou após comentário e separadores
  decodificados CR/NEL. O coordenador também reproduziu a diferença
  CRLF com shell controlado, função npm falsa e PATH vazio; nenhum npm
  real foi executado. Após a correção, a mesma entrada foi recusada.
- Ruff, format-check e mypy do teste final: aprovados por B. O coordenador
  integrou por cópia conferida dos bytes, sem repetir o foco. Artefatos
  autorais e recibos preservam as rodadas anteriores separadamente.
- A verificou o delta das duas linhas e os hashes dos arquivos preservados;
  não executou teste nem instalação npm.
- `make check`, hooks e CI: não executados nesta entrega A.
- Docker Alpine/musl já usa as flags; isso não comprova compatibilidade
  dos binários opcionais com o runner Ubuntu/glibc. A instalação limpa e
  os gates existentes no head/base finais continuam necessários.
- O bootstrap local continua usando a receita existente do Makefile;
  esta fatia cobre os dois passos do CI e não declara esse resíduo resolvido.
- Nenhuma dependência, endpoint ou infraestrutura nova é necessária.
- Revisão independente e `make check` completo permanecem pendentes;
  um contrato de argumentos não comprova instalação/build no Linux.
  Nenhum commit, push, PR ou merge foi feito. A ordem vigente proíbe
  abrir novo PR, mesmo após zerar a fila, sem nova ordem direta.
