# Desfecho acessível das propostas

Objetivo: comunicar o resultado de confirmar ou recusar propostas de criação e reagendamento, preservando o foco da pessoa. Revisão-base: `80e4c9c64d1863cf1f362129b38d0f4889c5faff`, merge do PR #245. A entrega segue o [plano](../superpowers/plans/2026-12-01-desfecho-propostas-acessivel.md), cuja execução foi autorizada pelo responsável.

## Contrato e alterações

Apenas o sucesso de uma tentativa iniciada naquele cartão produz feedback novo. Histórico, GET/refresh, remontagem e troca de idioma não criam um evento de decisão. O evento pertence ao id, tipo e tentativa corretos.

Se o foco ainda pertence à decisão, o resultado já renderizado recebe foco sem rolar a página e descreve a proposta afetada. Se a pessoa navegou para outro controle durante a espera, seu foco e rascunho permanecem e uma região de status local comunica o resultado. Os canais são exclusivos: foco e anúncio não são emitidos juntos. O evento é consumido uma vez, no idioma vigente, sem replay ao reabrir painel oculto ou ao trocar idioma.

As duas frentes de cartões compartilham um helper específico da feature para coordenar o feedback com o hook de decisão existente; os dois consumidores justificam essa extração. Não há biblioteca, endpoint, payload, migração, serviço ou infraestrutura novos. Idempotência, liberação de chave no sucesso, JSON, prevenção de clique duplo e falhas/retry continuam com os mecanismos existentes. Textos contextuais novos usam os catálogos pt-BR/en; rótulos e tokens visíveis existentes permanecem.

O helper `useProposalDecisionFeedback.ts` foi entregue pela frente de criação. Após o congelamento dessa entrega, sua escrita foi transferida explicitamente à frente de reagendamento para a correção de cobertura revisada: retirar a alternativa de foco nulo e limpar o anúncio incondicionalmente ao iniciar uma tentativa. As guardas de identidade, visibilidade, navegação e espera pelo resultado no DOM foram preservadas. Os dois arquivos dessa rodada foram devolvidos ao integrador antes da nova verificação web.

## Validação observada na preparação

As frentes executaram TDD focado: criação e catálogo tiveram 62 testes aprovados; reagendamento teve 50 inicialmente e 59 após acrescentar os cenários de ponteiro/Tab, CSS, identidade e atualização adiada do resultado. Os testes verificam foco, descrição, status exclusivo, rascunho e requisições reais do harness, sem mockar o helper. A primeira rodada integrada identificou cobertura incompleta do helper; os cenários adicionais e a simplificação de duas condições redundantes preservaram os comportamentos e os limiares. O reset inicial do status permanece incondicional; foco nulo não concede permissão de recuperar foco.

`make check-web` integrado aprovou 2.934 testes em 138 arquivos, ESLint, Prettier e tipos; cobertura de 100% em instruções, ramos, funções e linhas. A instalação local dos três hooks também foi conferida por `make check-hooks`.

No navegador, quatro casos novos executados contra os cartões da revisão-base falharam em `toBeFocused`, depois de renderizar o resultado textual. As fontes foram restauradas integralmente antes do GREEN. O comando `npx playwright test tests/e2e/tutoring.spec.ts tests/e2e/tracking.spec.ts tests/e2e/tutor-focus.spec.ts` aprovou 76 casos na preparação integrada, incluindo 49 novos cenários, os quatro fluxos reais de decisão, desktop/folha móvel e pt-BR/en. Os cenários reais mantêm persistência, prazo, quantidade de missões e JSON; os cenários locais controlam respostas e mudanças de foco/visibilidade.

O fechamento durante POST foi exercitado com foco explícito no controle habilitado “Fechar” antes de Escape, exigindo remoção do diálogo e preservando foco, ausência de replay e as demais asserções. Isso não comprova Escape imediato sobre o botão de decisão desabilitado; veja a pendência abaixo. Não foram adicionados sleeps, retentativas, testes ignorados ou relaxamentos de cobertura.

As evidências locais desta preparação ficam em `.superpowers/sdd/2026-12-01-desfecho-propostas-acessivel/`:

| Etapa observada em 01/12/2026 | Resultado e recibo |
| --- | --- |
| `make check-hooks` | Exit 0; instalação dos três hooks conferida em `preflight-hooks-and-protection.json`. Não executa os hooks de commit/push. |
| RED de navegador contra os cartões da revisão-base | Quatro falhas de `toBeFocused`, exit 1; `e2e-red-20261201-030204.log`. O recibo registra restauração das fontes antes do GREEN. |
| E2E focado integrado, comando acima | 76 casos aprovados, exit 0; `e2e-20261201-031305.log`. |
| `make check-web` integrado | 2.934 testes/138 arquivos; cobertura 100% nas quatro métricas e exit 0; `web-20261201-032124.log`. |
| Comparação observacional de Escape imediato | Dez observações por variante, sem retries: folha aberta em 7/10 com cartões da base e 3/10 com o candidato. Coleta/restauração completas; não é aprovação funcional do fechamento. Recibos e traces em `escape-comparison/runs/`. |

