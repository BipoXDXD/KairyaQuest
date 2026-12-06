# PWA, navegação e integração mobile — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. I4 escreve este plano após os contratos de conta/storage, sem editar os arquivos ainda pertencentes a I1/I2/I3.

**Goal:** tornar o KairyaQuest instalável e utilizável offline no celular, com rotas reais, recuperação de trabalho e sincronização explícita.

**Architecture:** History API organiza áreas e acesso; SW armazena somente shell/assets públicos. IndexedDB concentra dados privados por conta. Atualização é uma ação explícita coordenada com gravações e atividades, preservando o painel único da Kairya.

**Tech Stack:** React/TypeScript/Vite atuais, service worker/Cache API/manifest; nenhuma biblioteca de roteamento nova nesta entrega.

**Spec:** [desenho aprovado](../specs/2026-12-04-contas-pwa-flashcards-design.md), §§7/9/12/13. [Índice e ownership](2026-12-04-contas-pwa-flashcards-plan.md).

## Global Constraints

- Interface pt-BR; nomes de coluna, chaves JSON e rotas em inglês.
- Prioridade Galaxy S25 Ultra em Chrome e Brave; contemplar Android/Chrome e iPhone/Safari.
- API, autenticação, SSE e mutações seguem pela rede; dados privados baixados ficam em IndexedDB explícito.
- Ações reais de tutoria/missões/XP dependem do servidor. Não depender de Background Sync.
- Preservar tokens, assets, QG montado/oculto e painel/conversa únicos; 44px, foco, contraste e movimento reduzido.
- Worker novo entra no denominador de 100%; nenhum código difícil é escondido na configuração.
- Basic só é retirado na entrega integrada com autorização integral comprovada. API continua na rede interna.
- Não executar commit/push/deploy ou configurar DNS/remetente remoto nesta autorização.

## Review Focus

1. URL profunda aberta offline e depois voltar/avançar: P1/P4 devem servir shell e manter rota/foco.
2. API responde 200 com dados privados: P4 não os grava no cache, independentemente do header HTTP.
3. Asset retorna HTML de fallback ou instalação incompleta: P3/P4 recusam a nova versão sem destruir a ativa.
4. Worker em espera durante estudo/gravação: P5 não ativa/recarrega nem perde eventos.
5. Emulação passa, instalação/teclado físico divergem: P7 registra evidências e pendências por navegador real.

## P1 — Rotas e retorno seguro

**Files:** criar `frontend/src/app/{routes,navigationStore,useAppRoute}.ts` e testes adjacentes.

```typescript
parseAppRoute(input: string): AppRoute
safeReturnPath(input: string | null | undefined): string
navigate(path: string, options?: {replace?: boolean}): void
useAppRoute(): AppRoute
```

`AppRoute` é união discriminada: headquarters, campaigns, flashcards com
`deckId:number|null`, drafts, login, register, verify-email, forgot-password,
reset-password, sessions e not-found. Produto: `/headquarters`, `/campaigns`,
`/flashcards`, `/flashcards/{deckId}`, `/drafts`. Acesso: `/account/login`,
`/account/register`, `/account/verify-email`, `/account/forgot-password`,
`/account/reset-password`, `/account/sessions`. Centralizar esses literais.

- [ ] Escrever testes de URL direta, raiz redirecionando para QG, ID positivo seguro, rota inexistente, retorno externo/`//`/barra invertida/codificação ambígua. Retorno inválido vira `/headquarters`.
- [ ] Rodar `npm --prefix frontend run test -- src/app/routes src/app/navigationStore`; confirmar RED.
- [ ] Implementar parse estrito e History API. `navigate` notifica após push/replace; popstate também notifica; `useSyncExternalStore` lê snapshot estável, sem listener duplicado.
- [ ] Repetir testes, incluindo voltar/avançar e desinscrição. Não passar tokens/payload de rascunho em query/URL; fragmento de verificação é removido antes de POST.

## P2 — Shell, acesso e páginas

**Files:** modificar `App.tsx`, `app/{areas,SideNav}.tsx/ts`, `pages/headings.ts` e testes; criar `app/{AppShell,AccountGate}.tsx`, páginas de acesso e componentes `features/auth/{LoginForm,RegisterForm,VerifyEmail,PasswordReset,SessionList}.tsx` com testes adjacentes. Consumir APIs/stores de R2, não reimplementá-los.

**Consumes:** R2/R6, P1 e F6. **Produces:** uma árvore privada montada por conta,
um `main`, um painel/bubble e links com href/aria-current.

