# Fase 8 — Exportação dos dados e exclusão da conta: plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** o aluno baixa todo o próprio histórico em um JSON e exclui a conta por link de e-mail, sem trabalho manual.

**Architecture:** um módulo novo, `modules/privacy`, importa os modelos dos outros domínios e só é importado por `main.py`. A exportação é uma leitura síncrona em `REPEATABLE READ`. A exclusão é uma transação única, confirmada por token enviado pelo fluxo de e-mail existente, com o bucket global de IA travado por último.

**Tech Stack:** Python 3.14, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 18; React, TypeScript, IndexedDB; pytest, Vitest, Playwright, axe-core. Nenhuma dependência nova.

**Spec:** `docs/superpowers/specs/2026-12-11-fase8-dados-e-conta-design.md`

## Global Constraints

- Base: `main` em `80c39f59`, Alembic `0021`. PR 1 sem migration; PR 2 cria a `0022`.
- Chaves JSON e rotas em inglês; interface em pt-BR e en; e-mail só em pt-BR.
- Todas as rotas novas respondem com `Cache-Control: private, no-store`. Corpo sem campos extras.
- O link vale 30 minutos, contados do pedido. Limites: 3 por hora por conta para exportar e para pedir exclusão; por origem na confirmação.
- `account_deletions` dura **8 meses** (245 dias). A política informa cópias de segurança por **até 7 meses**.
- Nunca vão para log: e-mail, nome, token ou conteúdo exportado. Só `account_id`.
- Cobertura de 100% no backend e no frontend, sem diretiva de ignorar. WCAG 2.2 AA, alvos `>= 44px`, `1440x900` e `390x844`.
- `modules/privacy` não cria par mútuo em `test_fronteira_dos_modulos.py`.
- Testes com `TMPDIR=/tmp`. `check-api` e `check-e2e` nunca em paralelo no mesmo worktree.
- Proibido tocar: `CONTINUACAO.md`, `compose.override.yaml`, `docs/INGRESSO_API.md`, `docs/skills/`, `docs/HANDOFF.md`, `AGENTS.md` e o worktree `codex/208-config-teste-verificada`.
- Commit de task só depois dos testes dela e da revisão independente (Opus 5.5 · Medium). Merge só com os três reviews sem erros e CI verde. Apagar dumps na VPS exige autorização própria.

## Review Focus

1. Nome, pergunta ou resposta com emoji, aspas e quebra de linha: o arquivo continua JSON UTF-8 válido e fiel (Task 1).
2. Clique duplo em "Baixar meus dados": um arquivo só e uma unidade do limite (Task 3).
3. A resposta da confirmação se perde na rede: repetir mostra sucesso e limpa o aparelho (Tasks 7 e 11).
4. Link aberto num navegador com **outra** conta ativa: ela continua logada e com os dados locais intactos (Tasks 8 e 11).
5. Conta excluída se cadastra de novo com o mesmo e-mail ou Google: nasce conta nova, sem bloqueio nem histórico (Task 7).

## Decisões que a leitura do código acrescentou

- **Ordem das travas.** A seção 6.4 do design cita ação → missão → usuário. O código também trava plano, matéria, baralho e cartão antes de gravar filhos com FK para `users`. Travar `users` antes deles causaria deadlock. Ordem adotada: credencial → `tutor_actions` → `weekly_plans` → `subjects` → `missions` → `flashcard_decks` → `flashcards` → `idempotency_keys` → `users` → bucket global. Todas por `id` crescente. `users` é travado dentro de um savepoint: se uma linha-mãe nasceu no intervalo, volta, trava a nova e repete, até 5 vezes. (Ajuste de 2026-12-11: sem isso, dois caminhos do app davam `40P01`.)
- **Conta que some no meio de uma requisição.** Além da violação de FK, o ORM pode levantar `StaleDataError`, `NoResultFound` ou `AssertionError`. Uma dependência com `yield` trata os quatro: se a conta não existe mais, `401`; se existe, o erro original sobe. O comportamento foi confirmado no FastAPI 0.142.2 instalado.
- **Reaplicação após restauração** é `python -m kairyaquest.modules.privacy.reapply`, e não um arquivo em `scripts/`: a imagem de produção não contém essa pasta.
- **Rollback do app no PR 2.** O worker antigo não conhece `account_deletion` e pararia na primeira intenção desse tipo, segurando todos os e-mails. O runbook cancela essas intenções antes de voltar a imagem.
- **`flashcard_suggestions`** vira chave própria no JSON, porque sugestões não pertencem a um baralho. Entram só as `ready`.

## Mapa de arquivos

| Arquivo | Responsabilidade | PR |
|---|---|---|
| `src/kairyaquest/modules/privacy/classification.py` | Destino de cada tabela e coluna | 1 |
| `src/kairyaquest/modules/privacy/export_service.py` | Monta o arquivo | 1 |
| `src/kairyaquest/modules/privacy/router.py` | As três rotas | 1 e 2 |
| `src/kairyaquest/modules/privacy/models.py` | `AccountDeletion` | 2 |
| `src/kairyaquest/modules/privacy/schemas.py` | Corpos da exclusão | 2 |
| `src/kairyaquest/modules/privacy/deletion_service.py` | Apaga e registra | 2 |
| `src/kairyaquest/modules/privacy/reapply.py` | Reaplica após restauração | 2 |
| `alembic/versions/0022_phase8_account_deletion.py` | Propósito novo e registro | 2 |
| `tests/integration/conta_completa.py` | Preenche todas as tabelas para um aluno | 1 |
| `frontend/src/features/auth/{privacyApi.ts,DataPrivacySection.tsx}` | API e aba "Seus dados" | 1 e 2 |
| `frontend/src/features/auth/DeleteAccount.tsx` | Confirmação pública | 2 |
| `frontend/src/shared/lib/downloadFile.ts` | Download extraído do painel de baralhos | 1 |
| `frontend/src/shared/storage/deviceMarks.ts` | Três marcas do `localStorage` e a limpeza | 2 |
| `frontend/src/shared/i18n/messages/phase8Privacy.{pt-BR,en}.ts` | Textos | 1 e 2 |

