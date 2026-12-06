# Cadastro público, rascunhos, PWA e flashcards — desenho para revisão

Data: 04/12/2026. Base local consultada: `00ab53a03994925b2816cac850c4892c7f9ed3d2`.
Estado: **desenho aprovado pelo responsável em 04/12/2026; implementação autorizada e em andamento em worktrees isolados**.

Revisão independente concluída: quatro lacunas técnicas respondidas e releitura
sem questão importante remanescente. Aprovação e recuperação das skills foram
autorizadas explicitamente pelo responsável na continuação da entrevista.

Este documento registra os requisitos confirmados na entrevista e as escolhas
técnicas propostas pelo construtor. Não descreve funcionalidades já entregues.
Após a aprovação do desenho, `writing-plans` produzirá os planos executáveis,
com arquivos, contratos, testes e passos verificáveis. A execução escolhida pelo
responsável é `subagent-driven-development`, com frentes independentes em paralelo.

## 1. Resultado e decisões confirmadas

| Decisão          | Requisito confirmado                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------ |
| Prioridade       | Recuperar rascunhos após recarregar ou fechar o navegador.                                                         |
| Contas           | Cadastro público, disponível a qualquer pessoa; dados individuais.                                                 |
| Acesso           | E-mail e senha, confirmação de e-mail, recuperação de senha e encerramento de sessões.                             |
| Rascunhos        | Persistência neste aparelho, separada por conta; sincronização entre aparelhos fica fora deste incremento.         |
| Dispositivo      | Prioridade Galaxy S25 Ultra em Chrome e Brave; contemplar Android/Chrome e iPhone/Safari.                          |
| PWA              | Instalação, abertura do aplicativo e edição de rascunhos offline.                                                  |
| Flashcards       | Funcionalidade essencial desta entrega: criação manual e sugestões da Kairya, revisadas antes de salvar.           |
| Revisão offline  | Baralhos previamente baixados; respostas locais e botão explícito para sincronizar ao voltar à rede.               |
| Ações reais      | Tutoria, confirmação de missões, avaliação e recompensas exigem servidor online.                                   |
| Estudo           | Raciocínio algorítmico: 105 minutos por dia durante sete dias, total de 735 minutos.                               |
| Programa inicial | Variáveis e operadores, condicionais, laços, vetores, funções e interpretação de algoritmos.                       |
| Rotina           | 15 minutos de revisão, 30 de conceitos, 45 de exercícios e 15 de flashcards; último dia prioriza simulado e erros. |

A data da prova, a ementa específica e a data de início não foram informadas.
O programa é um modelo ajustável; não representa uma prova ou calendário real já
cadastrado. Não criar compromissos ou notificações automaticamente.

## 2. Base reaproveitada e limites

- Manter FastAPI, PostgreSQL síncrono, SQLAlchemy, Alembic, React, TypeScript,
  Vite, Tailwind, tokens, assets e lockfiles existentes.
- O backend atual usa `USUARIO_UNICO = 1`; Basic no proxy não separa contas.
  A autenticação por recurso deve estar completa antes da abertura pública.
- Já existem chat, avaliação, missões, ciclo semanal, XP e `propose_plan`.
  Preservar essas entregas e as transações/idempotência existentes.
- Quatro rascunhos atuais vivem em memória: conversa, evidência, reagendamento
  e plano semanal. Chaves de pedidos com resultado desconhecido também são
  voláteis. O plano semanal direto ainda não possui `operation_id`.
- Flashcards, IndexedDB, manifest e service worker são novos.
- A terceira área deve introduzir URLs, conforme `frontend/src/app/areas.ts`.
- Interface pt-BR; nomes de coluna, chaves JSON e rotas em inglês. Preservar
  os contratos e o catálogo de idioma já existentes.
- Revisão de cartão é autodeclarada. Não cria XP, bônus ou conclusão de missão.

## 3. Abordagens consideradas

| Abordagem                                                                                               | Consequência                                                                                 | Encaminhamento                                                                                  |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Incrementos no monólito atual, contas em `users`, sessões no PostgreSQL e armazenamento local explícito | Reaproveita o banco e as fronteiras; exige testes próprios de identidade e sincronização.    | Recomendada pelo construtor.                                                                    |
| Identidade gerenciada por serviço externo, mantendo o produto atual                                     | Acrescenta configuração, cotas, tratamento de identidades externas e dependência de serviço. | Alternativa disponível caso o responsável prefira delegar identidade a um provedor.             |
| Entregar rascunhos no recorte legado e migrar a identidade depois                                       | Antecipa uma entrega privada, mas exige migrar dados locais sem identidade autenticada.      | Evitar a migração intermediária; desenvolver rascunhos cedo contra o contrato estável de conta. |

