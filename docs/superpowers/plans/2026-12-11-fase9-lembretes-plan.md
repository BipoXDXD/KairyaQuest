# Fase 9 — Lembretes com o app fechado: plano de implementação

> **Mudança pedida pelo responsável em 2026-12-11:** concluir sem esperar por ele. O controlador gera a chave VAPID na VPS com o
> comando do runbook (o valor vai direto ao arquivo, sem aparecer) e liga o envio. A conferência em celular físico continua
> sendo a única que só o responsável pode fazer.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a Kairya avisa uma vez por dia, no horário escolhido e só se houver algo pendente, mesmo com o app fechado.

**Architecture:** um módulo novo, `modules/reminders`, lê o check-in de `tutoring` e envia Web Push por uma thread da API. O dia é encerrado no banco antes do envio, então dois workers não avisam em dobro. No front, uma feature nova cuida da inscrição do navegador; o service worker mostra o aviso e trata o toque.

**Tech Stack:** Python 3.14, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 18, `httpx2`; React, TypeScript, service worker; pytest, Vitest, Playwright, axe-core. Dependências novas: `http-ece`, `py-vapid`, `cryptography`.

**Spec:** `docs/superpowers/specs/2026-12-11-fase9-lembretes-design.md`

## Global Constraints

- Base: `main` **depois do PR 2 da Fase 8**. Alembic `0022` → `0023`. Um PR só. Linhas citadas aqui foram lidas antes desse merge: confira pelo nome do símbolo.
- Chaves JSON e rotas em inglês; interface em pt-BR e en. Toda mutação exige JSON, sessão e CSRF.
- Hora cheia de 6 a 22, padrão 19, fuso `America/Sao_Paulo`. Até 5 aparelhos. Aparelho vale 30 dias sem abrir. Aviso vale até 3 horas. Ativar e testar: 10 por hora por conta, cada um.
- Nunca vão para log, resposta ou exportação: `endpoint`, `p256dh`, `auth`, chave privada, texto do aviso.
- Nenhuma transação aberta durante a chamada de rede. Nenhum teste alcança um serviço de push real.
- Versões exatas: `http-ece==1.2.1`, `py-vapid==1.9.6`, `cryptography==50.0.2`.
- Cobertura de 100% nos dois lados, sem diretiva de ignorar. WCAG 2.2 AA, alvos `>= 44px`, `1440x900` e `390x844`.
- `modules/reminders` não importa `privacy`. Nenhum par mútuo novo em `test_fronteira_dos_modulos.py`.
- Testes com `TMPDIR=/tmp`. `check-api` e `check-e2e` nunca em paralelo no mesmo worktree. **Um comando pesado por vez na máquina:** cada commit roda `make check` inteiro, então as frentes fazem commit uma de cada vez.
- Proibido tocar: `CONTINUACAO.md`, `compose.override.yaml`, `docs/INGRESSO_API.md`, `docs/skills/`, `docs/HANDOFF.md`, `AGENTS.md` e worktrees de outras sessões.
- Implementadores: Opus 5.5 · High. Revisores: Opus 5.5 · Medium. Nunca Haiku. Cada task só recebe commit depois dos testes dela e de uma revisão independente.

**Skills por task.** Backend: `superpowers:test-driven-development` e `python-testing-patterns`. Banco (Tasks 2 e 4): `supabase-postgres-best-practices` e `postgresql-code-review`. Front: `/vitest`. Telas (Tasks 9 e 11): `/frontend-design:frontend-design`, `/impeccable` e `/ui-ux-pro-max`, sempre dentro do `DESIGN.md`. PR: `/code-review`, `/design-skills:design-critique` e `/security-review`.

## Review Focus

1. A resposta da ativação se perde e o aluno toca de novo: o aparelho mantém o mesmo `id` e recebe um aviso, não dois (Task 4).
2. O aluno sai da conta **sem internet** e fecha o app: nenhum aviso chega depois (Task 10).
3. O navegador troca a inscrição enquanto o envio à antiga recebe `410`: a nova não é apagada (Task 6).
4. O aluno liga a pausa no formulário logo abaixo: o alerta "nada será enviado" aparece sem recarregar (Task 9).
5. A chave do servidor foi trocada: ativar de novo funciona, em vez de falhar para sempre no navegador (Task 8).

## Decisões que a leitura do código acrescentou

