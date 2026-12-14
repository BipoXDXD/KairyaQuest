# HANDOFF

Estado consolidado para retomar o **KairyaQuest**. Leia antes `README.md` e
`docs/ARCHITECTURE.md` (e `AGENTS.md` local, quando presente); depois deste
documento, leia `docs/QUALITY.md` (e `docs/deploy/production.md` para operação
em produção). `README.md` é a autoridade de produto.

## Estado corrente — 2026-12-13

- **Produção (`https://kairyaquest.io`):** no ar no commit `1ccf7f0b` (PR `#275`,
  **Fase 12 + Cloudflare Turnstile fail-closed no cadastro**), banco PostgreSQL 18
  na migration **`0026`** (`0026_phase12_quizzes.py`), alertas e retenção de
  contas ligados.
- **Arquitetura vigente:** monólito modular com 12 módulos em
  `src/kairyaquest/modules/` (`ai_usage`, `evaluation`, `flashcards`,
  `missions`, `operations`, `privacy`, `progression`, `quizzes`, `reminders`,
  `subjects`, `tutoring`, `users`), frontend React/TS + Vite + PWA offline-first
  em `frontend/`, tutoria e avaliação em **Groq Free** (`openai/gpt-oss-20b`,
  zero fallback pago) e proxy Nginx hardened (`docker/nginx.conf`,
  `compose.prod.yaml`).
- **Este incremento (`wt/consolidar-handoff-20261213`):** **só documentação**
  (consolidação de `docs/HANDOFF.md` e alinhamento de `docs/handoff/README.md`).
  Nenhuma alteração de código, banco, configuração de produção ou deploy.

## Consolidação dos handoffs (#161–#275, 2026-11-12 a 2026-12-13)

Objetivo: consolidar os **69 fragmentos** rastreados acrescentados em
`docs/handoff/` após o PR `#160` (`dd942b00` → `1ccf7f0b`, PRs `#161`–`#275`),
junto dos PRs `#257`–`#260` (cujos detalhes arquiteturais ficaram nas specs em
`docs/superpowers/specs/`), e compactar o histórico antigo apontando para a
fotografia integral de `1ccf7f0b`. Todos os fragmentos permanecem em
`docs/handoff/` porque código, testes, CI e `docs/QUALITY.md` os citam por
caminho. IDs numéricos históricos não são reciclados e pendências novas mantêm
o rótulo `P-<branch>-<n>`.

### Estabilização, scripts, segurança HTTP e testes (`#161`–`#215`, `#224`–`#246`)

| PR / Commit | Fragmento (`docs/handoff/…`) ou alvo | O que mudou |
|---|---|---|
| `#161` `db1f2c72` | `2026-11-12-flaky-latente.md` (e `#213` `43f8a20d`) | Corrige testes sensíveis ao Scheduler lento (`CycleSection.createPlan`, `TutorPanel`); resolve **`P-ausencia-audio-1`**. |
| `#162` `68187b78` | `2026-11-12-kq-settings.md` | Fixa em teste/comentário que variável desconhecida só no ambiente é ignorada pelo `Settings` (`12/151`). |
| `#163` `ba18b0b6` | `2026-11-12-kq-api.md` | `readCode` estreita `unknown` sem `as`; testes cobrem abort no corpo e status `499..600`. |
| `#164` `0067e2f9` | `2026-11-12-kq-axe.md` | `axe-transitorios` reafirma estado `iniciando` antes e depois da auditoria (`21/61`). |
| `#195` `a4200dcc` | `2026-11-12-reserva-janela-portas.md` | `flock` na fixture de portas do `test_novo_worktree.py` evita colisão entre gates paralelos. |
| `#197` `c9aa247a` | `2026-11-12-varrer-custo-escala.md` | Prova ReDoS de `varrer_traces.py` por escala de CPU (`4n/n < 8`, `RLIMIT_CPU`), independente da carga. |
| `#199` `cd3b42f7` | `2026-11-12-flaky-latente.md` | Estabiliza testes de prazo em `App`, `Headquarters` e `useTutorConversation` sob Scheduler a 250 ms. |
| `#201` `8b0579b1` | `2026-11-13-cliente-http-e-limites.md` | Queda ao ler corpo JSON vira `interrupted`; `parseProgress` valida custo positivo; `ge=1` nomeado. |
| `#202` `619cfc2a` | `2026-11-12-kq-idem.md` | `Idempotency-Key` UUID canônica opcional no `POST /api/missions` e migration `0011_idempotency_keys.py`. |
| `#203` `a0b0e495` | `2026-11-13-logs-paginacao-e-checks.md` | `hide_parameters=True` no engine, erro da avaliação loga só tipo da exceção, paginação por cursor em `GET /api/missions` e casos `rejeitar_*`. |
| `#209` `1c33a525` | `2026-11-13-medicao-e-cobertura.md` | Só `SIGXCPU`/`SIGKILL` contam na prova ReDoS; fitness `test_exclusoes_de_cobertura.py`; teto 250 ms do Scheduler lento. |
| `#210` `35e06c57` | `2026-11-13-novo-worktree-e-trava-portas.md` | `novo-worktree.sh` valida cópia contra `origin/main` e desfaz worktree/branch/ledger se `bootstrap` falhar. |
| `#211` `e7d31044` | `2026-11-12-kq-tetos.md` | Tetos de sessão do PostgreSQL (ADR `0001`), `503 banco_ocupado` (`Retry-After: 2`) e resolução de `P-kq-tetos-2`. |
| `#212` `f25b9309` | — | Instalação do Chromium com prazo no CI e reafirmação pós-axe. |
| `#213` `43f8a20d` | `2026-11-13-formato-markdown-e-ci.md` | Declara Markdown fora do gate de formato (`docs/QUALITY.md` §6) e limpa rótulos internos de notas/scripts. |
| `#214` `a3c713c0` | `2026-11-13-limites-e-som.md` | Paridade front×back para `MAX_ESTIMATE_MINUTES` e `MAX_DEADLINE_DAYS`; conquista prevalece no som da diária. |
| `#215` `044f304b` | `2026-11-13-retrato-da-idempotencia.md` | Log INFO de reservas `idempotency_keys` no POST e `MIN_ESTIMATE_MINUTES = 1` na paridade. |
| `#224` `ff9b914b` | `2026-11-14-tutoria-fallback-desligado.md` | Desliga fallback do provedor por padrão (depois substituído na migração Groq Free `#254`). |
| `#225` `bdd72afc` | — | Documenta dependência da API no proxy reverso antes das contas reais. |
| `#226` `ecce7c1a` | `2026-11-14-assercoes-efeito.md` | Testes releem o banco após recusas/rejeições, bordas do plano e valores literais de XP. |
| `#227` `321a225d` | `2026-11-15-proxy-auth-208.md` | Cria suíte `make check-proxy` em containers validando `docker/nginx.conf`. |
| `#230`–`#234` | `2026-11-15-tutoria-http-e2e.md`, `2026-11-16-tutoria-http-falso.md`, `2026-11-16-falso-protocolo-stream.md`, `2026-11-17-tutoria-sse-retry.md` | Alinha erros HTTP (`429`/`529`/`Retry-After`), expiração de stream e cobertura E2E de retentativa SSE no provedor falso. |
| `#235` | `2026-11-17-208-gate-make-serial.md` | Serializa as receitas do gate local com `.NOTPARALLEL:` no `Makefile`. |
| `#236` | `2026-11-17-208-plano-cancelado.md` | Preserva o plano reaberto ao cancelar POST anterior e corrige o scanner npm no Bash 3.2. |
| `#237` | `2026-11-17-208-voz-idioma.md` | Interrompe a fala da Kairya ao trocar o idioma da interface. |
| `#238` | `2026-11-17-208-retrato-fallback.md` | Usa o avatar compacto quando o retrato da expressão da Kairya falha. |
| `#239` | `2026-11-17-208-me-contrato.md` | Reforça contrato e persistência de idioma em `PATCH /api/me`. |
| `#240` | `2026-11-17-208-tema-nativo.md` | Aplica `color-scheme: dark` aos controles nativos do navegador. |
| `#241` | `2026-11-17-208-uso-check-wheel.md` | Valida argumentos de linha de comando do conferidor `scripts/check_wheel.py`. |
| `#242` | `2026-11-18-supply-chain-high-npm.md` | Atualiza pacotes npm, valida backport do Picomatch e adiciona `check-supply-chain-npm` com Trivy. |
| `#243` `05b6732d` | `2026-11-18-issue-208-otel.md` | Atualiza `opentelemetry-api` para `1.45.2` (fecha CVEs de runtime no lock Python). |
| `#244` `9b0b1c9a` | `2026-11-18-208-isolar-configuracao-de-teste.md` | Separa `ConfiguracaoDeTeste` de `Settings` (produção não exige `*_TEST_DATABASE_URL`). |
| `#245` `80e4c9c6` | `2026-11-20-csrf-json.md` | Barreira CSRF por `Content-Type` JSON em mutações (`415` para form/texto) e isolamento de fixtures Git. |
| `#246` `7ac2e341` | `2026-12-01-desfecho-propostas-acessivel.md` | Foco e região viva exclusivos ao confirmar/recusar propostas (`useProposalDecisionFeedback`); abre `P-desfecho-propostas-1`. |