---

# PR 1 — Exportação

Preparação: `scripts/novo-worktree.sh fase8-exportacao`; copiar para ele o design e este plano, que entram no primeiro commit. `make db-up` no checkout principal (Docker estava desligado).

### Task 1: Classificação das tabelas e montagem do arquivo

**Files:**
- Create: `src/kairyaquest/modules/privacy/{__init__,classification,export_service}.py`
- Create: `tests/integration/conta_completa.py`
- Test: `tests/unit/test_privacy_classification.py`, `tests/integration/test_account_export.py`

**Interfaces:**
- Produces:
  - `class Erase(StrEnum)`: `OWNER`, `VIA_MISSION`, `RATE_KEYS`, `AI_SETTLEMENT`, `GLOBAL`
  - `@dataclass(frozen=True) class TableRule`: `erase: Erase`, `exported: tuple[str, ...] = ()`, `omitted: Mapping[str, str] = {}` (coluna → motivo), `reason: str | None = None` (motivo da tabela inteira fora)
  - `TABLES: Mapping[str, TableRule]`
  - `@dataclass(frozen=True) class ExportFile`: `filename: str`, `content: bytes` (`repr=False`)
  - `export_account(session: Session, *, user_id: int, clock: Clock) -> ExportFile`
  - Em teste: `@dataclass(frozen=True) class ContaDeTeste` (`id: int`, `account_id: UUID`, `email: str`), `criar_conta_completa(session: Session, *, email: str, agora: datetime) -> ContaDeTeste` e `contar_linhas(engine: Engine, conta: ContaDeTeste) -> dict[str, int]`. A conta guarda o e-mail para achar os limites mesmo depois da exclusão

Colunas exportadas. Toda coluna fora da lista vai em `omitted` com motivo:

| Tabela | Colunas exportadas | Destino no JSON |
|---|---|---|
| `users` | `account_id`, `state`, `display_name`, `created_at`, `locale` | `account` |
| `user_credentials` | `delivery_email` (chave `email`), `email_verified_at` | `account` |
| `user_oauth_identities` | `provider`, `email`, `created_at` | `account.identities[]` |
| `user_coaching_preferences` | tudo menos `user_id` | `preferences.coaching` |
| `user_cosmetic_loadouts` | tudo menos `user_id` | `preferences.cosmetics` |
| `subjects` | tudo menos `user_id` | `subjects[]` |
| `subject_prerequisites` | `prerequisite_id` | `subjects[].prerequisite_ids[]` |
| `subject_links` | `mission_id`, `deck_id`, `created_at` | `subjects[].links[]` |
| `weekly_plans` | `id`, `week_start`, `created_at` | `weekly_plans[]` |
| `missions` | tudo menos `user_id` | `missions[]` |
| `mission_evidence` | `text`, `link`, `submitted_at` | `missions[].evidence` |
| `mission_evaluations` | tudo menos `id`, `mission_id` | `missions[].evaluation` |
| `mission_reschedules` | `previous_deadline`, `new_deadline`, `reason`, `origin`, `rescheduled_at` | `missions[].reschedules[]` |
| `mission_focus_sessions` | `started_at`, `ended_at` | `missions[].focus_sessions[]` |
| `xp_entries` | tudo menos `user_id` | `progress.xp_entries[]` |
| `user_achievements` | `code`, `unlocked_at`, `xp_entry_id` | `progress.achievements[]` |
| `flashcard_decks` | `id`, `title`, `mission_id`, `created_at`, `updated_at`, `archived_at` | `flashcard_decks[]` |
| `flashcards` | `id`, `question`, `answer`, `subject`, `step`, `due_at`, `created_at`, `last_reviewed_at`, `archived_at` | `flashcard_decks[].cards[]` |
| `flashcard_reviews` | `result`, `reviewed_at`, `effective_at`, `received_at`, `status`, `reason` | `flashcard_decks[].cards[].reviews[]` |
| `flashcard_suggestions` | `id`, `candidates` (só `state = 'ready'`) | `flashcard_suggestions[]` |
| `tutor_messages` | tudo menos `user_id`, `client_message_id` | `tutor_conversation[]` |
| `tutor_actions` | tudo menos `user_id`, `message_id`, `operation_id` | `tutor_conversation[].actions[]` |

Fora por inteiro, com `reason`: `auth_sessions`, `auth_tokens`, `auth_rate_buckets`, `email_intentions`, `mission_operations`, `idempotency_keys`, `flashcard_operations`, `ai_reservations`, `ai_usage_buckets`, `user_checkin_dismissals`.

`erase`: `VIA_MISSION` para `mission_evidence` e `mission_evaluations`; `RATE_KEYS` para `auth_rate_buckets`; `AI_SETTLEMENT` para `ai_reservations` e `ai_usage_buckets`; `OWNER` para as demais.

- [ ] **Step 1: Escrever a guarda unitária**

