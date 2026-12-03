# 2026-12-02 — Renomeação integral do repositório para KairyaQuest

- **Revisão-base:** `ab69a7fc` (`origin/main`)
- **Branch:** `wt/rename-kairyaquest`

## Objetivo

Alinhar integralmente código Python, empacotamento, variáveis de ambiente, Docker/Compose, scripts, CI, frontend, testes e documentação ativa ao nome **KairyaQuest** (`kairyaquest` / `KAIRYAQUEST_*`), eliminando ocorrências do identificador anterior do produto e do pacote fora dos registros históricos.

## Decisões

1. **Preservação histórica:** `docs/HANDOFF.md` e os documentos históricos de `docs/handoff/`, `docs/superpowers/specs/` e `docs/superpowers/plans/` anteriores a `2026-12-*` foram mantidos intactos para preservar a rastreabilidade e cumprir `make check-handoff`.
2. **Padronização total nos artefatos ativos:**
   - Código-fonte movido de `src/<pacote_anterior>/` para `src/kairyaquest/`.
   - Empacotamento em `pyproject.toml` (`name = "kairyaquest"`, `packages = ["src/kairyaquest"]`, `source = ["src/kairyaquest"]`) e `uv.lock` regenerado.
   - Prefixo de configuração alterado para `KAIRYAQUEST_` (`src/kairyaquest/core/config.py`), logger padrão para `kairyaquest` (`src/kairyaquest/core/log.py`) e chave de preferência do painel para `kairyaquest.tutor-panel.open` (`frontend/src/features/tutoring/panelPreference.ts`).
   - Serviços, scripts, `.env.example`, `compose.yaml`, `scripts/init-test-db.sql`, `.github/workflows/quality.yml` e `docker/` atualizados para `kairyaquest` / `kairyaquest_local` / `kairyaquest_test`.
3. **Compatibilidade com volumes PostgreSQL locais pré-existentes:** Em máquinas cujo container PostgreSQL compartilhado tenha sido inicializado anteriormente com o usuário legado do banco, recomenda-se manter as credenciais daquele volume no `.env` local não versionado apontando para o banco de teste `kairyaquest_<worktree>_test`, ou recriar o volume local quando oportuno.
4. **Remoção completa nos arquivos ativos:** Até este documento evita repetir o nome legado para manter em zero a busca `git grep -i` fora dos documentos históricos excluídos.

## Alterações

- **Backend e empacotamento:** movimentação do pacote para `src/kairyaquest/`, atualização de todos os imports e filtros de warning, `pyproject.toml`, `uv.lock` e `alembic/`.
- **Infraestrutura, automação e IDE:** `.env.example`, `compose.yaml`, `Makefile`, `docker/api.Dockerfile`, `.github/workflows/quality.yml`, `scripts/`, `.run/` e `.agents/`.
- **Testes e frontend:** atualização de toda a suíte em `tests/` e dos arquivos em `frontend/` (código-fonte, Vitest, Playwright e `frontend/package.json`).
- **Documentação ativa:** `AGENTS.md`, `README.md`, `docs/ARCHITECTURE.md`, `docs/QUALITY.md`, `docs/ART.md`, `docs/AUDIO.md`, `docs/GROQ.md`, `docs/adr/`, `docs/kairya/`, documentos `2026-12-02-*` em `docs/superpowers/` e `docs/handoff/`, além da criação deste handoff.

## Comandos e Resultados

Executados no worktree isolado (`wt/rename-kairyaquest`, deslocamento E2E `22`):

- **`make check` completo (`exit 0`, revisor independente):**
  - `check-handoff`: **aprovado** (`exit 0`) — `docs/HANDOFF.md intocado em relacao a origin/main`.
  - `check-supply-chain-npm`: **aprovado** (`picomatch_backport` + `trivy`).
  - `check-web`: **aprovado** (`exit 0`) — `picomatch_backport.py verify .`, `eslint` (`0` warnings), `prettier --check`, `tsc -b`, `vitest run --coverage` com `140` arquivos / `3008` testes passando e `100%` de cobertura (`Stmts/Branch/Funcs/Lines`).
  - `check-api`: **aprovado** (`exit 0`) — `uv lock --check` (`55 packages`), `ruff check .` (`All checks passed!`), `ruff format --check .` (`264 files already formatted`), `mypy` (`Success: no issues found in 253 source files`), `pytest --cov` (`2702 passed, 54 subtests passed in 311.40s`, `TOTAL 2975 stmts, 0 miss, 558 branch, 0 partial -> 100.00%`).
  - `check-proxy`: **aprovado** (`exit 0`) — `./scripts/check-proxy.sh`.
  - `check-e2e`: **aprovado** (`exit 0`) — `alembic -x test=true upgrade head` (`0001 -> 0012`), `vite build`, `playwright test` + `axe-core` (`290 passed (3.4m)`).
  - `check-secrets`: **aprovado** (`exit 0`) — `.tools/gitleaks` (`~30.25 MB` varridos em `390ms`, `no leaks found`).
  - `check-wheel`: **aprovado** (`exit 0`) — wheel `kairyaquest-0.1.0-py3-none-any.whl` gerado, `4 prompts presentes no wheel`.
- **Auditoria independente somente leitura:** `0` ocorrências residuais do nome legado em todos os arquivos ativos; `docker/api.Dockerfile`, `pyproject.toml`, `scripts/push-env.sh`, `scripts/check-push.sh`, `.github/workflows/quality.yml` e `src/kairyaquest/core/config.py` validados.

## Pendências

- **Nenhuma** pendência de código ou teste neste incremento.
- Na consolidação em `docs/HANDOFF.md`, registrar esta renomeação e verificar eventuais variáveis de ambiente/usuário de banco em ambientes de produção antes de substituir credenciais legadas em `api.env` ou volumes existentes.
- Observação para o commit: caso `.git/info/exclude` ignore `docs/handoff/`, incluir este arquivo com `git add -f docs/handoff/2026-12-02-rename-kairyaquest.md`.
