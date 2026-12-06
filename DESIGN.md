# DESIGN.md — Elevação Visual & UX KairyaQuest

Identidade mantida: **Dojo-biblioteca ao anoitecer** (`Alegreya` display + `Alegreya Sans` body, superfícies em 3 níveis `#0d1520` / `#142030` / `#1c2b3d`, lanterna `#f2b950` / `#f9dc9c`, sucesso `#6fd3a8`, perigo `#f08a76`, foco `#9fb2f5` definidos em `frontend/src/styles/tokens.css`).

## 1. Referências Reais do Mobbin (inspecionadas para esta fase)

> Nota de plataforma: as referências mobile abaixo são de apps iOS do catálogo do Mobbin (usadas para estrutura no mobile `390x844` Android/iOS).

1. **Home de Estudo & Barra Inferior (`Headquarters` + `SideNav`):**
   - [Babbel — Learning Plan (iOS)](https://mobbin.com/screens/832f5742-a189-409a-8bb1-06f5ed82bb60?utm_source=antigravity&utm_medium=ai-assistant&utm_source_platform=mcp): saudação display clara no topo, badge compacto de sequência (`streak`), anel compacto de progresso, card de revisão em destaque com CTA único e badge numérico de revisões pendentes na aba de revisão.
2. **Resumo Analítico & Retenção (`StudySummaryPanel`):**
   - [Quizlet — Your Progress (iOS)](https://mobbin.com/screens/f5c83f4d-eded-4850-ac6a-9675f4b1141f?utm_source=antigravity&utm_medium=ai-assistant&utm_source_platform=mcp): leitura escaneável em até 3–4 métricas primárias por bloco (tempo focado 7d/30d, missões concluídas, streak e retenção/pendentes de flashcards) + toggle 7d/30d sem excesso de bordas.
3. **Revisão Imersiva de Flashcards (`ReviewSession` + `Pages/Flashcards`):**
   - [Headway — Flashcards (iOS)](https://mobbin.com/screens/c391093e-bd2f-4f96-bf71-ffa1ad5d0e45?utm_source=antigravity&utm_medium=ai-assistant&utm_source_platform=mcp) e [Imprint — Active Review (iOS)](https://mobbin.com/screens/59a233f2-5e13-4e19-92ac-6285f33a2525?utm_source=antigravity&utm_medium=ai-assistant&utm_source_platform=mcp): topo minimalista com barra fina de progresso da sessão, cartão central amplo e legível, ações explícitas de resposta ao alcance do polegar e estado vazio ilustrado.
4. **Criação Rápida de Missão (`CreateMissionForm`):**
   - [Tiimo — Add Task (iOS)](https://mobbin.com/screens/1620305c-a020-4cf4-8c42-4b9040d4ec8a?utm_source=antigravity&utm_medium=ai-assistant&utm_source_platform=mcp): linhas claras com chips/pills rápidos de duração (ex.: `15m`, `30m`, `45m`, `60m`) + input preciso de minutos (1–1440), dificuldade e prazo com fuso, preservando rascunho em IndexedDB.
5. **Segurança & Perfil da Conta (`ProfileSecuritySection`):**
   - [Sentry — Account Security (Web)](https://mobbin.com/screens/43c4dad2-6e0a-48f4-9f57-fb98446947ae?utm_source=antigravity&utm_medium=ai-assistant&utm_source_platform=mcp) e [Mercury — Security Settings (Web)](https://mobbin.com/screens/71d18aa0-e5f2-475d-ae99-5df81ba18bc9?utm_source=antigravity&utm_medium=ai-assistant&utm_source_platform=mcp): separação nítida entre Identidade (`display_name` / idioma), Troca de Senha com banner informativo de revogação de sessões e Lista de Sessões Ativas.

## 2. Regras Invioláveis de `designLint.test.ts` & WCAG 2.2 AA

- **Cores:** usar exclusivamente classes semânticas (`bg-bg-canvas`, `bg-bg-surface`, `bg-bg-raised`, `border-border-subtle`, `border-border-strong`, `text-text-primary`, `text-text-muted`, `bg-action-primary`, `hover:bg-action-primary-hover`, `text-text-on-action`, `text-feedback-success`, `text-feedback-danger`, `outline-focus-ring`). **Nunca** usar paleta padrão do Tailwind (`amber-*`, `slate-*`, `white`, `black`) nem valores arbitrários (`[...]`).
- **Tipografia & Pesos:** apenas `font-display` (títulos) e `font-body` (corpo/UI); pesos permitidos: `400`, `500` (apenas `h1`–`h4`) e `700` (`font-bold`). Proibido `font-medium`, `font-semibold`, `font-light` e `uppercase`.
- **Forma, Sombras & Espaçamento:** apenas `rounded-ui` ou `rounded-pill` (proibido `rounded`, `rounded-md`, `rounded-lg`, `rounded-full`); sombras proibidas exceto `shadow-glow-lantern` (proibido `blur*`); espaçamento exclusivamente na escala (`0`, `1`, `2`, `3`, `4`, `6`, `8`, `12`, `16` — **nunca** `5`, `7`, `9`, `10`, `11`, `14`, `20`, `24`, `0.5`, `1.5`, `2.5`, `3.5`).
- **Acessibilidade & Mobile (`390x844`):** toque mínimo `min-h-11` (`44px`), `prefers-reduced-motion` respeitado nas transições (`transform`/`opacity` <= 300ms, proibido `transition: all`), folga `area-main--fab-clearance` com painel da Kairya e `axe-core` com **0 violações** em todos os estados (loading, empty, error, offline, success).