```python
import kairyaquest.main  # noqa: F401  (registra todos os modelos)

def test_toda_tabela_esta_classificada() -> None:
    assert set(TABLES) == set(Base.metadata.tables)

@pytest.mark.parametrize("nome", sorted(TABLES))
def test_toda_coluna_e_exportada_ou_omitida_com_motivo(nome: str) -> None:
    regra = TABLES[nome]
    colunas = {c.name for c in Base.metadata.tables[nome].columns}
    if regra.reason is not None:
        assert not regra.exported and not regra.omitted and regra.reason.strip()
        return
    assert set(regra.exported) | set(regra.omitted) == colunas
    assert not set(regra.exported) & set(regra.omitted)
    assert all(m.strip() for m in regra.omitted.values())

def test_segredos_nunca_sao_exportados() -> None:
    proibidas = {"password_hash", "provider_subject", "token_hash",
                 "auth_secret_hash", "revocation_secret_hash"}
    assert not {c for r in TABLES.values() for c in r.exported} & proibidas
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `TMPDIR=/tmp uv run pytest tests/unit/test_privacy_classification.py -q --no-cov`
Expected: FAIL com `ModuleNotFoundError: kairyaquest.modules.privacy`

- [ ] **Step 3: Implementar `classification.py`** com as regras acima. Rodar de novo. Expected: PASS.

- [ ] **Step 4: Escrever `conta_completa.py` e os testes de integração.** O helper grava ao menos uma linha em cada tabela com `erase != GLOBAL`, usando os modelos, e um teste confere isso com `contar_linhas`. Ele usa textos com `"aspas"`, `😀` e `\n`.

```python
def test_conta_completa_toca_todas_as_tabelas(conta, banco_migrado) -> None:
    linhas = contar_linhas(banco_migrado, conta)
    esperadas = {n for n, r in TABLES.items() if r.erase is not Erase.GLOBAL}
    assert set(linhas) == esperadas and all(linhas.values())

def test_exporta_tudo_do_aluno_e_nada_do_outro(conta, outra, fabrica) -> None:
    with fabrica() as s:
        arquivo = export_account(s, user_id=conta.id, clock=lambda: AGORA)
    dados = json.loads(arquivo.content)
    assert arquivo.filename == "kairyaquest-export-2026-12-11.json"
    assert list(dados) == ["schema_version", "exported_at", "account", "preferences",
        "subjects", "weekly_plans", "missions", "progress", "flashcard_decks",
        "flashcard_suggestions", "tutor_conversation"]
    assert dados["schema_version"] == 1
    assert dados["exported_at"] == "2026-12-11T12:00:00Z"
    assert dados["account"]["email"] == "ana@example.org"
    assert dados["flashcard_decks"][0]["cards"][0]["question"] == 'O que é "😀"?\nExplique'
    assert "bia@example.org" not in arquivo.content.decode()
```

Outros testes no mesmo arquivo, cada um com a asserção indicada:
  - `test_conta_vazia_exporta_listas_vazias`: listas `[]`; `preferences == {"coaching": None, "cosmetics": None}`.
  - `test_arquivados_entram`: matéria, baralho e cartão arquivados aparecem com `archived_at` preenchido.
  - `test_segredos_nao_aparecem`: hash de senha, `provider_subject`, `token_hash` e `fingerprint` gravados pelo helper não estão em `content`.
  - `test_arquivo_e_um_retrato_coerente`: um listener `after_cursor_execute` grava e commita uma missão em outra conexão depois do primeiro `SELECT`; ela não aparece no arquivo.

- [ ] **Step 5: Rodar e ver falhar.** Run: `TMPDIR=/tmp uv run pytest tests/integration/test_account_export.py -q --no-cov`. Expected: FAIL por `export_account` inexistente.

- [ ] **Step 6: Implementar `export_account`.** A primeira instrução é `session.connection(execution_options={"isolation_level": "REPEATABLE READ"})`; quem chama entrega a sessão sem transação aberta. Uma consulta por tabela, com as colunas de `TABLES[...]`, ordenada por chave primária, e agrupamento em memória. Conversões: `datetime` em UTC com sufixo `Z`; `date` em ISO; `UUID` como texto; enum pelo `.value`. Serializar com `json.dumps(..., ensure_ascii=False)` em UTF-8. A data do nome é UTC.

- [ ] **Step 7: Rodar e ver passar**, junto com a fronteira: `TMPDIR=/tmp uv run pytest tests/unit/test_privacy_classification.py tests/unit/test_fronteira_dos_modulos.py tests/integration/test_account_export.py -q --no-cov`. Expected: PASS.

- [ ] **Step 8: Commit** — `feat(privacy): classificacao das tabelas e arquivo de exportacao`

### Task 2: Rota `GET /api/me/export`

**Files:**
- Create: `src/kairyaquest/modules/privacy/router.py`
- Modify: `src/kairyaquest/main.py:229-237` (incluir o router), `docs/ARCHITECTURE.md` (módulo novo)
- Test: `tests/integration/test_account_export_api.py`

**Interfaces:**
- Consumes: `export_account`, `enforce_auth_limits`, `Authenticated`, `SessaoDaRequisicao`, `AuthConfig`, `AuthClock`.
- Produces: `router` (`tags=["privacy"]`), incluído em `main.py`; `GET /api/me/export`.

- [ ] **Step 1: Escrever os testes**

```python
def test_exporta_como_anexo_privado(cliente) -> None:
    r = cliente.get("/api/me/export")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/json"
    assert re.fullmatch(r'attachment; filename="kairyaquest-export-\d{4}-\d\d-\d\d\.json"',
                        r.headers["content-disposition"])
    assert r.headers["cache-control"] == "private, no-store"
    assert r.json()["schema_version"] == 1

def test_quarta_exportacao_na_hora_e_429(cliente) -> None:
    assert [cliente.get("/api/me/export").status_code for _ in range(4)] == [200, 200, 200, 429]