### Design System e acessibilidade na galeria (`#216`–`#223`, `#228`–`#229`)

| PR / Commit | Fragmento (`docs/handoff/…`) | O que mudou |
|---|---|---|
| `#216` | `2026-11-14-ds-missoes.md` | Migra telas e cartões de Missões para `shared/ui` e tokens semânticos. |
| `#217` | `2026-11-14-ds-progressao.md` | Migra `ProgressPanel` para `shared/ui` em superfície sólida. |
| `#218` | `2026-11-14-ds-tutoria-cartoes.md` | Migra `DecisionControls`, `ProposalCard` e `RescheduleProposalCard` para `shared/ui`. |
| `#219` | `2026-11-14-ds-tutoria-painel.md` | Migra `TutorConversation` e `TutorPanel` para `shared/ui` e remove `PENDING_MIGRATION` do `designLint.test.ts`. |
| `#220` `816629dd` | `2026-11-14-ds-lanterna.md` | Animação da lanterna de hoje ao abrir Campanhas após concluir diária (respeita `prefers-reduced-motion`). |
| `#221` | `2026-11-14-ds-axe-estados.md` | Audita estados do cartão de reagendamento e da evidência na galeria `ui-states` (`axe-core` e `44px`). |
| `#222` | `2026-11-14-ds-axe-recusa.md` | Audita estados de recusa de proposta e aviso de cópia do plano na galeria `ui-states`. |
| `#223` | `2026-11-14-ds-axe-missoes.md` | Audita o quadro completo de missões (`MissionListCase`) na galeria `ui-states`. |
| `#228` | `2026-11-15-ds-axe-paginacao.md` | Audita paginação do quadro (`load-more` e erro `503`) na galeria `ui-states`. |
| `#229` | `2026-11-15-ds-axe-quadro-en.md` | Audita a variante em inglês do quadro de missões na galeria `ui-states`. |

### Hardening de scripts/CI, Groq Free, Kairya em Campanhas e KairyaQuest (`#247`–`#256`)