### Critérios do plano e provas concretas

Os caminhos abaixo são relativos a `frontend/`. Os grupos parametrizados de foco e status exercitam os quatro fluxos em pt-BR/en; o E2E local também varia desktop/folha móvel. As provas reais de persistência usam a API de teste e ficam separadas dos cenários locais de resposta controlada.

| Critério | Testes que verificam o resultado | Alcance da preparação |
| --- | --- | --- |
| 1. Confirmar criação | `src/features/tutoring/ProposalCard.test.tsx`, grupo `desfecho local em $locale`, caso `confirm`; `tests/e2e/tutoring.spec.ts`, caso `(a)`; `tests/e2e/tutor-focus.spec.ts`, `desfecho local create_mission/confirm`. | Texto pronto, foco exclusivo, missão persistida sem duplicação e contrato existente da chave preservado. |
| 2. Recusar criação | Mesmo grupo unitário, caso `reject`; `tests/e2e/tutoring.spec.ts`, caso `(b)`; `tests/e2e/tutor-focus.spec.ts`, `desfecho local create_mission/reject`. | Foco no resultado, status vazio, POST JSON e nenhuma missão criada. |
| 3. Confirmar reagendamento | `src/features/tutoring/RescheduleProposalCard.test.tsx`, grupo `desfecho acessivel do reagendamento em %s`, caso `confirm`, e R5; `tests/e2e/tracking.spec.ts`, caso `(3)`; `tests/e2e/tutor-focus.spec.ts`, `desfecho local reschedule_mission/confirm`. | Foco/status exclusivos, prazo e histórico persistidos, quadro atualizado. |
| 4. Recusar reagendamento | Mesmo grupo unitário, caso `reject`, e R12; `tests/e2e/tracking.spec.ts`, caso `(4)`; `tests/e2e/tutor-focus.spec.ts`, `desfecho local reschedule_mission/reject`. | Recusa persistida, foco no resultado, prazo/histórico preservados e sem recarregar o quadro pela recusa. |
| 5. Sem decisão local | Grupos de histórico/props/locale dos dois cartões; `tests/e2e/tutor-focus.spec.ts`, `histórico ${kind}/${decision}`; `tests/e2e/tutoring.spec.ts`, `histórico anterior não reabre a ação ${decision}`. | Sem foco/anúncio em histórico e troca de idioma; GET antigo não reabre ação decidida. |
| 6. Pessoa mudou de foco | Grupos unitários de foco e rascunho, incluindo ponteiro/Tab; `tests/e2e/tutor-focus.spec.ts`, `foco movido durante ${kind}/${decision}`. | Campo e rascunho preservados; uma mudança de status no cartão correto, sem evento no vizinho ou replay em locale/rerender. |
| 7. Erro, vizinho e reenvio | Casos unitários de falha/retry, clique duplo, resposta com id/kind/estado divergente, cartão vizinho e exceção ao obter chave. | Erro real não produz sucesso; retry mantém o contrato de chave; um envio por tentativa e isolamento entre cartões. |
| 8. Navegador real | `tests/e2e/tutor-focus.spec.ts`, grupos de desfecho, foco movido e interrupção durante POST; `tests/e2e/tutoring.spec.ts`, grupo `(e) celular`. | Destino em viewport, teclado, axe e descarte sem replay aprovados nos cenários exercitados. Escape imediato sobre decisão desabilitada foi comparado com a base; o achado de evidência P2 foi resolvido, mantendo a limitação funcional separada. |

## Condições de publicação e integração