```

  Também: `test_sem_sessao_e_401` (`code == "authentication_required"`); `test_limite_e_por_conta` (a segunda conta recebe `200` depois do `429` da primeira); `test_log_nao_leva_conteudo` (nenhum registro de `caplog` contém o e-mail ou o texto de uma pergunta).

- [ ] **Step 2: Rodar e ver falhar** com `404`: `TMPDIR=/tmp uv run pytest tests/integration/test_account_export_api.py -q --no-cov`
- [ ] **Step 3: Implementar** `def export_my_data(account, request, session, config, clock) -> Response`. Limite com `purpose="data_export"` e `email=str(account.account_id)`, o padrão de `password/change`. `enforce_auth_limits` já termina com commit, então a sessão chega limpa a `export_account`.
- [ ] **Step 4: Rodar e ver passar**, mais `tests/integration/test_private_http_cache.py` e `uv run mypy src tests`.
- [ ] **Step 5: Commit** — `feat(privacy): rota de exportacao dos dados do aluno`

### Task 3: Aba "Seus dados" e download

**Files:**
- Create: `frontend/src/shared/lib/downloadFile.ts`, `frontend/src/features/auth/privacyApi.ts`, `frontend/src/features/auth/DataPrivacySection.tsx`, `frontend/src/shared/i18n/messages/phase8Privacy.{pt-BR,en}.ts`
- Modify: `frontend/src/features/flashcards/DeckImportExportPanel.tsx:22-37`, `frontend/src/features/auth/index.ts`, `frontend/src/pages/AccountPages.tsx:32-39,293-320`, agregadores de mensagens `pt-BR.ts` e `en.ts`
- Test: `downloadFile.test.ts`, `privacyApi.test.ts`, `DataPrivacySection.test.tsx`, `Pages.test.tsx`

**Interfaces:**
- Produces:
  - `downloadFile(file: { content: string; filename: string; mediaType: string }): void`
  - `fetchAccountExport(scope: SessionScope): Promise<{ content: string; filename: string }>`
  - `DataPrivacySection({ scope, account, readOnly })`, com `data-testid="account-data-section"`
  - `AccountTabId` ganha `'data'`, última aba

- [ ] **Step 1: Escrever os testes**
  - `downloadFile`: cria o `Blob` com o tipo, clica no link com o `download` certo e revoga a URL mesmo se o clique lançar.
  - `fetchAccountExport`: chama `requestText('/me/export', { scope })`, lê o nome do `Content-Disposition` e rejeita com `ApiError` de `kind: 'format'` quando falta o nome.
  - Seção: clique baixa e anuncia em `role="status"`; **dois cliques seguidos chamam a API uma vez**; offline (`readOnly`) desativa o botão e mostra a explicação; erro de rede, `429` e genérico têm textos próprios em `role="alert"`.
  - Página: a quinta aba é alcançável por seta, `Home` e `End`.

```tsx
it('ignora o segundo clique enquanto baixa', async () => {
  vi.mocked(fetchAccountExport).mockReturnValue(new Promise(() => undefined))
  render(<DataPrivacySection scope={scope} account={account} readOnly={false} />)
  const button = screen.getByRole('button', { name: 'Baixar meus dados' })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(fetchAccountExport).toHaveBeenCalledTimes(1)
})
```

- [ ] **Step 2: Rodar e ver falhar:** `cd frontend && npx vitest run src/features/auth src/shared/lib src/pages`
- [ ] **Step 3: Implementar.** Extrair `triggerBlobDownload` para `downloadFile` e usá-lo nos dois lugares. O texto do painel é o da seção 4.1 do design, inclusive o aviso sobre rascunhos e revisões ainda não enviados. Usar `Panel`, `Button`, `StatusLine`. Guardar o clique com `useRef`, como em `ConfirmDialog`.
- [ ] **Step 4: Rodar e ver passar**, depois `make check-web`.
- [ ] **Step 5: Commit** — `feat(web): aba Seus dados com download do historico`

### Task 4: E2E, gate, reviews e entrega do PR 1

**Files:**
- Create: `frontend/tests/e2e/phase8-data-account.spec.ts`, `docs/handoff/2026-12-11-fase8-exportacao.md`

- [ ] **Step 1: Escrever o E2E** nos dois tamanhos: entrar, abrir Conta → Seus dados, baixar com `page.waitForEvent('download')`, ler o JSON e conferir `schema_version` e o e-mail da conta; `axe-core` sem violações; botão `>= 44px`.
- [ ] **Step 2: Escrever o handoff do PR**, com `modules/privacy` ausente da lista de módulos do `AGENTS.md` registrado como pendência, já que o arquivo não pode ser tocado aqui.
- [ ] **Step 3: Rodar** `TMPDIR=/tmp make check`. Expected: todos os alvos aprovados.
- [ ] **Step 4: Rodar** `/code-review`, `/design-skills:design-critique` (telas nos dois tamanhos) e `/security-review`. Corrigir com teste antes e repetir até não haver erro.
- [ ] **Step 5: Push de uma ref, PR, CI verde, merge, deploy.** Fora da janela 00:00–01:00 BRT. Conferir `/ready`, o digest em produção e um `401` em `/api/me/export` sem sessão.

---

# PR 2 — Exclusão

Preparação: `scripts/novo-worktree.sh fase8-exclusao`, a partir da `main` já com o PR 1.

### Task 5: Migration `0022`, propósito do token e e-mail

**Files:**
- Create: `alembic/versions/0022_phase8_account_deletion.py`, `src/kairyaquest/modules/privacy/models.py`
- Modify: `alembic/env.py:10-17`, `users/auth_domain.py`, `users/auth_service.py:38-41,122-240`, `users/email_delivery.py:272-286,400-450`, `privacy/classification.py`
- Test: `tests/integration/test_account_deletion_migration.py`, `test_auth_credentials.py`, `test_auth_email_delivery.py`

**Interfaces:**
- Produces:
  - `AuthTokenPurpose.ACCOUNT_DELETION = "account_deletion"`
  - `purpose_allows(purpose: AuthTokenPurpose, state: AccountState) -> bool` em `auth_domain.py`
  - `request_account_deletion(session, *, user_id: int, clock: Clock) -> None`
  - `@dataclass(frozen=True) class DeletionTarget`: `user_id: int`, `account_id: UUID`, `identifiers: tuple[str, ...]` (`repr=False`; e-mails canônico e de entrega e o `account_id`)
  - `lock_deletion_target(session, *, token: str, clock: Clock) -> DeletionTarget`
  - `AccountDeletion(account_id: UUID PK, token_hash: str UNIQUE, deleted_at: datetime)`, sem FK; em `TABLES`, `Erase.GLOBAL` com motivo

- [ ] **Step 1: Escrever os testes**

```python
@pytest.mark.parametrize(("proposito", "estado", "permitido"), [
    (EMAIL_VERIFICATION, PENDING_VERIFICATION, True), (EMAIL_VERIFICATION, ACTIVE, False),
    (PASSWORD_RESET, PENDING_VERIFICATION, True),     (PASSWORD_RESET, ACTIVE, True),
    (ACCOUNT_DELETION, PENDING_VERIFICATION, False),  (ACCOUNT_DELETION, ACTIVE, True),
    (ACCOUNT_DELETION, DISABLED, False),              (PASSWORD_RESET, LEGACY, False),
])
def test_estado_permitido_por_proposito(proposito, estado, permitido) -> None:
    assert purpose_allows(proposito, estado) is permitido