| PR / Commit | Fragmento (`docs/handoff/…`) | O que mudou |
|---|---|---|
| `#247` | `2026-12-01-guarda-banco-worktree.md` | Guarda `scripts/check-db-worktree.sh` impede `make db-up`/`make db-down` em linked worktrees. |
| `#248` | `2026-12-01-208-escape-folha.md` | Fallback `Escape` na folha móvel da Kairya quando o foco cai no `body` ou `documentElement`. |
| `#249` `43f04efa` | `2026-12-01-208-hooks-corpo.md` | `make check-hooks` compara também o corpo completo dos 3 hooks ao template do `uv.lock`. |
| `#250` `b2a8fe7b` | `2026-12-01-208-reagendamento-janela.md` | Alinha a janela de validação do formulário de reagendamento ao relógio durante a interação. |
| `#251` `f9ad8dd5` | `2026-12-01-208-locale-save.md` | Reforça prova de persistência (`PATCH /api/me`) no `LanguageSwitcher.test.tsx`. |
| `#252` `01945000` | `2026-12-01-208-ci-npm-scripts.md` | Padroniza `npm ci --ignore-scripts --no-audit --no-fund` nos jobs `check-web` e `check-e2e` do CI. |
| `#253` `4ee6b516` | `2026-12-01-runner-130.md` | Revisão da pendência `130`: mantém os 12 jobs do CI em `ubuntu-24.04`. |
| `#254` `4690686b` | `2026-12-02-groq-free.md` | Remove SDK `anthropic` e fallback pago; cria `ProvedorGroq` (`openai/gpt-oss-20b` + endpoint fixos via `httpx2`, `docs/GROQ.md`, `KAIRYAQUEST_E2E_GROQ_URL`). |
| `#255` `ab69a7fc` | `2026-12-02-kairya-ciclo-campanhas.md` | Conecta Kairya ao ciclo diário e Campanhas (`propose_plan` com replanejamento parcial seguro, migration `0012`, 5 atalhos rápidos, `<main>`/`TutorPanel` únicos); resolve `55/59` e `113`. |
| `#256` `00ab53a0` | `2026-12-02-rename-kairyaquest.md` | Renomeação integral para **KairyaQuest** (`src/kairyaquest/`, `KAIRYAQUEST_*`, scripts, Docker, docs). |

### Contas, PWA, Flashcards e Fases 2 a 12 (`#257`–`#275`)

| PR / Commit | Fragmento (`docs/handoff/…`) ou spec | O que mudou |
|---|---|---|
| `#257` `659e25ee` | Spec `2026-12-04-contas-pwa-flashcards-design.md` | Cadastro/login com Argon2id e sessões `__Host-`, CSRF e abuso por origem/e-mail, e-mail transacional Resend, cota/reserva compartilhada `ai_usage`, recibo de plano, rascunhos locais em IndexedDB, PWA instalável e **Flashcards offline + sugestões IA** (migrations `0013`–`0016`); resolve `4/5` e parte de `101/102`. |
| `#258` `cec3786b` | Spec `2026-12-06-estudo-ativo-ux-observabilidade-design.md` | Criação manual de missão com `Idempotency-Key`, sessões de foco (`0017_focus_sessions.py`), resumo de estudo, perfil/troca de senha, log JSON estruturado com `X-Request-ID`, `compose.prod.yaml`, `docs/deploy/production.md`, CSP estrita e 1ª elevação UX/mídia; resolve `111`, `94/150`, `25`, `P-kq-tetos-1` e `P-kq-tetos-3`. |
| `#259` `11a55351` | Spec `2026-12-06-fase-3-retencao-preferencias-turntable-design.md` | Analytics SM-2 + previsão/heatmap, CRUD e import/export seguro (JSON/TSV/CSV) de flashcards, preferências da Kairya (`0018`), `ErrorBoundary` global e turntable 3D da Kairya + 4 falas ElevenLabs. |
| `#260` `ac0fa1b5` | — | Remove `AGENTS.md` antigo do versionamento e passa a ignorar `AGENTS.md`/`GEMINI.md` locais. |
| `#261` `258a2ac6` | `2026-12-07-fase4.md` | **Fase 4:** Matérias em DAG anti-ciclo (`modules/subjects`), Diário unificado por cursor, Check-in proativo sem LLM, cosméticos do Dojo (`0019`) e navegação em 7 áreas. |
| `#262` `e173426e` | `2026-12-07-fase5.md` | **Fase 5:** PWA offline-first com cache privado IndexedDB v2, Wake Lock, ações Kairya `split_mission`, `submit_activity` e `request_reward_evaluation` (`0020`), e suporte SMTP TLS/STARTTLS (Zoho Mail). |
| `#263` `1a61cfb5` | `2026-12-07-fase6.md` | **Fase 6:** Entrada pública split-screen desktop/mobile, política estrita ASCII/senha (`8..128`) e **Google OAuth 2.0 + PKCE (`S256`)** server-side (`0021`). |
| `#264` `80c39f59` | `2026-12-08-fase7.md` | **Fase 7:** Páginas legais bilíngues (`/privacy`, `/terms`), elevação visual RPG de estudos no HQ/Conta/áreas e pipeline 2D/3D PBR/áudio (`docs/ART.md`, `docs/AUDIO.md`). |
| `#265` `f92d0a89` | `2026-12-11-fase8-exportacao.md` | **Fase 8 PR 1:** Módulo `privacy` (`classification.py`, `export_service.py`), `GET /api/me/export` (3/hora por conta, `REPEATABLE READ`) e download resiliente na aba Seus dados. |
| `#266` `ab697f4a` | `2026-12-11-fase8-exclusao.md` | **Fase 8 PR 2:** Exclusão da conta por link e-mail (`0022`, `account_deletions` por 245 dias), `LOCK_ORDER`/`ERASE_ORDER`, `account_guard`, `cleanup_worker`, `privacy.reapply`, correção da volta pelo Google e ensaio completo de restauração. |
| `#267` `716db52c` | `2026-12-11-fase9.md` | **Fase 9:** Módulo `reminders` (`0023`), Web Push direto com `http-ece`/`py-vapid`/`cryptography` via `httpx2`, worker diário com trava consultiva, `Service Worker` push e limpeza ao sair. |
| `#268` `41b84a14` | `2026-12-12-fase10.md` | **Fase 10:** Kairya recebe evolução semanal no contexto (`tool` `study_context`), proteção contra injeção de ordens (`ordens_no_texto.py`), teto 10k chars, painel semanal no Diário e desbloqueio automático do limite diário (`206`); abre `P-fase10-1..4`. |
| `#269` `8482250f` | `2026-12-12-corr101.md` | **Correções 10.1:** `0024` (CHECK 500 chars em `missions`, estado `expired` de reserva em 84 s e `503 ai_unavailable` honesto); resolve `#183` e `P-fase10-2..4`; abre `P-corr101-1`. |
| `#270` `dc4a758c` | `2026-12-12-fase11.md` | **Fase 11:** Módulo `operations` (`0025`: opiniões, alertas por e-mail e retenção 12 meses), fila em memória `ai_usage/queue.py`, limites por conta (6 IA/dia), Nginx `CF-Connecting-IP` apenas de faixas Cloudflare e `KAIRYAQUEST_AUTH_REQUIRE_TRUSTED_PROXY`; abre `P-fase11-1..5`. |
| `#271` `af01986a` | `2026-12-12-corr-fase11.md` | **Correções pós-Fase 11:** Corrige `AppShell.lazyFailure`/`DraftsHub`, renova `operation_id` em falhas definitivas de flashcards (`P-fase11-4`), limita reentradas na fila (`P-fase11-5`), ativa `_frase_da_proposta` no backend (`P-fase10-1` parcial) e fecha `P-fase9-3`/`P-fase11-1`; abre `P-corr-fase11-1`. |
| `#272` `cf47d43a` | `2026-12-13-fase12-simulado.md` | **Fase 12:** Módulo `quizzes` (`0026_phase12_quizzes.py`), simulado de 10/20/30 cartões por matéria, gabarito protegido até entrega, +20 XP/dia (`America/Sao_Paulo`), requeue sem perda de retenção, `recent_quizzes` na Kairya e limpeza em 7d/30d; abre `P-fase12-1`. |
| `#273` `dfc3678e` | `2026-12-13-fix-web-docker.md` | Remove imports estáticos de `tests/fixtures/` em `frontend/src/` via `readSource` + constantes inline + fitness `noStaticFixtureImports.test.ts`, restaurando `docker/web.Dockerfile`. |
| `#274` `dc336f68` | `2026-12-13-fix-flaky-web-tests.md` | Unifica `afterEach` em `setup.ts` (`cleanup()` antes de limpar `localStorage`/`lang`) e aguarda efeitos passivos em `LanternTrail` e `FeedbackDialog`. |
| `#275` `1ccf7f0b` | `2026-12-13-fase11-turnstile.md` | **Cloudflare Turnstile** fail-closed exclusivo em `POST /api/auth/register` (`TurnstileWidget.tsx`, `auth_turnstile.py`, CSP em `docker/nginx.conf`); resolve **`P-fase11-3`**. |

