# Runbook de Produção — KairyaQuest

Este documento descreve a implantação hardened em VPS usando `compose.prod.yaml`, imagens assinadas por digest/SHA no GHCR, terminação TLS na borda (Traefik ou Cloudflare Tunnel), observabilidade JSON e procedimentos de migração, backup e rollback.

---

## 1. Arquitetura e Topologia de Rede

```text
Internet (HTTPS)
  -> Cloudflare (Full Strict TLS + Proxy) ou Traefik (Let's Encrypt TLS)
    -> 127.0.0.1:8080 (serviço `web`, Nginx 1.30.6 non-root `101:101`)
      -> app_edge -> http://api:8000 (FastAPI/Uvicorn non-root `10001:10001`)
        -> db_internal (rede `internal: true`, sem saída externa) -> postgres:18.6-alpine
```

Controles aplicados em `compose.prod.yaml`:
- **Usuários não-root:** `api` roda como `10001:10001` e `web` como `101:101`.
- **Filesystem read-only:** `read_only: true` em `api` e `web`, com `tmpfs` (`noexec,nosuid,nodev`) apenas em `/tmp` e `/var/cache/nginx`.
- **Privilégios mínimos:** `cap_drop: [ALL]` em todos os serviços (`postgres` mantém apenas `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETGID`, `SETUID` exigidos pelo entrypoint) e `no-new-privileges:true`.
- **Isolamento do banco:** nenhuma porta do PostgreSQL é publicada no host; somente `api` compartilha a rede `db_internal` (`internal: true`).
- **Logs estruturados e rotação:** `KAIRYAQUEST_LOG_FORMAT=json` ativo por padrão na imagem e no compose, com driver `json-file` limitado (`max-size`/`max-file`).

---

## 2. Pré-requisitos na VPS

1. Ubuntu 24.04 LTS (ou Debian equivalente) com Docker Engine + Docker Compose v2.
2. Firewall (`ufw`) fechado para tudo exceto SSH (porta customizada/chave) e 80/443 (ou somente SSH se usando Cloudflare Tunnel):
   - A porta `8080` do serviço `web` é vinculada exclusivamente a `127.0.0.1:8080`.
3. Imagens fixadas por digest SHA-256 (nunca `:latest`), publicadas pelo workflow `quality.yml` no GHCR:
   - `ghcr.io/<owner>/kairyaquest-api@sha256:...`
   - `ghcr.io/<owner>/kairyaquest-web@sha256:...`

---

## 3. Configuração de Segredos e `.env.prod`

Crie `.env.prod` com permissão `0600` (nunca versionado no git). Gere segredos independentes de pelo menos 32 bytes:

```bash
openssl rand -hex 32  # KAIRYAQUEST_AUTH_CSRF_SECRET
openssl rand -hex 32  # KAIRYAQUEST_AUTH_ABUSE_SECRET
openssl rand -hex 24  # POSTGRES_PASSWORD
```

Variáveis obrigatórias e recomendadas no `.env.prod`:

```env
POSTGRES_USER=kairyaquest
POSTGRES_DB=kairyaquest
POSTGRES_PASSWORD=<senha-forte-gerada>

KAIRYAQUEST_API_IMAGE=ghcr.io/<owner>/kairyaquest-api@sha256:<digest>
KAIRYAQUEST_WEB_IMAGE=ghcr.io/<owner>/kairyaquest-web@sha256:<digest>

KAIRYAQUEST_DATABASE_URL=postgresql+psycopg://kairyaquest:<senha-forte-gerada>@postgres:5432/kairyaquest
KAIRYAQUEST_DATABASE_POOL_TIMEOUT_SECONDS=10
KAIRYAQUEST_DB_LOCK_TIMEOUT_MS=5000
KAIRYAQUEST_DB_STATEMENT_TIMEOUT_MS=15000
KAIRYAQUEST_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS=60000

KAIRYAQUEST_LOG_LEVEL=INFO
KAIRYAQUEST_LOG_FORMAT=json

# Autenticação e origem pública HTTPS exata (sem barra final ou path)
KAIRYAQUEST_AUTH_PUBLIC_ORIGIN=https://study.seudominio.com
KAIRYAQUEST_AUTH_CSRF_SECRET=<segredo-csrf-32b+>
KAIRYAQUEST_AUTH_ABUSE_SECRET=<segredo-abuse-32b+>
# IP do contêiner `web` na rede app_edge, nunca 127.0.0.1 (seção 4, "IP do proxy confiável")
KAIRYAQUEST_AUTH_TRUSTED_PROXY_IPS=["<ip-do-web>"]

# IA (Groq Free) — opcional; ausência mantém Kairya indisponível com segurança
KAIRYAQUEST_GROQ_API_KEY=
KAIRYAQUEST_AI_USER_DAILY_REQUESTS=60
KAIRYAQUEST_AI_GLOBAL_DAILY_REQUESTS=500
KAIRYAQUEST_AI_USER_DAILY_TOKENS=50000
KAIRYAQUEST_AI_GLOBAL_DAILY_TOKENS=200000
KAIRYAQUEST_AI_GLOBAL_REQUESTS_PER_MINUTE=30
# O limite do modelo no plano gratuito; acima dele a Groq responde 429
KAIRYAQUEST_AI_GLOBAL_TOKENS_PER_MINUTE=8000
KAIRYAQUEST_AI_USER_CONCURRENCY=1
KAIRYAQUEST_AI_GLOBAL_CONCURRENCY=8
KAIRYAQUEST_AI_RESERVED_TTL_SECONDS=120

# E-mail transacional (Resend) — opt-in
KAIRYAQUEST_EMAIL_ENABLED=false
KAIRYAQUEST_EMAIL_API_KEY=
KAIRYAQUEST_EMAIL_FROM=
KAIRYAQUEST_EMAIL_PUBLIC_BASE_URL=
KAIRYAQUEST_EMAIL_DAILY_LIMIT=0
KAIRYAQUEST_EMAIL_MONTHLY_LIMIT=0

# Lembretes por Web Push — opt-in. Ligue só depois de gerar a chave (seção 5)
KAIRYAQUEST_PUSH_ENABLED=false
KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY=
KAIRYAQUEST_PUSH_CONTACT_URL=
```

> [!IMPORTANT]
> `KAIRYAQUEST_AUTH_CSRF_SECRET` e `KAIRYAQUEST_AUTH_ABUSE_SECRET` devem ser distintos e ter no mínimo 32 bytes. `KAIRYAQUEST_AUTH_PUBLIC_ORIGIN` deve ser HTTPS exato (`https://...`), sem caminho, query ou credenciais.

---

## 4. Terminação TLS (Traefik ou Cloudflare)

### Opção A: Traefik no host

Aponte o router HTTPS do Traefik para `http://127.0.0.1:8080`, enviando `X-Forwarded-For` e `X-Forwarded-Proto: https`. Os cookies de sessão usam prefixo `__Host-` com `Secure; HttpOnly; SameSite=Lax`, portanto HTTPS na borda é obrigatório.

### Opção B: Cloudflare (Tunnel ou Proxy)

1. SSL/TLS mode: **Full (strict)**.
2. **Always Use HTTPS** habilitado e HSTS configurado na zona Cloudflare.
3. No Cloudflare Tunnel (`cloudflared`), encaminhe o hostname público para `http://127.0.0.1:8080`.
4. **Não** adicione cache para HTML ou `/api/*` no Cloudflare; o Nginx e a API já emitem `Cache-Control: private, no-store`, e regras de cache agressivas em `/api/*` quebrariam sessões autenticadas.

### IP do proxy confiável

Quem se conecta à API é o contêiner `web`, não o loopback. `KAIRYAQUEST_AUTH_TRUSTED_PROXY_IPS` precisa ter o IP dele na rede `app_edge`. Com outro valor, a API ignora o `X-Forwarded-For` e todos os alunos dividem um só limite por origem: um anônimo consegue bloquear o login e as confirmações de exclusão de todos. A variável só aceita IPs exatos; faixa (CIDR) e `*` são recusados.

1. **Fixe o IP.** O `compose.prod.yaml` do repositório não fixa, e o endereço pode mudar quando o contêiner é recriado. No arquivo do servidor, **substitua** o `networks` de `web` e o `app_edge` do fim do arquivo pelo que segue, com uma sub-rede privada livre. Acrescentar sem tirar o que existe duplica a chave, e o Compose recusa o arquivo. Use um endereço alto dela, para a `api`, que sobe antes, não ocupá-lo:

   ```yaml
   services:
     web:
       networks:
         app_edge:
           ipv4_address: <ip-do-web>
   networks:
     app_edge:
       ipam:
         config:
           - subnet: <sub-rede>
   ```

2. **Confira o IP em uso** e copie-o para `.env.prod`. Depois recrie a API com o `up` da seção 5, passo 3.

   ```bash
   docker inspect -f '{{range .NetworkSettings.Networks}}{{println .IPAddress}}{{end}}' \
     "$(docker compose --env-file .env.prod -f compose.prod.yaml ps -q web)"
   ```

