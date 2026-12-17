.DEFAULT_GOAL := help
# O pytest e o Playwright compartilham o banco de teste. Serialize uma
# invocacao do Make mesmo quando -j vier de MAKEFLAGS.
.NOTPARALLEL:
.PHONY: help bootstrap check check-handoff check-hooks check-supply-chain-npm check-web check-api check-proxy check-e2e check-secrets check-wheel format db-up db-down migrate migrate-test reset-test-db

WEB := frontend

# Diretorio das ferramentas baixadas por scripts/. FQ_TOOLS_DIR (absoluto)
# sobrescreve, para o scripts/check-push.sh compartilhar o cache do
# repositorio principal com os worktrees temporarios do pre-push. O binario
# compartilhado continua sendo verificado pelo proprio hash SHA-256 em
# scripts/install-gitleaks.sh.
TOOLS := $(if $(FQ_TOOLS_DIR),$(FQ_TOOLS_DIR),.tools)

help: ## Lista os alvos disponíveis
# O `0-9` na classe de caracteres nao e enfeite: sem ele o `check-e2e` -- o
# unico alvo com digito no nome -- some do `make help`, e um alvo que nao
# aparece na ajuda e um alvo que ninguem descobre.
	@grep -E '^[a-zA-Z0-9_-]+:.*?## ' $(MAKEFILE_LIST) \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

bootstrap: ## Instala as dependencias dos dois ecossistemas
	cd $(WEB) && npm ci
# O navegador do check-e2e. Sem esta linha, um clone novo seguiria o roteiro do
# AGENTS.md (bootstrap, hooks, check) e reprovaria no check-e2e com
# "Executable doesn't exist" -- uma dependencia que nada instala. O binario vai
# para o cache do usuario (fora do repositorio), entao a segunda execucao e
# quase instantanea, inclusive no worktree do pre-push.
#
# SEM `--with-deps` de proposito: o installDeps() do Playwright so trata win32
# e linux, e em darwin ele e no-op (quando nao pede sudo). Quem passa
# `--with-deps` e o job do CI, que roda em ubuntu-24.04 -- e la ele tem
# efeito.
	cd $(WEB) && npx playwright install chromium
	uv sync --locked
	./scripts/install-gitleaks.sh

check: check-handoff check-supply-chain-npm check-web check-api check-proxy check-e2e check-secrets check-wheel ## Gate completo. E o que os hooks e o CI executam.

check-supply-chain-npm: ## Verifica o lock npm, o backport instalado e os HIGH/CRITICAL
	./scripts/check-supply-chain-npm.sh

check-web: ## ESLint, Prettier, TypeScript e testes do frontend
	python3 scripts/picomatch_backport.py verify .
	cd $(WEB) && npm run lint
	cd $(WEB) && npm run format:check
	cd $(WEB) && npm run typecheck
	cd $(WEB) && npm run test:coverage

check-api: ## Ruff, mypy e pytest com cobertura no backend
# PRIMEIRA receita do alvo, e nao a ultima: um lock defasado significa que as
# versoes que as linhas seguintes verificam podem nao ser as versoes
# declaradas. Nao faz sentido gastar o pytest inteiro para so depois descobrir
# que ele rodou contra o ambiente errado.
#
# `uv lock --check` COMPARA, nao sincroniza: reprova com "The lockfile at
# `uv.lock` needs to be updated" e nao escreve nada. Ate aqui a validacao do
# lock so acontecia no `make bootstrap` (`uv sync --locked`) e no preparo dos
# jobs do CI -- ou seja, quem roda `make check` num clone ja preparado nao
# recebia aviso nenhum, e o `docs/QUALITY.md` §4 prometeu essa validacao
# DENTRO do alvo.
#
# A sincronizacao geral npm continua no npm ci do bootstrap e do CI.
# O check-web confere o lock especifico e o backport instalado antes dos testes.
# Tanto a paridade quanto essa distincao estao no docs/QUALITY.md.
	uv lock --check
	uv run ruff check .
	uv run ruff format --check .
# alembic/ entra no mypy junto com src e tests: o env.py resolve a URL do
# banco e as migracoes escrevem DDL -- codigo onde um erro de tipo custa
# dados, nao um traceback. O Ruff ja o cobria via `ruff check .`; deixar o
# mypy de fora era a unica assimetria.
	uv run mypy src tests alembic scripts/verify_image_platforms.py scripts/promote_images.py scripts/check_wheel.py scripts/turntable_params.py scripts/varrer_traces.py scripts/picomatch_backport.py media-studio/scripts/media_common.py media-studio/scripts/gen_images.py media-studio/scripts/gen_video_omni.py media-studio/scripts/run_batch_manifest.py media-studio/scripts/qa_media.py
	uv run pytest --cov --cov-report=term-missing --cov-report=html --cov-report=xml

check-proxy: ## Testa a autenticacao HTTP e as rotas de saude no Nginx em containers
	./scripts/check-proxy.sh