## Decisões tomadas que continuam valendo

Os IDs históricos preservam referências em código e documentação (`docs/ARCHITECTURE.md` e `docs/QUALITY.md`).

| Referência | Decisão e motivo vigente |
|---|---|
| `A1` | Pacote Python `kairyaquest` via `hatchling`/instalação editável (`src/kairyaquest/`); sem remendos de `sys.path`. |
| Contas e Auth (substitui `A2`) | Cadastro/login com Argon2id, Google OAuth 2.0 + PKCE (`S256`), sessões em cookie `__Host-`, CSRF HMAC + `Content-Type: application/json` (`415`), limites por origem/e-mail com proxy confiável validado (`KAIRYAQUEST_AUTH_REQUIRE_TRUSTED_PROXY`), Turnstile fail-closed no cadastro e `account_guard` (`401` após remoção). |
| `A3`/`A5` | Instantes em UTC com fuso; apresentação em `America/Sao_Paulo`; estado `concluida` terminal. |
| `A4`/`D3`/`D10` | XP da missão deriva da dificuldade (`20 + 10*d*(d-1)`); créditos gravam `xp_entries` na transação da conclusão; desde a `0026`, `xp_entries.mission_id` aceita `NULL` com `CHECK` exclusivo para o bônus diário de simulado (`+20 XP`). |
| Domínio e limites | Dificuldade `1..5`; estimativa avulsa `1..1440` min; prazo avulsa `(agora, agora+365 dias]`; textos de missão/plano `<= 500` chars (`0024`). Paridade front×back garantida por testes AST. |
| Persistência e travas | PostgreSQL 18 em UTC (`SET TIME ZONE`); tetos de sessão por conexão (ADR `0001`, `503 banco_ocupado`); `Idempotency-Key` no `POST /api/missions` e `operation_id` nas ações/simulados; ordem global de travas alinhada a `LOCK_ORDER` em `privacy/deletion_service.py` (com trava consultiva em `reminders` para troca de endereço). |
| Ocultação | Recurso alheio e inexistente devolvem o mesmo `404` (provado por `test_resource_authorization.py`). Diárias futuras e gabaritos de simulado `answering` não vazam. |
| `B`/`C`/Campanhas | Plano semanal tem 7 diárias; sequência perdida não remove XP; marco de 7 dias libera especial `3x` XP; `propose_plan` permite criação ou replanejamento parcial seguro preservando `day <= hoje` e itens não pendentes. |
| `K2`/`K3`/`K5`/`K7` | Shell único em `AppShell` com `ErrorBoundary`; QG montado/oculto; `TutorPanel`/`KairyaBubble` contínuos no `<main>`; `useRefreshOnReturn` usa `useLayoutEffect` no retorno de aba/foco; tema `color-scheme: dark` e tokens semânticos validados por `designLint.test.ts` e `axe-core`. |
| `D8` | Migrações congelam DDL/regras e nunca importam modelos vivos da aplicação; `lock_timeout = '5s'` nas migrações recentes e `NOT VALID` + `VALIDATE CONSTRAINT` em `0024`. |
| `D16`/`P4` | Recompensa pertence ao cartão da conclusão; conclusão nunca espera IA; avaliação IA é separada e nunca abre links de evidência (`E1`–`E18`). |
| `F1`–`F25` | `start` e `reschedule` em rotas próprias; janela do formulário acompanha o relógio durante a interação; `F25` permite concluir diária iniciada até o fim do dia civil seguinte sem mudar o dia da sequência. |
| Groq Free (substitui `G`/`174`) | `ProvedorGroq` em `modules/tutoring/groq_provider.py` fixa `MODELO_GROQ = "openai/gpt-oss-20b"` e `ENDPOINT_GROQ = "https://api.groq.com/openai/v1/chat/completions"`, via `httpx2` (`TENTATIVAS = 0`, `trust_env=False`, `follow_redirects=False`, sem fallback pago), cota compartilhada `ai_usage` (vaga vence em 84 s) e fila em memória `ai_usage/queue.py` (processo único da API). |
| `184` e proteção de contexto | Contexto do turno vai na chamada `tool` (`study_context`, papel de menor autoridade), após `system` fixa, limitado por `TETO_DO_QUE_MUDA` (`10_000`) e sanitizado contra ordens embutidas (`ordens_no_texto.py`, escapes U+2028/U+2029/U+0085). |
| Fronteira modular | 12 módulos sem novos ciclos em `tests/unit/test_fronteira_dos_modulos.py`: `core` nunca importa `modules`; `quizzes` importa apenas `core`, `users`, `subjects.models` e `flashcards`, e tem como únicos dependentes `progression`, `privacy` e `main`. |
| Frente 0 / Gate `D3`/`D5` | `novo-worktree.sh` busca `origin/main`, gera `.env` limpo do `.env.example` e reserva portas `1..24` (`25..49` no `pre-push`); hooks em `.hooks-venv` validados por `make check-hooks` (corpo e `INSTALL_PYTHON`); invocação estritamente descendente `git hook -> pre-commit -> make` com `.NOTPARALLEL:` e paridade 1:1 no CI (`ubuntu-24.04`). |