- [ ] Testar QG→Flashcards→voltar conservando chat/rascunhos; clique modificado abre outra aba; troca de conta desmonta estado privado; login retorna só ao destino validado.
- [ ] Rodar `npm --prefix frontend run test -- src/app src/features/auth src/App.test`; confirmar RED.
- [ ] Extrair composição de App e adicionar Flashcards, Rascunhos e acesso. QG oculto conserva estado, mas não recebe foco; título recebe foco após navegação deliberada.
- [ ] Testar formulários com sucesso/erro/espera, genericidade de cadastro/reset e capacidade de sessão. Senha/token não viram estado persistido ou texto técnico na interface.
- [ ] Repetir testes; antes da UI aplicar skills recuperadas, `emil-design-eng`, Mobbin e Modern Web Guidance. Ler regras/brief existentes, sem novo redesign ou memória global.

## P3 — Manifest, ícones e saída de build

**Files:** criar `frontend/public/manifest.webmanifest`, ícones 192/512/máscara e `frontend/src/pwa/{types,buildAssets}.ts` com testes; alterar `frontend/index.html` e `vite.config.ts` sob ownership de I4.

```typescript
createPrecacheManifest(files: readonly BuildAsset[], buildId: string): PrecacheManifest
renderWorkerManifest(source: string, manifest: PrecacheManifest): string
```

`BuildAsset={path:string,revision:string,mime:string,public:boolean}`;
`PrecacheManifest={buildId:string,shell:string,assets:readonly BuildAsset[]}`.
Só assets públicos conhecidos, JS/CSS essenciais e ícones; não baixar mídia 3D
ou todo o acervo como efeito da instalação. Nenhuma URL API/query/token entra.

- [ ] Testar manifest e lista de build: identidade estável, arquivos existentes, placeholder único, caminho externo/query/privado recusado e asset incompleto falhando fechado.
- [ ] Rodar `npm --prefix frontend run test -- src/pwa/buildAssets`; confirmar RED.
- [ ] Manifest usa `id:'/'`, `start_url:'/headquarters'`, `scope:'/'`, `display:'standalone'`, `lang:'pt-BR'`, cores derivadas dos tokens atuais. Preservar iconografia original; registrar procedência de exports técnicos locais, sem geração paga.
- [ ] Hook Vite apenas adapta o bundle e injeta manifest no worker. Decisões ficam em `src/pwa/buildAssets.ts`, cobertas; não embutir lógica não testada no config. Saída estável `/sw.js`, sem hash de si mesmo na lista.
- [ ] Repetir testes e `npm --prefix frontend run build`; verificar arquivos reais/dist e dimensões dos ícones. Não substituir o bundle vigente em caso de instalação incompleta.

## P4 — Política de cache e worker

**Files:** criar `frontend/src/pwa/{cachePolicy,serviceWorker,sw-entry}.ts`, testes adjacentes e registro do worker no bootstrap.

```typescript
classifyRequest(request: Request, manifest: PrecacheManifest, origin: string): 'network'|'shell'|'asset'
installWorker(port: ServiceWorkerPort, manifest: PrecacheManifest): void
```

`ServiceWorkerPort` descreve origem e eventos/caches/clients necessários e tem adapter
fino no entry, também testado. Configuração de tipos worker não deve excluir
entry/handlers da cobertura ou relaxar TypeScript.

Asserções mínimas com o manifest público de P3 e origem explícita do worker:

```typescript
expect(
  classifyRequest(new Request('https://study.test/api/me'), manifest, 'https://study.test'),
).toBe('network')
expect(
  classifyRequest(new Request('https://other.test/index.html'), manifest, 'https://study.test'),
).toBe('network')
expect(cachedApiResponseKeys).toEqual([])
```

- [ ] Testar GET de API/auth/SSE, POST e origem externa: zero cache; navegação reconhecida usa somente chave do shell genérico. Resposta privada 200 nunca aparece em Cache Storage.
- [ ] Rodar `npm --prefix frontend run test -- src/pwa/cachePolicy src/pwa/serviceWorker src/pwa/sw-entry`; confirmar RED.
- [ ] Instalar nova cache versionada atomicamente; verificar status/MIME/allowlist. Falha limpa somente a cache nova própria, mantém a ativa. Nunca usar fallback genérico para `/api`.
- [ ] Ativar após mensagem explícita e limpar só versões antigas de cache deste app; não tocar IndexedDB, outbox ou caches de terceiros. Não depender de `no-store` como barreira contra Cache API.
- [ ] Repetir testes e prova de SW real em P7; reinício offline lê shell instalado, sem buscar manifest remoto obrigatório para abrir o app.