3. **Valide com duas origens.** Erre a senha uma vez pelo Wi-Fi e outra pela rede móvel. Em seguida, conte as origens que a API distinguiu:

   ```bash
   docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
     psql -U kairyaquest -d kairyaquest -At -c "
       SELECT count(DISTINCT key_hash) FROM auth_rate_buckets
        WHERE scope = 'login.origin' AND window_start > now() - interval '10 minutes'"
   ```

   `2` ou mais: as origens têm limites separados. `1`: ainda dividem o mesmo.

O Nginx repassa o `X-Forwarded-For` como chega, e a API usa o último endereço que não esteja na lista. A borda precisa, portanto, pôr o IP do aluno no fim. Se houver dois proxies antes do `web`, confira esse cabeçalho: o último endereço pode ser o de um deles.

### Headers de Segurança Validados no Nginx (`docker/nginx.conf`)

O proxy `web` injeta em todas as respostas (inclusive erros `4xx`/`5xx`):
- `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`
- `Permissions-Policy`: `camera=(), microphone=(), geolocation=(), payment=(), usb=()`
- `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Cache-Control: private, no-store`.

---

## 5. Subida, Migrações e Verificação de Saúde

```bash
# 1. Subir apenas o banco e aguardar healthcheck
docker compose --env-file .env.prod -f compose.prod.yaml up -d --wait postgres

# 2. Aplicar migrações Alembic em container efêmero com a mesma imagem da API.
#    O lock_timeout faz a migração desistir em 5 s, em vez de parar o site, se outra
#    transação segurar uma tabela. Basta repetir o comando. A 0024 tem regra própria, abaixo.
docker compose --env-file .env.prod -f compose.prod.yaml run --rm --no-deps \
  -e PGOPTIONS='-c lock_timeout=5s' api alembic upgrade head

# 3. Subir API e Web/Nginx
docker compose --env-file .env.prod -f compose.prod.yaml up -d --wait api web

# 4. Verificar saúde e headers
curl -fsS http://127.0.0.1:8080/health
curl -fsS http://127.0.0.1:8080/ready
curl -fsSI http://127.0.0.1:8080/ | grep -iE 'content-security-policy|permissions-policy'
curl -fsSI http://127.0.0.1:8080/ready | grep -i 'x-request-id'
```

### Migração `0024`

Confira antes, só com leitura:

```sql
SELECT count(*) FROM missions
WHERE char_length(instructions) > 500 OR char_length(completion_criterion) > 500;
SELECT state, count(*) FROM ai_reservations
WHERE state IN ('dispatching', 'unknown') GROUP BY state;
```

- **A primeira tem de dar `0`.** Com um texto acima de 500 caracteres, a `0024` para antes de alterar qualquer coisa e diz quantas missões precisam ser encurtadas. O mesmo vale ao restaurar um dump antigo (seção 7).
- **Se ela parar no meio por outro motivo,** os limites já podem estar valendo com a revisão na `0023`. Repita o mesmo comando.
- **Migre com `api` e `web` parados e suba a imagem nova em seguida.** Com a API antiga no ar, um texto acima de 500 dá erro de servidor, e não `422`, e o detalhe do erro pode levar o texto do aluno ao log.
- **A segunda conta as vagas de IA presas.** Repita depois da primeira pergunta em produção: as vencidas viram `expired`.

### Lembretes por Web Push

Os comandos usam o `.env.prod` deste guia. Se a sua produção lê outro arquivo de ambiente, troque o nome em todos eles.

A API precisa de saída HTTPS para `fcm.googleapis.com`, `*.push.apple.com`, `updates.push.services.mozilla.com` e `*.notify.windows.com`. Nenhum outro destino é aceito.

**1. Gerar a chave, uma única vez**, com a versão que tem a migração `0023` já no ar. O valor vai direto ao arquivo e não aparece na tela:

```bash
umask 077
grep -q '^KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY=.' .env.prod && echo 'A chave já existe: não gere outra.' || {
  sed -i '/^KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY=$/d' .env.prod
  printf '\n' >> .env.prod
  docker compose --env-file .env.prod -f compose.prod.yaml run --rm --no-deps -T api python -c '
import base64
from cryptography.hazmat.primitives.asymmetric import ec
n = ec.generate_private_key(ec.SECP256R1()).private_numbers().private_value
print("KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY=" + base64.urlsafe_b64encode(n.to_bytes(32, "big")).rstrip(b"=").decode())
' >> .env.prod
}
grep -c '^KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY=.' .env.prod   # esperado: 1
```

