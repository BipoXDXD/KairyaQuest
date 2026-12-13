# Fase 12 — Simulado com os cartões do aluno: design

Data: 2026-12-12. As decisões de produto são do responsável. O que está marcado **(planejador)** é escolha deste documento.

## Por quê

A revisão mostra um cartão por vez, com a resposta logo em seguida. Ela não responde "eu saberia isso numa prova?". O simulado junta perguntas de uma matéria, esconde o gabarito até o fim e mostra o que ficou firme e o que precisa voltar.

## Objetivos

- Começar um simulado em menos de um minuto, a partir de Flashcards ou da matéria.
- Não perder resposta ao fechar a aba.
- Trazer os errados para a revisão de hoje com um toque.
- Aparecer no resumo da semana e no que a Kairya sabe.

**Fora do escopo:** IA, correção automática, simulado offline, perguntas de mais de uma matéria, histórico com gráficos, item novo no menu, primeiros passos (Fase 13).

**Seria fracasso:** entregar o gabarito antes da hora, mudar a agenda sem o aluno pedir, pagar XP duas vezes ou tratar erro como reprovação.

## O que o código já decide

| Fato | Consequência |
|---|---|
| A agenda não é SM-2: é uma escada de 1, 3, 7, 14 e 30 dias (`flashcards/domain`) | "Trazer para hoje" só precisa mudar `due_at` |
| A fila offline compara `review_version` (`flashcards/sync.py`) | O botão não pode mexer nessa versão |
| Cartão e baralho só são arquivados, nunca apagados | A FK do item continua válida |
| Um baralho pode estar em várias matérias (`SubjectLink`) | Ele entra no simulado de cada uma |
| `xp_entries.mission_id` é obrigatório | O XP do simulado exige migration |
| `missions`/`progression`/`tutoring` já têm os dois pares mútuos permitidos | O simulado precisa ser um módulo folha |
| O contexto da conversa vai até 10.000 caracteres e `evolution` até 2.400 (`tutoring/context.py`) | O simulado entra dentro desses tetos, sem aumentá-los |

## Abordagens

| Caminho | A favor | Contra |
|---|---|---|
| **A. Módulo `quizzes`, tentativa no servidor (escolhida)** | Gabarito protegido, retomada em qualquer aparelho, tempo confiável | Duas tabelas e uma migration |
| B. Tabelas dentro de `flashcards` | Menos arquivos | Mistura agenda com prova em um módulo já grande |
| C. Tudo no navegador, servidor só recebe o resultado | Funcionaria offline | O gabarito já está no aparelho, o relógio é do aluno e trocar de aparelho perde tudo |

`progression` importa `quizzes`. O contrário não acontece.

## 1. Dados

**`quiz_attempts`**: matéria e título copiado, `operation_id` e `fingerprint`, tamanho pedido e real, estado, `started_at`, `deadline_at` (nulo sem tempo), `answers_closed_at`, `completed_at`, `requeued_at` e as três contagens.

**`quiz_items`**: posição, cartão, pergunta e gabarito **copiados no início**, resposta (até 2.000 caracteres) e marca. Editar ou arquivar o cartão no meio não muda o simulado.

```
answering ──terminar ou fim do tempo──> grading ──concluir──> completed
    └──────────── descartar ou 7 dias parado ──┴──> abandoned
```

- Um simulado aberto por aluno, garantido por índice único parcial.
- Criar usa `operation_id` + `fingerprint`: o mesmo pedido devolve a mesma tentativa; a mesma chave com outro corpo dá 409.
- Terminar, concluir, trazer e descartar são idempotentes pelo próprio estado: repetir devolve o mesmo resultado.
- Exportação: bloco `quizzes`, com os itens dentro de cada tentativa. Exclusão da conta: as duas tabelas saem antes de matérias e cartões.

**Prazo dos textos (planejador, confirmar):** perguntas, gabaritos e respostas copiados somem **30 dias** depois da conclusão; as contagens ficam. Descartar apaga os textos na hora. Simulado parado há 7 dias é descartado pela limpeza diária, e a linha vazia some 30 dias depois.

## 2. Sorteio