def test_email_de_exclusao_leva_o_link_certo(...) -> None:
    assert mensagem.subject == "Confirme a exclusão da sua conta"
    assert "/account/delete#token=" in mensagem.body
    assert "/account/reset-password" not in mensagem.body
```

  Token: expira 30 minutos após o **pedido**, mesmo enviado depois; recusado quando vencido, de outro propósito, após troca de senha e com a conta `DISABLED` entre envio e confirmação. Conta Google sem senha também recebe o link.
  Migration: `upgrade` aceita o propósito e cria a tabela; `downgrade` com banco limpo volta à `0021`; com intenção, token ou registro de exclusão, levanta `RuntimeError` e não muda nada.

- [ ] **Step 2: Rodar e ver falhar:** `TMPDIR=/tmp uv run pytest tests/integration/test_account_deletion_migration.py tests/integration/test_auth_email_delivery.py tests/integration/test_auth_credentials.py -q --no-cov`
- [ ] **Step 3: Implementar.** `purpose_allows` substitui as condições repetidas em `_request_intention`, `issue_token`, `_lock_action_token` e `_eligible`. `_message` passa a escolher caminho, assunto e corpo por um mapa com os três propósitos, sem `else` implícito. Corpo do e-mail:

```text
Confirme a exclusão da sua conta no KairyaQuest:

{link}

Ao confirmar, sua conta e todo o histórico de estudo são apagados. Não dá para desfazer. O link vale por 30 minutos.

Se não foi você, ignore esta mensagem: nada será apagado. Por segurança, troque sua senha ou encerre as sessões em Conta.
```

- [ ] **Step 4: Rodar e ver passar**, mais `test_migrations.py` e `test_paridade_geral_do_esquema.py`.
- [ ] **Step 5: Commit** — `feat(auth): token e e-mail de exclusao de conta (migration 0022)`

### Task 6: Acerto das reservas de IA e fim tardio das chamadas

**Files:**
- Modify: `src/kairyaquest/modules/ai_usage/service.py`, `src/kairyaquest/modules/tutoring/service.py:555-760,1601-1715`
- Test: `tests/integration/test_ai_usage.py`, `test_ai_consumers.py`, `test_tutoring_service.py`

**Interfaces:**
- Produces: `settle_and_delete_account_usage(session: Session, *, user_id: int, clock: Clock) -> None`. Chama `_lock` (usuário, depois global), acerta e apaga as reservas e os buckets `user:{id}:…`. É sempre a última trava de quem a chama.

- [ ] **Step 1: Escrever os testes**

```python
@pytest.mark.parametrize(("estado", "requisicoes", "tokens"), [
    ("reserved", 0, 0), ("dispatching", 1, 150), ("unknown", 1, 150), ("succeeded", 1, 150),
])
def test_acerto_devolve_a_vaga_e_so_o_custo_nao_enviado(estado, requisicoes, tokens, ...) -> None:
    ...  # reserva de 150 tokens levada ao estado
    settle_and_delete_account_usage(s, user_id=aluno.id, clock=relogio); s.commit()
    assert bucket("global:concurrency").active == 0
    assert (bucket(dia_global).requests, bucket(dia_global).tokens) == (requisicoes, tokens)
    assert reservas_de(aluno.id) == 0 and buckets_com_prefixo(f"user:{aluno.id}:") == 0
