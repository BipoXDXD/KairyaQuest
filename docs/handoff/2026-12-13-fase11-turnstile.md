# 2026-12-13 — Cloudflare Turnstile no cadastro (`wt/fase11-turnstile`)

## Objetivo

Proteger o cadastro de contas (`POST /api/auth/register`) contra envios automatizados com **Cloudflare Turnstile** (**P-fase11-3**), operando em modo **fail-closed**, sem alterações de banco de dados (permanece na migration `0026`), e preservando a experiência acessível em desktop (`1440x900`) e mobile (`390x844`).

## Revisão-base

- `dc336f68` (`main` após PR #274). Nenhuma migration nova (`0026`).

## Decisões (e por quê)

1. **Escopo exclusivo no cadastro (`POST /api/auth/register`):**
   - Resolve a pendência **P-fase11-3** (evitar cadastros em massa consumindo a cota diária de e-mail transacional) sem adicionar fricção em login (`POST /api/auth/login`), recuperação de senha ou fluxo Google OAuth PKCE.
2. **Política fail-closed, ordem das cotas e validação estrita no backend:**
   - `GET /api/auth/providers` expõe `turnstile_site_key` (`string | null`), mantendo `POST /api/auth/register` com `turnstile_token` opcional no schema apenas quando o recurso está desligado em ambiente local/E2E padrão.
   - Com `KAIRYAQUEST_AUTH_TURNSTILE_ENABLED=true`:
     - Primeiro executa `enforce_auth_limits(..., purpose="register")` sem `email` (consumindo apenas `register.origin` para frear flood externo à Cloudflare).
     - Em seguida valida `turnstile_token` (rejeitando `None`, branco, controle C0/DEL/C1 ou `> 2048` chars antes da rede), chama `https://challenges.cloudflare.com/turnstile/v0/siteverify` e exige `success is True`, `action == "register"` e `hostname == auth_public_origin.host` (devolvendo HTTP `403` `code: "turnstile_failed"` em qualquer falha ou erro HTTP/rede, sem criar conta nem intenção de e-mail).
     - Somente após Turnstile aprovado, consome `register.email` (`include_origin=False`), impedindo que terceiros sem token válido esgotem a cota horária por e-mail de outras contas.
   - Repassa `remoteip` derivado apenas via `trusted_client_ip(request, config)` (quando `request.client.host in auth_trusted_proxy_ips`).
   - Cliente HTTP (`HttpxTurnstileClient`) usa `httpx2` com `retries=0`, `trust_env=False`, sem redirecionamento, timeout configurável e logs saneados (`_sanitize_code`) sem segredos, corpo ou tokens.
3. **Widget explícito no frontend + CSP estrita no Nginx:**
   - `TurnstileWidget.tsx` carrega `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` apenas quando `turnstile_site_key !== null`, reaproveitando a única chamada `GET /api/auth/providers` feita pelo `RegisterForm` e compartilhada com `GoogleSignInButton`.
   - Reserva altura mínima (`min-h-16`) com status de carregamento (evitando CLS), associa rótulo via `role="group"` e `aria-labelledby`, mantém `<Button>` de recarga fora de `role="alert"` preservando o foco na seção (`sectionRef.current.focus()`), limpa `<script>` quebrado mesmo se desmontar antes de `load`/`error`, limpa o alerta Turnstile assim que um novo token chega e reseta o widget após cada tentativa.
   - `docker/nginx.conf` e `tests/proxy/probe.py` incluem `https://challenges.cloudflare.com` apenas nas diretivas `script-src`, `connect-src` e `frame-src`.
4. **Isolamento em testes e harness E2E:**
   - `tests/conftest.py` fixa `KAIRYAQUEST_AUTH_TURNSTILE_ENABLED="false"` e `TURNSTILE_VERIFY_URL="http://127.0.0.1:9/siteverify"` na sessão de testes.
   - `LoopbackTurnstileClient` em `tests/integration/auth_do_e2e.py` e `tests/integration/e2e_app.py` deixa o Turnstile desligado por padrão para preservar a bateria E2E existente e expõe `PUT/DELETE /_e2e/turnstile` apenas no harness.

## Alterações principais

- **Backend e configuração:** `.env.example`, `src/kairyaquest/core/config.py`, `src/kairyaquest/main.py`, `src/kairyaquest/modules/users/{auth_errors.py,auth_turnstile.py,auth_schemas.py,auth_dependencies.py,auth_router.py}`.
- **Proxy e CSP:** `docker/nginx.conf`, `tests/proxy/probe.py`.
- **Frontend:** `frontend/src/shared/i18n/messages/{pt-BR.ts,en.ts}`, `frontend/src/features/auth/{api.ts,authUi.ts,TurnstileWidget.tsx,GoogleSignInButton.tsx,RegisterForm.tsx}`.
- **Testes e harness E2E:** `tests/conftest.py`, `tests/unit/{test_config.py,test_auth_config.py,test_auth_turnstile.py}`, `tests/integration/{test_auth_google_oauth.py,test_auth_turnstile.py,auth_do_e2e.py,e2e_app.py}`, `frontend/src/features/auth/{api.test.ts,TurnstileWidget.test.tsx,authComponents.test.tsx}`, `frontend/tests/e2e/{auth.ts,phase11-turnstile.spec.ts}`.
- **Handoff:** `docs/handoff/2026-12-13-fase11-turnstile.md`.

## Revisões independentes

- **Code review, design/WCAG 2.2 AA e segurança:** zero bloqueadores; os achados válidos (ordem das cotas origem vs e-mail em `register()`, filtro estrito de chars de controle C0/DEL/C1, guarda de sessão em `tests/conftest.py`, remoção de `<script>` quebrado no unmount, reserva de altura anti-CLS, limpeza imediata de alerta ao resolver o desafio e retenção de foco ao recarregar) foram todos corrigidos e revalidados antes do commit.

## Comandos e resultados

| Comando | Resultado |
|---|---|
| `TMPDIR=/tmp make check-proxy` | Aprovado (41 verificações no Nginx em contêiner, incluindo CSP da Cloudflare) |
| `TMPDIR=/tmp make check-web` (pós-revisões) | Aprovado (`eslint` 0 warnings, `prettier --check`, `tsc -b`, `vitest`: 291 arquivos / 5820 testes aprovados; 100% linhas, ramificações, funções e instruções) |
| `docker build -f docker/web.Dockerfile -t kairyaquest-web:turnstile-check .` (pós-revisões, imagem removida) | Aprovado (`VITE_API_URL=/api npm run build` em 25,2s) |
| `ruff` + `mypy --strict` + `pytest` direcionado (pós-revisões) | Aprovado (`512` arquivos formatados, `ruff check` limpo, `mypy` limpo em `492` arquivos, `261 passed`, `100%` em `auth_turnstile.py`) |
| `TMPDIR=/tmp make check-api` (pré-revisões; reexecutado no `make check` do commit) | Aprovado (`5789 passed + 56 subtests`, `100.00%` em `10804 stmts, 2122 branches`) |
| `npx playwright test phase11-turnstile.spec.ts phase6-auth-desktop-mobile.spec.ts` (pós-revisões) | Aprovado (`2 passed`, desktop `1440x900` e mobile `390x844`, `axe-core` limpo; bateria completa `436 passed` será revalidada no `make check` do commit) |
| `TMPDIR=/tmp make check-handoff && TMPDIR=/tmp make check-secrets && TMPDIR=/tmp make check-wheel` | Executado antes do commit (ver resultados no gate do commit) |

## Pendências

- **Resolve `P-fase11-3`** do registro `docs/handoff/2026-12-12-fase11.md`.
- Publicação em produção requer apenas criar o widget gerenciado para `kairyaquest.io` e preencher `KAIRYAQUEST_AUTH_TURNSTILE_ENABLED`, `KAIRYAQUEST_AUTH_TURNSTILE_SITE_KEY` e `KAIRYAQUEST_AUTH_TURNSTILE_SECRET_KEY` no deploy.