As escolhas de produto foram confirmadas na entrevista. Sessões opacas,
políticas de armazenamento e algoritmo de revisão abaixo são propostas técnicas
do construtor, sujeitas à revisão deste documento.

```mermaid
flowchart TD
    A[Identidade e contratos compartilhados] --> B[Contas e autorização integral]
    A --> C[Rascunhos locais por conta]
    A --> D[Baralhos e revisões]
    B --> E[Guarda comum de IA]
    D --> F[Criação manual e sugestões revisáveis]
    C --> G[PWA e recuperação offline]
    D --> G
    B --> H[Integração e validação]
    E --> H
    F --> H
    G --> H
```

## 4. Contas, credenciais e autorização

### 4.1 Responsabilidades

O módulo `users` continua dono do usuário e passa a conter credenciais, tokens
de ação e sessões. Evitar um novo par circular entre `users` e `auth`.
Rotas resolvem o usuário autenticado por dependência; serviços recebem sua
identidade e validam propriedade. `core` não importa módulos de negócio.

Novos dados propostos:

| Entidade            | Invariantes                                                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `users`             | UUID público `account_id` imutável e estado `legacy`, `pending_verification`, `active` ou `disabled`.                       |
| `user_credentials`  | Uma credencial por usuário; e-mail canônico único, endereço de entrega preservado, hash de senha e confirmação do endereço. |
| `auth_sessions`     | Identificador público da sessão, verificador unidirecional do segredo, expiração e revogação.                               |
| `auth_tokens`       | Finalidade, digest, validade e consumo único, conferidos atomicamente.                                                      |
| `auth_rate_buckets` | Limites de abuso por origem confiável e identificador pseudonimizado; nenhum e-mail em claro nos logs.                      |

Usar Argon2id por biblioteca mantida, com parâmetros medidos e compatíveis com
Python 3.14. Proposta inicial: senha de 15 a 128 caracteres, sem composição
artificial nem alteração silenciosa do valor. Validar endereço com biblioteca
mantida e comparação canônica consistente; não aplicar regras de pontos ou
sufixos específicas de provedores.

Sessão opaca em cookie `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, sem
`Domain`, com prefixo `__Host-`. Não guardar segredo de sessão em IndexedDB ou
localStorage. Propostas iniciais: inatividade de sete dias e validade absoluta
de 30 dias; confirmação de e-mail por 24 horas e recuperação por 30 minutos.
O servidor é autoritativo e reset de senha revoga todas as sessões.

### 4.2 Contratos HTTP propostos

| Método e rota                               | Resultado                                                                                                                   |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/auth/register`                   | Recebe `email`, `password`, `display_name`; resposta genérica `202`. Conta pendente não acessa dados privados nem IA.       |
| `POST /api/auth/email-verification/request` | Solicita reenvio com limites, sem revelar existência da conta.                                                              |
| `POST /api/auth/email-verification/confirm` | Consome `token` por JSON e ativa a conta; exige login posterior.                                                            |
| `POST /api/auth/login`                      | Verifica credencial e estado; cria sessão nova.                                                                             |
| `POST /api/auth/password-reset/request`     | Resposta genérica `202`.                                                                                                    |
| `POST /api/auth/password-reset/confirm`     | Consome token, altera senha e revoga sessões numa transação.                                                                |
| `GET /api/auth/sessions`                    | Lista somente sessões próprias e seus identificadores públicos.                                                             |
| `DELETE /api/auth/sessions/{session_id}`    | Revoga sessão própria; não revela sessão alheia.                                                                            |
| `POST /api/auth/logout`                     | Revoga a sessão atual e expira cookie; chamada idempotente.                                                                 |
| `POST /api/auth/logout-all`                 | Revoga todas as sessões próprias.                                                                                           |
| `GET /api/auth/csrf`                        | Inicializa proteção de pré-login ou da sessão corrente.                                                                     |
| `GET /api/me`                               | Autenticado; acrescenta `account_id`, `session_id`, `email`, `email_verified` e validade do acesso local aos campos atuais. |

