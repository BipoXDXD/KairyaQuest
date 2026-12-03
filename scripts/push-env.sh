# shellcheck shell=bash
# Biblioteca do scripts/check-push.sh: leva a configuracao de banco do .env do
# repositorio principal para o ambiente do worktree de validacao, e RECUSA o
# push quando ela falta; e isola o gate do push em banco e portas proprios
# (isolar_gate_do_push, no fim do arquivo). O PORQUE de o worktree precisar disso esta no
# check-push.sh, junto da chamada; aqui mora so o mecanismo.
#
# E carregada com "." (source), nao executada: a funcao precisa exportar no
# shell de QUEM a chama, e um processo filho nao exporta nada para o pai. Por
# isso nao tem shebang nem bit de execucao, e nao liga "set -euo pipefail" --
# herda as opcoes de quem a carrega (o check-push.sh e o teste ligam as tres).
#
# Existe como arquivo proprio para ser testada sem disparar push nem criar
# worktree: tests/integration/test_push_env.py chama esta MESMA funcao, com um
# .env temporario, e confere a recusa, a nao-execucao e o valor com "=".

# exportar_env_kairyaquest ARQUIVO_ENV
#
# Lista de PERMISSAO por regex ancorada, e NUNCA "source". Um .env deveria ter
# so pares chave=valor, mas "source" EXECUTA o arquivo: uma linha
# "rm -rf ~" ou "$(curl ...)" que entrasse ali por acidente ou por malicia
# rodaria com o shell de quem empurra, e num hook de push isso passaria
# despercebido. Aqui somente "KAIRYAQUEST_<MAIUSCULAS/DIGITOS/_>=" casa --
# comentario, linha em branco, "export FOO=", nome minusculo e outro prefixo
# simplesmente nao casam -- e nada e executado.
#
# Dois detalhes que quebram uma implementacao ingenua: a divisao e no PRIMEIRO
# "=" (a classe de caracteres do nome nao inclui "=", e uma URL de banco com
# senha contem "="), e aspas envolventes sao removidas, como o python-dotenv
# faz, para o valor chegar ao Settings do mesmo jeito que chega no repositorio
# principal.
#
# Uma variavel JA exportada no ambiente vence a linha do .env. E a mesma
# precedencia do pydantic-settings (ambiente acima do .env), entao o worktree
# se comporta como o repositorio principal se comportaria.
#
# Falha FECHADA, nomeando o que falta. Uma mensagem "configure o .env" sem
# dizer QUAL variavel obriga quem empurra a procurar; e a instrucao concreta
# evita a reacao que a especificacao proibe (tentar "--no-verify" achando que
# o gate esta quebrado).
#
# Isto recusa tambem um push que so DELETA ref, que nao carrega codigo nenhum.
# Aceito de proposito: a alternativa e um segundo caminho de codigo, exercitado
# quase nunca, para relaxar uma guarda -- e uma guarda com excecao que ninguem
# testa e uma guarda que apodrece. Recusar com a instrucao na tela custa um
# comando a quem deleta uma branch.
#
# Retorna 1 na recusa. Quem chama NAO deve envolver a chamada em "||" nem em
# "if": sob "set -e", o retorno nao-zero e o que derruba o push.
exportar_env_kairyaquest() {
  local arquivo_env="$1"
  local raiz linha nome valor faltando
  raiz="$(dirname "$arquivo_env")"

  if [ -f "$arquivo_env" ]; then
    while IFS= read -r linha || [ -n "$linha" ]; do
      linha="${linha%$'\r'}"
      [[ $linha =~ ^(KAIRYAQUEST_[A-Z0-9_]*)=(.*)$ ]] || continue
      nome="${BASH_REMATCH[1]}"
      valor="${BASH_REMATCH[2]}"
      case "$valor" in
        \"*\")
          valor="${valor#\"}"
          valor="${valor%\"}"
          ;;
        \'*\')
          valor="${valor#\'}"
          valor="${valor%\'}"
          ;;
      esac
      if [ -z "${!nome:-}" ]; then
        export "${nome}=${valor}"
      fi
    done <"$arquivo_env"
  fi

  faltando=""
  for nome in KAIRYAQUEST_DATABASE_URL KAIRYAQUEST_TEST_DATABASE_URL; do
    [ -n "${!nome:-}" ] || faltando="${faltando} ${nome}"
  done

  if [ -n "$faltando" ]; then
    echo "!! configuracao ausente: o gate nao pode rodar no worktree de validacao, push rejeitado" >&2
    echo "!! variaveis obrigatorias sem valor:${faltando}" >&2
    echo "!! Settings exige a URL da aplicacao e ConfiguracaoDeTeste exige a URL de teste. O worktree temporario nao herda o .env" >&2
    echo "!! conserte de um dos dois jeitos, no repositorio principal (${raiz}):" >&2
    echo "!!   1. crie o .env a partir do modelo:  cp .env.example .env  (e ajuste o que precisar)" >&2
    echo "!!   2. ou exporte as variaveis no shell que dispara o push" >&2
    echo "!! NAO existe a opcao de pular o check-api: gate cego nao e gate" >&2
    return 1
  fi
}