- **Ordem das travas.** `push_subscriptions` tem FK para `users` e para `auth_sessions`. Sem cuidado, um INSERT seguraria a sessão e esperaria `users`, o que contraria o comentário de `_lock_account` em `privacy/deletion_service.py` e pode dar `40P01`. Por isso toda escrita de aparelho trava **primeiro** a linha de `reminder_settings` do aluno. `reminder_settings` e `push_subscriptions`, nessa ordem, entram no fim de `LOCK_ORDER`, antes de `users`. Em `ERASE_ORDER`, `push_subscriptions` vem antes de `auth_sessions`.
- **Dia encerrado também sem aparelho.** O worker encerra o dia de toda linha na hora, mesmo sem aparelho que possa receber. Sem isso, quem sai e entra de novo às 20h receberia um aviso tardio.
- **"Primeiro aparelho"** é não haver outro que possa receber agora. Ativar com a hora já passada encerra o dia; com a hora ainda por vir, vale hoje. A hora cheia conta como passada desde o minuto zero: às 19h10, escolher 19h começa amanhã.
- **Voltar atrás no horário não reabre o dia.** Trocar para uma hora passada encerra hoje. É a leitura literal da regra 4.
- **Logout sem internet.** `performLogout` nem chama a API quando está offline: a revogação fica na fila até o app abrir de novo, e o servidor seguiria avisando. Sem a confirmação da API, o front cancela a inscrição do navegador. Ao voltar, o aluno ativa de novo.
- **Pausa e silêncio na tela.** O design pede o alerta, mas a lista do `GET` não traz o motivo. O contrato ganha `blocked_by`, calculado no servidor, para a regra não ser reescrita no front.
- **`422` ecoa a entrada.** O handler padrão devolveria `endpoint` e chaves. `/api/me/reminders` entra na lista redigida em `main.py` (`_validacao_da_requisicao`).
- **`.env` com variáveis novas.** `Settings` recusa chave desconhecida no `.env`. `ConfiguracaoDePush` precisa ser herdada por `Settings`, senão a API não sobe com as variáveis presentes.
- **Contato do VAPID.** O `py-vapid` 1.9.6 aceita só `https://host`, sem barra final nem caminho. `str(HttpUrl)` acrescenta a barra: é preciso tirá-la.
- **"Configurar" no banner.** `navigate` recusa `?` e `#`, e a tela da conta sempre abre em Perfil. `SessionsPage` ganha `initialTab`.
- **Host da Microsoft: incluído como `*.notify.windows.com`.** Duas páginas oficiais, lidas em 2026-12-11, sustentam isso juntas: a do [Edge](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/forcebuiltinpushmessagingclient) diz que ele usa o WNS, e a do [WNS](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/push-notifications/wns-overview) manda aceitar só `notify.windows.com`, com subdomínio variável. **Nenhuma delas diz a frase completa para Web Push.** Mozilla: `updates.push.services.mozilla.com` ([autopush](https://autopush.readthedocs.io/en/stable/http.html)).
- **Versões** (PyPI, 2026-12-11). `http-ece` 1.2.1 é de 08/2024, só em código-fonte: o `uv sync` o compila. A 1.2.2 saiu hoje e fica de fora. `py-vapid` 1.9.6 é de 14/10/2026. `cryptography` 50.0.2 é de 30/09/2026; a 51 tem dias. Li o código das duas primeiras; **não executei o conjunto com Python 3.14**. O Step 1 da Task 3 confirma. As duas não têm tipos: precisam de exceção localizada no mypy.

## Contrato congelado

Vale a partir da Task 1. Mudança aqui exige avisar as duas frentes.

`GET /api/me/reminders` → `200`. O `PATCH` devolve o mesmo corpo:

```json
{
  "available": true,
  "public_key": "BElid3...base64url, sem '='",
  "reminder_hour": 19,
  "blocked_by": null,
  "show_offer": true,
  "devices": [{"id": "7b0c8c0e-3c59-4d0e-9a55-0d8a4f5f2a11", "platform": "ios",
               "created_at": "2026-12-11T12:00:00Z", "last_opened_at": "2026-12-11T12:00:00Z"}]
}
```

- `blocked_by`: `null`, `"paused"` ou `"quiet_hours"` (a hora escolhida cai na janela). Pausa vence. `devices`: só os que podem receber agora, do aberto há menos tempo para o mais antigo.
- Sem chaves no servidor: `available: false`, `public_key: null`, `show_offer: false`. `show_offer` é verdadeiro com servidor disponível, oferta nunca dispensada e nenhum aparelho. Ativar também a encerra.

| Rota | Corpo | Sucesso | Erros próprios |
|---|---|---|---|
| `PATCH /api/me/reminders` | `{"reminder_hour": 20}` ou `{"offer_dismissed": true}`, ou os dois | `200` | `422` |
| `POST …/devices` | `{"endpoint", "p256dh", "auth", "platform"}` | `200 {"id"}` | `422`, `429`, `503 push_unavailable` |
| `PATCH …/devices/{id}` | `{"endpoint", "p256dh", "auth"}` | `204` | `404 device_not_found`, `422`, `503` |
| `DELETE …/devices/{id}` | — | `204` | `404 device_not_found` |
| `POST …/devices/{id}/test` | `{}` | `204` | `404`, `410 device_expired` (já apagado), `429`, `502 push_failed`, `503` |

- Corpo sem campos extras; `PATCH` vazio é `422`. `p256dh` e `auth` em base64url sem `=`, com 65 e 16 bytes. `platform`: `ios`, `android`, `macos`, `windows`, `linux` ou `other`.
- Erro sempre `{"detail", "code"}`. Os comuns já existem: `401 authentication_required`, `403 csrf_rejected`, `409 session_changed`, `429 auth_rate_limited`. O `422` é redigido e não traz `code`.

**Mensagem do push**, depois de descriptografada: `{"body": "3 cartões para revisar hoje.", "target": "flashcards"}`. `target` é `headquarters` ou `flashcards`. O título `Kairya` é fixo no service worker.

## Frentes, donos e conflitos

| Frente | Worktree e branch | Arquivos |
|---|---|---|
| **A. Backend** (Tasks 2 a 6) | `scripts/novo-worktree.sh fase9` → `wt/fase9` | `src/`, `alembic/`, `tests/`, `pyproject.toml`, `uv.lock`, `.env.example`, `docs/ARCHITECTURE.md` |
| **B. Frontend** (Tasks 7 a 12) | `scripts/novo-worktree.sh fase9-web` → `wt/fase9-web` | `frontend/src/` |
| **Junção** (Tasks 13 e 14) | `wt/fase9` | `frontend/tests/e2e/`, `tests/integration/e2e_app.py`, `scripts/e2e-env.sh`, `docs/deploy/production.md`, `DESIGN.md`, `docs/handoff/` |

A Task 1 fica em `wt/fase9`. Depois dela, `wt/fase9-web` faz `git merge --ff-only wt/fase9` e as frentes não se esperam mais. No fim, `wt/fase9` mescla `wt/fase9-web` localmente. Só `wt/fase9` é enviada; **um PR**.

| Conflito com a Fase 10 (ela entra depois e faz rebase) | Como evitar |
|---|---|
| Textos | Arquivo próprio `phase9Reminders.{pt-BR,en}.ts`; uma linha em cada agregador |
| Política | Parágrafo novo, com chave no arquivo da Fase 9. Não editar o `p1`, da Groq. Só `legal.updated` conflita: vale a data do último merge |
| `AppShell.tsx` | Até ~10 linhas, só na Task 11 |
| `Headquarters.tsx` e `KairyaCheckInBanner.tsx` | Uma prop em cada; a lógica fica em `features/reminders` |
| `modules/tutoring` | A Fase 9 só importa `ler_checkin`. Nenhuma edição |
| `ARCHITECTURE.md`, `production.md`, `.env.example` | Blocos próprios, sem reordenar os vizinhos |

## Mapa de arquivos

| Arquivo | Responsabilidade |
|---|---|
| `src/kairyaquest/modules/reminders/domain.py` | Regras puras: hora, validade, texto, bloqueio |
| `src/kairyaquest/modules/reminders/service.py` | Leitura e gravação: horário, aparelhos, reserva do dia |
| `src/kairyaquest/modules/reminders/push_sender.py` | Hosts aceitos, criptografia, VAPID e transporte |
| `src/kairyaquest/modules/reminders/worker.py` | Rodada e thread |
| `src/kairyaquest/modules/reminders/{models,router,schemas,errors,dependencies}.py` | Tabelas e HTTP |
| `frontend/src/pwa/pushNotifications.ts` | `push` e `notificationclick` |
| `frontend/src/features/reminders/` | API, suporte, inscrição, seção, renovação e oferta |
| `frontend/src/shared/lib/pushSubscription.ts` | Cancela a inscrição do navegador |

---

### Task 1: Contrato e preparação

**Files:**
- Create: `frontend/src/features/reminders/contract.fixture.json`
- Commit inicial também leva o design e este plano

**Interfaces:**
- Produces: a fixture com o JSON do `GET` acima. O pytest confere a resposta real contra as chaves dela; o Vitest a decodifica. Se um lado mudar, um teste cai.

- [ ] **Step 1:** Conferir que a `main` tem a `0022` e o PR 2 da Fase 8. Se não tiver, parar.
- [ ] **Step 2:** Criar o worktree `fase9`, copiar design e plano, gravar a fixture.
- [ ] **Step 3: Commit** — `docs(reminders): design, plano e contrato da Fase 9`
- [ ] **Step 4:** Criar `fase9-web` e avançar com `git merge --ff-only wt/fase9`. O `AGENTS.md` pode não estar no worktree: nesse caso, ler o do checkout principal.

---

# Frente A — Backend

### Task 2: Migration `0023`, modelos, privacidade

**Files:**
- Create: `alembic/versions/0023_phase9_reminders.py`, `src/kairyaquest/modules/reminders/{__init__,domain,models}.py`
- Modify: `alembic/env.py`, `privacy/{classification,deletion_service,export_service,cleanup,cleanup_worker}.py`, `tests/integration/conta_completa.py`
- Test: `tests/integration/test_reminders_migration.py`, `test_account_deletion_concorrencia.py`, `test_account_export.py`, `test_privacy_cleanup.py`, `tests/unit/test_privacy_classification.py`, `test_privacy_cleanup_worker.py`

**Interfaces:**
- Produces:
  - `ReminderSettings` e `PushSubscription`, com as colunas do design. `CHECK` para hora, tamanhos e plataforma
  - Em `domain.py`: `DEFAULT_HOUR = 19`, `MAX_DEVICES = 5`, `DEVICE_LIFETIME = timedelta(days=30)`, `class Platform(StrEnum)`
  - `purge_stale_subscriptions(factory, *, clock, batch_size=...) -> int`, com a mesma forma de `purge_rate_buckets`
  - No JSON exportado: `preferences.reminders` (`reminder_hour`) e `reminder_devices[]` (`platform`, `created_at`, `last_opened_at`). `schema_version` continua `1`, porque só há acréscimo

- [ ] **Step 1: Escrever os testes.** Migration: sobe e desce com tabelas vazias; `downgrade` recusa com `RuntimeError` se houver linha, como a `0022`; paridade com os modelos. `test_segredos_nunca_sao_exportados` ganha `endpoint`, `p256dh` e `auth_secret`. `conta_completa` grava horário e aparelho; exportação e exclusão os cobrem. Limpeza: apaga com 30 dias sem abrir, mantém com 29 e mantém a de sessão revogada recente. A falha de uma limpeza não impede as outras. Exclusão parada com tudo travado × gravação de aparelho, e o inverso, com o `Palco` existente. Nenhum lado recebe `40P01`. Aqui o outro lado é um INSERT que trava `reminder_settings` antes; a Task 4 troca pelo serviço real.

```python
def test_ordem_das_travas_dos_lembretes() -> None:
    assert LOCK_ORDER[-2:] == ("reminder_settings", "push_subscriptions")
    assert ERASE_ORDER.index("push_subscriptions") < ERASE_ORDER.index("auth_sessions")
```

- [ ] **Step 2: Rodar e ver falhar:** `TMPDIR=/tmp uv run pytest tests/integration/test_reminders_migration.py tests/unit/test_privacy_classification.py -q --no-cov`
- [ ] **Step 3: Implementar.** Índice só nas duas FKs; `endpoint` já tem o do `UNIQUE`. Nada de índice por horário. DDL congelado na migration, sem importar os modelos. Atualizar o comentário de `_lock_account` com a regra nova.
- [ ] **Step 4: Rodar, ver passar e fazer commit**, mais `test_account_deletion.py`, `test_paridade_geral_do_esquema.py`, `test_fronteira_dos_modulos.py` e `uv run mypy src tests alembic`. Commit: `feat(reminders): tabelas de lembrete na exportacao, exclusao e limpeza`

### Task 3: Configuração e envio

**Files:**
- Create: `src/kairyaquest/modules/reminders/push_sender.py`
- Modify: `pyproject.toml`, `uv.lock`, `core/config.py`, `.env.example`, `tests/conftest.py`
- Test: `tests/unit/test_push_sender.py`, `tests/unit/test_config.py`

**Interfaces:**
- Produces:
  - `class ConfiguracaoDePush(ConfiguracaoDeLog)`: `push_enabled: bool = False`, `push_vapid_private_key: SecretStr | None`, `push_contact_url: HttpUrl | None`; `Settings` passa a herdá-la
  - `is_allowed_endpoint(url: str) -> bool`
  - `@dataclass(frozen=True) class PushTarget`: `id: UUID`, `endpoint: str`, `p256dh: bytes`, `auth_secret: bytes` (os três últimos com `repr=False`)
  - `class PushOutcome(StrEnum)`: `DELIVERED`, `GONE`, `RETRY`, `REJECTED`; `@dataclass(frozen=True) class PushResult`: `outcome: PushOutcome`, `status: int | None`
  - `class PushSender(*, private_key: str, contact: str, clock: Clock, transport: httpx2.BaseTransport | None = None)`, com `public_key: str` e `send(target: PushTarget, payload: bytes, *, ttl: int, topic: str) -> PushResult`
  - `load_push_sender(config: ConfiguracaoDePush, *, clock: Clock = system_now) -> PushSender | None`; levanta `PushConfigurationError`, sem o valor da chave na mensagem

- [ ] **Step 1: Fixar as dependências** e rodar `uv sync --locked`. Se uma delas não instalar ou não funcionar no Python 3.14, parar e avisar. No mypy, `ignore_missing_imports` só para `http_ece` e `py_vapid`, com o motivo ao lado.
- [ ] **Step 2: Escrever os testes**

```python
@pytest.mark.parametrize(("url", "aceito"), [
    ("https://fcm.googleapis.com/fcm/send/abc", True),
    ("https://web.push.apple.com/abc", True),
    ("https://updates.push.services.mozilla.com/wpush/v2/abc", True),
    ("https://wns2-bl2p.notify.windows.com/w/?token=abc", True),
    ("http://fcm.googleapis.com/x", False), ("https://fcm.googleapis.com:8443/x", False),
    ("https://user@fcm.googleapis.com/x", False), ("https://fcm.googleapis.com.evil.example/x", False),
    ("https://evilpush.apple.com/x", False), ("https://push.apple.com/x", False),
    ("https://127.0.0.1/x", False), ("https://fcm.googleapis.com\\@evil.example/x", False),
])
def test_hosts_aceitos(url: str, aceito: bool) -> None:
    assert is_allowed_endpoint(url) is aceito

def test_aparelho_descriptografa_a_mensagem(aparelho, capturado, sender) -> None:
    sender.send(aparelho.alvo, b'{"body":"oi"}', ttl=600, topic="kairya-reminder")
    assert http_ece.decrypt(
        capturado.content, private_key=aparelho.privada, auth_secret=aparelho.auth
    ) == b'{"body":"oi"}'
    assert capturado.headers["ttl"] == "600"
    assert capturado.headers["topic"] == "kairya-reminder"
    assert capturado.headers["content-encoding"] == "aes128gcm"
```

  Também: assinatura VAPID válida, `aud` é a origem do endereço, `exp` em até 24 h e `sub` sem barra final; `201` → `DELIVERED`; `404` e `410` → `GONE`; `429`, `503` e queda de rede → `RETRY`; `302`, `400` e `403` → `REJECTED`, sem seguir o redirecionamento; host recusado nunca chega ao transporte; `caplog` e `repr` sem endereço nem chave; ligado sem chave, com chave inválida ou sem contato: `PushConfigurationError`; desligado: `None`, mesmo com chave ruim.

- [ ] **Step 3: Rodar e ver falhar:** `TMPDIR=/tmp uv run pytest tests/unit/test_push_sender.py -q --no-cov`
- [ ] **Step 4: Implementar.** Um `httpx2.Client` por envio, com `trust_env=False`, `follow_redirects=False` e 10 s, no padrão de `groq_provider.py`. A chave privada são 32 bytes em base64url; a pública sai dela. `tests/conftest.py` ganha uma guarda de sessão: push desligado no ambiente e transporte padrão que falha se for usado.
- [ ] **Step 5: Rodar, ver passar e fazer commit**, mais `make check-wheel`. Commit: `feat(reminders): envio web push com hosts conhecidos`

### Task 4: Regras e gravação

**Files:**
- Create: `src/kairyaquest/modules/reminders/{service,schemas,errors}.py`
- Modify: `src/kairyaquest/modules/reminders/domain.py`
- Test: `tests/unit/test_reminders_domain.py`, `tests/integration/test_reminders_service.py`, `test_account_deletion_concorrencia.py`

**Interfaces:**
- Consumes: `ler_checkin(session, user_id, *, clock) -> CheckInSnapshot` e `CheckInReason` de `tutoring`; `ler_preferencias` e `ler_idioma` de `users`; `PushTarget`, `is_allowed_endpoint`
- Produces, em `domain.py`:
  - `class Target(StrEnum)`: `HEADQUARTERS`, `FLASHCARDS`; `@dataclass(frozen=True) class ReminderMessage`: `body: str`, `target: Target`, `payload() -> bytes`
  - `message_for(snapshot: CheckInSnapshot, language: Idioma) -> ReminderMessage | None`; `None` se não for `ACTIVE`
  - `trial_message(language: Idioma) -> ReminderMessage`; `seconds_to_live(now: datetime, *, quiet_start_hour: int | None) -> int`
  - `hour_has_passed(hour: int, now: datetime) -> bool`; `blocked_by(preferences: CoachingPreferences, hour: int) -> BlockedBy | None`
- Produces, em `service.py`:
  - `read_reminders(session, user_id, *, public_key: str | None, clock) -> RemindersRead`
  - `update_reminders(session, user_id, change: RemindersUpdate, *, clock) -> None`
  - `activate_device(session, *, user_id: int, session_id: UUID, device: DeviceActivate, clock) -> UUID`
  - `renew_device(session, *, user_id: int, session_id: UUID, device_id: UUID, device: DeviceRenew, clock) -> None`; `remove_device(session, *, user_id: int, device_id: UUID) -> None`
  - `claim_next_student(session, *, clock) -> int | None`, que reserva o dia e faz commit
  - `eligible_targets(session, user_id, *, clock) -> tuple[PushTarget, ...]` e `is_still_eligible(session, target: PushTarget, *, clock) -> bool`
  - `drop_target(session, target: PushTarget) -> None`; em `errors.py`, `DeviceNotFoundError`

- [ ] **Step 1: Escrever os testes do domínio**: Texto: os quatro motivos, nos dois idiomas, com `1` e com `3`; com vários motivos, vale só o primeiro; cartões levam a `flashcards`. Validade às 19h: sem silêncio, `10800`; silêncio às 20h, `3600`; às 22h30 sem silêncio, `5400` (acaba o dia); nunca negativa. `blocked_by` com janela que cruza a meia-noite.
- [ ] **Step 2: Escrever os testes do serviço**, em PostgreSQL real:

```python
def test_ativar_de_novo_mantem_o_id(sessao, conta) -> None:
    primeiro = ativar(sessao, conta, endpoint=E1)
    assert ativar(sessao, conta, endpoint=E1) == primeiro
    assert contar_aparelhos(sessao, conta) == 1

def test_dois_workers_reservam_um_aluno_uma_vez(fabrica, conta_as_19h) -> None:
    assert sorted(em_paralelo(fabrica, claim_next_student), key=str) == [conta_as_19h.id, None]
```

  Também: reserva às 18h59 não acontece; às 19h, às 20h e às 21h acontece; às 22h não; às 23h para quem escolheu 22h acontece; à 0h05 não; ativar às 19h10 com hora 19 encerra hoje; às 18h não; com outro aparelho que pode receber, não mexe no dia; trocar para hora passada encerra hoje; para hora futura vale hoje, mas não reabre um dia encerrado; `endpoint` de outra conta muda de dono e de `id`; sexto aparelho tira o aberto há mais tempo; renovar o que saiu dá `DeviceNotFoundError` e **não cria**; renovar troca sessão, prazo e inscrição; renovar para um `endpoint` que já está em outra linha não quebra o `UNIQUE`; elegível: sessão vencida por falta de uso sim; sessão revogada não; 30 dias sem abrir não; conta que não está `active` não; `drop_target` não apaga se o `endpoint` da linha já mudou; ativar e renovar contra a exclusão da conta, nas duas ordens, sem `40P01`.

- [ ] **Step 3: Rodar e ver falhar:** `TMPDIR=/tmp uv run pytest tests/unit/test_reminders_domain.py tests/integration/test_reminders_service.py -q --no-cov`
- [ ] **Step 4: Implementar.** Toda escrita de aparelho começa pelo upsert da linha de `reminder_settings`, que serve de trava do aluno. Ativar é um `INSERT … ON CONFLICT (endpoint) DO UPDATE`, que cobre a mesma conta, outra conta e dois toques simultâneos. A reserva pega **um** aluno por transação, com `FOR UPDATE SKIP LOCKED`, e confere dia, hora e `last_run_on` no mesmo comando. Linha travada fica para o minuto seguinte. Os schemas recusam host fora da lista, base64 inválido, tamanho errado e ponto que não é da curva P-256. Texto do teste: pt `Teste: é assim que eu aviso quando houver algo pendente.`; en `Test: this is how I will let you know when something is pending.`
- [ ] **Step 5: Rodar, ver passar e fazer commit**, mais `uv run mypy src tests alembic`. Commit: `feat(reminders): horario, aparelhos e reserva do dia`

### Task 5: Rotas

**Files:**
- Create: `src/kairyaquest/modules/reminders/{router,dependencies}.py`
- Modify: `src/kairyaquest/main.py`, `modules/users/auth_dependencies.py` (`enforce_account_limit`)
- Test: `tests/integration/test_reminders_api.py`, `test_resource_authorization.py`, `test_private_http_cache.py`, `tests/unit/test_auth_dependencies.py`

**Interfaces:**
- Consumes: tudo da Task 4; `PushSender.send`
- Produces:
  - `enforce_account_limit(session, config, clock, *, purpose: str, account_id: UUID, limit: int | None = None)`; `None` mantém `auth_request_email_per_hour`
  - `get_push_sender() -> PushSender | None`, trocável por `dependency_overrides`
  - As seis rotas do contrato

- [ ] **Step 1: Escrever os testes**

```python
def test_resposta_segue_o_contrato(cliente, aparelho) -> None:
    exemplo = json.loads(FIXTURE.read_text())
    corpo = cliente.get("/api/me/reminders").json()
    assert corpo.keys() == exemplo.keys()
    assert corpo["devices"][0].keys() == exemplo["devices"][0].keys()
```

  Também: `422` por host recusado não devolve `endpoint` nem `auth`; sem sessão `401`; sem CSRF `403`; aparelho alheio e inexistente dão o mesmo `404` em `PATCH`, `DELETE` e `test`; a 11ª ativação e o 11º teste na hora dão `429`, sem um gastar o limite do outro; exportar e excluir continuam em 3; sem chaves: `GET` com `available: false`, ativar `503`, desligar funciona; teste: sai em pausa e em silêncio, com validade de 60 s e `Topic` `kairya-test`; `410` apaga o aparelho; falha passageira dá `502` e mantém; nenhuma transação aberta quando o transporte falso é chamado (conferir em `pg_stat_activity`); `GET` de quem nunca usou não grava linha; `offer_dismissed` e ativar encerram a oferta.

- [ ] **Step 2: Rodar e ver falhar:** `TMPDIR=/tmp uv run pytest tests/integration/test_reminders_api.py -q --no-cov`
- [ ] **Step 3: Implementar.** Dependências na ordem `get_authenticated_account`, `require_auth_csrf`, como nas rotas da Fase 8. Handlers de erro em `main.py` com `code` em inglês, ao lado de `_session_not_found`. `/api/me/reminders` entra no prefixo redigido.
- [ ] **Step 4: Rodar, ver passar e fazer commit**, mais `test_me_api.py` e os testes da Fase 8 que usam `enforce_account_limit`. Commit: `feat(reminders): rotas de lembrete`

### Task 6: Worker e ciclo de vida

**Files:**
- Create: `src/kairyaquest/modules/reminders/worker.py`
- Modify: `src/kairyaquest/main.py` (`_ciclo_de_vida`), `tests/conftest.py`, `docs/ARCHITECTURE.md`
- Test: `tests/unit/test_reminder_worker.py`, `tests/integration/test_reminders_worker.py`

**Interfaces:**
- Consumes: `claim_next_student`, `eligible_targets`, `is_still_eligible`, `drop_target`, `message_for`, `seconds_to_live`, `PushSender.send`
- Produces:
  - `run_due_reminders(factory: Callable[[], Session], sender: PushSender, *, clock: Clock, wait: Callable[[float], bool]) -> None`; `wait` devolve `True` quando é para parar
  - `class ReminderWorker`, com `start()` e `stop(*, join_seconds: float = 1) -> bool`
  - `start_reminder_worker(config: ConfiguracaoDePush | None = None) -> ReminderWorker | None`

- [ ] **Step 1: Escrever os testes de integração**, com transporte falso e relógio fixo:

```python
def test_logout_entre_tentativas_interrompe(rodar, conta, transporte) -> None:
    transporte.responde(503, depois=lambda: revogar_sessao(conta))
    rodar()
    assert transporte.chamadas == 1

def test_410_da_inscricao_antiga_nao_apaga_a_nova(rodar, conta, transporte) -> None:
    transporte.responde(410, depois=lambda: renovar(conta, endpoint=E2))
    rodar()
    assert endpoints(conta) == [E2]
```

  Também: pausa, silêncio, dispensado hoje e nada pendente: nenhum envio e dia encerrado; dois aparelhos recebem um aviso cada; o erro de um não impede o outro; `503`, `503`, `201`: três chamadas e nenhuma a mais no dia; `400`: uma chamada, e o aparelho fica; a validade diminui entre tentativas e o envio para se chegar a zero; exclusão da conta durante o envio: a exclusão não espera a rede, e não há nova tentativa; dois workers juntos: um aviso; falha depois da reserva: sem aviso hoje, normal amanhã; falha de um aluno não impede o seguinte; log com contagem, desfecho e status, sem endereço, chave ou texto.

- [ ] **Step 2: Escrever os testes da thread:** para durante a espera; exceção do banco não mata a thread; desligado devolve `None`; **ligado sem chave válida impede a API de subir e os outros workers são parados**.
- [ ] **Step 3: Rodar e ver falhar:** `TMPDIR=/tmp uv run pytest tests/unit/test_reminder_worker.py tests/integration/test_reminders_worker.py -q --no-cov`
- [ ] **Step 4: Implementar** no molde de `cleanup_worker.py`. Rodada a cada 60 s; esperas de 2 s e 8 s entre tentativas, pelo `Event`. Se `Retry-After` for maior que a espera, desistir. Antes de **cada** tentativa, conferir `is_still_eligible` em transação curta. Em `_ciclo_de_vida`, iniciar dentro do `try` e parar em mais um `finally`.
- [ ] **Step 5: Deixar o worker inerte** em `tests/conftest.py`, como os outros dois. Registrar o módulo em `docs/ARCHITECTURE.md`, em bloco próprio.
- [ ] **Step 6: Rodar, ver passar e fazer commit**, depois `TMPDIR=/tmp make check-api`. Commit: `feat(reminders): worker diario de lembretes`

---

# Frente B — Frontend

### Task 7: Service worker

**Files:**
- Create: `frontend/src/pwa/pushNotifications.ts`
- Modify: `frontend/src/pwa/serviceWorker.ts` (interfaces e uma chamada em `installWorker`)
- Test: `pushNotifications.test.ts`, `serviceWorker.test.ts`, `sw-entry.test.ts`

**Interfaces:**
- Produces: `installPushNotifications(port: PushPort): void`. `ServiceWorkerEvents` ganha `push` e `notificationclick`; `ServiceWorkerPort` ganha `registration.showNotification`, `clients.openWindow`, `focus` nas janelas e `navigator.language`

- [ ] **Step 1: Escrever os testes**

```ts
it.each([null, 'não é json', '{}', '{"body":7}', '{"body":""}'])('mostra o texto genérico para %s', async (data) => {
  await worker.push(data)
  expect(shown).toEqual([{ title: 'Kairya', body: 'Há algo esperando por você no KairyaQuest.' }])
})

it('com o app aberto só foca, sem navegar', async () => {
  const tab = worker.openTab('/campaigns')
  await worker.click({ target: 'flashcards' })
  expect(tab.focus).toHaveBeenCalledOnce()
  expect(worker.openWindow).not.toHaveBeenCalled()
})
```

  Também: sem janela, `flashcards` abre a rota dos cartões e qualquer outro valor abre o Quartel-General; `target` com URL externa cai no padrão; janela de outra origem é ignorada; texto genérico em inglês quando `navigator.language` não é português; o toque fecha o aviso; nenhuma chamada a `caches`.

- [ ] **Step 2: Rodar e ver falhar:** `cd frontend && npx vitest run src/pwa`
- [ ] **Step 3: Implementar.** Caminhos vêm de `APP_PATHS`. Corpo limitado a 200 caracteres. `waitUntil` nos dois eventos. Ícone do manifesto atual.
- [ ] **Step 4: Rodar, ver passar e fazer commit:** `feat(pwa): mostra o aviso e trata o toque`

### Task 8: API e inscrição do aparelho

**Files:**
- Create: `frontend/src/features/reminders/{remindersApi,deviceSupport,reminderDevice,index}.ts`, `frontend/src/shared/lib/pushSubscription.ts`
- Modify: `frontend/src/shared/storage/deviceMarks.ts`, `frontend/src/pwa/installController.ts` (extrair e exportar `isIosDevice`)
- Test: os `*.test.ts` correspondentes

**Interfaces:**
- Consumes: `contract.fixture.json`; `requestJson`, `postJson`, `patchJson` e `deleteJson` com `{ scope, timeoutMs }`
- Produces:
  - `fetchReminders(scope)`, `updateReminders(scope, change)`, `activateDevice(scope, input): Promise<string>`, `renewDevice(scope, id, input)`, `removeDevice(scope, id)`, `sendTestReminder(scope, id)`
  - `type ReminderSupport = 'ready' | 'ios-install' | 'denied' | 'unsupported'` e `readReminderSupport(): ReminderSupport`
  - `enableReminders(scope: SessionScope, publicKey: string): Promise<'enabled' | 'denied'>`
  - `disableThisDevice(scope: SessionScope): Promise<void>`; `dropPushSubscription(): Promise<void>`, que nunca rejeita
  - `readReminderDevice(): ReminderDevice | null`, com `accountId`, `deviceId`, `sessionId`, `endpoint` e `renewedOn`; `REMINDER_DEVICE_KEY = 'kairyaquest.reminderDevice'`, incluída em `clearDeviceMarks`

- [ ] **Step 1: Escrever os testes**

```ts
it('refaz a inscrição quando a chave do servidor mudou', async () => {
  browser.subscribedWith(OLD_KEY)
  await enableReminders(scope, NEW_KEY)
  expect(browser.unsubscribe).toHaveBeenCalledOnce()
  expect(browser.subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }))
})
```

  Também: a fixture decodifica; campo faltando ou com tipo errado dá `ApiError` de `kind: 'format'`; a permissão é pedida **antes** de qualquer `await` de rede, porque o iOS exige o toque; se a API recusar (`4xx`), a inscrição nova é cancelada e nada fica gravado; se a resposta se perder (rede ou `5xx`), a inscrição do navegador fica, e tocar de novo usa o mesmo `endpoint`; desligar: API e navegador; `404` da API conta como sucesso; suporte: iPhone e iPad fora da Tela de Início, em Safari e Chrome; iPad que se diz Mac; sem `PushManager`; permissão negada; `localStorage` bloqueado ou com JSON estragado: lê `null`, sem quebrar.

- [ ] **Step 2: Rodar e ver falhar:** `cd frontend && npx vitest run src/features/reminders src/shared src/pwa`
- [ ] **Step 3: Implementar.** Registro obtido por `navigator.serviceWorker.getRegistration()`, sem nova prop no `AppShell`. Sem registro ativo, o resultado é `unsupported`.
- [ ] **Step 4: Rodar, ver passar e fazer commit:** `feat(web): inscricao deste aparelho nos lembretes`

### Task 9: Seção Lembretes

**Files:**
- Create: `frontend/src/features/reminders/RemindersSection.tsx`, `frontend/src/shared/i18n/messages/phase9Reminders.{pt-BR,en}.ts`
- Modify: agregadores `messages/{pt-BR,en}.ts`, `frontend/src/pages/AccountPages.tsx` (caso `coaching`), `features/auth/CoachingPreferencesSection.tsx` (prop `onSaved?: () => void`), `frontend/src/test/gallery`
- Test: `RemindersSection.test.tsx`, `CoachingPreferencesSection.test.tsx`, `Pages.test.tsx`

**Interfaces:**
- Consumes: Task 8
- Produces: `RemindersSection({ scope, activity, readOnly, refreshSignal })`, com `data-testid="reminders-section"`

- [ ] **Step 1: Escrever os testes**
  - Cada estado do design: carregando, sem chaves (nada na tela), desligado, ativo, iOS fora da Tela de Início com três passos, negado, sem suporte, sem internet, erro ao ativar, pausado, silêncio.
  - Ativar: dois toques seguidos chamam a API uma vez; em sucesso, o foco vai para "Ativo neste aparelho".
  - Horário: lista de 6 a 22; salva ao trocar, anuncia em `role="status"` e, se falhar, volta ao valor anterior.
  - Aparelhos: "este" só no do registro local; "aberto hoje" e "aberto há 3 dias" pelo dia de São Paulo; desligar outro não mexe na inscrição deste navegador; cada botão tem nome acessível com o aparelho.
  - Teste: sucesso, `410` (volta a "Ativar neste aparelho"), `429`, `502` e rede com textos próprios. "Enviar um teste" só aparece com este aparelho ativo.
  - Inscrição feita com chave diferente da `public_key` atual aparece como desligada, com "Ativar neste aparelho". Salvar a pausa no formulário de baixo atualiza o alerta. Nenhum pedido de permissão na montagem.
- [ ] **Step 2: Rodar e ver falhar:** `cd frontend && npx vitest run src/features/reminders src/features/auth src/pages`
- [ ] **Step 3: Implementar** com `Panel`, `Field`, `Button` e `StatusLine`, no padrão de `CoachingPreferencesSection`. Sem `Panel` dentro de `Panel`, sem modal e sem animação nova. Textos do design, literais. A seção fica acima do formulário atual.
  Os estados entram na galeria de `src/test/gallery`.
- [ ] **Step 4: Rodar, ver passar e fazer commit**, depois `make check-web`. Commit: `feat(web): secao Lembretes nas preferencias`

### Task 10: Renovação, troca de conta e logout

**Files:**
- Create: `frontend/src/features/reminders/ReminderDeviceSync.tsx`
- Modify: `frontend/src/app/AccountGate.tsx` (ao lado de `ServerLocaleSync`), `frontend/src/features/auth/SessionList.tsx` (`performLogout`)
- Test: `ReminderDeviceSync.test.tsx`, `AccountGate.test.tsx`, `authComponents.test.tsx`, `sessionStore.test.ts`

**Interfaces:**
- Consumes: `readReminderDevice`, `renewDevice`, `removeDevice`, `dropPushSubscription`
- Produces: `ReminderDeviceSync({ scope })`, que não desenha nada; `reminderSyncSettled(): Promise<void>`, que a seção espera antes do `GET`

- [ ] **Step 1: Escrever os testes**

| Ao abrir com sessão confirmada | Resultado |
|---|---|
| Sem registro local | Nenhuma chamada |
| Renovado hoje, mesma sessão e inscrição | Nenhuma chamada |
| Outro dia, outra sessão ou inscrição trocada | Um `PATCH`, e o registro local atualizado |
| `404` | Cancela no navegador, limpa o registro, **não ativa** |
| Inscrição sumiu do navegador | `DELETE` na API e limpa o registro |
| Registro de outra conta | Cancela no navegador, limpa o registro e não chama a API |
| Sem rede ou `5xx` | Mantém tudo e tenta na próxima abertura |

```ts
it('logout sem internet cancela a inscrição do navegador', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  await user.click(screen.getByRole('button', { name: 'Sair deste aparelho' }))
  expect(dropPushSubscription).toHaveBeenCalledOnce()
})
```

  Também: online, mas com a chamada recusada ou sem resposta, cancela do mesmo jeito; logout confirmado pela API **não** cancela a inscrição, para o lembrete voltar no próximo login; conta excluída perde o registro local; `StrictMode` não duplica o `PATCH`.

- [ ] **Step 2: Rodar e ver falhar:** `cd frontend && npx vitest run src/features src/app`
- [ ] **Step 3: Implementar.** Montar só com `session.status === 'authenticated'`. Nada disso bloqueia a tela nem mostra erro.
- [ ] **Step 4: Rodar, ver passar e fazer commit:** `feat(web): renova ou desliga o aparelho ao abrir`

### Task 11: Oferta no banner

**Files:**
- Create: `frontend/src/features/reminders/ReminderOffer.tsx`
- Modify: `features/tutoring/KairyaCheckInBanner.tsx` (prop `offer?: ReactNode`), `pages/Headquarters.tsx` (prop `onConfigureReminders`), `pages/AccountPages.tsx` (prop `initialTab`), `app/AppShell.tsx`
- Test: `ReminderOffer.test.tsx`, `KairyaCheckInBanner.test.tsx`, `Headquarters.test.tsx`, `Pages.test.tsx`, `AppShell.test.tsx`

**Interfaces:**
- Produces: `ReminderOffer({ scope, onConfigure })`; `SessionsPageProps.initialTab?: AccountTabId`, com `'profile'` por padrão e o tipo exportado

- [ ] **Step 1: Escrever os testes:** aparece só com `show_offer`; falha do `GET` não mostra nada; `Agora não` esconde na hora e grava; `Configurar` também grava e abre a aba Preferências; sem banner não há `GET` de lembretes; depois de `Configurar`, entrar em Conta pelo menu volta a abrir Perfil.
- [ ] **Step 2: Rodar e ver falhar:** `cd frontend && npx vitest run src/features src/pages src/app`
- [ ] **Step 3: Implementar.** No `AppShell`, `navigateArea` ganha a opção `accountTab`, que volta a `'profile'` quando ausente. A oferta é uma linha do banner, com dois `Button` de 44 px, sem caixa própria.
- [ ] **Step 4: Rodar, ver passar e fazer commit:** `feat(web): oferta de lembrete no check-in`

### Task 12: Política

**Files:**
- Modify: `pages/LegalPages.tsx` (seção `privacy-services`), `phase9Reminders.{pt-BR,en}.ts`, `legal.updated` em `phase7Legal.{pt-BR,en}.ts`
- Test: `LegalPages.test.tsx`

- [ ] **Step 1: Escrever o teste** nos dois idiomas: o parágrafo novo diz que o aviso é opcional, passa pelo serviço do navegador (Google, Apple, Mozilla ou Microsoft) com conteúdo criptografado, mostra só quantidades, que o endereço do aparelho fica guardado até desligar ou por 30 dias sem abrir, e como desligar.
- [ ] **Step 2: Ver falhar, implementar, ver passar e fazer commit:** `cd frontend && npx vitest run src/pages`, depois `make check-web`. Commit: `feat(web): politica descreve os lembretes`

---

# Junção e entrega

### Task 13: Unir as frentes e E2E

**Files:**
- Modify: `tests/integration/e2e_app.py`, `scripts/e2e-env.sh`, `frontend/tests/e2e/ui-states.spec.ts`, `tests/integration/test_e2e_env.py`
- Create: `frontend/tests/e2e/phase9-reminders.spec.ts`

**Interfaces:**
- Consumes: `get_push_sender` por `dependency_overrides`; `start_reminder_worker` trocado em `vars(main_module)`, como os outros workers
- Produces: no app de E2E, um envio falso em memória, **desligado por padrão**, com `PUT /_e2e/push` (`{"enabled": true}`) e `GET /_e2e/push` (quantos envios e os tópicos)

- [ ] **Step 1: Mesclar** `wt/fase9-web` em `wt/fase9`. Conflito indica arquivo fora do dono: resolver e anotar no handoff.
- [ ] **Step 2: Preparar o app de E2E.** Par VAPID gerado na partida, nunca gravado. `e2e-env.sh` limpa `KAIRYAQUEST_PUSH_*` como já faz com o e-mail. O reset volta o push para desligado.
- [ ] **Step 3: Escrever o E2E** em `390x844` e `1440x900`. Permissão e `PushManager` simulados com `addInitScript`; a inscrição usa um ponto P-256 válido e um host da lista.
  - Banner → `Configurar` → aba Preferências → ativar → "Ativo neste aparelho" → trocar horário → enviar teste (um envio no servidor falso) → desligar.
  - Recarregar mantém ativo. Desligar por outro contexto e reabrir: volta a "Ativar neste aparelho", sem religar. Sair e entrar com outra conta: a inscrição é cancelada.
  - `axe-core` sem violações em desligado, ativo, iOS e negado; alvos `>= 44px`; sem rolagem horizontal.
- [ ] **Step 4: Rodar** `TMPDIR=/tmp make check-e2e`. As specs antigas precisam passar sem mudança de expectativa. Commit: `test(e2e): lembretes de ponta a ponta`

### Task 14: Runbook, handoff, gate, reviews e PR

**Files:**
- Modify: `docs/deploy/production.md` (seções 3, 5 e 8), `DESIGN.md` (§1, item da Fase 9 com as referências do design)
- Create: `docs/handoff/<data>-fase9.md`

- [ ] **Step 1: Escrever o runbook.**
  - **Gerar a chave**, só o responsável, na VPS, com a imagem nova já no ar. O valor vai direto ao arquivo e não aparece na tela:

```bash
umask 077
grep -q '^KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY=.' .env.prod && echo 'A chave já existe: não gere outra.' || {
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

  - **Ligar:** `KAIRYAQUEST_PUSH_CONTACT_URL` com a origem do site, sem barra final; `KAIRYAQUEST_PUSH_ENABLED=true`; recriar `api` e conferir `/ready`.
  - **Desligar tudo:** `KAIRYAQUEST_PUSH_ENABLED=false` e recriar `api`. **Perder ou trocar a chave** desliga todos os aparelhos: cada aluno ativa de novo. Guardar uma cópia no gerenciador de senhas.
  - **Rollback do app** com a `0023` aplicada: a imagem anterior ignora as tabelas; a exclusão de conta as apaga pela cascata. **Downgrade da `0023`** recusa se houver linhas. Com `api` e `web` parados, apagar as duas tabelas exige autorização própria e obriga todos a ativar de novo.
  - **Arquivo de ambiente:** os nomes acima são os do guia. Antes de entregar o comando ao responsável, conferir na VPS qual arquivo a produção lê de fato e ajustar o comando a ele.
- [ ] **Step 2: Ensaiar em imagem local** o comando da chave, com um `.env` de teste descartável, e a subida com push ligado e desligado. Apagar o arquivo depois.
- [ ] **Step 3: Escrever o handoff do PR:** motivo das três dependências, versões, hosts aceitos e fontes, divergências do design e resultados lidos. `modules/reminders` ausente da lista do `AGENTS.md` fica como pendência.
- [ ] **Step 4: Rodar** `TMPDIR=/tmp make check`. Expected: todos os alvos aprovados.
- [ ] **Step 5: Rodar** `/code-review`, `/design-skills:design-critique` (telas nos dois tamanhos) e `/security-review` (SSRF, chaves, troca de conta). Corrigir com teste antes e repetir até não haver erro.
- [ ] **Step 6: Push só de `wt/fase9`, PR, CI verde e merge**, conforme a autorização vigente do responsável. Avisar a frente da Fase 10 para fazer rebase.

---

# Operação — depois do merge

- [ ] **Step 1: Deploy com push desligado**, fora de 00:00–01:00 BRT: `pg_dump`, digests anotados, `alembic upgrade head`, `api` e `web`. Conferir `/ready`, a versão `0023` e `available: false`.
- [ ] **Step 2: O responsável gera a chave e liga**, pelo runbook.
- [ ] **Step 3: Conferência manual, só o responsável:**
  - iPhone com iOS 16.4 ou mais novo: Safari mostra os três passos; pela Tela de Início, ativar, tocar em "Enviar um teste" e bloquear a tela em seguida. O aviso mostra só o texto do teste; tocar abre o app.
  - Computador: ativar, testar e fechar a aba, com o navegador aberto. Se houver Windows, testar também no Edge, o que confirma o host da Microsoft.
  - Com algo pendente, escolher a próxima hora cheia, **fechar o app** e esperar **um** aviso em cada aparelho.
  - Sair da conta antes de outra hora cheia: nenhum aviso.
- [ ] **Step 4:** Anotar o resultado no handoff da sessão. Só então anunciar o lembrete como pronto.
