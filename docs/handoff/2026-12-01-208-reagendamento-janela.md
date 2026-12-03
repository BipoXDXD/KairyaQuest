# #208 — teto do reagendamento durante a interação

## Objetivo e revisão-base

Fechar o item 314 da pendência #208: depois de horas com o formulário aberto,
um prazo aceito pelo teto atual do servidor continua bloqueado pelo teto da
abertura. Base: `7ac2e3417830914b099331cffe65c80912f2f3b9`.

O contrato dono continua em `src/kairyaquest/modules/missions/service.py`,
`validar_prazo_da_avulsa` e `reagendar_missao`: `(agora, agora + 365 dias]`;
o passado mantém a recusa `prazo_expirado`. A pendência 26 em `docs/HANDOFF.md`
registra a decisão de negócio já adotada.

## Decisões e alterações

- A janela de validação acompanha o relógio das interações do formulário e do
  envio. O instante de abertura e o prazo original continuam preservados no
  rascunho, sem alterar o registro persistido no quadro.
- Sem timer ou atualização automática da tela durante inatividade. Foco e
  edição mantêm os controles e o conteúdo existentes; o envio revalida a
  janela antes de chamar o contrato HTTP.
- O teste de integração usa o formulário real, somente `Date` falso e `fetch`
  roteado. Aberto às 10h de São Paulo, fica aberto até as 15h; a escolha de
  14h de 01/12/2027 deve enviar uma única operação para a missão 7 com
  `new_deadline: 2027-12-01T17:00:00.000Z` e `reason: falta_de_tempo`.
  O sucesso atualiza o prazo e registra exatamente uma entrada no histórico.
- Os testes existentes continuam responsáveis por retry com a mesma chave,
  mudança de conteúdo com chave nova, precisão de segundos/microssegundos,
  remontagem e manutenção do rascunho após erro do servidor.
- Nenhuma dependência, endpoint, serviço, schema, layout ou texto de produto
  novo. A correção mantém fuso, horizonte de negócio e autoridade do servidor.

## Verificação observada

Autor A: **37 testes do formulário aprovados**, incluindo sete casos novos.
As contraprovas falharam antes das correções de foco/edição e da rechecagem
no submit. O foco cobre cinco horas de espera, teto exato e um minuto além,
rascunho restaurado sem gravação extra e recuo do relógio antes de Salvar.
O render continua puro; relógio é amostrado apenas nos handlers. ESLint,
Prettier e diff dirigidos aos dois arquivos de A foram aprovados.

Autor B: regressão HTTP preparada em `MissionList.test.tsx`. O primeiro ensaio
de 120 casos terminou aprovado, mas coincidiu com a transferência do componente
de A antes da confirmação do RED. A evidência foi preservada separadamente;
não é considerada RED nem validação final de uma árvore congelada.

Autor B executou o arquivo inteiro com Vitest real:

```text
node node_modules/vitest/vitest.mjs run src/features/missions/MissionList.test.tsx --maxWorkers=1 --cache=false --configLoader=runner --config <shim interno>
```

- RED contra o componente da revisão-base: **119 aprovados, 1 falhou**. O novo
  caso encontra o botão Salvar desabilitado depois da edição às 15h. Os hashes
  do teste e do componente ficaram iguais antes e depois da execução.
- GREEN após transferência controlada do componente de A: **120 aprovados**.
  O teste de integração não mudou entre RED e GREEN; os hashes da composição
  também ficaram iguais antes e depois da execução. O caso confirma o payload
  literal em UTC, a operação única e prazo/histórico atualizados uma vez.
- Nas duas execuções: dois avisos de atualização fora de `act` no caso T7 e um
  aviso de chave 7 duplicada no caso de histórico com duas missões de mesmo id.
  São avisos observados também no baseline; o caso novo não emitiu stderr.
  Não se afirma saída limpa nem correção desses casos nesta fatia.
- ESLint do teste, com `--max-warnings 0`, e Prettier dos arquivos de B:
  **aprovados**. Cache/TMP e shim ficaram internos, sem instalação ou
  infraestrutura. Logs e hashes ficam no pacote de evidências do autor B.

Após a composição dos quatro arquivos, o coordenador executou juntos
`RescheduleForm.test.tsx` e `MissionList.test.tsx`, com o Vitest real,
um worker e cache/TMP internos: **157 aprovados, zero falhas/skips/todos,
exit 0, 2,774 s**. Hashes das fontes iguais antes/depois. Essa execução não
produziu stderr; os avisos observados por B continuam registrados acima e
não foram corrigidos ou atribuídos a uma causa nova. É uma validação focada
da composição, sem medição integral de cobertura ou prova de navegador.

Skills: Matt Pocock TDD e Superpowers aplicados ao efeito HTTP público e ao
ciclo RED/GREEN; Emil aplicado à continuidade do foco e do rascunho, sem
redesenho da interface.

## Pendências e limites

Revisão independente, gate completo e cobertura integral continuam
pendentes. A integração local dos quatro arquivos foi verificada; os
ensaios unitários não substituem `make check`.
Nenhum E2E, API/DB, Docker, hook, CI, commit, push ou PR foi executado/criado
por esta entrega. A ordem vigente de não abrir novos PRs permanece aplicada.