# ---------------------------------------------------------------------------
# isolar_gate_do_push
# ---------------------------------------------------------------------------
# Pendencia 19. Depois de exportar_env_kairyaquest, o worktree de validacao
# teria o MESMO banco de teste e as MESMAS portas do E2E do worktree que
# empurra -- e um push colidiria com um "make check" rodando ali (o DROP
# SCHEMA de um derruba o E2E do outro; as portas fixas recusam o segundo
# servidor). Esta funcao troca as duas coisas, so no ambiente do gate do push:
#
#  - O banco: o nome de teste de QUEM empurra ganha "_push" antes do "_test"
#    (kairyaquest_test -> kairyaquest_push_test; kairyaquest_gate_test ->
#    kairyaquest_gate_push_test). Continua terminando em "_test", entao a guarda
#    do DROP SCHEMA vale para ele, e cada worktree tem o seu banco de push. O
#    banco nasce sozinho no gate (fixture "engine" da suite pytest).
#
#  - As portas: deslocamento do worktree + FQ_RESERVA_DO_PUSH. A faixa inteira
#    vai de 0 a 49 (o limite do servers.ts e de ConfiguracaoDeTeste); por convencao, 0 a 24
#    e dos worktrees e 25 a 49, do push. O push de um worktree nunca cai no de
#    outro (deslocamentos distintos somados a mesma reserva) nem num worktree.
#
# Recusa -- fechada, com a instrucao -- um banco de teste sem o sufixo "_test"
# (nao ha de onde derivar, e e o erro que a guarda do DROP existe para pegar) e
# um deslocamento fora de 0 a 24. Retorna 1 na recusa; mesma regra de chamada
# de exportar_env_kairyaquest (sem "||" nem "if" em volta).
FQ_RESERVA_DO_PUSH=25

# banco_do_push NOME_DE_TESTE -- imprime o banco do gate do push derivado de
# um banco de teste que termina em "_test" (quem chama confere o sufixo):
# "_push" entra antes do "_test". Fonte unica da regra: o isolar_gate_do_push
# a usa para o push, e o scripts/novo-worktree.sh, para recusar um nome de
# worktree cujo banco colidiria com o banco do push de alguem.
banco_do_push() {
  printf '%s' "${1%_test}_push_test"
}

# branch_do_handoff REF -- imprime o nome da branch que o check-handoff deve
# julgar a partir da ref do push ("refs/heads/x" vira "x"). O gate do push
# roda num worktree DESTACADO, onde "git rev-parse --abbrev-ref HEAD" devolve
# "HEAD": sem este nome, a excecao das branches de consolidacao nunca valeria
# no push, so no CI.
branch_do_handoff() {
  printf '%s' "${1#refs/heads/}"
}

isolar_gate_do_push() {
  local url base consulta nome deslocamento banco_push

  url="${KAIRYAQUEST_TEST_DATABASE_URL:-}"
  # A query vem depois do PRIMEIRO "?", e pode conter "/" e ate "_test": o nome
  # do banco e o ultimo segmento do caminho ANTES dela.
  base="${url%%\?*}"
  consulta="${url:${#base}}"
  nome="${base##*/}"
  if [ "$nome" = "$base" ] || ! [[ $nome =~ ^.+_test$ ]]; then
    echo "!! o banco de teste '${nome}' nao e um nome que termine em _test: nao ha banco proprio para derivar ao gate do push, push rejeitado" >&2
    echo "!! confira KAIRYAQUEST_TEST_DATABASE_URL no .env (ou no ambiente) de quem empurra" >&2
    return 1
  fi

  deslocamento="${KAIRYAQUEST_E2E_PORT_OFFSET:-0}"
  if ! [[ $deslocamento =~ ^[0-9]+$ ]] || ((10#$deslocamento >= FQ_RESERVA_DO_PUSH)); then
    echo "!! KAIRYAQUEST_E2E_PORT_OFFSET='${deslocamento}' fora da faixa dos worktrees: esperado um inteiro de 0 a $((FQ_RESERVA_DO_PUSH - 1)), push rejeitado" >&2
    echo "!! de ${FQ_RESERVA_DO_PUSH} a $((2 * FQ_RESERVA_DO_PUSH - 1)) a faixa e do proprio pre-push (deslocamento do worktree + ${FQ_RESERVA_DO_PUSH}); ver docs/QUALITY.md secao 6" >&2
    return 1
  fi

  banco_push="$(banco_do_push "$nome")"
  export KAIRYAQUEST_TEST_DATABASE_URL="${base%/*}/${banco_push}${consulta}"
  export KAIRYAQUEST_E2E_PORT_OFFSET="$((10#$deslocamento + FQ_RESERVA_DO_PUSH))"
  echo "==> gate do push isolado: banco ${banco_push}, deslocamento das portas do E2E ${KAIRYAQUEST_E2E_PORT_OFFSET}"
}
