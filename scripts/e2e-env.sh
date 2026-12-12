#!/usr/bin/env bash
# Executa o comando recebido com a API apontada para o banco de TESTE e para
# o servidor FALSO do Groq, com a chave ficticia imposta, e com e-mail, push,
# alertas e retencao inertes.
#
# Duas guardas, as duas antes de o comando rodar: o banco precisa ter nome
# terminando em `_test`, e o provedor (KAIRYAQUEST_E2E_GROQ_URL, que o
# playwright.config.ts define) precisa estar em loopback. E a chave da API e
# SEMPRE a ficticia, qualquer que seja a do .env ou a do ambiente.
#
# Por que este script existe: a aplicacao le UMA variavel de banco
# (KAIRYAQUEST_DATABASE_URL, em src/kairyaquest/core/config.py). O E2E precisa
# que essa variavel aponte para kairyaquest_test -- o MESMO banco da suite
# pytest --, e nao para o banco de desenvolvimento que o .env configura.
# Trocar o .env a mao antes de rodar o E2E seria uma etapa manual que alguem
# esquece, e esquece-la nao falharia: o E2E passaria escrevendo missoes de
# teste no banco de desenvolvimento. Por isso o webServer do Playwright chama
# este script em vez de chamar o uvicorn direto.
#
# A URL vem de `ConfiguracaoDeTeste().test_database_url`. Repetir a URL
# aqui criaria uma segunda copia para divergir da primeira -- quem mudasse a
# porta ou o nome do banco no .env mudaria um e esqueceria o outro. O motivo e
# uma fonte so, e nao sigilo: a credencial LOCAL ja esta versionada, de
# proposito, no compose.yaml, no .env.example e no workflow do CI.
set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "uso: scripts/e2e-env.sh <comando> [argumento...]" >&2
  exit 64
fi

# A raiz do repositorio. O `Settings` le o `.env` do diretorio CORRENTE e o
# `uv` procura o `pyproject.toml`; chamado de dentro de frontend/ (que e o
# diretorio do playwright.config.ts), sem este `cd` nao se acha nem um nem
# outro.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# A guarda e a MESMA de `tests/integration/banco_de_teste.exigir_banco_de_teste`
# -- nao uma copia --, compartilhada tambem com a suite pytest e com o
# `make reset-test-db` (C17). Ela confere o alvo contra a configuracao E o
# nome terminado em `_test`; uma KAIRYAQUEST_TEST_DATABASE_URL mal configurada
# apontando para o banco de desenvolvimento e o caso que a segunda condicao
# pega, porque a primeira sozinha aprovaria (a URL bate com a configuracao,
# que e quem esta errada).
#
# Aqui a guarda protege escrita, nao DROP: o E2E cria planos e missoes. Se ela
# recusar, o comando nao roda -- `set -e` derruba o script na propria
# substituicao.
url="$(PYTHONPATH=tests uv run python - <<'PY'
import os
from urllib.parse import urlsplit

from pydantic import ValidationError

from kairyaquest.core.configuracao_de_teste import ConfiguracaoDeTeste
from kairyaquest.core.database import create_engine_from_url
from integration.banco_de_teste import exigir_banco_de_teste

try:
    url = ConfiguracaoDeTeste().test_database_url
except ValidationError as erro:
    raise SystemExit(f"recusando subir a API do E2E: {erro}") from None

engine = create_engine_from_url(url)
try:
    exigir_banco_de_teste(engine)
except RuntimeError as erro:
    raise SystemExit(f"recusando subir a API do E2E: {erro}") from None
finally:
    engine.dispose()

# O provedor da API do E2E tem de ser a MAQUINA LOCAL (o servidor falso).
# Lista de permissao, e nao recusa de um nome. Mesmo com uma chave real posta
# no ambiente ou no .env por engano (ou exportada pelo pre-push), a API do E2E
# nao pode falar com o Groq real, um proxy ou um IP externo. So o HOST vai
# para a mensagem: uma URL com credencial embutida iria inteira para o log.
endereco = os.environ.get("KAIRYAQUEST_E2E_GROQ_URL", "")
host = urlsplit(endereco).hostname
if host not in {"127.0.0.1", "localhost", "::1"}:
    raise SystemExit(
        "recusando subir a API do E2E com o provedor em "
        f"'{host}'; o E2E so fala com o servidor falso em loopback -- "
        "confira KAIRYAQUEST_E2E_GROQ_URL (o playwright.config.ts a define)"
    )

