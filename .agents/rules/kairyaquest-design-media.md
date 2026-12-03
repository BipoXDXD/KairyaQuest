# Regras de Design, Mídia, Voz e IA — KairyaQuest

Estas diretrizes complementam o `AGENTS.md` para qualquer sessão no repositório `/Users/01bipo/Documents/Projetos/Python/KairyaQuest`.

## 1. Design e Interface (UI/UX)

- **Skills obrigatórias:** aplicar `/impeccable` e `/frontend-design` em toda criação ou alteração de interface, com `emil-design-eng` para microinterações e transições (`transform`/`opacity` até `300ms` com curva `ease-out`; proibido `transition: all`).
- **MCPs obrigatórios:** consultar referências reais no **`mobbin`** antes de projetar novos fluxos/componentes e usar padrões acessíveis do **`shadcn`** quando aplicável.
- **Sistema visual vigente (*dojo-biblioteca ao anoitecer*):**
  - Usar exclusivamente os tokens semânticos de `frontend/src/styles/tokens.css` e `frontend/src/styles/base.css`.
  - Respeitar integralmente `frontend/src/shared/ui/designLint.test.ts`: zero paleta padrão do Tailwind, zero valores arbitrários (`[...]`), zero `uppercase`, zero `rounded-full` (usar `rounded-ui` ou `rounded-pill`), zero sombras/blur fora de `shadow-glow-lantern` e pesos apenas `400`/`500` (títulos `h1`–`h4`)/`700`.
  - Garantir contraste WCAG AA (`frontend/src/shared/ui/tokens.test.ts`), alvos de toque mínimos de `44px` (`min-h-11`), suporte a `prefers-reduced-motion` e folga `area-main--fab-clearance` nas áreas com painel da Kairya no mobile (`390x844`).
- **Validação final de UI:** rodar `npx vitest run`, Playwright desktop + mobile (`390x844`) + axe-core e o detector mecânico do `impeccable` nos alvos alterados.

## 2. Personagem Kairya, 3D, Mídia e Voz

- **`tripo-studio` (prioritário para imagens e modelos da personagem):**
  - Resolução padrão e máxima de **2K (nunca 4K)** para todas as imagens geradas.
  - Preservar a identidade visual da Kairya como personagem 100% original (sem extrair ou imitar franquias existentes).
  - Pós-processo local em WebP sem metadados (`EXIF`, `XMP`, `ICC`) e registro completo de tarefa, prompt, parâmetros e créditos em `docs/ART.md`. Confirmar o modelo exato com o responsável antes de disparar novas gerações pagas (histórico em `docs/ART.md`: `seedream_v4` / `seedream_v5`).
- **`hi3d-studio`:** usar para geração/catálogo de modelos 3D, retopologia e preparação de ativos 3D quando aplicável.
- **`elevenlabs` (prioritário para voz):** usar preferencialmente para gerar ou atualizar falas da Kairya. Conferir autenticação e ferramentas expostas no Plugins Manager antes de chamar; se o `elevenlabs` estiver indisponível ou sem ferramentas ativas, usar recursos de voz via `higgsfield` como fallback autorizado.
- **`higgsfield`:** usar para vídeos, mídia e fallback de voz com **moderação** (créditos e cota compartilhados com outros projetos do responsável).

## 3. Provedor de IA da Kairya no Produto

- A tutoria e a avaliação da Kairya devem operar sobre **Groq Free** (`openai/gpt-oss-20b` no endpoint fixo `https://api.groq.com/openai/v1/chat/completions`, **sem fallback pago** e com teto diário de turnos preservado).
- **Não** utilizar nem exigir `KAIRYAQUEST_ANTHROPIC_API_KEY` para as falas ou avaliações da Kairya.

## 4. Precedência e Fluxo de Entrega

- Esta regra **nunca** enfraquece o `AGENTS.md`: `make check`, cobertura de 100% (Python e frontend), trabalho em worktree isolado + branch + PR (sem push direto na `main`) e autorização explícita antes de `commit`, `push`, `merge` ou publicação continuam obrigatórios.
- A referência explícita a este arquivo no `AGENTS.md` será adicionada no PR 1 (migração para Groq Free).