Acrescentar `POST /api/auth/pending-logout`, que recebe `session_id` e uma
capacidade aleatória de revogação emitida no login, separada do segredo de
sessão. O servidor guarda somente o digest dessa capacidade. Ela autoriza
exclusivamente revogar aquela sessão, não autentica, não lê dados e não altera
outras sessões. O cliente usa `credentials: omit`; essa rota não emite nem
expira cookie, inclusive quando o navegador já pertence a outra conta. JSON,
origem permitida e limite de abuso continuam obrigatórios. Capacidade inválida
e sessão inexistente têm a mesma recusa; não declarar revogação em falha.

Preservar JSON obrigatório nas mutações e acrescentar CSRF e validação estrita
da origem. GET de link de e-mail abre uma tela e não consome o token. O segredo
segue em fragmento removido pelo cliente antes do POST, sem registro em logs.
Aceitar retorno pós-login somente para rotas internas conhecidas.

Conferir propriedade antes de prender linha alheia, preservando releitura após
espera e a ordem das travas. A matriz inclui missões, planos, ações, conversas,
avaliações, recompensas, baralhos e revisões. Recurso alheio e inexistente
continuam indistinguíveis.

### 4.3 Legado e migração

Preservar `user_id=1`, suas FKs, missões, XP e histórico como conta `legacy`,
sem credencial pública. O primeiro cadastro nunca recebe esses dados.

Preparar procedimento operacional explícito para provisionar uma credencial
verificada do proprietário diretamente no usuário legado. Endereço já ligado
a outra conta exige resolução explícita; não juntar usuários ou mover histórico
automaticamente. O UUID público permanece estável. Esse procedimento não será
executado em produção durante a implementação.

Na migração para múltiplas contas, `operation_id` e `client_message_id` passam
a ter unicidade **por usuário** em todos os módulos. Preservar IDs, valores e
semântica de reenvio dentro da mesma conta. Acrescentar e preencher `user_id`
a partir da missão nos registros que ainda não o possuem; adaptar consultas,
UNIQUEs e FKs compostas de operações e reagendamentos. Ações da tutora e
mensagens também usam o usuário em sua chave de deduplicação. A criação de
missões por `Idempotency-Key` já tem esse escopo e o conserva. Nunca buscar
primeiro uma chave global para depois distinguir a chave de outra conta.
Testar o mesmo UUID válido em contas A e B, além do reuso proibido dentro de A.
Essa é uma mudança deliberada do contrato multiusuário, com migração e testes
correspondentes; não é simples renomeação nem mudança cosmética do gate.

Migrações aditivas após `0012`, numeradas por um único responsável. Downgrade
deve recusar perdas de dados novos. Testar banco vazio e legado populado.

### 4.4 E-mail transacional

Resend é a rota candidata, com adaptador próprio sobre transporte já existente
e entrega falsa exclusiva dos testes. A consulta ao conector em 04/12 confirmou
capacidade de 100 e-mails/dia, 3.000/mês e dois de três domínios ocupados; não
havia domínio do KairyaQuest verificado. Não reutilizar remetentes de outro
projeto, alterar DNS, enviar e-mails ou contratar plano nesta etapa.

O plano executável deve definir entrega durável limitada pelo PostgreSQL:
guardar intenção e finalidade, gerar token no despacho e persistir apenas seu
digest. Não persistir segredo de token em payload de fila. Um consumidor pequeno
na aplicação, com reserva atômica entre processos, envia fora da transação;
sem broker ou serviço adicional. Queda após envio pode repetir e-mail, mas não
repetir verificação ou reset. Reenvio é limitado e explícito; não há promessa de
entrega exatamente uma vez. Intenções vencidas não disparam e-mail atrasado.

Falta de configuração ou capacidade mantém o estado pendente e um caminho de
reenvio claro. A abertura pública exige transporte/remetente configurados e
verificados. Custos e alterações externas seguem autorização própria.

## 5. Guarda comum de IA

Novo módulo `ai_usage`, consumido por chat, avaliação e geração de cartões.
O teto existente de 60 turnos de chat por usuário/dia continua sendo respeitado.
Adicionar orçamento agregado por usuário e organização, com reserva atômica de
chamadas, concorrência e consumo estimado, persistido no PostgreSQL.

| Estado da reserva                             | Tratamento                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------- |
| Preparada e comprovadamente não despachada    | Pode liberar a reserva.                                                         |
| Despachada, sucesso ou falha conhecidos       | Liquidar uma vez; reenvio de resultado pronto não abre nova chamada.            |
| Despachada, resultado desconhecido após queda | Conservar consumo estimado e exigir reconciliação; não repetir automaticamente. |
| Limite excedido                               | `429`, código estável e `Retry-After`, sem chamada ao provedor.                 |
| Configuração segura ausente                   | IA indisponível com `503`; estudo manual continua disponível.                   |

