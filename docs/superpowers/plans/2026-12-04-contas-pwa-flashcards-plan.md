# Contas, rascunhos, flashcards e PWA — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement these plans task-by-task. O responsável já escolheu esse método; não perguntar novamente.

**Goal:** entregar cadastro público, recuperação local de trabalho e estudo por flashcards numa PWA voltada ao celular.

**Architecture:** manter o monólito atual. Identidade e contratos compartilhados precedem integração; frentes independentes trabalham em worktrees internos com escritores exclusivos. Rascunhos são locais; eventos de revisão têm sincronização explícita e recibos duráveis.

**Tech Stack:** stack atual Python/FastAPI/PostgreSQL/SQLAlchemy/Alembic e React/TypeScript/Vite/Tailwind; IndexedDB e service worker.

**Spec:** [desenho aprovado](../specs/2026-12-04-contas-pwa-flashcards-design.md). Aprovação registrada pelo responsável em 04/12/2026, junto da autorização para recuperar as duas skills de UI. Os planos executáveis foram aprovados pelo responsável; implementação autorizada em 04/12/2026.

## Global Constraints

- Interface pt-BR; nomes de coluna, chaves JSON e rotas em inglês.
- Manter FastAPI, PostgreSQL síncrono, SQLAlchemy, Alembic, React, TypeScript, Vite, Tailwind, tokens, assets e lockfiles existentes.
- Revisão de cartão é autodeclarada. Não cria XP, bônus ou conclusão de missão.
- Rascunhos neste aparelho, separados por conta; não sincronizar rascunhos entre aparelhos.
- Groq Free fixo, sem fallback pago; configuração segura ausente desabilita IA.
- Um implementador por worktree; todos os artefatos permanecem na raiz original, inclusive worktrees internos.
- GPT 6.1 Sol/XHigh em toda delegação nativa. Quatro vagas totais: coordenador e até três agentes ativos.
- Nenhum commit, push, instalação de serviço remoto ou deploy está autorizado por este plano. Preparar mudanças revisáveis e preservar hooks.
- `make check` completo antes de propor commit/merge; Python e frontend mantêm os limiares atuais de 100%, sem skips/bypass.

## Review Focus

1. Conta B recebe resposta tardia ou fila da conta A: A4/R2/R7/F5 devem recusar aplicação e envio.
2. Cookie pertence a B durante logout pendente de A: A4/R7 usam capacidade exclusiva, sem cookies ou `Set-Cookie`.
3. Semana encerra após criação sem resposta: A6/R5 consultam recibo absoluto e conservam resultado desconhecido quando não há prova.
4. Outro aparelho avança cartão antes do replay: F3/F5 separam recibo imutável, base atual e projeção pendente.
5. SW atualiza enquanto há trabalho local: P5/R1 somente ativam após commit e ação explícita, sem descartar eventos.

## 1. Planos executáveis

| Plano                                                    | Responsável e tarefas                                             | Dependência de integração                           |
| -------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------- |
| [Contas e IA](2026-12-04-contas-autenticacao-ia-plan.md) | I1: A1–A9, backend, autorização, e-mail, quotas e recibo de plano | Fecha identidade primeiro; Nginx só abre em P6.     |
| [Rascunhos locais](2026-12-04-rascunhos-locais-plan.md)  | I2: R1–R7, cliente de conta, storage e quatro rascunhos           | Consome DTOs A1/A4; R5 precisa A6.                  |
| [Flashcards](2026-12-04-flashcards-plan.md)              | I3: F1–F4; I2: F5; I4: F6–F8                                      | Consome A4/A7 e R1/R2; tela espera storage e rotas. |
| [PWA e mobile](2026-12-04-pwa-mobile-plan.md)            | I4: P1–P7, URLs, SW, cache, atualização e proxy                   | Consome identidade, storage e contratos de cards.   |

Cada plano incorpora restrições deste índice e do desenho. Os caminhos nos
planos são relativos ao worktree que executa a tarefa. Não escrever código no
checkout de outro implementador. Skills recuperadas são lidas na instalação
local do checkout original, sem instalação global.

## 2. Contratos compartilhados fixados

| Contrato                                                                     | Dono e definição                                                                                                                  |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `AuthenticatedAccount`                                                       | A1, `users/auth_domain.py`: dataclass imutável com `user_id:int`, `account_id:UUID`, `session_id:UUID`, `offline_until:datetime`. |
| `get_authenticated_account`                                                  | A4, `users/auth_dependencies.py`: dependência FastAPI de sessão verificada.                                                       |
| `SessionScope`                                                               | R2, `shared/types/account.ts`: `Readonly<{accountId:string; sessionId:string; epoch:number; offlineUntil:string}>`.               |
| `LocalDatabase`                                                              | R1, `shared/storage/localDatabase.ts`: transações IDB com validação de conta/época e confirmação em `oncomplete`.                 |
| `AIRequestKind`, `AIPolicy`, `AIReservation`, `AIOutcome`, `AIObservedUsage` | A7, `ai_usage/domain.py`; assinaturas de reserva/finalização no plano A.                                                          |
| `PlanCreationReceipt`                                                        | A6: `{plan_id:number,week_start:string,creation_fingerprint:string \| null}`; fingerprint canônico imutável.                      |
| `CardRead`, `ReviewEvent`, `ReviewReceipt`, `SyncRead`                       | F1, `flashcards/schemas.py` e `features/flashcards/types.ts`; F3 devolve recibos e estado atual separados.                        |