```

  - `test_acerto_preserva_reserva_e_bucket_de_outro_aluno`, com os ids `1` e `11`, para pegar erro de prefixo.
  - Tutoria: conta apagada antes do despacho, durante o stream e ao gravar o final. O stream termina com `RespostaFalhou(TEMPO_ESGOTADO)`, nenhuma linha renasce e a vaga global não fica negativa nem presa.
  - Avaliação e sugestões: conta apagada durante a chamada resulta em erro de domínio já mapeado (`404` ou, após a Task 8, `401`), nunca `500`.

- [ ] **Step 2: Rodar e ver falhar:** `TMPDIR=/tmp uv run pytest tests/integration/test_ai_usage.py tests/integration/test_ai_consumers.py tests/integration/test_tutoring_service.py -q --no-cov`
- [ ] **Step 3: Implementar.** `RESERVED` usa `_release`; `DISPATCHING` e `UNKNOWN` usam `_adjust(requests=0, tokens=0, active=-1)`; terminais não mexem em contador. Na tutoria: `_encerrar` trata `AIReservationNotFoundError` como fim; `_completar` devolve `_Recolhida()` quando a resposta não existe mais, no lugar do `assert`; o despacho sem reserva encerra com o mesmo evento.
- [ ] **Step 4: Rodar e ver passar**, mais `test_tutoring_desconexao.py` e `test_evaluation_service.py`.
- [ ] **Step 5: Commit** — `feat(ai): acerta reservas e tolera conta encerrada`

### Task 7: Exclusão em uma transação

**Files:**
- Create: `src/kairyaquest/modules/privacy/deletion_service.py`
- Modify: `users/auth_abuse.py`, `core/log.py:30-51` (`account_id` na allowlist)
- Test: `tests/integration/test_account_deletion.py`, `tests/integration/test_account_deletion_concorrencia.py`, `tests/unit/test_privacy_classification.py`, `tests/unit/test_observability.py`

**Interfaces:**
- Consumes: `lock_deletion_target`, `settle_and_delete_account_usage`, `TABLES`, `conta_completa`.
- Produces:
  - `delete_auth_limits(session, *, identifiers: Iterable[str], secret: bytes) -> None`
  - `ERASE_ORDER: tuple[str, ...]`, das tabelas filhas para as mães
  - `erase_account(session, *, user_id: int, identifiers: tuple[str, ...], abuse_secret: bytes, clock: Clock) -> None`
  - `confirm_account_deletion(session, *, token: str, abuse_secret: bytes, clock: Clock) -> UUID`
  - `DELETION_RECORD_RETENTION = timedelta(days=245)`

- [ ] **Step 1: Escrever os testes**

```python
def test_ordem_cobre_toda_tabela_apagavel_e_respeita_as_fks() -> None:
    especiais = {Erase.GLOBAL, Erase.RATE_KEYS, Erase.AI_SETTLEMENT}
    assert set(ERASE_ORDER) == {n for n, r in TABLES.items() if r.erase not in especiais}
    posicao = {nome: i for i, nome in enumerate(ERASE_ORDER)}
    for nome in ERASE_ORDER:
        for fk in Base.metadata.tables[nome].foreign_keys:
            mae = fk.column.table.name
            if mae in posicao and mae != nome:
                assert posicao[nome] < posicao[mae]

def test_apaga_um_aluno_e_nao_toca_no_outro(...) -> None:
    antes = contar_linhas(engine, bia)
    account_id = confirmar(token_da_ana)
    assert account_id == ana.account_id
    assert set(contar_linhas(engine, ana).values()) == {0}
    assert contar_linhas(engine, bia) == antes
    assert registro().keys() == {"account_id", "token_hash", "deleted_at"}
```

  Um por comportamento:
  - repetir o mesmo token devolve o mesmo `account_id` e não grava de novo;
  - um segundo token da conta já excluída levanta `InvalidAuthTokenError`;
  - falha injetada no último `DELETE` reverte tudo e o mesmo token funciona em seguida;
  - registro com 246 dias some na próxima exclusão; com 244 dias fica;
  - limites por e-mail e por `account_id` somem; os de origem ficam;
  - cadastro por senha e por Google com o mesmo e-mail cria outro `account_id`, sem histórico;
  - o log `account_deleted` tem `account_id` e não tem e-mail, nome ou token.

  Concorrência, com `pg_blocking_pids` e sem `sleep` cego, como em `test_ordem_global_das_travas.py`:
  - duas confirmações simultâneas: ambas com sucesso e um registro só;
  - exclusão contra conclusão de missão, confirmação da Kairya, criação de cartões e vínculo de matéria, nas duas ordens: ninguém recebe `40P01`;
  - com a exclusão parada num `DELETE` (linha de `user_checkin_dismissals` retida por outra conexão), outro aluno reserva IA sem esperar;
  - exclusão com chamada de IA em voo: `global:concurrency` volta ao valor anterior.

- [ ] **Step 2: Rodar e ver falhar:** `TMPDIR=/tmp uv run pytest tests/unit/test_privacy_classification.py tests/integration/test_account_deletion.py tests/integration/test_account_deletion_concorrencia.py -q --no-cov`
- [ ] **Step 3: Implementar `erase_account`:** travas na ordem de "Decisões", `DELETE` explícito por `ERASE_ORDER` (por `user_id`, ou pelas missões do aluno em `VIA_MISSION`), limites, `settle_and_delete_account_usage` e, por fim, `users`. `flashcard_suggestions` sai antes das reservas; `mission_reschedules`, antes de `mission_operations`. `users` é o último item de `ERASE_ORDER` e sai depois do acerto de IA.
- [ ] **Step 4: Implementar `confirm_account_deletion`:** consultar o registro pelo hash; `lock_deletion_target`; se levantar `InvalidAuthTokenError`, consultar o registro **de novo** antes de propagar, porque a confirmação concorrente pode ter terminado durante a espera; apagar; gravar o registro; remover os vencidos. O commit é da rota, e o log sai depois dele.
- [ ] **Step 5: Rodar e ver passar.**
- [ ] **Step 6: Commit** — `feat(privacy): exclusao completa da conta em uma transacao`

### Task 8: Rotas de pedido e confirmação, e `401` para conta encerrada

**Files:**
- Create: `src/kairyaquest/modules/privacy/schemas.py`
- Modify: `privacy/router.py`, `users/auth_dependencies.py:106-125`, `users/auth_errors.py`, `main.py:340-366,868-890`, `tests/integration/e2e_app.py`
- Test: `tests/integration/test_account_deletion_api.py`, `tests/unit/test_auth_dependencies.py`

**Interfaces:**
- Produces:
  - `POST /api/me/deletion-request`, corpo `{}` → `202 {"status": "accepted"}`
  - `POST /api/account-deletion/confirm`, corpo `{"token": str}` → `200 {"status": "deleted", "account_id": UUID}`
  - `EmailUnavailableError` → `503`, `code = "email_unavailable"`
  - `email_available(config: AuthConfig) -> bool`, dependência trocável no E2E
  - `account_guard(...) -> Iterator[AuthenticatedAccount]`; `Authenticated` passa a depender dela, que depende de `get_authenticated_account`, sem mudar a assinatura desta

- [ ] **Step 1: Escrever os testes**
  - Pedido: `202` e uma intenção; `401` sem sessão; `403` sem CSRF; `422` com campo extra, inclusive `email`; quarta tentativa na hora `429`; sem e-mail configurado `503 email_unavailable`, sem gastar o limite.
  - Confirmação: `200` sem cookie de sessão, só com a pré-sessão; `400 invalid_auth_token` para vencido e inexistente, com corpo idêntico; `403` sem CSRF; `GET` na rota `405` e nada apagado; limite por origem `429`.
  - Cookies: apagados quando são da conta excluída e na repetição após resposta perdida; **preservados quando são de outra conta**, que segue respondendo `200` em `/api/me`.
  - `422` da confirmação não devolve o token recebido.
  - Conta que some no meio: gravação retida na trava de `users` recebe `401 authentication_required`; `PATCH /api/me` concorrente também. Com a conta viva, o mesmo `IntegrityError` continua `500`.

```python
def test_guarda_so_converte_quando_a_conta_sumiu(...) -> None:
    guarda = account_guard(principal, sessao_sem_a_conta); next(guarda)
    with pytest.raises(AuthenticationRequiredError):
        guarda.throw(StaleDataError("0 linhas"))
    guarda = account_guard(principal, sessao_com_a_conta); next(guarda)
    with pytest.raises(StaleDataError):
        guarda.throw(StaleDataError("0 linhas"))