Ordem: autenticar, autorizar e reconciliar operação; travar recursos/usuário;
reservar bucket global e depois individual; commit; só então chamar provedor.
Não adquirir novas travas de domínio depois da guarda. Finalização é condicional
e idempotente; nenhuma chamada HTTP mantém transação de domínio aberta.

Os limites reais da organização Groq não foram consultados. O plano deve exigir
configuração a partir da cota Free comprovada e guardar margem; a tabela pública
é referência, não comprovação da conta. Preservar modelo e endpoint fixos,
`reasoning_effort=low`, teto de parede, leitores limitados, zero retentativas e
zero fallback pago. Não apresentar estimativa de tokens como medição exata.

## 6. Recuperação local de rascunhos

IndexedDB versionado `kairyaquest-local`, com stores para `drafts`,
`pending_operations`, `downloaded_decks`, `review_events` e estado local da conta.
Toda chave privada começa por `account_id` confirmado pelo servidor.

Envelope: `owner_id`, `schema_version`, `resource_key`, `revision`, `updated_at`,
`expires_at`, `payload`. Validar conteúdo e versão ao ler. Uma transação confirma
o salvamento antes de mostrar **Salvo neste dispositivo**. Erro de quota,
armazenamento negado, migração bloqueada ou dados inválidos conserva o texto em
memória e mostra falha útil.

Separar rascunho de pedido enviado. Antes de enviar mutação suportada, persistir
identificador e conteúdo exato. Resultado desconhecido conserva ambos; retry
reutiliza a identidade e o corpo. Não criar envio automático de missões ou chat.

O plano semanal guarda `week_start` absoluto. Semana encerrada é restaurada
como rascunho histórico copiável mediante ação explícita. Acrescentar
`GET /api/plans/receipt?week_start=YYYY-MM-DD`, autenticado e restrito ao dono,
que devolve `plan_id`, `week_start` e `creation_fingerprint` imutável. A leitura
funciona para semana encerrada e não expõe instruções de diárias futuras.
Toda nova criação, direta ou pela Kairya, grava a impressão canônica do payload
normalizado de criação; replanejamento não a altera. Fixar a canonicalização
em fixtures compartilhadas entre Python e TypeScript. Planos legados sem
impressão devolvem valor nulo: ausência de prova não equivale a correspondência.

Para POST `/plans` com resultado desconhecido, consultar esse recibo e comparar
a impressão ao corpo preservado. Correspondência confirma a criação; divergência
ou legado nulo exige tratamento informado, sem repetir automaticamente. Um 404
não prova que um pedido ainda em trânsito falhou; a unicidade por usuário/semana
continua protegendo uma tentativa explícita posterior. Não atribuir ao POST
idempotência de operação que ele ainda não oferece.

Políticas propostas:

- Rascunhos sem envio: 30 dias desde edição, com validade visível e descarte manual.
- Operações desconhecidas e respostas de cartões não sincronizadas: sem remoção
  automática por prazo; conservar até reconciliação ou descarte informado.
- Downloads: remoção manual, atualização atômica e preservação de respostas pendentes.
- Duas abas: revisão otimista em transação; conflito oferece manter texto atual
  ou carregar versão salva. `BroadcastChannel` transmite invalidação, não conteúdo.
- Hub **Rascunhos neste dispositivo** abre os quatro tipos mesmo offline, com
  contexto mínimo identificado como última informação recebida.

## 7. Sessão, troca de conta e modo offline

O cliente compartilha identidade confirmada e uma época de sessão com HTTP e
storage. Resposta tardia só atualiza tela ou armazenamento se conta e época
continuarem as mesmas. Toda navegação entre contas desmonta o estado privado
anterior antes de hidratar a conta seguinte.

Proposta de acesso local: permitir reabertura offline da última conta confirmada
por até 24 horas desde validação online; identificar o modo offline. Não validar
senha localmente. Depois desse prazo, exigir rede sem apagar pendências.
Revogação remota só será conhecida quando houver conexão; sincronização sempre
revalida a sessão no servidor.

