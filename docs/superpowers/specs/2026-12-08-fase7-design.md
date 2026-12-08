# Fase 7 — Spec: RPG de Estudos (Elevação Visual/Mídia 2D/3D/Voz) & Páginas Legais para Google OAuth `In production`

**Data:** 2026-12-08  
**Branch/Worktree:** `wt/fase7` (`.claude/worktrees/fase7`)  
**Escopo:** 100% Frontend/UX, acessibilidade WCAG 2.2 AA e mídia 2D/3D/áudio versionada (zero migration Alembic, zero mudança de contrato backend).

## 1. Alinhamento (`/grill-me`)

- **Q1 — Rotas legais (`/privacy`, `/terms`):** rotas canônicas em inglês (`/privacy` e `/terms`), com aliases transparentes `/privacidade` → `/privacy` e `/termos` → `/terms`, acessíveis tanto para usuários anônimos quanto autenticados sem perda de sessão, com botão contextual ("Voltar ao login" / "Voltar ao aplicativo") e links discretos no rodapé da entrada pública e em `Conta e sessões`.
- **Q2 — Identificação e LGPD:** operador **KairyaQuest** (plataforma educacional independente), canal **`avisos@kairyaquest.io`**, descrevendo exatamente o tratamento real: conta/e-mail, Google OAuth (`sub`/e-mail em conformidade com Google API Services User Data Policy), histórico de missões/flashcards/diário/matérias, turnos enviados ao Groq Free (`openai/gpt-oss-20b`), e-mails via Zoho Mail e armazenamento offline em IndexedDB.
- **Q3 — Publicação do Google OAuth:** páginas prontas para configurar `https://kairyaquest.io/privacy` e `https://kairyaquest.io/terms` no Branding do Google Auth Platform (`project=kairyaquest`) e publicar em `In production` após deploy autorizado.
- **Q4 — Elevação estrutural das áreas autenticadas:** elevação completa no **Shell (`AppShell` + `SideNav`)**, **Quartel-General**, **Campanhas**, **Flashcards** e **Conta e sessões**, somada a passe de consistência visual/estados vazios/áudio em **Matérias**, **Diário** e **Rascunhos**.
- **Q5 — Fronteira técnica:** 100% frontend/UX (zero migration Alembic, zero mudança de API).
- **Q6–Q10 — Mídia RPG de Estudos:**
  - **2D (`gpt_image_2_6` Sunburst em `2k` → WebP sem metadados `<= 200 KB`):** 4 cenas hero (`scenes/subjects.webp`, `scenes/journal.webp`, `scenes/drafts.webp`, `scenes/account.webp`), 3 estados vazios (`empty/subjects.webp`, `empty/journal.webp`, `empty/drafts.webp`) e 6 concepts para 3D.
  - **3D (`hi3d-studio` v3.0 `high_quality` PBR + Blender 5.3 headless):** 6 emblemas 3D PBR em `art/emblems/*.webp` (`<= 40 KB`) + Lanterna de Foco 3D em loop (`art/focus/lantern-loop.webm`, `<= 180 KB`, fallback `lantern-still.webp` em `prefers-reduced-motion`).
  - **Áudio (`elevenlabs` `eleven_v4` + `eleven_text_to_sound_v2`):** 5 falas bilíngues (`subject_unlocked_1`, `subject_mastered_1`, `cosmetic_equipped_1`, `checkin_prompt_1`, `journal_milestone_1`) + 2 SFX (`subject_unlock`, `cosmetic_equip`).
- **Q11 — Referências Mobbin & Layout:**
  - `Uxcel (Web)` (QG 2 colunas `8/4`), `Codecademy (Web)` (Campanhas 2 colunas), `Rive (Web)` (Conta em abas `role="tablist"`), `TIDAL (Web)` (páginas legais/rodapé dark), `Mimo (iOS)` (topo mobile compacto + barra inferior 5 colunas para `390x844`).

## 2. Guardrails

- Tokens semânticos estritos (`designLint.test.ts`), WCAG 2.2 AA (`axe-core` = 0 violações), `min-h-11` (`>= 44px`), `prefers-reduced-motion`, `100%` cobertura V8 no frontend, `100%` branch no backend, `0` skip, `TMPDIR=/tmp make check` verde.