# `reset-test-db` e PRE-REQUISITO, e nao `migrate-test`: desde o Incremento B
# o E2E semeia um plano semanal, que e unico por semana -- sem esquema limpo,
# o segundo `make check-e2e` seguido reprovaria com 409 (spec do ciclo, C17).
#
# `VITE_API_URL=/api` na propria linha do build porque o valor e embutido no
# BUNDLE, em tempo de build (o `vite preview` serve o que o build produziu; ler
# a variavel depois seria tarde). O `frontend/.env` nao serve aqui: ele e
# ignorado pelo git, entao nao existe em clone novo nem no CI -- e o cliente
# HTTP recusa carregar sem a variavel, de proposito.
#
# O deslocamento das portas (KAIRYAQUEST_E2E_PORT_OFFSET, pendencia 19) chega ao
# Playwright por esta receita, e SO ele: o `servers.ts` le a variavel do
# ambiente do processo, e o Node nao le o `.env`. Quem resolve o valor e o
# `ConfiguracaoDeTeste`: le o ambiente antes do `.env` e valida a faixa de
# 0 a 49. A receita repassa apenas esse campo; nenhuma outra linha do
# `.env` vai para o ambiente do Playwright. A atribuicao fica SOZINHA antes do
# `&&`: numa atribuicao isolada, a falha da substituicao derruba a receita;
# prefixada ao comando (`VAR=$$(...) npx ...`), ela seria ignorada e o E2E
# subiria com deslocamento vazio -- as portas de outro worktree.
check-e2e: reset-test-db ## Build e testes ponta a ponta com Playwright e axe-core
	python3 scripts/picomatch_backport.py verify .
	cd $(WEB) && VITE_API_URL=/api npm run build
	deslocamento="$$(uv run python -c 'from kairyaquest.core.configuracao_de_teste import ConfiguracaoDeTeste; print(ConfiguracaoDeTeste().e2e_port_offset)')" \
		&& cd $(WEB) && KAIRYAQUEST_E2E_PORT_OFFSET="$$deslocamento" npx playwright test

# Desde a pendencia 19 o banco de teste e POR WORKTREE (o nome vem do .env), e
# por isso o primeiro passo tambem CRIA o banco se ele ainda nao existir -- atras
# da mesma guarda de nome do DROP SCHEMA (tests/integration/banco_de_teste.py).
reset-test-db: ## DESTRUTIVO: cria se faltar, recria o banco de TESTE do zero e migra
	PYTHONPATH=tests uv run python -m integration.banco_de_teste
	uv run alembic -x test=true upgrade head

check-handoff: ## Reprova a branch que edita docs/HANDOFF.md fora da consolidacao
	./scripts/check-handoff.sh

# FORA do `check` de proposito: o estado dos hooks e da MAQUINA, nao do commit --
# o CI nao tem hooks instalados, e um gate que dependesse do .git local
# reprovaria commits corretos. Quem o roda e o scripts/instalar-hooks.sh (ao
# terminar) e a pessoa, quando suspeita de um "pre-commit install" rodado a mao.
# So LE; nao invoca o pre-commit (docs/QUALITY.md secao 2).
check-hooks: ## Reprova se o INSTALL_PYTHON dos hooks nao for exatamente o .hooks-venv do principal
	./scripts/verificar-hooks.sh

check-secrets: ## Varredura de segredos no projeto inteiro
	./scripts/install-gitleaks.sh
	$(TOOLS)/gitleaks dir . --no-banner --redact --exit-code 1 --config .gitleaks.toml

# Os prompts da persona e da rubrica sao `.md` lidos por importlib.resources;
# a imagem instala o wheel, e um `.md` fora dele so quebraria em producao. O
# motivo completo esta no proprio script e no docs/HANDOFF.md.
check-wheel: ## Constroi o wheel e confere que os prompts .md estao nele
	./scripts/check-wheel.sh

format: ## MODIFICA arquivos: aplica o Prettier. Nunca chamado por check.
	cd $(WEB) && npm run format

db-up: ## Sobe o PostgreSQL e espera ficar saudavel
	./scripts/check-db-worktree.sh
	./scripts/docker-build.sh compose up -d --wait postgres

db-down: ## Derruba o PostgreSQL, preservando o volume
	./scripts/check-db-worktree.sh
	docker compose down

migrate: ## Aplica as migracoes no banco de desenvolvimento
	uv run alembic upgrade head

# Alvo separado em vez de variavel porque a escolha do banco precisa estar
# escrita no nome do que se executa: `make migrate-test` nao se confunde com
# `make migrate` do jeito que FQ_DB=test se confundiria com esquecer de passar.
migrate-test: ## Aplica as migracoes no banco de teste
	uv run alembic -x test=true upgrade head

# Local nativo; release portátil exportada sem sobrescrever imagens locais.
IMAGE_TAG ?= dev

.PHONY: image image-release
image: ## Constrói API e frontend para o Docker local, com verificação de arquitetura
	./scripts/docker-build.sh local -f docker/api.Dockerfile -t kairyaquest-api:$(IMAGE_TAG) .
	./scripts/docker-build.sh local -f docker/web.Dockerfile -t kairyaquest-web:$(IMAGE_TAG) .

image-release: ## Exporta API e frontend em OCI com AMD64 e ARM64, sem carregar no Docker local
	mkdir -p .docker-artifacts
	./scripts/docker-build.sh oci .docker-artifacts/kairyaquest-api.tar -f docker/api.Dockerfile -t kairyaquest-api:$(IMAGE_TAG) .
	./scripts/docker-build.sh oci .docker-artifacts/kairyaquest-web.tar -f docker/web.Dockerfile -t kairyaquest-web:$(IMAGE_TAG) .

.PHONY: check-image-platforms promote-images
check-image-platforms: ## Confere IMAGE_REFERENCE no GHCR; tags exigem IMAGE_DIGEST aprovado
	python3 scripts/verify_image_platforms.py

promote-images: ## Promove API_REFERENCE e WEB_REFERENCE aprovados se GITHUB_SHA ainda for a main
	python3 scripts/promote_images.py
