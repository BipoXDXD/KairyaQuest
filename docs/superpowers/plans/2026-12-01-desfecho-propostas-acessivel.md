# Desfecho acessível das propostas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Comunicar uma vez o sucesso de confirmar ou recusar propostas de criação e reagendamento, recuperando o foco somente quando ele ainda pertence à ação local.

**Architecture:** Cada cartão identifica o sucesso pelo callback local de `useDecideAction`, antes de encaminhar `onChanged`, e consome esse evento após o resultado existir no DOM. O resultado recebe foco ou uma região viva local recebe o anúncio, nunca ambos. A reconciliação em `useTutorConversation`, os contratos HTTP e os mecanismos de idempotência permanecem responsáveis pelo que já fazem.

**Tech Stack:** React 19, TypeScript, Tailwind e catálogos pt-BR/en existentes; Vitest/Testing Library e Playwright/Chromium com axe-core já instalados.

**Spec:** `README.md` §7; `docs/superpowers/specs/2026-09-18-incremento-1b-design.md` (D2 e estados do cartão); `docs/superpowers/specs/2026-09-29-incremento-f-acompanhamento-design.md` (F22); item de WCAG 2.4.3/4.1.3 da [issue #208](https://github.com/BipoXDXD/KairyaQuest/issues/208); contrato UX abaixo.

## Global Constraints

- Execução autorizada expressamente pelo responsável em 01/12/2026; a ressalva de planejamento da preparação foi atendida. Implementação, gate completo, revisão, PR e merge seguem as condições abaixo.
- Escopo exclusivo: dois tipos de proposta × confirmar/recusar com sucesso. Sem endpoint, payload, dependência, custo, geração de mídia ou operação em produção novos.
- “Preserve texto digitado após falhas e permita reenvio sem duplicação.” Manter chaves, JSON, guarda de clique duplo e comportamento de falha/retry existentes.
- Preservar tokens, componentes e rótulos visíveis atuais. Catálogos pt-BR e en; nenhuma string de interface literal no componente.
- Cobertura frontend de 100% em linhas, ramos, funções e instruções, como `frontend/vite.config.ts:79` exige; sem exclusão, skips ou bypass de hooks.
- Um implementador por worktree/área isolada. Gate completo e revisão independente devem corresponder ao HEAD e à base atuais; o gate histórico do PR #245 não aprova esta fatia.

## Review Focus

1. O botão desabilitado pode perder foco durante a espera: capturar a origem antes do envio e não tomar foco de quem navegou depois — critérios 1–4 e 6.
2. Histórico, refresh, troca de idioma e remontagem não são uma decisão local: não focar nem repetir anúncio de desfecho — critério 5.
3. Duas propostas e respostas fora de ordem: vincular o evento ao id/kind e à tentativa deste cartão, sem afetar o vizinho — critérios 6–7.
4. StrictMode, render repetido e mudança de locale: consumir cada evento uma vez, com texto pronto antes do foco e só um canal de comunicação — critérios 1–6.
5. Folha modal, painel oculto e mudança de viewport: resultado conectado/visível, sem foco externo ao modal nem replay ao reabrir — critério 8.

---

## Estado confirmado e motivo da escolha

Fonte inspecionada em 01/12/2026: commit `0e18cd0d5e2ddbaf2dfb73e3f356df47e58ed214`, tree `ae4b0f49f3958c5997eb795a8d462451d3389010`. A coordenação confirmou essa mesma árvore na `main` do merge `80e4c9`; a próxima execução deve reconferir a base atual.

Na inspeção inicial da revisão-base, a lacuna estava no código: `ProposalCard.tsx:48` e `RescheduleProposalCard.tsx:47` substituíam os controles por parágrafos sem foco/status. `RecordedFailure` já distinguia falha local de histórica (`DecisionControls.tsx:95`); `MissionCard.tsx:502` oferecia uma referência de recuperação do foco, mas sua guarda de `body` sozinha não identificava a origem de uma decisão. `TutorPanel.tsx:24` anunciava o envio da conversa, não a decisão; `useTutorConversation.ts:409` apenas atualizava/reconciliava ações. Os cenários C4/R5 daquela revisão verificavam texto/estado/link, sem afirmar foco nesse sucesso.

Escolha: defeito atual e delimitado no fluxo central de confirmação, com referência já aberta na #208. A pendência 130, que pede rever o runner Ubuntu em 01/12, continua sendo frente de infraestrutura separada; a data não transforma troca de runner em dependência desta correção. Não alterar o roadmap inteiro, `BoardLink`, a modalidade global ou outros problemas de foco.

## Contrato UX e dependências

1. Capturar a tentativa e a origem do foco antes de chamar `confirm()`/`reject()`. Registrar se houve navegação para outro controle durante a espera; não confundir o blur causado por `disabled` com permissão para roubar foco. Não mudar o comportamento de `Button` nesta fatia.
2. Encapsular `changed: (updated: ActionRead) => void` passado a `useDecideAction`. Só gerar evento para sucesso da tentativa local, com id/kind correspondentes e estado `executada` ou `recusada` esperado; encaminhar `onChanged(updated)` preservando seu contrato. `falhou`, props vindas de GET e atualizações de outro cartão não geram evento. Não ampliar `useTutorConversation` nem inferir origem de uma simples transição de props.
3. Depois do commit do React e com o resultado conectado/visível: se o foco pertencia ao controle e não foi movido, focar o parágrafo do resultado com `tabIndex={-1}` e `focus({ preventScroll: true })`. Usar os tokens existentes para foco visível; associar as instruções ao resultado por descrição acessível. Esse parágrafo não vira região viva e o canal de status fica vazio.
4. Se a pessoa moveu foco, preservá-lo e publicar somente um anúncio contextual em região `role="status"` local ao cartão, montada vazia desde o início e situada dentro da folha quando ela estiver aberta. Não usar o `tutor-live` externo para duplicar esse desfecho. Não anunciar cartão oculto/desmontado.
5. Consumir o evento uma vez por tentativa. Uma mudança de idioma atualiza o texto visível, mas não cria evento nem traduz novamente o texto já publicado na região viva; o anúncio usa o idioma vigente quando o evento é consumido. Remontagem/refresh não recupera notificações antigas.

Para o anúncio contextual, acrescentar somente estas chaves (responsabilidade da frente A); conservar os rótulos visíveis atuais:

| Chave nova | pt-BR | en |
| --- | --- | --- |
| `tutoring.proposal.createdAnnouncement` | `Missão criada: {instructions}` | `Mission created: {instructions}` |
| `tutoring.proposal.rejectedAnnouncement` | `Proposta recusada: {instructions}` | `Proposal declined: {instructions}` |
| `tutoring.reschedule.doneAnnouncement` | `Prazo reagendado: {instructions}` | `Deadline rescheduled: {instructions}` |

Não há dependência de backend ou provedor real. A frente B precisa receber os catálogos/contrato da frente A antes de rodar tipos/testes. Os testes usam `Harness`, `routeFetch`, respostas controladas e fixtures E2E já existentes; não adicionar sleeps ou chamadas pagas.

## Critérios de aceite

Os casos 1–4 devem passar em pt-BR e en; os negativos relevantes também se aplicam aos dois cartões.

| Caso | Resultado verificável |
| --- | --- |
| 1. Confirmar criação por teclado | Após a resposta bem-sucedida, `proposal-created` já contém o texto traduzido e recebe foco; status local vazio; uma missão criada sem duplicação e ciclo atual da chave preservado, com liberação no sucesso. |
| 2. Recusar criação por teclado | `proposal-rejected` recebe foco com texto pronto; status vazio; nenhuma missão criada; POST JSON de recusa preservado. |
| 3. Confirmar reagendamento por teclado | `proposal-rescheduled` recebe foco; prazo correto e uma atualização do quadro; status vazio. |
| 4. Recusar reagendamento por teclado | `proposal-rejected` recebe foco; prazo e quadro não mudam; status vazio. |
| 5. Sem decisão local | Montagem com `executada`/`recusada`, GET/refresh, locale e remontagem não focam nem anunciam desfecho; uma resposta GET antiga não reabre ação decidida. |
| 6. Pessoa mudou de foco | Com POST retido, mover foco e digitar no campo da Kairya; ao soltar a resposta, foco e rascunho ficam intactos, anúncio contextual surge uma vez só no cartão certo, sem replay em rerender/locale. |
| 7. Erro, vizinho e reenvio | Falha/retry e sucesso em outro cartão não geram sucesso local; dois cliques mantêm um envio; `RecordedFailure`, chaves e asserções atuais continuam válidos. |
| 8. Navegador real | Desktop e folha móvel: quatro desfechos por teclado, destino visível dentro do contêiner ativo, Tab/Shift+Tab/Esc preservados e axe sem violações; fechar/ocultar/trocar viewport durante espera não rouba foco nem reanuncia ao voltar. |

O [handoff desta fatia](../../handoff/2026-12-01-desfecho-propostas-acessivel.md#critérios-do-plano-e-provas-concretas) relaciona cada critério aos arquivos e grupos de testes executados. A preparação integrada aprovou `make check-web` (2.934 testes/138 arquivos, 100% nas quatro métricas) e 76 E2E focados. Esses resultados não substituem o gate final. No critério 8, Escape foi comprovado a partir de controle habilitado; o caminho imediato sobre decisão desabilitada foi comparado com a base; a lacuna de evidência P2 está resolvida e a limitação funcional permanece separada no handoff.

## Tarefa 1 — Implementador A: criação e vocabulário compartilhado

**Files:** modificar `frontend/src/features/tutoring/ProposalCard.tsx`, `ProposalCard.test.tsx`, o helper específico `useProposalDecisionFeedback.ts` e `frontend/src/shared/i18n/messages/{pt-BR,en}.ts`; conferir `frontend/src/shared/i18n/catalog.test.ts`.

**Interfaces:** consumir `ProposalCardProps<CreateMissionAction>`, o callback `changed` existente e `useActionKeys`; preservar a assinatura exportada `ProposalCard(props: ProposalCardProps): ReactElement`. Produzir os três textos catalogados acima e compartilhar o contrato de feedback pelo helper de feature `useProposalDecisionFeedback`, utilizado pelos dois cartões, sem nova prop pública.

- [x] Acrescentar testes parametrizados dos critérios 1, 2 e 5–7 no `Harness` existente, incluindo StrictMode e resposta retida. Teste mínimo de foco: focar `confirmButton()`, clicar, esperar `proposal-created`, afirmar `toHaveFocus()` e `within(card()).getByRole('status')` vazio; para foco movido, afirmar campo/rascunho intactos e status com a mensagem contextual uma vez.
- [x] Executar `npm --prefix frontend test -- src/features/tutoring/ProposalCard.test.tsx`; observar a falha pelo comportamento ausente, não por sintaxe.
- [x] Implementar o contrato UX no cartão de criação e nos catálogos; repetir o comando e conferir também `npm --prefix frontend test -- src/shared/i18n/catalog.test.ts`. Compartilhar patch e interface revisáveis com o integrador antes da frente B validar os textos novos.

## Tarefa 2 — Implementador B: reagendamento

**Files:** modificar somente `frontend/src/features/tutoring/RescheduleProposalCard.tsx` e `RescheduleProposalCard.test.tsx`.

**Interfaces:** consumir `ProposalCardProps<RescheduleMissionAction>`, o mesmo callback `changed` e as três chaves fornecidas pela tarefa 1; preservar a assinatura e os callbacks atuais de `RescheduleProposalCard`. Não editar os arquivos da frente A nem transformar `onMissionCreated` em contrato novo.

Após congelar a entrega A, o integrador transferiu explicitamente à frente B a escrita do helper para duas simplificações revisadas durante a correção de cobertura: remover a alternativa `activeElement === null` da recuperação de foco e executar o reset inicial do anúncio incondicionalmente. Essa transferência substituiu a restrição de escrita somente nesse arquivo e nessa rodada; os demais contratos foram preservados e a posse foi devolvida antes da verificação integrada.

- [x] Acrescentar os critérios 3, 4 e 5–7 ao `Harness` de reagendamento; incluir dois cartões para separar id/kind e verificar o anúncio exclusivo do cartão concluído.
- [x] Executar `npm --prefix frontend test -- src/features/tutoring/RescheduleProposalCard.test.tsx`; observar a falha funcional, implementar o mesmo contrato UX e repetir até os casos passarem.
- [x] Entregar patch e resultados observados ao integrador; nenhum ajuste de falha, prazo, link ou regra de negócio para acomodar os testes.

## Integração, E2E e autorização — orquestrador

- [x] Integrar as duas entregas sem escrita simultânea. Ampliar os cenários reais de `frontend/tests/e2e/tutoring.spec.ts` e `tracking.spec.ts` para foco/persistência dos quatro desfechos; manter os controles de POST/GET/viewport e modalidade em `tutor-focus.spec.ts`. Usar os helpers atuais (`definirRoteiro`, `reiniciar`, `conversa` e fixtures locais conforme o arquivo), acrescentando só o necessário.
- [x] Executar os cenários de navegador do critério 8 e conferir ausência de anúncio duplicado, com o limite de Escape imediato registrado separadamente no handoff e a evidência comparativa revisada. Axe/DOM não comprovam a fala efetiva: revisão manual com leitor de tela, quando disponível, deve registrar ferramenta/resultado ou limite não executado; conferir foco/rolagem e campo no desktop e móvel sem afirmar teclado físico de celular por emulação.
- [x] Registrar handoff próprio do PR, escopo e resultados reais.

### Correção necessária do CI — dependência transitiva existente

O PR #246 foi aberto no head `c1cb990e976daae923df1712d46a12e173159568`, base `80e4c9c64d1863cf1f362129b38d0f4889c5faff`, árvore `f3fa92dd75eecb73fd04e900466642f3c4876f6e`. Gate completo e hooks normais aprovaram essa revisão; a primeira execução do CI reprovou supply chain em 01/12/2026 por `cross-spawn@7.0.6`, `CVE-2026-137199` / `GHSA-ghv9-86vm-4v8m`. Os resultados e fontes primárias estão no [handoff](../../handoff/2026-12-01-desfecho-propostas-acessivel.md#bloqueio-de-supply-chain-e-correção-transitiva).

O Trivy classificou o achado como CRITICAL; o advisory do mantenedor, como HIGH. O gate exige corrigir achados ativos também em dependências de desenvolvimento, independentemente do sistema local/CI. A correção permanece limitada à atualização compatível da transitiva existente em `frontend/package-lock.json`, sem alterar fontes da feature, dependências declaradas, VEX ou regras do scanner.

- [x] Aplicar e conferir o diff direcionado do lock para `cross-spawn@7.1.2`: somente versão, URL e integridade, com metadata/tarball canônicos verificados, resolução aceita por `eslint → ^7.0.6` e dependências/engines preservados. A release corrige a regressão Windows de batch/PATH/`%~dp0` introduzida em `7.1.0`; não foi executado teste Windows. A instalação real permanece condição da validação seguinte.
- Condição de publicação: congelar a árvore corrigida e revalidar revisão independente, bootstrap normal, gate completo, hooks normais e CI sobre o novo head e a base atual. As aprovações de `c1cb990` não aprovam a alteração posterior.

Neste checkpoint pré-validação da correção, o PR está **não pronto**, com contribuição de **0** à fila de 20 PRs prontos; merge continua retido para os cinco lotes coordenados de quatro. A correção do gate não amplia os oito critérios da feature nem encerra a limitação funcional Escape ou os limites de validação manual.

### Condições obrigatórias para publicação

- Executar novamente `make check` completo na árvore corrigida e nos recursos isolados autorizados; não rodar API e E2E simultaneamente no mesmo banco. Hooks normais e todos os checks de CI, sem skips, são necessários antes de integrar à `main`. Gate/hooks já aprovados em `c1cb990` permanecem como evidência histórica; a aprovação do novo head/árvore ainda está pendente. `make check-hooks` exit 0 atesta somente a instalação local.
- Revisão independente de UX, origem local, regressões e segurança sobre HEAD/base atuais; mudanças posteriores invalidam a evidência correspondente. Referenciar #208 sem fechá-la; manter a frente 130 separada. Commit/push/merge seguem as autorizações vigentes e proteções reais; nenhum deploy ou gasto decorre deste plano.

A execução autorizada integrou as três entregas. Os quatro desfechos reproduziram RED no navegador contra os cartões da base; o GREEN focado aprovou 76 casos, com o alcance de Escape e os limites de inspeção descritos no handoff. As condições de publicação acima são verificadas sobre a árvore final, com evidências vinculadas ao head/base no PR e no registro de execução; resultados de uma etapa não aprovam outra. A orientação posterior de integração exige a fila coordenada de 20 PRs prontos e lotes de quatro; não há merge isolado.

Checkpoint de evidência: a comparação de Escape imediato coletou dez observações por variante, reproduzindo a limitação também nos cartões da base. A revisão independente resolveu o achado P2; os números e o alcance constam do handoff. Isso não certifica melhora estatística nem corrige a modalidade global.