## Dependências, endpoints e infraestrutura: motivos

Versões pinadas vivem em `pyproject.toml`/`uv.lock`, `frontend/package.json`/`package-lock.json`, `compose.yaml`, `compose.prod.yaml` e `.github/workflows/quality.yml` (nunca duplicadas em prosa).

| Peças | Motivo |
|---|---|
| `fastapi`, `uvicorn`, `pydantic`, `pydantic-settings`, `anyio`, `tzdata` | API tipada, validação estrita (`extra="forbid"`), SSE com cancelamento seguro e fusos IANA (`America/Sao_Paulo`). |
| `sqlalchemy`, `psycopg[binary]`, `alembic` | Persistência transacional no PostgreSQL 18 e migrações reversíveis `0001`–`0026`. |
| `httpx2` (sem SDK `anthropic`) | Cliente único para Groq Free (`ProvedorGroq`), Google OAuth PKCE, Resend, Web Push e Cloudflare Turnstile, com `ReadTimeout` e redirecionamentos controlados. |
| `argon2-cffi`, `email-validator`, `cryptography`, `http-ece`, `py-vapid` | Hashing de senhas Argon2id, validação de e-mail ASCII e Web Push direto (RFC 8291/8292) sem trazer `requests`/`aiohttp`; e-mail SMTP TLS usa stdlib (`smtplib`). |
| `react`, `vite`, `tailwindcss`, `fake-indexeddb`, `vitest`, `@playwright/test`, `@axe-core/playwright` | UI tokens-first, PWA offline-first com IndexedDB v2, testes unitários 100% V8 e E2E com acessibilidade automatizada. |
| `ruff`, `mypy`, `pytest`/`pytest-cov`, `pre-commit`, `hatchling`, `gitleaks`, `trivy` | Gate local e CI (`ubuntu-24.04`) cobrindo tipagem estrita, 100% de ramificação, segredos, supply chain npm e integridade dos `.md` de prompt no wheel (`check-wheel`). |
| `docker/nginx.conf`, `compose.yaml`, `compose.prod.yaml`, GHCR | Borda não-root/read-only com `CF-Connecting-IP` (faixas Cloudflare), CSP estrita (incluindo Turnstile), rate limit no proxy e imagens multi-arch fixadas por digest SHA-256. |
| Endpoints principais (`/health`, `/ready`, `/api/*`) | Autenticação/OAuth/Turnstile (`/api/auth/*`), perfil/preferências (`/api/me`, `/api/me/preferences`), exportação/exclusão (`/api/me/{export,deletion-request}`, `/api/account-deletion/confirm`), lembretes (`/api/me/reminders/*`), opinião (`/api/me/feedback`), fila IA (`/api/ai/queue`), missões/foco/planos/ciclo (`/api/missions*`, `/api/plans*`, `/api/cycle`), matérias (`/api/subjects*`), flashcards (`/api/flashcards*`), simulados (`/api/quizzes*`), progresso/diário/cosméticos (`/api/progress*`) e tutoria (`/api/tutoring/*`). |
| Harness isolado em `tests/` | `ServidorGroqFalso`, `/_e2e/{reset,clock,push,turnstile}` e `tests/conftest.py` (bloqueia saída real para Groq/Turnstile/rede externa no gate). |

Notas de migração e rollback das revisões `0022`–`0026` (incluindo `lock_timeout=5s`, checagem prévia na `0024` e reaplicação pós-restore com `python -m kairyaquest.modules.privacy.reapply`) estão detalhadas em `docs/deploy/production.md` (§§ 5, 7 e 8); notas históricas das revisões `0004`–`0007` permanecem na fotografia `1ccf7f0b:docs/HANDOFF.md`.

## Comandos

Fontes de verdade: `Makefile` e `docs/QUALITY.md`. Todos os comandos partem da raiz do checkout (ou do worktree). No macOS, passe `TMPDIR=/tmp` para `pytest`, `git commit`, `git push` e `make check`.

| Comando | Finalidade / limite |
|---|---|
| `make bootstrap` | Instala dependências npm, Chromium do Playwright, `uv sync --locked` e Gitleaks; não instala hooks. |
| `scripts/instalar-hooks.sh` | Instala hooks uma vez por clone em `.hooks-venv` (fora de worktrees); nunca rodar `pre-commit install` manual. |
| `make check-hooks` | Confere `INSTALL_PYTHON` e corpo exato dos 3 hooks; fora do `make check`. |
| `make db-up` / `make db-down` | PostgreSQL 18 apenas no checkout principal (`scripts/check-db-worktree.sh` recusa linked worktrees); `down` preserva `postgres_data`. |
| `make migrate` / `make migrate-test` | Aplica migrações Alembic no banco de desenvolvimento ou de teste. |
| `make check` | Gate completo antes de commit/merge (`check-handoff`, `check-supply-chain-npm`, `check-web`, `check-api`, `check-proxy`, `check-e2e`, `check-secrets`, `check-wheel`). |
| `make check-api` / `make check-e2e` | Nunca simultâneos no mesmo banco; `check-e2e` inicia por `make reset-test-db`. |
| `make reset-test-db` | Destrutivo apenas no esquema do banco `*_test` validado pelas guardas. |
| `scripts/novo-worktree.sh <nome> [offset]` | Cria `.claude/worktrees/<nome>` da `origin/main`, `.env` só do `.env.example`, offset livre `1..24` e `make bootstrap`; `25..49` reservado ao `pre-push`. |
| `KAIRYAQUEST_E2E_PORT_OFFSET=N make check-e2e` | Offset validado `0..49`. |

