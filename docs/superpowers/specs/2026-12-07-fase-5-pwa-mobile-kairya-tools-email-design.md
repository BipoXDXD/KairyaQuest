# Fase 5 — PWA Offline-First, Ergonomia Mobile (`390x844`), Kairya Integrada & E-mail Multi-Provedor — Especificação

Data: 07/12/2026. Base: `origin/main` (`258a2ac6277314741f96fcb3e4e652490400de89`).
Estado: **aprovado pelo responsável (Abordagem A + habilitação de e-mail transacional Resend/Zoho SMTP em produção; execução via fundação sequencial + 4 frentes paralelas no `/swarm` em `wt/fase5`; deploy em produção somente após gate 100% verde, revisões independentes `APPROVE`, merge, publicação GHCR e confirmação explícita)**.

---

## 1. Intenção e Escopo

Consolidar o KairyaQuest como produto **mobile-first (`390x844`) e PWA offline-first instalável**, conectar a tutora Kairya às matérias (DAG) da Fase 4 e às ferramentas confirmáveis restantes do `README.md` §§5–6, e destravar a entrega de e-mail transacional em produção tanto via **Resend** quanto via **Zoho Mail (SMTP TLS/STARTTLS)**:

1. **PWA Offline-First Privado (IndexedDB v2) & Instalabilidade Mobile:**
   - Upgrade não-destrutivo `DATABASE_VERSION 1 -> 2` em `frontend/src/shared/storage/localDatabase.ts`, adicionando o object store privado `cached_snapshots` (chave `[ownerId, snapshotKey]`), limpo automaticamente em `clearOwnerAndQueueRevocation` no logout/troca de conta.
   - `frontend/src/shared/storage/snapshotCache.ts`: leitura/gravação tipada com `syncedAt` ISO UTC, teto de tamanho e rejeição silenciosa segura em falhas de storage (sem nunca gravar dados privados no Cache Storage do Service Worker — `Cache-Control: private, no-store` 100% preservado).
   - Leitura offline transparente em **Quartel-General** (`cycle`, `missions`, `progress`, `summary`, `cosmetics`), **Campanhas** (`cycle`), **Matérias** (`subjects`) e **Diário** (`journal` primeira página): ao carregar online, atualiza o snapshot; quando offline ou em falha de transporte, exibe o último estado salvo com selo discreto `"Modo offline · salvo às HH:MM"` e mantém controles de mutação protegidos.
   - `OfflineStatusBanner.tsx`: botão acessível (`min-h-11`) para tentar reconectar/sincronizar outbox + snapshots.
   - `manifest.webmanifest`: `description`, `categories`, `display_override` e `shortcuts` (`Missão de hoje`, `Revisar flashcards`, `Matérias`, `Diário`).
   - `InstallNotice.tsx` / `installController.ts`: detecção limpa de iOS/Safari não-standalone abrindo a instrução manual (`Compartilhar → Adicionar à Tela de Início`) com dispensa local opcional e alvos `>= 44px`.

2. **Ergonomia Mobile (`390x844`), Screen Wake Lock & LCP:**
   - `frontend/src/shared/hooks/useWakeLock.ts`: hook seguro sobre `navigator.wakeLock.request('screen')`, ativo enquanto o cronômetro de foco (`useFocusTimer.ts`) está `running` ou durante sessão ativa de revisão de flashcards (`ReviewSession.tsx`), liberado ao pausar/encerrar/desmontar e re-adquirido/liberado em `visibilitychange`, com fallback silencioso quando indisponível.
   - `ReviewSession.tsx`: barra de ações de resposta ergonômica ao alcance do polegar no mobile (`390x844`, `min-h-11`, zero rolagem horizontal, respeitando `area-main--fab-clearance` e `designLint.test.ts`).
   - `AppShell.tsx`: lazy-load adicional de `SessionsPage` e `NotFoundPage` (somando-se aos lazy chunks de `Flashcards`, `Drafts`, `Subjects` e `Journal`, totalizando 6 de 8 rotas lazy; `Campaigns` permanece síncrono para preservar o contrato de foco síncrono em `App.test.tsx`).