Entram os cartões ativos de baralhos ativos ligados à matéria, ao acaso e com a mesma chance, sem repetir. Não há preferência pelos vencidos: o simulado mede a matéria inteira **(planejador)**.

| Situação | O que acontece |
|---|---|
| 5 a 9 cartões | Uma opção só: "Todos os 7" |
| 10 ou mais | 10, 20 e 30; a opção maior que o total vira "Todos os 14" |
| Menos de 5 | Não começa: "Faltam 2 cartões para um simulado" e botão para criar |
| Matéria sem baralho | Orienta a ligar um baralho, com botão para Matérias |
| Cartão arquivado entre abrir e começar | O servidor conta de novo; abaixo de 5, recusa |

## 3. Tempo

- Tempo **total**: 1 minuto vezes o número de perguntas **(planejador, confirmar)**. Por pergunta, quem escreve seria cortado no meio da frase.
- O servidor grava o fim e manda a própria hora. O navegador só desenha a diferença.
- Fechar a aba não pausa. Quem volta antes do fim continua; quem volta depois cai na correção, com o que foi salvo.
- No fim, o app salva o texto em andamento e entrega. O servidor aceita até 10 segundos de atraso de rede. O gabarito só sai depois da entrega ou desses 10 segundos.
- Sem tempo, o simulado espera até 7 dias.
- A resposta é salva ao trocar de pergunta e 2 segundos depois de parar de digitar, um pedido por vez.

## 4. Correção

A API tem um formato por fase. Em `answering` ela devolve posição, pergunta e resposta do aluno, **sem gabarito e sem id do cartão**. Em `grading` e `completed`, devolve tudo.

As marcas (certo, parcial, errado) podem mudar até concluir. Concluir exige todas; se faltar, a tela diz quantas e leva à primeira. "Marcar as que faltam como erradas" resolve de uma vez. O parcial aparece como "8 de 10 marcadas". O resultado mostra contagens, sem nota nem percentual.

## 5. XP e revisão de hoje

**XP:** 20 pontos no primeiro simulado concluído do dia civil de São Paulo, com qualquer resultado. Quem garante é um índice único `(aluno, dia)` no banco, e não uma consulta antes. O reenvio reconstrói a mesma recompensa. O segundo do dia conclui normalmente, sem XP. Não destrava conquista.

**Trazer os errados:** muda só o vencimento, para o menor entre o atual e agora. Não mexe na etapa, na versão nem no histórico, então a retenção não cai e a revisão feita offline continua valendo. Cartão arquivado é pulado. Funciona uma vez por simulado. Só os **errados** voltam, os parciais não **(decisão do responsável: "traz os errados")**. Antes de trazer, o app envia a fila pendente; depois, atualiza os baralhos baixados neste aparelho. Outro aparelho recebe a mudança quando sincronizar, e uma revisão feita lá vale por cima.

## 6. Diário e Kairya

**Diário:** uma linha abaixo dos números, só quando houver: "2 simulados: 14 certas, 4 parciais e 2 erradas".

**Kairya:** até três simulados dos últimos 30 dias, com título da matéria, data e contagens. Nunca pergunta, gabarito ou resposta. O título vai como dado, no mesmo bloco JSON dos títulos de missão. Na falta de espaço sai, nesta ordem: feedback mais antigo, missões da mais antiga, último feedback, simulados do mais antigo. Os números nunca saem. Como os tetos não mudam, a reserva máxima por pergunta também não muda, e os 8.000 tokens por minuto continuam valendo.

**Política de Privacidade:** diz o prazo de 30 dias e o que vai à Groq.

## 7. Telas

Mundo visual do projeto: dojo-biblioteca ao anoitecer. A pergunta é a única coisa forte na tela, na fonte de títulos. A cor da lanterna fica só na ação principal.

### Montar e responder, 390x844