Desenvolvimento local (sem chave real de IA):

```bash
make migrate
uv run uvicorn kairyaquest.main:app --host 127.0.0.1 --port 8000
# Em outro terminal, dentro de frontend/:
npm run dev
```

Fora da raiz (`pendência 29/151`, verificada por `tests/unit/test_comandos_fora_da_raiz.py`):

```bash
uv run --project <raiz> --env-file <raiz>/.env uvicorn kairyaquest.main:app --host 127.0.0.1 --port 8000
uv run --project <raiz> --env-file <raiz>/.env alembic -c <raiz>/alembic.ini upgrade head
```

Chamada real à Groq Free só com autorização explícita do responsável (`KAIRYAQUEST_GROQ_API_KEY` no processo em execução, nunca em `.env` versionado, log ou CI; `docs/GROQ.md`).

## Pendências: backlog e resíduos

IDs numéricos antigos preservam estabilidade sem reciclagem; novos itens usam `P-<branch>-<n>`.

### Produto e fluxos

| ID | Estado |
|---|---|
| ~~4/5~~ | Resolvida no PR `#257` (`659e25ee`): contas reais, sessões, `account.user_id` e `test_resource_authorization.py`. |
| ~~25~~ | Resolvida no PR `#258` (`cec3786b`): `docker/nginx.conf`, `compose.prod.yaml` e `docs/deploy/production.md`. |
| ~~55/59~~ | Resolvida no PR `#255` (`ab69a7fc`): ciclo diário, plano semanal e `propose_plan` integrados à Kairya. |
| 90 | Aberta: verificação automática executável de entregas segue fora do escopo (avaliação continua via LLM/rubrica). |
| 92 | Aberta: sem upload de arquivos nem abertura de links de evidência no servidor (evidência texto `1..4000` / link `http(s)`). |
| 93 | Aberta: sem contestação/reavaliação de veredito concluído (evita roleta de bônus; falha pode repetir). |
| `101/102` | Parcial: rascunhos locais de evidência, criação, reagendamento e tutoria passam a persistir em IndexedDB por conta (`#257`), mas o retry persistente segue sem descarte explícito e sem sincronização entre aparelhos. |
| ~~111~~ | Resolvida no PR `#258` (`cec3786b`): sessões de foco com iniciar/pausar/retomar (`0017_focus_sessions.py`). |
| ~~113~~ | Resolvida no PR `#255` (`ab69a7fc`): replanejamento semanal parcial via `propose_plan` (diárias/especial continuam sem reagendamento direto). |
| 114 | Aberta: fotografia do prazo na proposta pode envelhecer antes da confirmação; execução usa estado atual e histórico grava prazo real. |
| 161(b) | Aberta: `kind` desconhecido na conversa exibe texto neutro sem confirmar/recusar. |
| `P-fase8-exclusao-5` | Aberta: `VerifyEmail.tsx` e `PasswordReset.tsx` só leem o token na montagem inicial (segundo link na mesma aba não atualiza). |
| `P-fase8-exclusao-7` | Aberta: link "Abrir Conta" em textos de ajuda cai em Perfil, não na aba Seus dados. |
| `P-fase9-1` | Aberta: validar entrega real de lembretes Web Push em aparelho físico (iPhone 16.4+ pela Tela de Início e desktop). |
| `P-fase12-1` | Aberta: mídia opcional da Fase 12 (Task 18 — cena `scenes/quiz.webp` e 12 falas da Kairya); aguarda aprovação de custo. |

### Contratos, persistência e concorrência

| ID | Estado |
|---|---|
| 12/151 | Aberta: `Settings` recusa chave extra em `.env`, mas ignora variável desconhecida só de ambiente (`#162`, `2026-11-12-kq-settings.md`); suíte ainda parte da raiz (receita em Comandos). |
| 32/161 | Parcial: limites numéricos (`1440`, `365`, `4000`, `500`, `50`) travados por testes de paridade (`#214`, `#215`, `#269`), restando códigos/enums espelhados manualmente. |
| 36 | Aberta: erro HTTP sem `code` persistente pode oferecer retry genérico (seguro, porém impreciso). |
| 38 | Aberta: poda em memória de chaves de conclusão mantém chaves de start/reschedule/ausências até recarregar. |
| 80 | Aberta: cálculo de sequência `O(D)` por conclusão (sem otimização especulativa). |
| ~~81~~ | Obsoleta no desenho atual (`#266`, Fase 8): exclusão apaga toda a conta explicitamente via `ERASE_ORDER`, não existe remoção parcial mantendo conquistas. |
| 97(a/c/g/i), 97/S-M6, 97/T-M1 | Aberta: resíduos históricos de auditoria de modelos/provas de rollback parcial. |
| 160 | Aberta: provas determinísticas de espera não esgotam todas as combinações de concorrência/UNIQUE/HTTP. |
| 164(a/c) | Aberta: reenvio com mesma chave de confirmação Kairya para mesmo conteúdo aceito sem nova escrita. |
| ~~P-kq-tetos-2~~ | Resolvida no PR `#211` (`e7d31044`): corte de espera na gravação final do stream vira `banco_ocupado`. |
| ~~P-kq-tetos-3~~ | Resolvida nos PRs `#202` e `#258`: `Idempotency-Key` no `POST /api/missions` e no `CreateMissionForm`. |
| ~~P-fase10-2 / P-fase10-3 / P-fase10-4~~ | Resolvidas no PR `#269` (`8482250f`, `0024`): vaga de IA vence em 84 s, `503 ai_unavailable` honesto e limite de 500 chars com CHECK (`#183` encerrada). |
| `P-fase8-exclusao-6` | Aberta: prazo de 245 dias é constante única (`DELETION_RECORD_RETENTION`), mas a comparação está duplicada entre `cleanup.py` e `deletion_service.py`. |
| `#166` (parcial) | Aberta (`2026-11-13-logs-paginacao-e-checks.md`): `hide_parameters=True` e erro da avaliação sem texto foram aplicados no `#203`, mas `src/kairyaquest/main.py` segue sem handler genérico de exceção para evitar valores em traceback de 500 não tratado. |
| `P-corr-fase11-1` | Aberta: em `flashcards/suggestions.py`, tentativa repetida enquanto `existing.state == "generating"` retorna `503 flashcard_sugestao_indisponivel` em vez de `409`. |