Logout informa os itens não sincronizados e oferece cancelar, sincronizar e sair
quando online, ou sair apagando dados locais mediante confirmação explícita.
Depois da confirmação, limpar o namespace e bloquear abertura offline. Logout
offline conserva apenas uma intenção mínima em `pending_revocations`, separada
dos dados privados apagados: sessão pública, capacidade exclusiva de revogação
e sua validade. Ao reconectar, despachar pela rota `pending-logout`, sem cookies.
Isso permite encerrar A mesmo depois de um login em B, sem autoridade sobre B.
Remover a capacidade após confirmação; erro conserva o estado pendente e permite
reautenticar A para encerrar suas sessões. A capacidade não aceita uso em nenhuma
rota de dados e nunca aparece em URL, telemetria ou logs. A interface distingue
bloqueio local, expiração e revogação confirmada; não apresenta intenção como
sessão já revogada.

## 8. Baralhos, cartões e revisão

Novo módulo `flashcards` e área própria no frontend.

| Entidade            | Dados e regras propostos                                                                                                                                                      |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `flashcard_decks`   | Proprietário, título de 1–120 caracteres, `mission_id` opcional, versão e timestamps.                                                                                         |
| `flashcards`        | Pergunta 1–500, resposta 1–4000, assunto 1–120; versões separadas de conteúdo e revisão; etapa e próximo vencimento.                                                          |
| `flashcard_reviews` | UUID de operação, proprietário, cartão, impressão do pedido, versões esperadas, resultado, instantes declarado/efetivo/recebido e resultado da aplicação. Histórico imutável. |

FKs compostas preservam propriedade do baralho, cartão, missão associada e revisão.
Texto simples, sem HTML. Novos cartões estão disponíveis imediatamente.

Proposta simples do construtor: revelar a resposta e escolher **Errei** ou
**Lembrei**. Lembrei avança por 1, 3, 7, 14 e 30 dias, mantendo o teto de 30;
Errei reinicia a etapa e agenda em dez minutos. Ordenar por vencimento e ID.
Não apresentar esse algoritmo como personalização científica ou verificação do
aprendizado. Congelar `schedule_version=1` e usar fixtures comuns entre Python e
TypeScript; UTC na persistência e São Paulo na apresentação.

O servidor calcula vencimento. Para resposta offline, limita o instante declarado
entre o último instante efetivo/criação e o recebimento. Edição de conteúdo
incrementa ambas as versões, reinicia programação e conserva histórico.

### 8.1 Contratos propostos

| Método e rota                             | Contrato principal                                                                           |
| ----------------------------------------- | -------------------------------------------------------------------------------------------- |
| `GET /api/flashcards/decks`               | Lista paginada e contagens somente do proprietário.                                          |
| `POST /api/flashcards/decks`              | `operation_id`, `title`, `mission_id` opcional; criação idempotente.                         |
| `POST /api/flashcards/decks/{id}/cards`   | `operation_id` e cartões selecionados; transação única.                                      |
| `PATCH /api/flashcards/cards/{id}`        | Conteúdo e `expected_content_version`; divergência responde `409`.                           |
| `GET /api/flashcards/decks/{id}/download` | Snapshot consistente com schema, algoritmo, conteúdo e estados de revisão.                   |
| `POST /api/flashcards/reviews/sync`       | Até 100 eventos, cada um com operação, cartão, versões, resultado e instante declarado.      |
| `POST /api/flashcards/suggestions`        | Operação, assunto, texto-fonte limitado e quantidade de 1–10; retorna candidatos não salvos. |

Sugestões usam geração estruturada extraída do provedor atual, sem duplicar
HTTP, relaxar schema ou alterar avaliação. Materiais são dados não confiáveis.
Usuário seleciona, edita e salva pela mesma criação manual; nenhuma sugestão
cria missão, recompensa ou cartão antes da confirmação.

### 8.2 Sincronização explícita

Baixar só confirma disponibilidade após gravar o snapshot completo. Cada resposta
grava evento e estado provisório na mesma transação IndexedDB. Identidade de
operação e corpo permanecem estáveis até confirmação.

Servidor valida autenticação, forma e propriedade de todo o lote antes de
escrever. Essas recusas não deixam aplicação parcial. Depois trava cartões em
ordem estável e aplica eventos na sequência recebida. A chave única é
`(user_id, operation_id)`, com impressão canônica do corpo e retenção durável.

Mesmo ID/corpo retorna recibo anterior. Mesmo ID com outro corpo é conflito de
operação e não altera agendamento. Conteúdo/revisão divergentes geram recibo de
conflito por item; conservar a prática no histórico sem avançar programação.
Eventos encadeados sobre versão antiga também são identificados como conflito.