```
┌──────────────────────────────┐  ┌──────────────────────────────┐
│ [Baralhos]    [Estudar]      │  │ Pergunta 3 de 10   07:42     │
│ [Criar]       [Sugestões]    │  │ ▓▓▓▓▓▓░░░░░░░░  Ocultar tempo│
│ [Simulado]                   │  │                              │
│                              │  │ O que é uma chave            │
│ Simulado                     │  │ estrangeira?                 │
│ Responda sem ver o gabarito. │  │                              │
│                              │  │ Sua resposta (opcional)      │
│ Matéria                      │  │ ┌──────────────────────────┐ │
│ [Banco de dados          v]  │  │ │                          │ │
│ 24 cartões                   │  │ │                          │ │
│ Perguntas                    │  │ └──────────────────────────┘ │
│ (•) 10  ( ) 20  ( ) Todas 24 │  │ Salvo                        │
│ [ ] Com tempo: 10 minutos    │  │                              │
│                              │  │ [Anterior]        [Próxima]  │
│ [     Começar simulado     ] │  │ Terminar e corrigir          │
│ Último: 7 certas  Ver        │  │ Descartar simulado           │
└──────────────────────────────┘  └──────────────────────────────┘
```

### Corrigir e resultado, 390x844

```
┌──────────────────────────────┐  ┌──────────────────────────────┐
│ Corrigir: 8 de 10 marcadas   │  │ Simulado concluído           │
│                              │  │ Banco de dados               │
│ 3. O que é uma chave         │  │                              │
│    estrangeira?              │  │ 6 certas                     │
│ Sua resposta                 │  │ 2 parciais                   │
│ Uma coluna que aponta...     │  │ 2 erradas                    │
│ Gabarito                     │  │ +20 XP                       │
│ Coluna que referencia a...   │  │                              │
│ ( )Certo ( )Parcial (•)Errado│  │ [Trazer 2 errados para hoje] │
│ ──────────────────────────── │  │ [Novo simulado]              │
│ 4. ...                       │  │                              │
│ [  Concluir simulado       ] │  │ Ver respostas                │
└──────────────────────────────┘  └──────────────────────────────┘
```

### Responder e corrigir, 1440x900

```
┌────────────────────────────────────────────────────────────────┐
│ [Baralhos] [Estudar] [Criar] [Sugestões] [Simulado]            │
│  ┌── até 768px, alinhado à esquerda ───────┐  ┌─ lateral ────┐ │
│  │ Pergunta 3 de 10                        │  │ 07:42        │ │
│  │ O que é uma chave estrangeira?          │  │ Ocultar tempo│ │
│  │ [ Sua resposta (opcional)             ] │  │ 1 2 [3] 4 5  │ │
│  │ [Anterior]                   [Próxima]  │  │ 6 7  8  9 10 │ │
│  │                                         │  │ Terminar     │ │
│  └─────────────────────────────────────────┘  └──────────────┘ │
│ Corrigir: pergunta no alto, resposta e gabarito lado a lado.   │
└────────────────────────────────────────────────────────────────┘
```

O atalho "Fazer simulado" em cada matéria abre a aba com ela escolhida. Sem internet, a aba explica o motivo e o botão fica desativado, ainda alcançável pelo teclado. "Ver respostas" e "Último" funcionam enquanto os textos existem.

