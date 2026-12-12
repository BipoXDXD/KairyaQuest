# Correções 10.1: design

**Data:** 2026-12-12 · **Base lida:** `wt/fase10-dados` (f325e743) · **Decisões:** `.claude/handoff/fases11-12-decisoes.md`, 10.1

## Objetivo e limites

Corrigir quatro defeitos antes da Fase 11: vaga de IA presa, 503 mostrado como "resultado desconhecido", textos de missão sem teto e erros da Kairya nas respostas. Fora: fila e reenvio automático (Fase 11), provedor pago, worker, configuração nova.

## 1. Vaga de IA

**Causa.** `_expire` só varre `RESERVED` (`ai_usage/service.py:128-139`). `DISPATCHING` e `UNKNOWN` seguram a vaga para sempre (`:427`). Com uma vaga por aluno, um timeout basta.

**Abordagens**
- **A, escolhida:** estado `expired`, com prazo gravado no despacho.
- B: devolver a vaga já no `UNKNOWN`. Não cobre processo morto e libera com a chamada talvez ativa.
- C: worker periódico. Sem ganho: a vaga só importa quando alguém reserva.

**Quando encerrar.** No despacho, `expires_at = agora + janela`. A janela é `limite + FOLGA_DO_ORFAO` = 54 + 30 = **84 s**, a mesma que já recolhe a resposta órfã (`tutoring/service.py:341`, `evaluation/service.py:109`). Ela passa do pior caso do provedor (60 s) e fica abaixo dos 90 s do nginx.

**Tokens.** Ao expirar sai só a vaga (`active -1`). Requisição e tokens reservados continuam contados, porque o custo pode ter ocorrido. `RESERVED` vencida segue devolvendo tudo.

**Resposta atrasada.** `finalize_ai_request` aceita `EXPIRED`: troca a estimativa pelo consumo informado, grava o estado final e **não** mexe na vaga. A resposta pronta não se perde.

**Concorrência.** A ordem não muda: usuário, `global:concurrency`, reserva (`:68-80`). Expiração e finalização passam pela trava global; quem chega depois relê o estado. O índice `(state, expires_at)` já atende à varredura (`models.py:89`).

**Presas em produção.** O `expires_at` delas venceu (criação + 120 s). A primeira reserva de qualquer aluno após o deploy as libera. Sem migração de dados.

**Decisão do planejador:** timeout das sugestões continua `UNKNOWN`; a vaga volta em até 84 s do despacho.

## 2. 503 antes do início

**Origem.** Política com algum limite zero levanta o erro antes de gravar (`ai_usage/service.py:263-272`); `main.py:1036-1042` responde `503 ai_unavailable`. `test_ai_consumers.py:402` prova zero mensagens e zero reservas. O front não tem esse código em `PreStreamErrorCode` e cai em `UNKNOWN_RESULT` (`messageFailure.ts:158-180`).

**Abordagens:** traduzir o código conhecido (escolhida) ou tratar todo 503 como recusa. A segunda mentiria num 503 do proxy; sem `code`, continua desconhecido.

| | Mensagem | Orientação |
|---|---|---|
| pt-BR | A Kairya está indisponível agora. Esta tentativa não foi enviada. | Tente de novo em alguns minutos. |
| en | Kairya is unavailable right now. This attempt wasn't sent. | Try again in a few minutes. |

O texto fala da tentativa porque, numa repetição, a pergunta original pode já estar gravada. Ação: "Tentar de novo", com o mesmo `client_message_id`. O texto fica no campo. Se a tentativa repetia um resultado desconhecido, a operação anterior continua guardada (`useTutorConversation.ts:563-568`).

## 3. Teto de 500 caracteres

**Hoje.** `MissionCreate` e `SplitMissionPart` só exigem `min_length=1` (`missions/schemas.py:206-207`, `tutoring/schemas.py:113-114`); o banco não limita; `CreateMissionForm.tsx` não avisa. O plano semanal já usa 500, então o limite vale para todos os tipos.

- **API:** `max_length=500` nos dois esquemas. Proposta antiga maior que isso recebe o `proposta_invalida` existente ao confirmar.
- **Banco:** `ck_missions_instructions` e `ck_missions_completion_criterion`, `char_length <= 500`.
- **Formulário:** erro por campo e limite na ajuda. Conta pontos de código do texto aparado, como a API. Sem `maxLength`, que cortaria texto colado (decisão do planejador). Rascunho antigo aparece inteiro, com erro.

**Migration: 0024.** A última é a 0023 e nenhuma branch local tem outra 0024. **A Fase 11 parte da 0025.** Ela cria os dois CHECKs e aceita `expired` em `ck_ai_reservations_state`.

**Abordagens:** CHECK direto (varre com trava exclusiva) ou `NOT VALID` e depois `VALIDATE` em outra transação (escolhida: a validação não bloqueia escrita). `lock_timeout` de 5 s no `ALTER`. Se a validação falhar, a revisão fica na 0023 e o comando pode ser repetido.

**Downgrade** numa só transação: `expired` vira `failed`, porque `unknown` faria o código antigo devolver a vaga duas vezes. Perde-se só o rótulo. Voltar só a aplicação exige o mesmo `UPDATE`: o código antigo não lê `expired`.

## 4. Persona

| Erro | Causa provável | Correção |
|---|---|---|
| "Vencidos" para os revisados | `due_now` e `flashcards_reviewed` parecidos (`context.py:276,313`) | No contexto: `cards_to_review_now` e `cards_already_reviewed`; regra curta no §4.4 |
| Nome de ferramenta | O cabeçalho do contexto cita cinco (`context.py:96-119`) | Tirar os nomes do cabeçalho; manter a regra 9 |
| Proposta sem texto | A regra pede a frase "na mesma resposta", sem ordem | Uma regra única: frase **antes** da chamada, também nas descrições das ferramentas |

A API do painel não muda. As personas estão a 1 e 2 caracteres do teto do teste: a regra única substitui as seis repetições.

**Abordagens:** texto e contexto (escolhida); ou frase pronta do app quando faltar (plano B).

**Medição.** Cinco perfis × dois idiomas = 10 chamadas por rodada, **no máximo 30** e 120 mil tokens, aluno fictício, fora do pico: a cota diária é a da produção. Dois perfis passam a pedir proposta, senão esse erro não seria exercitado. A ficha aponta nome interno e proposta vazia; o rótulo dos números é conferido por leitura.

**Passa** se a última rodada, com o texto final, tiver 0 erro em 10. Rodada limpa é repetida sem mudança, se houver chamadas: com erro real de 10%, uma sai limpa em 35% das vezes.

**Se não passar:** parar nas 30 e não publicar a persona por conta própria. P-fase10-1 segue aberta e o plano B vai ao responsável.

**Resultado (2026-12-12):** não passou. Foram 22 chamadas e 117.723 tokens, contando a reserva das 6 sem resposta; a persona e o contexto não mudaram. Números e causas em `docs/GROQ.md`.

## Frentes

0. **Contrato** (migration, modelos, enum): primeiro, sozinho.
1. **A, vaga** · **B, teto na API** · **C, telas** · **D, Kairya**: em paralelo, depois do contrato, sem arquivo em comum.
2. **Junção:** paridade API/formulário (B + C), gate, medição real (D), documentos, reviews e PR.

## Para o responsável

Se a meta não for atingida: recomendo publicar as outras três correções e a persona nova somente se ela errar menos que a atual. Novas chamadas exigem novo sim.