### Provedor, custo e diagnósticos

| ID | Estado |
|---|---|
| 53 | Aberta: cofre de segredos no Linux para uso local com `KAIRYAQUEST_GROQ_API_KEY` ainda não documentado. |
| ~~106 / 175 / 176 / 177/203 / 180 / 184 / 200 / 201 / 202/204~~ | Obsoletas / Substituídas pela migração para **Groq Free** (`#254`, `TENTATIVAS = 0`, sem fallback pago), contexto JSON em `study_context` (`#268`) e expiração da vaga em 84 s (`#269`). Resíduo declarado no `#269`: a thread leitora da resposta pode viver um pouco além de 84 s. |
| ~~206~~ | Resolvida no PR `#268` (`41b84a14`, Fase 10): bloqueio de cota diária se libera sozinho ao virar o dia preservando o texto. |
| ~~P-proposta-com-frase-1~~ | Superada pelo `#271` (`_frase_da_proposta` no backend) e pela pendência aberta `P-fase10-1`. |
| `P-groq-free-1` | Parcial (`2026-12-02-groq-free.md`): Fase 10/10.1 validaram `create_mission`, `split_mission` e evolução semanal na Groq real; faltam validação manual de `reschedule_mission` e `POST /api/missions/{mission_id}/evaluation` em `openai/gpt-oss-20b`. |
| `P-kairya-ciclo-campanhas-1` | Aberta (`2026-12-02-kairya-ciclo-campanhas.md`): validação manual com chave real da Groq dos 5 atalhos rápidos e geração/replanejamento via `propose_plan`. |
| `P-fase10-1` (restante) | Aberta (parcial no `#271` com frase pronta no backend): em 1/10 respostas na Groq real a Kairya trocou rótulo de métrica ou citou nome interno de ferramenta; revalidar com nova verba Groq. |
| `P-corr101-1` | Aberta: pedir à Kairya para dividir missão (`split_mission`) falhou 4/4 em testes reais da 10.1; investigar com nova verba Groq. |
| `P-fase9-2` | Aberta (operacional): guardar a chave privada VAPID de produção no gerenciador de senhas do responsável. |
| `P-fase8-exclusao-2 / P-fase8-exclusao-3` | Aberta (operacional): validar pasta/nome `backups/kq-*.dump`, espaço em disco e retenção de 30 dias nos backups da VPS (`docs/deploy/production.md` §7). |
| `P-fase11-2` | Aberta (manutenção semestral): conferir faixas IP da Cloudflare (`docker/nginx.conf` e `docs/deploy/production.md` §4) a cada 6 meses. |

### Interface, acessibilidade e manutenção

| ID | Estado |
|---|---|
| 16/131 | Aberta: `.run/*.run.xml` do PyCharm não validados dentro da IDE (`Gate.run.xml` usa `/bin/zsh`). |
| 21/61 | Parcial: `#164`, `#221`–`#223`, `#228`, `#229` e novas specs ampliaram cobertura da galeria `ui-states`; auditoria humana completa AAA / leitores físicos não substituída. |
| 31 | Aberta: dívida cosmética pontual em isolamento de testes antigos. |
| 33/50 | Aberta: `randomUUID` exige contexto seguro; teclado virtual físico em aparelho móvel não medido por viewport. |
| 63 | Aberta: `LanternTrail.tsx` concentra vários subcomponentes em um único arquivo (`545` linhas). |
| ~~94/150~~ | Resolvida no PR `#258` (`cec3786b`): log JSON estruturado por allowlist + `X-Request-ID`. Limitação mantida: API roda com processo único por causa da fila em memória da Kairya (`#270`). |
| 130 | Revisada em `#253` (`2026-12-01-runner-130.md`): mantido `ubuntu-24.04`; reabrir se mudar suporte, surgir necessidade de 26.04 ou candidato passar o gate completo. |
| `162` | Aberta: tolerância a campos antigos (`reschedules`/`reward` ausentes) permanece para cenário de deploy defasado até remoção conjunta. |
| `192/37` e `193` | Parcial: coerência de prazos (`tutor_timeout_seconds < proxy_read_timeout < EVALUATION_TIMEOUT_MS`), `KAIRYAQUEST_DATABASE_POOL_TIMEOUT_SECONDS=10` e `ler_com_prazo` verificados em código/teste (`P-teto-stream-1` preservada no `ProvedorGroq`); resta `P-prazo-medido-1` (latência real na VPS/Traefik fora do gate). |
| 194 | Aberta: anúncios vivos provados no DOM/axe, sem inspeção em VoiceOver/NVDA/TalkBack físicos. |
| ~~P-ausencia-audio-1~~ | Resolvida no PR `#161` (`db1f2c72`) e `#209` (`1c33a525`). |
| ~~P-kq-tetos-1~~ | Resolvida: frontend traduz `503 banco_ocupado` via `failureText.ts` e todos os tradutores de falha. |
| ~~P-worktree-base-2~~ (parcial) | `#210` (`35e06c57`) automatizou rollback quando `make bootstrap` falha (`desfazer_apos_bootstrap`); falhas intermediárias entre `worktree add` e `bootstrap` mantêm remoção manual. |
| `P-worktree-offset-1 / P-worktree-offset-2` | Aberta: offsets `1..24` exigem remoção de worktrees antigos (`git worktree remove`); sondagem de portas é fotografia momentânea e não sonda `offset + 25`. |
| `P-hooks-venv-2` | Parcialmente reforçada no `#249` (`2026-12-01-208-hooks-corpo.md`): `make check-hooks` agora valida também o corpo inteiro dos 3 hooks; segue fora do `make check`. |
| `P-e2e-flaky-1` | Parcial/Mitigada: `#151`, `#152`, `#268` (`useLayoutEffect` em `useRefreshOnReturn`) e `#274` (`setup.ts`, `LanternTrail`, `FeedbackDialog`) eliminaram as causas reproduzidas; rastreio por traces de falha segue ativo no CI. |
| `P-teto-texto-1` | Aberta: falha única isolada do `pre-merge-commit` no `#147`, não reproduzida. |
| `P-desfecho-propostas-1` | Aberta: investigar `Escape` imediato após desabilitar controles de decisão em `ProposalCard`. |
| ~~P-fase4-1 / P-fase5-1 / P-fase6-1 / P-fase7-1 / P-fase8-exportacao-1 / P-fase8-exportacao-2 / P-fase8-exclusao-1 / P-fase8-exclusao-4 / P-fase9-3 / P-fase9-4 / P-fase11-1 / P-fase11-3 / P-fase11-4 / P-fase11-5~~ | Resolvidas e encerradas pelos PRs `#261`–`#275` e pelos deploys em produção até `1ccf7f0b` (inclusive widget Turnstile ativo no cadastro). |
| `P-fase7-2` | Aberta (externa/operacional, `2026-12-08-fase7.md`): confirmar/publicar Branding (`Publish app` → `In production`) no Google Auth Platform para `https://kairyaquest.io` (sem evidência registrada nos PRs `#265`–`#275`). |
| `P-fase8-exportacao-3` | Aberta: no celular (`390x844`), antes de rolar a página, o botão flutuante da Kairya e a barra inferior cobrem parte de "Baixar meus dados". |
| `P-fase8-exclusao-8` / `P-fase8-exclusao-9` / `P-fase8-exclusao-10` | Aberta: polimento menor em exclusão de conta (cor do botão "Enviar link", quebra de linha em "Excluindo…" no celular e link `mailto:` na mensagem de erro em `phase8Privacy`). |
| `P-fase9-5` | Aberta: se a permissão de notificação mudar no navegador com Lembretes aberto, a tela atualiza só após recarregar. |