# hide_password=False de proposito: o valor vai para uma variavel de ambiente
# do processo filho, nao para log nem para mensagem de erro.
print(engine.url.render_as_string(hide_password=False))
PY
)"

export KAIRYAQUEST_DATABASE_URL="$url"
# A chave da API do E2E e SEMPRE a ficticia. Uma chave real posta por engano
# chegaria a este ambiente pelo shell, pelo .env (o Settings o le) ou pelo
# pre-push (que exporta toda KAIRYAQUEST_* do .env para o worktree): impor aqui,
# no unico caminho de subida da API do E2E, fecha os tres. O valor nao imita o
# formato de uma chave real.
export KAIRYAQUEST_GROQ_API_KEY="e2e-chave-ficticia"
# O lifespan tambem pode iniciar o consumidor de e-mail, os lembretes por push, os
# alertas e a retencao (que apaga contas), fora dos overrides HTTP. Imponha inercia antes de executar QUALQUER
# comando filho. Valores sinteticos nao vazios impedem env_ignore_empty de
# recuperar segredos do .env. Um futuro fake de e-mail precisa de opt-in
# dedicado no harness, com factory/sender de teste; configuracao externa nunca
# habilita envio aqui.
# BaseSettings compara nomes por lower(): apenas sobrescrever uppercase deixa
# aliases herdados vencerem conforme a ordem. Filtre com a mesma semantica e
# so depois imponha os valores. Python -c preserva stdin; os dois execs mantem
# PID/sinais/exit do comando, sem um supervisor Python/uv sobrevivendo a ele.
runtime_python="$(uv run python -c 'import sys; print(sys.executable)')"
exec "$runtime_python" -c '
import os
import sys

environment = {
    name: value
    for name, value in os.environ.items()
    if not name.lower().startswith((
        "kairyaquest_email_", "kairyaquest_push_", "kairyaquest_alerts_",
        "kairyaquest_retention_", "kairyaquest_contact_",
    ))
}
environment.update({
    "KAIRYAQUEST_EMAIL_ENABLED": "false",
    "KAIRYAQUEST_EMAIL_API_KEY": "e2e-email-disabled",
    "KAIRYAQUEST_EMAIL_FROM": "e2e-disabled@example.org",
    "KAIRYAQUEST_EMAIL_PUBLIC_BASE_URL": "https://example.org",
    "KAIRYAQUEST_EMAIL_DAILY_LIMIT": "0",
    "KAIRYAQUEST_EMAIL_MONTHLY_LIMIT": "0",
    "KAIRYAQUEST_EMAIL_MAX_ATTEMPTS": "3",
    "KAIRYAQUEST_EMAIL_TIMEOUT_SECONDS": "10",
    "KAIRYAQUEST_EMAIL_LEASE_SECONDS": "60",
    "KAIRYAQUEST_PUSH_ENABLED": "false",
    "KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY": "e2e-push-disabled",
    "KAIRYAQUEST_PUSH_CONTACT_URL": "https://example.org",
    "KAIRYAQUEST_ALERTS_ENABLED": "false",
    "KAIRYAQUEST_RETENTION_ENABLED": "false",
    "KAIRYAQUEST_CONTACT_EMAIL": "e2e-disabled@example.org",
})

raw_offset = environment.get("KAIRYAQUEST_E2E_PORT_OFFSET", "")
offset = int(raw_offset) if raw_offset.isdigit() and 0 <= int(raw_offset) <= 49 else 0
auth_defaults = {
    "KAIRYAQUEST_AUTH_PUBLIC_ORIGIN": f"https://127.0.0.1:{5273 + offset}",
    "KAIRYAQUEST_AUTH_CSRF_SECRET": "e2e-synthetic-csrf-secret-only-32chars-01",
    "KAIRYAQUEST_AUTH_ABUSE_SECRET": "e2e-synthetic-abuse-secret-only-32chars-02",
}
for target_key, default_value in auth_defaults.items():
    matching = [
        key for key in tuple(environment) if key.lower() == target_key.lower()
    ]
    chosen = next(
        (environment[key] for key in matching if environment[key].strip()),
        default_value,
    )
    for key in matching:
        del environment[key]
    environment[target_key] = chosen

os.execvpe(sys.argv[1], sys.argv[1:], environment)
' "$@"
