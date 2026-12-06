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
KAIRYAQUEST_AUTH_TRUSTED_PROXY_IPS=["127.0.0.1"]

# IA (Groq Free) — opcional; ausência mantém Kairya indisponível com segurança
KAIRYAQUEST_GROQ_API_KEY=
KAIRYAQUEST_AI_USER_DAILY_REQUESTS=60
KAIRYAQUEST_AI_GLOBAL_DAILY_REQUESTS=500
KAIRYAQUEST_AI_USER_DAILY_TOKENS=50000
KAIRYAQUEST_AI_GLOBAL_DAILY_TOKENS=200000
KAIRYAQUEST_AI_GLOBAL_REQUESTS_PER_MINUTE=30
KAIRYAQUEST_AI_GLOBAL_TOKENS_PER_MINUTE=20000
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

# 2. Aplicar migrações Alembic em container efêmero com a mesma imagem da API
docker compose --env-file .env.prod -f compose.prod.yaml run --rm --no-deps api alembic upgrade head

# 3. Subir API e Web/Nginx
docker compose --env-file .env.prod -f compose.prod.yaml up -d --wait api web

# 4. Verificar saúde e headers
curl -fsS http://127.0.0.1:8080/health
curl -fsS http://127.0.0.1:8080/ready
curl -fsSI http://127.0.0.1:8080/ | grep -iE 'content-security-policy|permissions-policy'
curl -fsSI http://127.0.0.1:8080/ready | grep -i 'x-request-id'
```

---

## 6. Observabilidade e Correlação (`X-Request-ID`)

- Toda resposta HTTP (incluindo `4xx` e `500`) recebe e ecoa `X-Request-ID` sanitizado (`^[A-Za-z0-9._-]{1,64}$`; cabeçalhos inválidos ou ausentes recebem UUID4 hex novo).
- A API emite logs JSON em linha única para `stderr` contendo `timestamp`, `level`, `logger`, `message`, `event`, `request_id`, `entry_point` (`http` ou `email_worker`) e campos permitidos (`method`, `path` com template de rota sem query string, `status`, `duration_ms`, `kind`, `outcome`, `reservation_id`).
- Senhas, tokens, cookies, cabeçalho `Authorization`, query strings e e-mails são bloqueados por allowlist estrita no formatador (`core/log.py`).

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

### Restore (emergência)

```bash
docker compose --env-file .env.prod -f compose.prod.yaml stop api web
docker compose --env-file .env.prod -f compose.prod.yaml exec -T postgres \
  pg_restore -U kairyaquest -d kairyaquest --clean --if-exists < backups/<arquivo>.dump
docker compose --env-file .env.prod -f compose.prod.yaml up -d --wait api web
```

---

## 8. Procedimento de Rollback

1. **Antes de qualquer deploy com migração:** tire um `pg_dump -Fc` e registre os digests atuais (`KAIRYAQUEST_API_IMAGE` e `KAIRYAQUEST_WEB_IMAGE`).
2. **Rollback apenas de aplicação (migração compatível):**
   - Restaure os digests anteriores em `.env.prod`.
   - Execute `docker compose --env-file .env.prod -f compose.prod.yaml up -d --wait api web`.
3. **Rollback com reversão de schema (somente se necessário e validado):**
   - Pare `api` e `web`.
   - Execute `alembic downgrade <revisao_anterior>` ou restaure o dump pré-deploy.
   - Suba os digests anteriores e valide `/ready`.