## Decisões aceitas e limitações operacionais

Não confundir estes registros com defeitos novos ou implementação pendente:

| ID | Estado aceito / limite |
|---|---|
| `2` | OpenAPI `date-time` não expressa fuso obrigatório; recusa continua em runtime. |
| `22/23` | Lock npm pode divergir entre ambientes; cobertura e thresholds no Vitest/pytest são a prova do gate (`docs/QUALITY.md`). |
| `29/30` | Execução parte da raiz (ou usa flags explícitas em Comandos); barra final devolve `307`. |
| `39` | Preparação Playwright no CI usa apt/rede (com fallback `mirrors.edge.kernel.org`); falha fechado. |
| `41` | Pergunta à tutora limitada a `4000` caracteres (`MAX_QUESTION_LENGTH` ↔ `TAMANHO_MAXIMO_DA_PERGUNTA`). |
| `44/71` | Medições antigas de mutação são registro histórico, não obrigação de reexecução contínua. |
| `46` | Erro após recolhimento do órfão pode corresponder a resposta `interrompida`/`expired`. |
| `52` | Estado indisponível no E2E usa `ServidorGroqFalso` / fixture; rede externa fica bloqueada em `tests/conftest.py`. |
| `54/56` | Janela E2E perto da meia-noite SP aceita; segunda leitura de clock pós-commit é risco teórico aceito. |
| `65` | Com vários `refresh` em voo na carga inicial, o pedido mais recente decide (`useCycle`/`useCurrentPlan`). |
| `67/68/69/70` | `reload` invalida imediatamente e `refresh` após unmount é no-op. |
| `73/74/75/76` | Compose apenas no checkout principal (`check-db-worktree.sh`); bancos de worktree exigem limpeza manual; `novo-worktree.sh` sempre busca `origin/main`. |
| `79/82/85` | `reward` congelado vs painel atual é correto; `progression` importa enums de `tutoring`. |
| `98` | PRs muito antigos (`#4`–`#18`) pertencem ao histórico inicial; usar SHA para identificar. |
| `108` | Banco E2E é limpo por execução, mas compartilhado entre specs: asserções usam IDs/deltas, não absolutos globais. |
| `110` | Reagendamento de avulsa não tem limite de quantidade (histórico visível e horizonte de 365 dias). |
| `164(b)` | Reenvio de ação já executada devolve estado atual da missão e mantém idempotência. |
| `170/171/172` | `error_code` registra corte; texto parcial interrompido é preservado no histórico como falha recuperável. |
| `182/185` | `_completar` usa sessão própria sem cache antigo; chat confia em CHECKs/FKs do banco. |
| Fases 8–12 (operações) | Em memória: fila da Kairya (`ai_usage/queue.py`) exige processo único na API; limites de exclusão/retentativa e riscos aceitos detalhados em `2026-12-11-fase8-exclusao.md`, `2026-12-11-fase9.md`, `2026-12-12-fase10.md` e `2026-12-12-fase11.md`. |

## Histórico recuperável e referências antigas

As versões integrais anteriores às compactações permanecem preservadas no Git
(para consulta, sem reaplicar patches):

```bash
# Fotografia imediatamente anterior a esta consolidação (inclui PR #160 e relatos de nov/2026):
git show 1ccf7f0b:docs/HANDOFF.md

# Fotografia integral histórica de out/2026 (PR #30):
git show ca3b03c93d57c24a0054747564f475677734de24:docs/HANDOFF.md
git show ca3b03c93d57c24a0054747564f475677734de24:CONTINUACAO.md
```

Links permanentes no GitHub:
- [HANDOFF em `1ccf7f0b` (pré-consolidação #161–#275)](https://github.com/BipoXDXD/KairyaQuest/blob/1ccf7f0b/docs/HANDOFF.md)
- [HANDOFF em `ca3b03c` (fotografia histórica de out/2026)](https://github.com/BipoXDXD/KairyaQuest/blob/ca3b03c93d57c24a0054747564f475677734de24/docs/HANDOFF.md)