Resposta separa `results`, recibos imutáveis por operação, de `cards`, snapshots
atuais produzidos depois de aplicar o lote. Replay conserva o recibo original,
mas relê o estado atual de cada cartão; não usa a fotografia do recibo como
estado corrente. Mudança entre esse snapshot e o próximo pedido é tratada pela
versão esperada. Repetição de ID dentro de um lote é `422`; reuso já persistido
com corpo diferente é `409`, ambos identificados antes de escrever o lote.

O cliente confirma somente as operações nomeadas na resposta e adota a base
autoritativa sem retroceder uma versão já conhecida. Em uma transação local,
reaplica provisoriamente os eventos posteriores ainda não confirmados quando
suas versões encadeadas continuam compatíveis. Cadeia incompatível fica como
conflito local explícito, preservando o evento e o corpo original para decisão;
não reescrever IDs ou reenviar silenciosamente uma prática como nova. Recibos
de conflito permanecem no histórico local, mesmo quando deixam a fila de envio.
Timeout conserva os IDs originais. O botão informa quantos itens sincronizou e
quais precisam de tratamento. Atualização de download usa o mesmo reconciliador.

## 9. PWA, rotas e experiência no celular

Manifest estável, ícones originais 192/512 e máscara, `lang=pt-BR`, `standalone`,
cores dos tokens e suporte progressivo à instalação. Não criar nova identidade
visual nem gerar mídia paga para esse incremento.

Service worker usa allowlist de shell e assets públicos versionados pelo build.
API, autenticação, SSE e mutações seguem pela rede; dados privados baixados ficam
em IndexedDB explícito. A proteção é a estratégia de cache, não apenas headers.
Atualização oferece **Atualização disponível**, conclui gravações locais antes
de ativar e não recarrega durante estudo ou pedido em andamento.

Rotas propostas: `/headquarters`, `/campaigns`, `/flashcards`,
`/flashcards/{deckId}` e telas de acesso. Acrescentar links reais, voltar/avançar,
recarga direta e foco no título, mantendo QG, painel único e conversa contínua.
Extrair orquestração para `app`, sem concentrar a implementação em `App.tsx`.

Somente a entrega integrada retira Basic do acesso ao produto, depois de provar
autorização integral. Shell público contém apenas aplicação genérica; API continua
na rede interna, sem porta pública. Separar políticas HTTP de assets e dados.

Preservar o sistema dojo-biblioteca, tokens, i18n e design lint. Alvos de 44px,
foco, contraste, teclado, área segura e movimento reduzido; estudo por botões,
com gestos opcionais. Não depender de Background Sync.