Guarde uma cópia no gerenciador de senhas. **Perder ou trocar a chave desliga todos os aparelhos**, e cada aluno precisa ativar de novo.

**2. Ligar.** Defina `KAIRYAQUEST_PUSH_CONTACT_URL` com a origem do site, sem barra final (`https://study.seudominio.com`), e `KAIRYAQUEST_PUSH_ENABLED=true`. Recrie a API e confira a saúde. Com a chave ou o contato inválidos, ela não sobe:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml up -d --wait api
curl -fsS http://127.0.0.1:8080/ready
```

**3. Desligar tudo.** Volte `KAIRYAQUEST_PUSH_ENABLED=false` e recrie a API. Os aparelhos continuam registrados, e a seção Lembretes deixa de aparecer na Conta.

---

## 6. Observabilidade e Correlação (`X-Request-ID`)

- Toda resposta HTTP (incluindo `4xx` e `500`) recebe e ecoa `X-Request-ID` sanitizado (`^[A-Za-z0-9._-]{1,64}$`; cabeçalhos inválidos ou ausentes recebem UUID4 hex novo).
- A API emite logs JSON em linha única para `stderr` contendo `timestamp`, `level`, `logger`, `message`, `event`, `request_id`, `entry_point` (`http`, `email_worker` ou `privacy_cleanup`) e campos permitidos (`method`, `path` com template de rota sem query string, `status`, `duration_ms`, `kind`, `outcome`, `reservation_id`).
- Senhas, tokens, cookies, cabeçalho `Authorization`, query strings e e-mails são bloqueados por allowlist estrita no formatador (`core/log.py`).
- A cada subida da API e depois a cada 24 horas, a limpeza diária apaga os registros de `account_deletions` com mais de 245 dias e os limites de tentativas vencidos. Cada uma das duas limpezas (`kind`: `deletion_records` ou `rate_buckets`) registra `privacy_cleanup_completed`, com a quantidade na mensagem, ou `privacy_cleanup_failed`, com `error_type` e `sqlstate`. Uma falha não derruba a API nem impede a outra limpeza; a próxima rodada tenta de novo.

Inspeção rápida de logs por `request_id`:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml logs --tail=200 api | grep '"request_id":"<id>"'
```

---

## 7. Backup e Restore do PostgreSQL

### Backup lógico consistente

```bash
mkdir -p backups && chmod 700 backups
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  pg_dump -U kairyaquest -Fc kairyaquest > "backups/kq-$(date -u +%Y%m%dT%H%M%SZ).dump"
```

Teste regularmente a restauração em um banco isolado de verificação; nunca confie em backup não restaurado.

### Retenção: 30 dias

Mantenha os dumps por 30 dias. A política de privacidade informa cópias de segurança por até 7 meses (30 dias de dumps, mais as cópias mensais do backup da VPS), e `account_deletions` guarda cada exclusão por 245 dias para cobrir esse prazo. Aumentar a retenção exige rever os três juntos.

Liste o que passou do prazo:

```bash
find backups -maxdepth 1 -name 'kq-*.dump' -mmin +43200 -print
```

Apagar dumps em produção exige autorização do responsável sobre essa lista. Só então repita o comando com `-delete` no lugar de `-print`.

### Restore (emergência)

Um dump antigo traz de volta contas que os alunos já excluíram. Por isso o registro das exclusões sai do banco **antes** da restauração e é reaplicado **antes** de reabrir o tráfego.

