# Fase 10: a Kairya acompanha a evolução (design)

Data: 2026-12-11. Um PR, sem migration. Pode ser feita ao mesmo tempo que a Fase 9, que entra primeiro.

## Por quê

A Kairya já sabe o que está pendente hoje: diária, sequência, especial, planos, atrasos e matérias. Não sabe
como o aluno está indo: cartões a revisar, retenção, tempo de foco, o que ele concluiu e o que as avaliações
apontaram. Por isso sugere o próximo estudo sem base no desempenho.

Público: o responsável e poucos convidados. Sem gasto novo: segue no Groq Free.

## Objetivos

- Ao perguntar "o que estudo agora?", receber **um** próximo passo, apoiado em um dado real do aluno.
- Ver a semana no Diário, comparada com a anterior, sem gastar IA.
- Ir do resumo para o planejamento com um toque.

**Fora do escopo:** memória nova da Kairya, mensagem automática de IA, notas ou ranking, mudança nas
ferramentas que ela pode propor.

**Seria fracasso:** citar número que não existe, cobrar com culpa, enviar a resposta entregue pelo aluno à
Groq, ou deixar a conversa falhar por excesso de tokens.

## Limite que manda no design

O plano grátis da Groq aceita **8.000 tokens por minuto**, 200.000 por dia e 1.000 pedidos por dia, somando
todos os alunos ([limites](https://console.groq.com/docs/rate-limits), lidos em 2026-12-11). O trecho fixo do
começo do prompt, quando repetido, sai do cache e [não conta no limite](https://console.groq.com/docs/prompt-caching);
o acerto não é garantido. A documentação não diz se a reserva de resposta conta.

O app hoje trabalha às cegas: estima um token a cada quatro caracteres, ignora as ferramentas na conta, reserva
2.048 tokens de resposta e nunca troca a estimativa pelo consumo real. Com 50.000 tokens por dia, isso dá só de 6
a 8 perguntas por aluno. Por isso a fase começa pela base:

1. **Medir.** Ler o consumo que a Groq informa em cada resposta, com a parte em cache, e liquidar a reserva por
   ele (`finalize_ai_request` já aceita). Conta o que a Groq conta: entrada fora do cache mais resposta. Sem essa
   informação, vale a estimativa, como hoje. Serve para conversa, avaliação e sugestão de cartões.
2. **Aproveitar o cache.** Persona e ferramentas sempre iguais e na mesma ordem; tudo o que muda vem depois.
3. **Teto do que muda.** Contexto e histórico somam até **9.000 caracteres**. Ao passar, corta nesta ordem:
   mensagens mais antigas (mantendo as 4 últimas), textos de `evolution`, textos do plano da próxima semana.
   Nunca corta a pergunta, os números nem as missões pendentes. Se ainda assim passar, envia.
4. **Avisar direito.** Quando o limite do app é atingido, a conversa mostra hoje "resultado desconhecido". Passa a
   dizer que o limite foi atingido e quando tentar de novo.

`AI_GLOBAL_TOKENS_PER_MINUTE=20000` em `docs/deploy/production.md` está acima do que a Groq aceita, mas baixar
para 8000 agora recusaria perguntas isoladas, porque a reserva usa a estimativa. O valor novo sai da medição e vai
no PR; quem muda na VPS é o responsável.

**Consequência aceita do plano grátis:** duas perguntas quase ao mesmo tempo, mesmo de alunos diferentes, podem
fazer a segunda esperar até um minuto.

## Abordagens

| | Como | Contra |
|---|---|---|
| **A. Bloco compacto em toda conversa (escolhida)** | O contexto ganha `evolution`, com teto fixo | Cada pergunta custa um pouco mais da cota |
| B. Ferramenta de consulta | A Kairya pede os dados quando precisa | Duas chamadas por pergunta, o que dobra a pressão no limite por minuto, e o modelo pode esquecer de pedir |
| C. Só no botão do Diário | Os dados vão apenas ao planejar a semana | Quem pergunta direto na conversa continua sem resposta boa |

## O que a Kairya passa a ver

Chave `evolution` no JSON de contexto que já existe, com teto próprio de 2.400 caracteres:

| Campo | Conteúdo |
|---|---|
| `weeks` | Esta semana, o mesmo trecho da anterior e a anterior inteira: minutos de foco, missões, cartões revisados e retenção |
| `flashcards` | A revisar agora e retenção de 30 dias |
| `recent_missions` | Até 6 concluídas em 30 dias: título (80 caracteres), tipo, data e veredito, se houver |
| `feedback` | Até 2 avaliações mais recentes: título, veredito e texto (350 caracteres) |

- Se passar de 2.400 caracteres, corta nesta ordem: feedback mais antigo, missões mais antigas, último
  feedback. Os números nunca são cortados.
- Retenção ausente quando não houve revisão; nunca vira zero.
- Aluno sem histórico: a chave não é enviada.
- **Nunca vai:** a evidência entregue, o conteúdo dos cartões e qualquer dado de conta.
- O feedback é texto: entra só como valor dentro do JSON, que o cabeçalho já declara ser dado, não ordem.
- `weeks` sai do mesmo cálculo do painel do Diário. Painel e Kairya nunca discordam, e na segunda-feira ela
  também enxerga a semana que acabou.
- Os números e as missões saem de `progression`, que já lê flashcards e avaliações. `tutoring` só consome, sem
  nova dependência circular entre módulos.
- Os dados são lidos no mesmo instante do resto do turno.

### Comportamento (persona nos dois idiomas)

- Sugere um próximo passo por vez e diz o dado que o justifica.
- Só cita número presente no contexto. Sem dado, diz que ainda não há histórico.
- Semana fraca: sem culpa; propõe um passo menor.
- Feedback de avaliação: orienta o que reforçar, sem repetir o texto inteiro.
- O tom escolhido em Preferências continua valendo.
- O acréscimo tem até 900 caracteres por idioma; se couber, enxuga trecho antigo para compensar.

## Resumo da semana no Diário

Painel no topo do Diário, acima da linha do tempo. Calculado no servidor, sem IA.

```
Sua semana                     [Esta semana] [Semana passada]
7 a 11 de dezembro, comparada com segunda a sexta da semana anterior

Foco           Missões        Cartões        Retenção
3 h 20 min     5              48             82%
+40 min        igual          12 a menos     sem base para comparar

seg ▇  ter ▂  qua ▅  qui ▁  sex ▇  sáb    dom

O que merece atenção
2 missões atrasadas                         [Ver missões]
12 cartões para revisar                     [Revisar]
"Derivadas" recebeu avaliação parcial       [Abrir missão]

[ Planejar com a Kairya ]
```

- Semana de segunda a domingo em `America/Sao_Paulo`, a mesma do plano semanal.
- **Esta semana** compara com o mesmo trecho da anterior, para não parecer queda no meio da semana. **Semana
  passada** compara duas semanas inteiras. Na segunda-feira, o painel abre em "Semana passada".
- A diferença é sempre texto, nunca só cor, e queda não usa a cor de erro.
- Retenção é a das revisões feitas na própria semana. Sem revisão em uma das duas, não há comparação.
- As barras são de minutos de foco por dia, com equivalente em texto para leitor de tela.
- Atenção: até três itens, nesta ordem: atrasadas, cartões a revisar, última avaliação parcial ou que não
  atendeu. Sem itens, a lista some. O servidor manda códigos e contagens; a tela escreve a frase.
- Semana vazia: convida a começar pelo que está aberto, sem quadro de zeros.
- Sem internet: mostra a última cópia salva, com o mesmo aviso do Diário, e o botão da Kairya desativado.
- Erro aqui não derruba a linha do tempo.

**Planejar com a Kairya** abre a conversa com a frase "Com base na minha semana, o que devo estudar agora?" já
escrita e editável. O aluno envia. Se houver um rascunho, ele é mantido e a frase não entra. Qualquer mudança
em missão ou plano continua passando pelos cartões de confirmação.

Rota: `GET /api/progress/weekly?week=current|previous`, com sessão e `private, no-store`.

Referências: comparação com período equivalente do [Brainly](https://mobbin.com/screens/0732b0fa-526f-4eab-81d4-7990f0c16261);
troca entre semanas e dias do [Brick](https://mobbin.com/screens/cf442781-3a85-4de9-8c0b-2a169eec4767); faixa de dias
com ação logo abaixo do [Babbel](https://mobbin.com/screens/ff2df18e-7279-4b7c-abc3-84d54a6f5a72).

## Privacidade

A política muda nos dois idiomas: a conversa com a Kairya passa a enviar à Groq os números de estudo, os títulos
das missões recentes e o texto das avaliações. Dois pontos ditos com todas as letras:

- A conversa não envia a resposta entregue, mas o texto da avaliação pode citar um trecho dela.
- **Pedir uma avaliação envia a resposta entregue à Groq.** Isso já acontece hoje e a política não diz. A frase
  entra antes, no PR 2 da Fase 8, que já mexe na política.

Exportação e exclusão não mudam: nada novo é gravado sobre o aluno.

## Como se prova que funciona

- `pytest` com PostgreSQL real: virada de semana, trecho equivalente, aluno vazio, isolamento entre alunos, tetos
  com textos longos e acentos, ordem dos cortes, acerto da cota pelo consumo real e ausência da evidência no contexto.
- Plano de execução das consultas novas conferido com volume; índice só se a medida pedir.
- Vitest com 100% e Playwright nos dois tamanhos, com axe.
- **Com a Groq de verdade:** até 30 chamadas, aluno fictício, em horário de pouco uso. A cota é da organização, então
  outra chave não protege os alunos: são no máximo 15 por dia, em dois dias. As 5 primeiras só medem consumo e
  cache, e definem o teto por minuto. Roteiro com perfis
  diferentes (em dia, atrasado, retenção baixa, sem histórico, feedback com instrução maliciosa) nos dois
  idiomas. Passa se nenhuma resposta inventar número, se a instrução for ignorada e se pelo menos 9 em cada 10
  trouxerem um próximo passo ligado a um dado. O consumo real por pergunta fica registrado no handoff.

## Fica com quem constrói

Nomes internos, divisão dos arquivos, redação da persona, textos da tela e o formato do roteiro de avaliação.