## P5 — Atualização sem perda

**Files:** criar `frontend/src/pwa/{registerWorker,updateController,UpdateNotice}.ts/tsx` e testes; integrar estado de atividades de tutoria/estudo/envio.

```typescript
requestUpdate(input: {scope:SessionScope|null;busy:boolean;
  flush:()=>Promise<void>}): Promise<'activated'|'busy'|'no-update'|'save-failed'>
```

- [ ] Testar worker em espera com estudo/pedido ativo, flush rejeitado, duas notificações e eventos locais pendentes. Afirmar zero ativação/reload nos bloqueios e uma recarga após sucesso.
- [ ] Rodar `npm --prefix frontend run test -- src/pwa/updateController src/pwa/registerWorker`; confirmar RED.
- [ ] Mostrar Atualização disponível; ação explícita aguarda commits locais e envia ativação. Recarregar uma vez em controllerchange, nunca durante envio ou por simples detecção de nova versão.
- [ ] Repetir testes com R7/F5. Falha de instalação/registro conserva o uso normal no navegador e informa estado útil.

## P6 — Mobile, instalação e proxy

**Files:** modificar `styles/base.css`, componentes de shell/instalação e `docker/nginx.conf`; atualizar testes existentes do proxy em `scripts/check-proxy.sh`/harness conforme os arquivos reais e testes de regressão correspondentes.

**Consumes:** matriz de autorização A5 concluída; P3/P4 e skills recuperadas.

- [ ] Testar alvos de 44px, sem overflow em 390x844/altura curta, foco com teclado, área segura, controles visíveis e movimento reduzido. Instalação só aparece se houver mecanismo disponível, com alternativa orientada no browser.
- [ ] Rodar componentes/axe e `make check-proxy` no ambiente isolado após preflight; RED esperado apenas pelo novo contrato de acesso público.
- [ ] Retirar Basic somente com autorização integral revisada. Shell/assets genéricos públicos; API privada na rede interna, respostas sem cache e nenhum CORS permissivo. Preservar saúde/rate limit e descarte de Authorization conforme transporte cookie escolhido.
- [ ] Comparar shell anônimo/A/B: conteúdo genérico igual; API anônima 401, conta alheia 404. Testar que nenhuma exceção ampla de cache expõe dados.
- [ ] Repetir checks e inspecionar visualmente desktop/celular. Não afirmar produção migrada ou remetente operacional por causa desses testes.

## P7 — Harness, aceite integrado e entrega

**Files:** criar `frontend/tests/e2e/{drafts,pwa}.spec.ts`, integrar `flashcards.spec.ts` de F8, adaptar harness HTTPS/servidores e entrega falsa de e-mail apenas em `tests/`.

- [ ] Construir testes antes da implementação final: fechar/reabrir offline, duas abas, A/logout offline/B, gravação pendente durante update, URL direta e perda de resposta após commit.
- [ ] Usar HTTPS sintético para cookies/SW quando necessário, com certificados de teste exclusivos dentro da raiz. Não alterar trust global, flags de produção ou expor bypass no pacote de aplicação.
- [ ] Rodar E2E nos bancos/portas próprios, com provedor e e-mail falsos de loopback; Chromium/axe/mobile390x844 devem provar persistência real e cache/API separados. Traces com cookies continuam bloqueados para upload; não enfraquecer o scanner.
- [ ] Rodar detector local nos alvos UI alterados; exit2 é achado a resolver e exit1 é falha operacional, não varredura aprovada. Usar somente o launcher local revisado, sem login/hooks/rede.
- [ ] Após revisão independente da árvore integrada, rodar `make check` completo. Esperar exit0, 100%, paridade CI/Makefile e nenhum skip/bypass; uma suíte pesada por vez.
- [ ] Registrar S25 Ultra/Chrome, S25 Ultra/Brave e iPhone/Safari físicos em recibos próprios: instalação, teclado, retomada e offline. Ausência de aparelho/recurso fica pendente, sem inventar execução; decisão de publicação deve respeitar esses gates.
- [ ] Salvar evidências, SHA/patch testado e handoff; limpar só gerados exclusivos liberados. Preparar diff revisável e aguardar autorização específica de commit/push/deploy. Nenhum comando desta página foi executado ao escrever o plano.