```

- [ ] **Step 2: Rodar e ver falhar:** `TMPDIR=/tmp uv run pytest tests/integration/test_account_deletion_api.py tests/unit/test_auth_dependencies.py -q --no-cov`
- [ ] **Step 3: Implementar.** A confirmação exige `require_auth_origin` e `require_auth_csrf`, sem `require_matching_session_context`. Limites: `account_deletion_request` com `email=str(account_id)` e `account_deletion_confirmation` só por origem. Depois de apagar e antes do commit, os cookies são limpos se não existir mais sessão com o hash do cookie. `account_guard` captura `IntegrityError`, `StaleDataError`, `NoResultFound` e `AssertionError`, faz `rollback` e consulta `users`. A redação do `422` em `main.py` passa a incluir `/api/account-deletion/`.
- [ ] **Step 4: Rodar e ver passar**, mais `test_resource_authorization.py`, `test_private_http_cache.py`, `test_auth_sessions.py` e `uv run mypy src tests alembic`.
- [ ] **Step 5: Commit** — `feat(privacy): rotas de pedido e confirmacao da exclusao`

### Task 9: Reaplicação após restauração e runbook

**Files:**
- Create: `src/kairyaquest/modules/privacy/reapply.py`
- Modify: `docs/deploy/production.md` (seções 7 e 8)
- Test: `tests/integration/test_account_deletion_reapply.py`

**Interfaces:**
- Produces: `reapply_deletions(factory: Callable[[], Session], *, abuse_secret: bytes, clock: Clock) -> int` e `main() -> int`, que imprime só a quantidade.

- [ ] **Step 1: Escrever os testes:** conta restaurada com registro é apagada e devolve `1`; segunda execução devolve `0`; conta sem registro fica; registros não são alterados nem expurgados; uma falha na segunda conta preserva a primeira já commitada; a saída não contém e-mail.
- [ ] **Step 2: Rodar e ver falhar:** `TMPDIR=/tmp uv run pytest tests/integration/test_account_deletion_reapply.py -q --no-cov`
- [ ] **Step 3: Implementar:** uma transação por conta, usando `erase_account`. Rodar e ver passar.
- [ ] **Step 4: Atualizar o runbook.**
  - **Restauração:** parar `api` e `web`; salvar o registro do banco atual, ou do dump mais recente, com `pg_dump --data-only --inserts --on-conflict-do-nothing --table=account_deletions`; restaurar; `alembic upgrade head`; carregar o registro; `python -m kairyaquest.modules.privacy.reapply`; só então subir `api` e `web`. Registrar a janela de até 6 horas em perda total.
  - **Rollback do app:** antes de voltar a imagem, cancelar as intenções `account_deletion` em `pending` ou `sending`, zerando `lease_id` e `lease_expires_at`. Não fazer downgrade da `0022` com exclusões registradas.
  - **Retenção:** dumps por 30 dias.
- [ ] **Step 5: Ensaiar a restauração** em banco de teste isolado, com dump real do esquema `0022`, e anotar o resultado no handoff.
- [ ] **Step 6: Commit** — `feat(privacy): reaplica exclusoes apos restaurar backup`

### Task 10: Pedido de exclusão em "Seus dados"

**Files:**
- Modify: `frontend/src/features/auth/{privacyApi.ts,DataPrivacySection.tsx}`, `phase8Privacy.{pt-BR,en}.ts`
- Test: `privacyApi.test.ts`, `DataPrivacySection.test.tsx`

**Interfaces:**
- Produces: `requestAccountDeletion(scope: SessionScope): Promise<void>`

- [ ] **Step 1: Escrever os testes:** o botão abre o `ConfirmDialog`; cancelar não chama a API; confirmar mostra "Enviamos um link para **ana@example.org**. Ele vale por 30 minutos. Sua conta continua ativa até você confirmar."; `503 email_unavailable`, `429`, rede e genérico têm textos próprios e fecham o diálogo; offline desativa com explicação.
- [ ] **Step 2: Rodar e ver falhar:** `cd frontend && npx vitest run src/features/auth`
- [ ] **Step 3: Implementar** o segundo painel da seção 4.1 do design. Rodar e ver passar.
- [ ] **Step 4: Commit** — `feat(web): pedido de exclusao de conta`

### Task 11: Página `/account/delete` e limpeza do aparelho

**Files:**
- Create: `frontend/src/features/auth/DeleteAccount.tsx`, `frontend/src/shared/storage/deviceMarks.ts`
- Modify: `shared/storage/localDatabase.ts`, `features/auth/{sessionStore.ts,index.ts,privacyApi.ts}`, `app/{routes.ts,AccountGate.tsx}`, `pages/AccountPages.tsx`, `features/kairya/dailyOpening.ts:5-6`, `features/campaigns/lanternReveal.ts:4`
- Test: os `*.test.ts(x)` correspondentes e `DeleteAccount.test.tsx`

**Interfaces:**
- Produces:
  - `LocalDatabase.purgeAccount(accountId: string): Promise<void>`
  - `SessionStore.purgeDeletedAccount(accountId: string): Promise<void>`
  - `confirmAccountDeletion(token: string, csrfToken: string): Promise<{ accountId: string }>` (`auth: 'bootstrap'`)
  - `clearDeviceMarks(storage: Storage | null): void`, com as três chaves exportadas daqui e reutilizadas pelas features
  - `APP_PATHS.deleteAccount = '/account/delete'`; rota `{ kind: 'delete-account' }`, pública

- [ ] **Step 1: Escrever os testes de armazenamento.** `purgeAccount` apaga os cinco stores da conta e a época dela, avança a época global e funciona **sem sessão ativa e com sessão vencida**. Se a conta era a ativa, remove também `active` e a capacidade dessa sessão, e marca a saída como no logout. Com **outra** conta ativa, nada dela muda e a transação dela continua válida. Uma aba com o escopo antigo recebe `stale_session`.

```ts
it('limpa a conta excluída e preserva a outra que está ativa', async () => {
  await db.activateSession(bia)
  await db.purgeAccount(ana.accountId)
  expect(await countOwned(db, ana.accountId)).toBe(0)
  expect(await countOwned(db, bia.accountId)).toBe(5)
  await expect(db.withOwnerTransaction(bia, ['drafts'], 'readonly', noop)).resolves.toBeUndefined()
})
```

- [ ] **Step 2: Escrever os testes da tela:** abrir não chama a API e remove o token da URL; "Excluir definitivamente" confirma uma vez, mesmo com clique duplo; sucesso mostra "Sua conta foi excluída", o aviso sobre outros aparelhos e o link para a entrada; **falha de rede permite repetir e a repetição termina em sucesso**; sem token e com `400` aparece a mesma mensagem, com o caminho Conta → Seus dados; falha da limpeza local mantém o sucesso e orienta a limpar os dados do site; "Manter a conta" navega sem chamar a API; o foco vai para o título do resultado; marcas do aparelho só somem se a conta ativa era a excluída, e idioma, som e painel ficam.
- [ ] **Step 3: Rodar e ver falhar:** `cd frontend && npx vitest run src/shared/storage src/features/auth src/app src/pages`
- [ ] **Step 4: Implementar.** `purgeAccount` é uma transação sobre todos os stores e não usa `withOwnerTransaction`, que exige sessão válida. `purgeDeletedAccount` invalida a memória quando o escopo é da conta excluída. A tela reutiliza `extractAndStripHashToken`, `getCsrf` e `PublicAuthLayout`. Rodar e ver passar; depois `make check-web`.
- [ ] **Step 5: Commit** — `feat(web): confirmacao da exclusao e limpeza do aparelho`

### Task 12: Política, E2E, gate, reviews e entrega do PR 2

**Files:**
- Modify: `frontend/src/shared/i18n/messages/phase7Legal.{pt-BR,en}.ts`, `frontend/src/pages/LegalPages.tsx`, `frontend/tests/e2e/phase8-data-account.spec.ts`
- Create: `docs/handoff/<data>-fase8-exclusao.md`
- Test: `LegalPages.test.tsx`

- [ ] **Step 1: Atualizar a política**, com teste nos dois idiomas. Ela descreve os dois botões em Conta → Seus dados; mantém `avisos@kairyaquest.io`; diz que cópias de segurança criptografadas podem conservar os dados por **até 7 meses**, só para recuperação de desastre; que um registro sem nome, e-mail ou conteúdo fica por **8 meses**; que outros aparelhos bloqueiam os dados em até 24 horas, mas só os apagam quando o aluno limpa o site; e cita o e-mail de exclusão entre os transacionais. A data de revisão é a do merge.
- [ ] **Step 2: Estender o E2E** nos dois tamanhos: pedir; ler o link em `/_e2e/emails`; abrir e conferir que a conta ainda entra; confirmar; conferir IndexedDB vazio da conta e login recusado. Incluir conta Google, outra conta ativa no navegador, `axe-core` e alvos `>= 44px`. O E2E substitui `email_available` por `True`.
- [ ] **Step 3: Rodar** `TMPDIR=/tmp make check`. Expected: todos os alvos aprovados.
- [ ] **Step 4: Rodar** `/code-review`, `/design-skills:design-critique` e `/security-review`. Corrigir com teste antes e repetir até não haver erro.
- [ ] **Step 5: Push, PR, CI verde e merge.** O deploy espera a etapa operacional abaixo.

---

# Operação — antes do deploy do PR 2

- [ ] **Step 1: Listar, sem apagar,** os dumps do KairyaQuest na VPS com mais de 30 dias: nomes, datas, total e espaço. Conferir se o backup completo inclui essa pasta.
- [ ] **Step 2: Mostrar a lista e pedir autorização própria.** Sem ela, o PR 2 não vai para produção, porque a política prometeria um prazo falso.
- [ ] **Step 3: Ativar a retenção de 30 dias** restrita ao padrão de nome dos dumps do KairyaQuest. Conferir que o dump mais recente ficou e que os outros projetos não foram tocados. Não mexer no Backblaze.
- [ ] **Step 4: Deploy do PR 2,** fora de 00:00–01:00 BRT: `pg_dump`, digests atuais anotados, `alembic upgrade head`, `api` e `web`. Conferir `/ready`, a versão `0022` e o fluxo completo com uma conta de teste criada e excluída em produção.
- [ ] **Step 5: Atualizar o handoff** em `.claude/handoff/fase8-dados-e-conta.md`.