**Referências (Mobbin):** [Quizlet, montar o teste](https://mobbin.com/screens/efe8989b-a374-46fc-af31-94a5dd70a5c3); [Coursera, aviso de entrega no fim do tempo](https://mobbin.com/screens/668297ec-2f33-4b3b-b75c-5062c721315a); [Uxcel, tempo discreto ao lado da barra](https://mobbin.com/screens/57f30d08-7ba2-45d9-a676-eb59df77c3dd); [Quizlet, resposta e gabarito juntos](https://mobbin.com/screens/609a3ede-102a-42c0-bf90-c216edda5713); [Udemy, três contagens](https://mobbin.com/screens/070d07c9-c7ef-4cdf-a553-d6818a3bd132). Ficam de fora percentual, confete e vermelho de alarme.

## 8. Acessibilidade

- O cronômetro não fala a cada segundo. Anúncios só em 5 minutos, 1 minuto e fim.
- O tempo pode ser ocultado; os anúncios continuam. Nada pisca. Quem precisa de mais tempo usa a opção sem tempo, que é a padrão e vale os mesmos 20 XP.
- Ao trocar de pergunta ou de fase, o foco vai para o título novo. Quando o tempo acaba, o aviso diz por que a tela mudou.
- Marcas são rádios nativos com texto. Na correção, 1, 2 e 3 marcam a pergunta em foco, fora de campos de texto.
- Estado nunca só por cor, alvos de 44px, movimento reduzido respeitado, zero violações no axe.

## 9. Mídia opcional

A fase sai completa sem isto: tudo está escrito na tela, e os efeitos sonoros existentes marcam o fim do tempo e o XP. A mídia entra depois, só com o "sim" do responsável.

**Cena:** mesa baixa do dojo, folha em branco, pincel e ampulheta ao lado da lanterna. `scenes/quiz.webp`, 1600x900, até 200 KB, sem metadados. Até lá, a aba usa a cena de Flashcards.

| Momento | pt-BR | en |
|---|---|---|
| Começar | Simulado aberto. Responde com calma, uma pergunta de cada vez. | Your practice test is open. Take it calmly, one question at a time. |
| Fim do tempo | O tempo acabou. Vamos ver o que você já construiu. | Time's up. Let's look at what you've already built. |
| Corrigir | Agora compara com o gabarito. Marca com honestidade, sem dureza. | Now compare with the answers. Mark yourself honestly, not harshly. |
| Concluir 1 | Simulado concluído. Agora você sabe o que já está firme. | Practice test done. Now you know what already holds. |
| Concluir 2 | Feito. Cada resposta de hoje mostra por onde seguir. | Done. Every answer today shows where to go next. |
| Trazer errados | Esses cartões voltam hoje. Um de cada vez, eles firmam. | Those cards are back today. One at a time, they'll settle. |

Formato: mp3 mono, 44,1 kHz, 64 kbps, -18 LUFS, até 64 KB cada. O áudio do app está em 2,8 MB de 4 MB; as 12 gravações somam perto de 0,4 MB.

| Conector | Uso | Estimativa | Teto pedido |
|---|---|---|---|
| ElevenLabs | 12 gravações, 791 caracteres | ~800 créditos (há ~215 mil no mês) | 1.600 |
| Tripo (prioritário pela regra de mídia) | 1 cena | 5 créditos por tentativa | 15 |
| Higgsfield (alternativa) | 1 cena 2K | 2 créditos por tentativa, cotado em 12/12 | 6 |

## 10. Interseções com as Fases 10.1 e 11

- **Migration:** a 10.1 usa a 0024 e a 11 a 0025. Esta fica com o próximo número livre no rebase.
- **5.000 cartões ativos:** limitam o custo do sorteio.
- **Limite por IP (30/s, rajada de 300):** o simulado manda no máximo uma resposta a cada 2 segundos de digitação. Se vier 429, tenta de novo sem perder o texto.
- **Validação no cliente:** usa o `shared/api/decode.ts` da Fase 11: campo ausente ou errado é erro de formato, campo a mais é ignorado.
- **Seis pedidos de IA por dia:** o simulado não gasta nenhum.
- **Contas sem uso:** a exclusão da Fase 11 usa a mesma função da Fase 8 e já leva os simulados.
- **Exportação, exclusão, limpeza e política:** as duas fases editam os mesmos arquivos. Quem entra depois soma.
- **Kairya:** a 10.1 renomeia chaves do contexto e pede no máximo um número da evolução por resposta. O simulado segue as duas regras.

## Como se prova

- Servidor: gabarito ausente em `answering` (teste pela lista exata de chaves), duas abas criando e concluindo ao mesmo tempo, virada do dia em São Paulo, cartão editado no meio, revisão offline depois de trazer, exportação e exclusão completas.
- Navegador: simulado inteiro nos dois tamanhos, fechar e voltar, tempo esgotado, só teclado, sem internet, axe.
- Contexto: pior caso dentro de 2.400 e 10.000 caracteres.

## Riscos

- Autocorreção é honesta, não exata: serve ao aluno, não é nota.
- Uma aba antiga aberta durante o deploy mostra erro no painel da semana até recarregar.
- Revisão feita offline em outro aparelho pode levar um cartão trazido para mais adiante. É aceito: ela é mais recente.

## Fica com quem constrói

Nomes internos, textos menores de erro e a divisão dos componentes, dentro do plano e do `DESIGN.md`.