- Siga a ordem, um bloco por vez, na mesma sessão de `bash`. Não avance se um bloco falhar ou se a saída não for a descrita.
- Use a imagem atual da API: ela precisa conter a migração `0022` e o comando do passo 6.
- Os passos 2 e 3 rodam **uma vez só**. Para recomeçar depois deles, vá a [Se a restauração falhar](#se-a-restauração-falhar).

**1. Pare a aplicação** e suspenda o agendamento dos dumps até o passo 7.

```bash
docker compose --env-file .env.prod -f compose.prod.yaml stop api web
```

Veja quais bancos existem. Em perda total, ou se o `postgres` estiver fora do ar, suba só ele antes (seção 5, passo 1):

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d postgres -At \
  -c "SELECT datname FROM pg_database WHERE datname LIKE 'kairyaquest%' ORDER BY 1"
```

Use a primeira linha da tabela que servir. Nomes terminados em data já foram postos de lado, e `kairyaquest_registro` é só auxiliar: ignore-os. Em qualquer outra combinação, pare.

| Bancos na lista | O que houve | O que fazer |
|---|---|---|
| `kairyaquest_descartado`, sem `kairyaquest` | O desfazer parou entre os dois `RENAME` | Em [Desfazer a restauração](#desfazer-a-restauração), defina `ANTES` com o nome que está na lista e continue do segundo `RENAME` |
| `kairyaquest_anterior`, com ou sem `kairyaquest` | Uma restauração parou antes de reabrir o tráfego; `kairyaquest` está incompleto | Ponha `kairyaquest_pre_restauracao` de lado, se existir, e vá a [Se a restauração falhar](#se-a-restauração-falhar) |
| `kairyaquest` e `kairyaquest_pre_restauracao` | Uma restauração terminou sem o passo 8; `kairyaquest` é o banco em uso | Ponha o outro de lado e siga para o passo 2 |
| `kairyaquest` e `kairyaquest_descartado` | Uma restauração foi desfeita; `kairyaquest` é o banco em uso | Rode o último bloco do passo 2 com `ORIGEM=kairyaquest_descartado` e os passos 5 e 6, sem a comparação; repetir não faz mal. Se faltar a tabela, ele nunca recebeu tráfego: pule essa parte. Depois ponha o outro de lado e siga para o passo 2 |
| Só `kairyaquest` | Situação normal | Siga para o passo 2 |

Pôr de lado só troca o nome, sem apagar nada:

```bash
NOME=kairyaquest_pre_restauracao  # ou kairyaquest_descartado
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d postgres -v ON_ERROR_STOP=1 \
  -c "ALTER DATABASE $NOME RENAME TO ${NOME}_$(date -u +%Y%m%dt%H%M%Sz)"
```

**2. Salve o registro das exclusões.** Se o banco atual ainda responde, confira nele a versão do esquema, as contas e as exclusões:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d kairyaquest -v ON_ERROR_STOP=1 -At \
  -c 'SELECT version_num FROM alembic_version' \
  -c 'SELECT count(*) FROM user_credentials' \
  -c 'SELECT count(*) FROM account_deletions'
```

Com **zero contas** (segundo número), pare: este não é o banco de produção. Um total muito abaixo do esperado também pede investigação antes de seguir.

Se o banco se perdeu, traga para `backups/` os dumps que estiverem em outra cópia e extraia o registro do **mais novo**, mesmo que vá restaurar outro. A data vem do nome do arquivo, porque copiar muda a do sistema:

```bash
ls -l backups/kq-[0-9]*.dump | tail -n 5
RECENTE="$(ls backups/kq-[0-9]*.dump | tail -n 1)"; echo "mais novo: $RECENTE"
```

Se ele for de mais de 6 horas antes da perda, falta algum: procure antes de seguir.

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  dropdb -U kairyaquest --if-exists kairyaquest_registro
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  createdb -U kairyaquest kairyaquest_registro
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  pg_restore -U kairyaquest -d kairyaquest_registro --exit-on-error \
  --table=alembic_version --table=account_deletions < "$RECENTE"
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d kairyaquest_registro -v ON_ERROR_STOP=1 -At \
  -c 'SELECT version_num FROM alembic_version' \
  -c 'SELECT count(*) FROM account_deletions'
```

Nos dois casos, grave o registro, sempre em um arquivo novo, e anote o nome. A contagem do fim tem de ser igual à de `account_deletions` acima:

```bash
ORIGEM=kairyaquest  # em perda total: kairyaquest_registro
REGISTRO="backups/account_deletions-$(date -u +%Y%m%dT%H%M%SZ).sql"
set -o noclobber
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  pg_dump -U kairyaquest --data-only --inserts --on-conflict-do-nothing \
  --table=account_deletions "$ORIGEM" > "$REGISTRO" && echo "registro salvo em $REGISTRO"
set +o noclobber
grep -c '^INSERT INTO' "$REGISTRO"
```

A falta da tabela (`relation "account_deletions" does not exist` ou `no matching tables were found`) só é aceitável se a consulta mostrou `version_num` **menor que `0022`**: essa origem nunca teve exclusões, e o passo 5 é dispensado. Com `0022` ou maior, ou sem versão, a origem está errada ou incompleta: pare e use outra.

> [!WARNING]
> Em perda total, escapam as exclusões feitas depois do dump mais recente: uma janela de até 6 horas, o intervalo entre os dumps. Procure o evento `account_deleted` nos logs que restarem; o passo 5 mostra como incluir essas contas.

**3. Restaure em um banco vazio.** O banco atual fica de lado, como `kairyaquest_anterior`. Não use `pg_restore --clean` sobre ele: as tabelas criadas depois do dump continuariam lá e o passo 4 falharia.

Os dois bancos vão coexistir. Veja o tamanho do atual e o espaço livre:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d postgres -At \
  -c "SELECT pg_size_pretty(pg_database_size('kairyaquest'))"
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  df -h /var/lib/postgresql
```

Siga só se o espaço livre (`Avail`) for pelo menos o dobro do tamanho do banco. Em perda total o banco atual está vazio: exija 20 vezes o tamanho do dump, que é comprimido. Se faltar, libere espaço fora do PostgreSQL antes de continuar.

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d postgres -v ON_ERROR_STOP=1 \
  -c 'ALTER DATABASE kairyaquest RENAME TO kairyaquest_anterior'
```

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  createdb -U kairyaquest kairyaquest &&
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  pg_restore -U kairyaquest -d kairyaquest --exit-on-error < backups/<arquivo>.dump &&
echo "restaurado"
```

Sem `restaurado` no fim, vá a [Se a restauração falhar](#se-a-restauração-falhar).

**4. Leve o esquema à versão atual.**

```bash
docker compose --env-file .env.prod -f compose.prod.yaml run --rm --no-deps api alembic upgrade head
```

**5. Carregue o registro.** Linhas que o dump já tinha são ignoradas.

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d kairyaquest -v ON_ERROR_STOP=1 --single-transaction \
  < "$REGISTRO"
```

Só em perda total, inclua também cada `account_id` achado nos logs, com o horário do evento:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d kairyaquest -v ON_ERROR_STOP=1 -c "
    INSERT INTO account_deletions (account_id, token_hash, deleted_at)
    VALUES ('<account_id>', 'log:<account_id>', '<timestamp>')
    ON CONFLICT DO NOTHING"
```

Confira o total. Ele não pode ser menor que a contagem do passo 2:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d kairyaquest -v ON_ERROR_STOP=1 -At \
  -c 'SELECT count(*) FROM account_deletions'
```

**6. Reaplique as exclusões e encerre as sessões.** O comando imprime só quantas contas apagou. Se falhar, corrija a causa e rode de novo: ele continua de onde parou.

```bash
docker compose --env-file .env.prod -f compose.prod.yaml run --rm --no-deps api \
  python -m kairyaquest.modules.privacy.reapply
```

Rode uma segunda vez e confira que a saída é `0`. Isso não prova que o registro estava completo; quem prova é a comparação com o banco anterior:

```bash
(
  set -e
  ANTES=kairyaquest_anterior  # no passo 8: kairyaquest_pre_restauracao
  registros() {
    docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
      psql -U kairyaquest -d "$1" -v ON_ERROR_STOP=1 -At -c "
        SELECT account_id FROM account_deletions
         WHERE deleted_at > now() - interval '244 days'"
  }
  anterior="$(registros "$ANTES")"
  novo="$(registros kairyaquest)"
  faltam="$(LC_ALL=C comm -23 \
    <(printf '%s\n' "$anterior" | sed '/^$/d' | LC_ALL=C sort) \
    <(printf '%s\n' "$novo" | sed '/^$/d' | LC_ALL=C sort))"
  printf 'faltam %s\n' "$(printf '%s' "$faltam" | grep -c . || true)"
)
```

Só continue com `faltam 0`. Com outro número, rode o último bloco do passo 2 com `ORIGEM=kairyaquest_anterior` e repita os passos 5 e 6. Se o bloco der erro porque `kairyaquest_anterior` não tem a tabela, a comparação não se aplica em dois casos: perda total, em que ele é o banco vazio da subida e vale a contagem do passo 5; ou versão menor que `0022`, conferida no passo 2. Registros com mais de 244 dias ficam de fora porque a limpeza diária pode já tê-los apagado.

Por último, sempre, inclusive em perda total, revogue todas as sessões e apague todos os links enviados por e-mail. O dump traz os dois como eram: uma sessão encerrada depois dele voltaria a valer.

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d kairyaquest -v ON_ERROR_STOP=1 --single-transaction -At \
  -c 'UPDATE auth_sessions SET revoked_at = now() WHERE revoked_at IS NULL' \
  -c 'DELETE FROM auth_tokens' \
  -c 'SELECT (SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL),
             (SELECT count(*) FROM auth_tokens)'
```

Só continue se a última linha for `0|0`. Todos os alunos entram de novo, e os links pendentes de verificação, de nova senha e de exclusão deixam de valer: quem precisar pede outro. As senhas também voltam a ser as do dump.

**7. Reabra o tráfego** e reative o agendamento dos dumps. O banco anterior muda de nome antes: enquanto `kairyaquest_anterior` existir, `kairyaquest` ainda não recebeu gravações e pode ser refeito; depois daqui, não.

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d postgres -v ON_ERROR_STOP=1 \
  -c 'ALTER DATABASE kairyaquest_anterior RENAME TO kairyaquest_pre_restauracao' &&
docker compose --env-file .env.prod -f compose.prod.yaml up -d --wait api web
```

Se só o `up` falhar, repita só ele.

**8. Apague o banco anterior**, depois de validar `/ready` e o acesso. Esta etapa não tem volta. Repita antes a comparação do passo 6, com `ANTES=kairyaquest_pre_restauracao`, e só continue com `faltam 0` ou em uma das duas exceções descritas lá. Faça o mesmo com os bancos postos de lado no passo 1 e apague também os outros arquivos `backups/account_deletions-*.sql`.

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  dropdb -U kairyaquest kairyaquest_pre_restauracao
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  dropdb -U kairyaquest --if-exists kairyaquest_registro
rm "$REGISTRO"
```

#### Se a restauração falhar

Se foi o `RENAME` que falhou, nada mudou: corrija a causa (em geral, uma conexão aberta) e rode-o de novo.

Se a falha veio depois dele, o banco de antes está inteiro em `kairyaquest_anterior`. **Não repita o passo 2 nem o `RENAME`:** até o passo 7, `kairyaquest` é o banco novo, vazio ou incompleto, e um registro tirado dele deixaria contas excluídas voltarem. Apague só o banco novo e restaure outra vez. O bloco se recusa a apagar se `kairyaquest_anterior` não existir, como acontece depois do passo 7:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d kairyaquest_anterior -At -c 'SELECT current_database()' &&
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  dropdb -U kairyaquest --if-exists kairyaquest &&
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  createdb -U kairyaquest kairyaquest &&
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  pg_restore -U kairyaquest -d kairyaquest --exit-on-error < backups/<arquivo>.dump &&
echo "restaurado"
```

Continue do passo 4, com o mesmo `$REGISTRO`. Em outra sessão, defina a variável de novo com o nome anotado. Se ele se perdeu ou há dúvida, rode só o último bloco do passo 2 com `ORIGEM=kairyaquest_anterior` (em perda total, `kairyaquest_registro`).

#### Desfazer a restauração

Possível só antes do passo 8, e **não se aplica em perda total**: o banco anterior está vazio, e o bloco se recusa a trocá-lo. O banco restaurado sai do caminho como `kairyaquest_descartado` e o anterior volta ao nome original.

> [!WARNING]
> Depois do passo 7, desfazer perde tudo o que os alunos gravaram desde a reabertura, e as contas excluídas nesse intervalo voltam. Nesse caso, pare `api` e `web` (passo 1) e rode antes o último bloco do passo 2 com `ORIGEM=kairyaquest`. Só continue com `registro salvo`.

```bash
ANTES=kairyaquest_pre_restauracao  # antes do passo 7: kairyaquest_anterior
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d "$ANTES" -v ON_ERROR_STOP=1 -At \
  -c 'SELECT count(*) FROM user_credentials' | grep -x '[1-9][0-9]*' &&
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d postgres -v ON_ERROR_STOP=1 \
  -c 'ALTER DATABASE kairyaquest RENAME TO kairyaquest_descartado'
```

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d postgres -v ON_ERROR_STOP=1 \
  -c "ALTER DATABASE $ANTES RENAME TO kairyaquest"
```

Depois do passo 7, rode os passos 5 e 6, sem a comparação; se o registro se perdeu, gere outro com `ORIGEM=kairyaquest_descartado`. Suba `api` e `web` só com o `up` do passo 7, valide e apague o banco descartado:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  dropdb -U kairyaquest kairyaquest_descartado
```

---

## 8. Procedimento de Rollback

1. **Antes de qualquer deploy com migração:** tire um `pg_dump -Fc` e registre os digests atuais (`KAIRYAQUEST_API_IMAGE` e `KAIRYAQUEST_WEB_IMAGE`).
2. **Rollback apenas de aplicação (migração compatível):**
   - Se a imagem anterior não conhece a exclusão de conta (anterior à migração `0022`), cancele antes os e-mails de exclusão ainda não enviados, como descrito abaixo.
   - Se a imagem anterior não conhece o estado `expired` (anterior à migração `0024`), execute antes "Voltar da `0024`", no fim desta seção. Sem isso, a API quebra ao ler uma reserva vencida.
   - Restaure os digests anteriores em `.env.prod`.
   - Execute `docker compose --env-file .env.prod -f compose.prod.yaml up -d --wait api web`.
3. **Rollback com reversão de schema (somente se necessário e validado):**
   - Pare `api` e `web`.
   - Execute `alembic downgrade <revisao_anterior>` com a imagem atual, ou restaure o dump pré-deploy.
   - Restaurar um dump, mesmo o pré-deploy, segue a seção 7 inteira, com a imagem atual da API. Depois do passo 6, prepare a imagem anterior como no item 2, mas reabra pelo passo 7, nunca só com o `up`; o esquema fica na versão atual.
   - A `0022`, a `0023` e a `0024` têm regra própria, descrita abaixo.
   - Suba os digests anteriores e valide `/ready`.

### Cancelar os e-mails de exclusão antes de voltar a imagem

O consumidor de e-mail anterior à `0022` não conhece o propósito `account_deletion`: pararia na primeira intenção desse tipo e seguraria todos os e-mails, inclusive os de redefinição de senha. Pare a API antes, para que nenhuma intenção nova apareça:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml stop api web
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d kairyaquest -v ON_ERROR_STOP=1 -c "
    UPDATE email_intentions
       SET state = 'cancelled', lease_id = NULL, lease_expires_at = NULL
     WHERE purpose = 'account_deletion' AND state IN ('pending', 'sending')"
```

Quem pediu a exclusão e não recebeu o link precisa pedir de novo quando a versão nova voltar.

### Downgrade da `0022`

A migração recusa o downgrade se houver:

- qualquer registro em `account_deletions`. Nesse caso, não faça o downgrade nem apague os registros: sem eles, restaurar um backup traria as contas excluídas de volta. Volte só a aplicação (item 2);
- qualquer linha com o propósito `account_deletion` em `email_intentions` ou `auth_tokens`, em qualquer estado, inclusive cancelada, enviada, usada ou vencida. Cancelar as intenções, como acima, não basta.

Confira os três totais, com `api` e `web` parados:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d kairyaquest -v ON_ERROR_STOP=1 -At \
  -c 'SELECT count(*) FROM account_deletions' \
  -c "SELECT count(*) FROM email_intentions WHERE purpose = 'account_deletion'" \
  -c "SELECT count(*) FROM auth_tokens WHERE purpose = 'account_deletion'"
```

Só com o primeiro em `0`, apague as linhas das outras duas tabelas e faça o downgrade. Os links de exclusão já enviados deixam de funcionar:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d kairyaquest -v ON_ERROR_STOP=1 --single-transaction \
  -c "DELETE FROM email_intentions WHERE purpose = 'account_deletion'" \
  -c "DELETE FROM auth_tokens WHERE purpose = 'account_deletion'"
docker compose --env-file .env.prod -f compose.prod.yaml run --rm --no-deps api alembic downgrade 0021
```

### Downgrade da `0023`

Prefira voltar só a aplicação (item 2). A imagem anterior ignora `reminder_settings` e `push_subscriptions`, nenhum lembrete sai, e excluir uma conta continua apagando as linhas dela.

A migração recusa o downgrade se alguma das duas tabelas tiver linhas. Apagá-las obriga todos os alunos a ativar os lembretes de novo e exige autorização própria. Com `api` e `web` parados:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d kairyaquest -v ON_ERROR_STOP=1 --single-transaction \
  -c 'DELETE FROM push_subscriptions' \
  -c 'DELETE FROM reminder_settings'
docker compose --env-file .env.prod -f compose.prod.yaml run --rm --no-deps api alembic downgrade 0022
```

### Voltar da `0024`

A imagem anterior não lê o estado `expired`. Para voltar **só a aplicação**, pare a API e troque o rótulo antes de subir a imagem antiga:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml stop api web
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  psql -U kairyaquest -d kairyaquest -v ON_ERROR_STOP=1 \
  -c "UPDATE ai_reservations SET state = 'failed' WHERE state = 'expired'"
```

Para voltar **também o esquema**, mantenha `api` e `web` parados. O downgrade faz essa troca sozinho, sem perder os tokens contados:

```bash
docker compose --env-file .env.prod -f compose.prod.yaml run --rm --no-deps api alembic downgrade 0023
```