3. **Kairya conectada à Fase 4 + Ações Confirmáveis do `README.md` §§5–6 (Migration `0020`):**
   - **Contexto DAG (`tutoring -> subjects`, acíclico):** `src/kairyaquest/modules/tutoring/context.py` inclui chave opcional read-only `"subjects"` (até 20 matérias ativas ordenadas: `{ id, title, mastery_state, blocked_by_titles }`).
   - **Migration `0020` (`alembic/versions/0020_phase5_tutor_tools.py`, `down_revision = "0019"`):** atualiza `ck_tutor_actions_kind` para aceitar `'split_mission'`, `'submit_activity'` e `'request_reward_evaluation'`, com `downgrade()` reversível.
   - **3 novas ferramentas confirmáveis em `tutoring`:**
     - `split_mission` ("Divida esta missão"): recebe `mission_id` (missão avulsa do usuário em estado `pendente` ou `em_andamento`) e `parts` (`2..5` itens `MissionCreate`-compatíveis). Na confirmação atômica, atualiza a missão original para a Parte 1 e cria as Partes 2..N como novas missões avulsas do usuário, gravando `action.mission_id = original.id` e retornando as missões resultantes (`created_missions` em `ConfirmRead`).
     - `submit_activity`: recebe `mission_id` (missão do usuário elegível para evidência) e `evidence_text` (mesmas regras/limites de `EvidenceCreate`). Na confirmação atômica, registra a evidência via `missions.service` e grava `action.mission_id = mission_id`.
     - `request_reward_evaluation`: recebe `mission_id` (missão do usuário que já possui evidência e está elegível para avaliação). Na confirmação, **fora de transação SQL aberta**, chama a porta `AvaliadorDeEntrega` (Protocol definido em `tutoring`, injetado via `Depends` configurado em `main.py` apontando para `evaluation.service.avaliar_missao`, **zero import de `evaluation` dentro de `tutoring`**), persiste o desfecho na `TutorAction` (`EXECUTADA` + `mission_id`, ou `FALHOU` + `error_code`), e devolve `evaluation` + `reward` em `ConfirmRead`.
   - **Prompts & Frontend da Tutoria:** atualização de `persona.pt-BR.md` e `persona.en.md` (verificados em `check-wheel`), novos cartões confirmáveis acessíveis em `frontend/src/features/tutoring/`, i18n completo `pt-BR`/`en`, e conexão real do atalho rápido **"Divida esta missão"**.

4. **E-mail Transacional Multi-Provedor (Resend + Zoho Mail SMTP):**
   - `ConfiguracaoDeEmail` (`src/kairyaquest/core/config.py`): adiciona `email_provider: Literal["resend", "smtp"] = "resend"`, `email_smtp_host: str | None = None`, `email_smtp_port: int = 465` (`1..65535`), `email_smtp_username: str | None = None`, `email_smtp_password: SecretStr | None = None` e `email_smtp_security: Literal["ssl", "starttls"] = "ssl"` (plaintext proibido).
   - `SmtpEmailSender` (`src/kairyaquest/modules/users/email_delivery.py`): usa `smtplib` + `email.message.EmailMessage` + `ssl.create_default_context()` (zero dependência externa nova), rejeita `\r`/`\n`/NUL em remetente/destinatário/assunto (anti-CRLF header injection), mapeia `SMTPResponseException` 4xx / erros de rede para `TEMPORARY_FAILURE` e 5xx para `PERMANENT_FAILURE`, nunca loga segredos/PII, e expõe `create_email_sender(config)` usado em `email_worker.py`.
   - `email_is_configured(config)` valida Resend (`email_api_key`) ou SMTP (`email_smtp_host`, `email_smtp_username`, `email_smtp_password`) conforme `email_provider`.

---

## 2. Abordagens Consideradas

- **Abordagem A (Escolhida — Mobile/PWA Offline-First + Kairya Integrada + E-mail Multi-Provedor):** fecha a experiência offline-first nas 4 telas restantes, eleva ergonomia mobile/LCP, conecta a Kairya às matérias DAG e às 3 tools finais do `README.md` §§5–6, e habilita Resend + Zoho SMTP em produção sem dependências novas.
- **Abordagem B (Somente PWA/Mobile sem tools de IA):** deixaria a Kairya desconectada das Matérias da Fase 4 e sem `split_mission` / `submit_activity` / `request_reward_evaluation`.
- **Abordagem C (Soma Web Push VAPID + agendador servidor):** exigiria infraestrutura de fila/agendador persistente e chaves VAPID, ficando melhor isolada na Fase 6.

---

## 3. Fronteiras de Módulos (Zero Novos Pares Mútuos)

- `tutoring -> subjects` (leitura read-only de `Subject` e `SubjectPrerequisite` para o contexto do turno; `subjects` nunca importa `tutoring`).
- `tutoring -> missions` (mantido: `split_mission` e `submit_activity` chamam funções de `missions/service.py`).
- `evaluation -> tutoring` (mantido). `tutoring` **NUNCA** importa `evaluation`: `request_reward_evaluation` usa um `Protocol` (`AvaliadorDeEntrega`) injetado em `main.py` via `app.dependency_overrides` / `Depends` de composição.
- `users` permanece independente para `SmtpEmailSender` + `ResendEmailSender`.

---

## 4. Restrições Não Negociáveis

- Cobertura **100,00%** (backend `branch = true` e frontend V8 `lines/branches/functions/statements`), **0 `skip`**, **0 violações `axe-core`** em desktop e mobile (`390x844`).
- `designLint.test.ts`, `noCrossFeatureInternals.test.ts`, `test_fronteira_dos_modulos.py`, `test_paridade_geral_do_esquema.py`, `check-proxy`, `check-e2e`, `check-secrets`, `check-wheel`, `check-handoff` todos verdes.
- `docs/HANDOFF.md` intocado; zero `--no-verify`, zero `SKIP`, zero PII/segredos em logs ou artefatos, `AGENTS.md` local (`12.000` bytes) e worktree `codex/208-config-teste-verificada` preservados.
- Revisões independentes `/code-review`, `/design-critique` e `/security-review` com `Verdict: APPROVE` antes de merge e deploy.
