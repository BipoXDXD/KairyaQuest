#!/usr/bin/env bash
# db-up/db-down controlam o PostgreSQL compartilhado: so o checkout principal.
set -euo pipefail

recusa() {
  printf '%s\n' "banco: $*; execute db-up/db-down no checkout principal" >&2
  exit 2
}

[ "$#" -eq 0 ] || recusa 'a guarda nao recebe argumentos'

# A descoberta pertence ao cwd real, mesmo quando o chamador veio de um hook.
# O ambiente original de Make/Docker nao muda: so estas consultas sao isoladas.
git_do_checkout() (
  for variavel in "${!GIT_@}"; do
    unset "$variavel"
  done
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_OPTIONAL_LOCKS=0 git "$@"
)

canonico() (
  cd -P -- "$1" 2>/dev/null && pwd -P
)

dentro="$(git_do_checkout rev-parse --is-inside-work-tree 2>/dev/null)" ||
  recusa 'nao foi possivel identificar o worktree Git'
[ "$dentro" = true ] || recusa 'o diretorio nao pertence a um checkout Git'

git_dir="$(git_do_checkout rev-parse --absolute-git-dir 2>/dev/null)" ||
  recusa 'nao foi possivel localizar os metadados Git'
comum="$(git_do_checkout rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" ||
  recusa 'nao foi possivel localizar os metadados Git comuns'
[ -n "$git_dir" ] && [ -n "$comum" ] || recusa 'metadados Git sem caminho'

git_dir="$(canonico "$git_dir")" || recusa 'diretorio Git inacessivel'
comum="$(canonico "$comum")" || recusa 'diretorio Git comum inacessivel'
[ "$git_dir" = "$comum" ] || recusa 'comando recusado em linked worktree'