O [PR #246](https://github.com/BipoXDXD/KairyaQuest/pull/246) foi aberto no head `c1cb990e976daae923df1712d46a12e173159568`, base `80e4c9c64d1863cf1f362129b38d0f4889c5faff`, árvore `f3fa92dd75eecb73fd04e900466642f3c4876f6e`. O gate completo e os hooks normais de commit e pre-push aprovaram essa árvore, com exit 0. O gate registrou 2.934 testes frontend, cobertura 100% nas quatro métricas, 2.639 testes e 36 subtestes Python, e 284 E2E. Os recibos locais são `gate-20261201-034103.json`, `commit-20261201-035625.json` e `push-20261201-041019.json`. Essas aprovações pertencem ao head/árvore anteriores à correção transitiva abaixo.

Após a alteração do lock e deste registro, o novo head/árvore exigirá novamente `make check` completo, revisão independente, hooks normais de commit/pre-push e CI do PR. Isso inclui cobertura frontend de 100% nas quatro métricas e API de 100%, testes de proxy, E2E/axe, segredos, wheel, supply chain e handoff. Nenhuma aprovação dessa nova rodada é afirmada neste checkpoint. `make check-hooks` verifica separadamente a instalação local dos hooks; não é job do CI. Vincular comandos, resultados e revisão ao novo head e à base atuais.

Revisão independente em dois eixos — especificação/UX e padrões — deve corresponder aos bytes e à base finais, com todos os achados resolvidos. Uma alteração posterior invalida a evidência correspondente. Os resultados anteriores do PR #245 não validam esta fatia.

A orientação vigente do responsável é acumular 20 PRs prontos entre os quatro projetos e integrar em cinco lotes de quatro, com coordenação e revalidação a cada mudança de head/base. Novos merges isolados ficam suspensos; os lotes não dispensam proteções nem autorizam merges simultâneos. Código, trabalho pendente e evidências desta execução ficam dentro da raiz original do projeto. Nenhum deploy ou gasto decorre desta fatia.

### Bloqueio de supply chain e correção transitiva

Em 01/12/2026, a primeira execução de CI do PR reprovou `check-supply-chain-npm`: [run 46597935018, job 142471625144](https://github.com/BipoXDXD/KairyaQuest/actions/runs/46597935018/job/142471625144). Os relatórios bruto e final em `ci/supply-pr-attempt1/`, sob a área local de evidências citada acima, identificam `cross-spawn@7.0.6`, `CVE-2026-137199` / `GHSA-ghv9-86vm-4v8m`, como **CRITICAL**; indicam versões corrigidas `7.1.0` e `6.0.7`.

O [advisory do mantenedor](https://github.com/moxystudio/node-cross-spawn/security/advisories/GHSA-ghv9-86vm-4v8m), consultado na mesma data, classifica a vulnerabilidade como **HIGH** e confirma essas correções. Ele descreve injeção de comandos em chamadas de arquivos batch no Windows com argumentos não confiáveis. A classificação do scanner e a do mantenedor são fontes distintas; nenhuma exploração Windows foi executada neste trabalho.

A comparação dos artefatos de push e PR confirmou lock, manifesto, patch, tarball, árvore, Node e npm idênticos, mas hashes diferentes da base de vulnerabilidades. O bruto do push não registrou achados; o do PR registrou este achado. Isso explica a diferença observada sem atribuí-la a um merge de código ou dispensar a falha.

A correção necessária é atualizar uma dependência **transitiva já existente** no lock npm, preservando as fontes da feature e as dependências declaradas. O gate cobre HIGH/CRITICAL ativos também no ferramental de desenvolvimento: executar o projeto ou o CI em macOS/Linux não dispensa essa verificação. A atualização não adiciona biblioteca, serviço ou contrato, nem amplia VEX, supressões, exclusões ou limiares.

A correção aplicada no lock é `7.0.6 → 7.1.2`, limitada aos campos `version`, `resolved` e `integrity` da única entrada `node_modules/cross-spawn`. `eslint@10.10.0` aceita `^7.0.6`; dependências transitivas e requisito Node do pacote permanecem iguais. Metadata do registro npm e tarball canônico foram conferidos por manifesto, SHA-1 e SRI SHA-512; `npm ls --package-lock-only` aprovou a resolução. Isso não prova instalação ou gate atualizado. A [release oficial 7.1.2](https://github.com/moxystudio/node-cross-spawn/releases/tag/v7.1.2) corrige uma regressão introduzida em `7.1.0` na resolução de batch via PATH e `%~dp0`, que afetava scripts como os do Gradle. Isso fundamenta avaliar a versão corrigida posterior dentro da faixa existente, sem alegar teste Windows realizado.

Neste checkpoint anterior à validação da correção, o PR está **não pronto**, com contribuição de **0** à fila. `npm update --package-lock-only` falhou com `EALLOWREMOTE` ao examinar um opcional bundled do Tailwind inalterado; as guardas npm foram preservadas e os três campos vieram da metadata canônica verificada. `npm ci`/bootstrap normal, scanner atualizado, gate completo, revisão, hooks e CI precisam aprovar a nova revisão. A prontidão final é registrada nos checks do PR e nos recibos vinculados ao head/base; a política de cinco lotes de quatro continua retendo o merge.

## Pendências e limites

- `P-desfecho-propostas-1`: investigar separadamente o Escape imediato após desabilitar os controles de decisão. O ensaio controlado reproduziu a folha aberta em 7/10 observações com cartões da base e 3/10 com o candidato. Em todos os não fechamentos, o keydown chegou ao BODY e foi capturado apenas no document; nos fechamentos, passou pelo botão e pela folha. Um snapshot anterior em BUTTON não assegura o alvo posterior. Os recibos conferem as 12 fontes e o índice restaurados. O revisor independente resolveu a lacuna de evidência P2 e aprovou o recorte, sem afirmar melhora estatística, correção modal ou causa do blur. O handler modal não foi alterado; ampliar a modalidade global fica fora desta fatia.
- Inspeção manual de fala efetiva de leitor de tela e teclado físico móvel não executada. Testes de DOM, Chromium em viewport móvel e axe não certificam esses resultados.
- A acessibilidade de outros fluxos e a revisão do runner Ubuntu são fatias separadas. Referenciar a [issue #208](https://github.com/BipoXDXD/KairyaQuest/issues/208) não encerra seu roadmap completo.