Alembic: reservar `0013_accounts_and_scoped_operations`, `0014_ai_usage`,
`0015_plan_creation_receipts`, `0016_flashcards`, sempre em cadeia única. Aplicar
as três primeiras em ordem antes dos testes de integração da `0016`; trabalho de
domínio puro pode ocorrer antes. Não criar branches de migração concorrentes.

## 3. Ondas e ownership

1. **Preparação:** coordenador confere base atual, instruções, hashes dos locais,
   espaço/swap, consumidores, hooks e contratos; registra ledger SDD na raiz.
2. **Fundação A1/A4:** I1 entrega identidade funcional e migração; I2 avança
   storage puro e I3 domínio de cards sem importar interfaces inexistentes.
3. **Primeira onda:** I1 continua A2–A9; I2 R1–R7; I3 F1–F4. Integrações só
   recebem arquivos após entrega explícita dos respectivos contratos.
4. **Segunda onda:** I4 assume P1–P7/F6–F8; I2 continua F5 e suporte de storage.
   I3 corrige achados do backend. Revisor ocupa vaga liberada, nunca a do autor.
5. **Integração:** coordenador combina entregas, revisão independente completa,
   corrige achados, executa gate sobre a árvore integrada e registra evidência.

Escritores centrais: I1 para Alembic/`core/config.py`/Python lockfiles; I2 para
`shared/storage`/`shared/types/account.ts` e pacote de teste IDB; I4 para
`App.tsx`, navegação, catálogos, Vite e Nginx. `main.py` é integrado pelo
coordenador a partir dos registros fornecidos por I1/I3. Mudança de ownership
exige mensagem explícita; revisão nunca autoriza editar a árvore de outro autor.

`scripts/novo-worktree.sh` cria árvores em `.claude/worktrees/`, com banco e
portas próprios, e executa bootstrap. Rodá-lo somente após preflight. Não repetir
instalação de hooks, não executar Compose nos filhos e não rodar suítes pesadas
simultaneamente. Cada revisor recebe brief, relatório e diff completo da entrega;
sem commit autorizado, identificar a árvore pelo hash do patch e arquivos novos.

## 4. Recursos e skills

- `impeccable`: `.agents/skills/impeccable/SKILL.md`; ler adaptação antes de usar.
  Detector local: `.agents/skills/impeccable/scripts/impeccable detect <alvos> --json --quiet`.
  Exit 0: nenhum achado primário; 2: achados; 1: falha operacional/varredura incompleta.
  Não instalar hooks, fazer login, atualizar ou enviar relatórios.
- `frontend-design`: `.agents/skills/frontend-design/SKILL.md`; seguir tokens
  existentes, sem reinterpretar identidade visual ou alterar memória global.
- Aplicar `emil-design-eng`, referências Mobbin e Modern Web Guidance conforme
  regra local antes de criar interface; rotas do browser da plataforma prevalecem.
- Pacotes candidatos confirmados em registros oficiais nesta preparação:
  `argon2-cffi==25.1.0`, `email-validator==2.4.0`, `fake-indexeddb==6.2.9`
  (somente desenvolvimento). Não foram instalados. Justificativas nos planos.
  Compatibilidade efetiva Python 3.14/Vitest precisa ser comprovada na execução.
- Remetente Resend/KairyaQuest, cota Free real Groq e aparelhos físicos são
  dependências externas de validação/publicação, não comprovadas por mocks.

## 5. Auto-revisão e entrega

- [x] Escopo do desenho mapeado nas quatro frentes, incluindo todas as correções da revisão independente.
- [x] Interfaces compartilhadas têm um dono e nomes únicos; resultados de features não pertencem à guarda de IA.
- [x] Modos de falha do Review Focus receberam testes nas tarefas proprietárias.
- [x] Etapas de verificação distinguem saída esperada de comando realmente executado.
- [x] Nenhuma tarefa presume commit/push ou pagamento autorizado; nenhum corpo completo de implementação foi antecipado.
- [x] Responsável revisou e aprovou os planos; autorizou execução em 04/12/2026.
- [ ] Executar e revisar as entregas; gate completo e evidência visual/física.

Os comandos contidos nos quatro planos são **instruções futuras**, não resultados.
A preparação verificou apenas recuperação de skills, documentação e integridade
do trabalho preexistente; o estado real consta no handoff desta branch.