Referência estrutural consultada: [Headway — Cards](https://mobbin.com/screens/425f5b39-a497-4676-b80c-5d253871c36f).
Usar leitura central e navegação simples, respeitando a identidade atual.

## 10. Modelo de estudo de sete dias

| Dia | Foco                          | Exercício e flashcards                                                               |
| --- | ----------------------------- | ------------------------------------------------------------------------------------ |
| 1   | Variáveis, tipos e operadores | Rastrear expressões e estados; cartões sobre precedência e atribuição.               |
| 2   | Condicionais                  | Casos de fronteira, operadores lógicos e decisões aninhadas.                         |
| 3   | Laços                         | Contadores, acumuladores, condições de parada e erro de limite.                      |
| 4   | Vetores                       | Índices, percursos, busca simples e estado após alterações.                          |
| 5   | Funções                       | Parâmetros, retorno, decomposição e rastreamento de chamadas.                        |
| 6   | Interpretação integrada       | Resolver e explicar algoritmos que combinam os assuntos.                             |
| 7   | Simulado e revisão dos erros  | Dentro dos 105 minutos: 15 revisão, 45 simulado, 30 correção e 15 cartões dos erros. |

Dias 1–6 conservam a divisão 15/30/45/15 aceita. Conteúdo original, revisado,
com respostas explicadas e poucos cartões úteis por dia. A Kairya pode sugerir
cartões a partir de texto informado; revisão humana precede salvar.

Apresentar o modelo para revisão e escolha de início. Sete dias de estudo podem
atravessar duas semanas civis: não alterar a regra de segunda-feira nem forçar
dias passados do `WeeklyPlan`. Reusar propostas confirmáveis por semana, com
preenchimento dos dias editáveis e preservação de conclusões/XP. A associação de
baralho a missão não altera a fórmula de recompensa.

## 11. Divisão em planos e subtarefas

Estes pacotes definem fronteiras do desenho. Os passos de implementação, nomes
de testes e comandos por subtarefa serão escritos após a aprovação deste desenho.

| Plano            | Subtarefas previstas                                                                                                                                                  | Entrega verificável                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Contas e acesso  | A1 modelos/migração; A2 credenciais/tokens/e-mail; A3 sessão/CSRF; A4 autorização de todos os recursos; A5 acesso do legado; A6 telas e proxy; A7 guarda comum de IA. | Duas contas isoladas, cadastro/verificação/reset reais contra entrega falsa, sessões revogáveis e IA limitada. |
| Rascunhos        | R1 storage e transações; R2 identidade/época; R3 chat; R4 evidência/reagendamento e pedidos desconhecidos; R5 plano semanal absoluto; R6 hub e descarte/conflitos.    | Fechar/reabrir recupera conteúdo e operação correta; conta B nunca abre dados de A.                            |
| Flashcards       | F1 domínio/migração; F2 criação manual e versões; F3 download; F4 revisão/sync; F5 sugestões revisáveis; F6 telas; F7 modelo de estudo.                               | Manual e IA, estudo offline, retomada e sync idempotente sem XP extra.                                         |
| PWA e integração | P1 URLs e retorno; P2 manifest/ícones; P3 SW/cache; P4 atualização; P5 mobile/acessibilidade; P6 E2E integrado; P7 handoffs e evidências.                             | Instalável onde suportado, shell offline, cache sem dados privados de API e regressões verificadas.            |

Áreas esperadas, ainda não criadas:

- Backend: `modules/users/auth_*.py`, `modules/users/email_delivery.py`,
  `modules/ai_usage/`, `modules/flashcards/`; migrações coordenadas e handlers
  centrais em `main.py`.
- Frontend: `app/` para identidade/rotas, `shared/storage/`, `features/auth/`,
  `features/flashcards/`, integração dos hooks existentes de tutoria/missões e
  `WeekPlanForm`; chamadas HTTP sempre em `shared/api/`.
- PWA: manifest e ícones em `frontend/public/`; fonte testável do worker e
  registro sob `frontend/src/`, com saída produzida pelo build.
- Testes: unitários e PostgreSQL em `tests/`; testes React adjacentes;
  fluxos próprios em `frontend/tests/e2e/`.
- Documentação: `README.md`, `docs/ARCHITECTURE.md`, `docs/QUALITY.md` apenas
  quando os contratos/gates mudarem; um arquivo novo de handoff por PR.

## 12. Agentes, contratos e integração

Quatro implementadores GPT 6.1 Sol com esforço XHigh, em ondas: o runtime oferece
quatro vagas totais, incluindo o coordenador. Revisores são independentes e não
contam como implementadores. O modelo do chat principal não é alterável por essas
ferramentas; não afirmar troca de modelo.

| Papel                             | Área de escrita exclusiva                                                | Dependências e ondas                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| I1 — backend de contas e IA       | `users`, `ai_usage`, integração de autorização e migrações reservadas    | Fecha os contratos compartilhados primeiro; primeira onda.                                                                           |
| I2 — cliente de conta e rascunhos | `features/auth`, storage compartilhado e integração dos quatro rascunhos | Trabalha contra contratos definidos; primeira onda.                                                                                  |
| I3 — domínio/API de flashcards    | Backend de flashcards e suas migrações reservadas                        | Consome identidade/guardas por interfaces acordadas; primeira onda.                                                                  |
| I4 — PWA e integração mobile      | Worker, manifest, navegação, páginas e integração visual de cartões      | Segunda onda, após vagas e contratos locais disponíveis; I2 pode seguir com componentes de cards em área explicitamente transferida. |

Coordenador mantém decisões, integra e resolve responsabilidades de arquivos
compartilhados. `main.py`, `App.tsx`, `core/config.py`, clientes/catálogos,
manifests, lockfiles e sequência Alembic têm um escritor por vez, com transferência
explícita. Nunca dividir o mesmo arquivo entre autores simultâneos.

Usar um worktree por implementador, todos sob a raiz original, pelo script local;
bancos/portas próprios. Não criar chats visíveis nem pastas externas. Preflight
antes de cada bootstrap; uma suíte pesada local por vez. API e E2E nunca
concorrem no mesmo banco. Compose apenas no checkout principal.

Cada entrega passa por revisão independente de contrato e qualidade, correção
dos achados e gate integrado no estado atual. Subagentes de pesquisa não são
implementadores e não substituem essas etapas.

## 13. Critérios de aceite e evidência

1. Cadastro público, verificação, login, reset, logout e revogação operam com
   sessão segura e sem acesso a conta alheia, inclusive sob concorrência.
2. Legado permanece íntegro; nenhum cadastro público o recebe automaticamente.
3. Chat, avaliação e cartões compartilham reserva de IA; recusa e replay não
   geram chamada externa nem saldo duplicado.
4. Os quatro rascunhos sobrevivem à recarga; plano atravessando domingo,
   várias abas, quota negada e resultado desconhecido possuem saídas explícitas.
5. Criação manual e IA validam conteúdo; sugestões só viram cartões após salvar.
6. Baixar, ficar offline, fechar, reabrir, estudar e sincronizar preservam eventos;
   reenvio após commit sem resposta não avança revisão novamente.
7. Troca de conta, logout, sessão expirada, conteúdo alterado e conflito entre
   aparelhos não vazam dados nem descartam resposta silenciosamente.
8. Atualização de SW conserva trabalho; nenhuma resposta privada de API é
   capturada por fallback genérico. URLs diretas e voltar/avançar funcionam.
9. Testes Python/React cobrem resultados, efeitos e erros, com os limiares atuais
   de 100%; lógica nova do worker entra na cobertura e recebe E2E próprio.
10. `make check` completo aprovado na integração, com hooks e paridade CI
    preservados; documentação também passa pelos gates exigidos antes de commit.

Acrescentar HTTPS sintético no harness quando necessário para testar cookies e
PWA reais, sem relaxar flags de produção ou confiança global do sistema. Tokens
de teste são sintéticos; a guarda de traces continua recusando cookies/segredos.
Não liberar uploads de traces privados para acomodar os novos fluxos.

Separar evidência automatizada Chromium, mobile `390x844` e axe das verificações
físicas no S25 Ultra/Chrome, S25 Ultra/Brave e iPhone/Safari. Sem aparelho ou
acesso remoto, registrar teste físico pendente; emulação não comprova instalação
ou teclado real. Não publicar enquanto gates obrigatórios estiverem pendentes.

## 14. Dependências e decisões do construtor para revisão

- Identidade local: UUID público do servidor, nunca e-mail ou ID recebido do
  payload; logout com descarte informado e janela offline proposta de 24 horas.
- Sessão e tokens: prazos propostos na seção 4; Argon2id e sessão opaca em banco.
- Flashcards: dois resultados e agenda determinística simples, sem biblioteca
  de algoritmo avançado nem concessão de XP por cartão.
- Provedor de e-mail: Resend candidato, sujeito a configurar domínio/remetente
  do projeto e verificar limites, sem usar domínios de outros projetos.
- Dependências novas devem ser mínimas, compatíveis, justificadas e travadas.
  Argon2id/validação de e-mail podem exigir pacotes; roteador e helper IndexedDB
  só entram se o caso concreto justificar. Não trocar a stack.
- `impeccable` e `frontend-design` foram recuperadas em `.agents/skills/`,
  dentro da raiz original, por autorização explícita do responsável.
  A adaptação local do impeccable restringe a execução ao detector fixado,
  sem rede, hooks, login ou efeitos globais. `emil-design-eng` continua sendo
  consultada na instalação existente. Usar as instruções e o launcher locais,
  preservando os limites e a procedência registrados na recuperação.
- Datas reais da prova e do início continuam ausentes; o modelo de sete dias
  não autoriza marcar datas, criar notificações ou aplicar plano sem confirmação.

## 15. Fontes e estado da verificação

Fontes locais: `AGENTS.md`, `README.md`, `docs/ARCHITECTURE.md`,
`docs/HANDOFF.md` e handoffs ativos, `docs/QUALITY.md`, regra de design,
`Makefile`, configurações e fontes citadas nas seções anteriores.

Fontes públicas consultadas:

- [OWASP — gestão de sessões](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).
- [OWASP — armazenamento de senhas](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
- [OWASP — recuperação de senha](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html).
- [OWASP — CSRF](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).
- [MDN — IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB).
- [MDN — cotas e remoção de armazenamento](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria).
- [MDN — Cache API](https://developer.mozilla.org/en-US/docs/Web/API/Cache).
- [MDN — instalação de PWA](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable).
- [Groq — limites](https://console.groq.com/docs/rate-limits).
- [Resend — capacidade e preços](https://resend.com/pricing).

Context7 devolveu documentação FastAPI atual, sem versão indexada específica
`0.142.2`; detalhes devem ser confrontados com a versão instalada ao implementar.

Estado nesta etapa: pesquisa e desenho. Nenhum código de produto, migração,
bootstrap, teste de aplicação, e-mail ou chamada real à IA foi executado.
Resultados de gates históricos não aprovam este desenho ou futura implementação.
