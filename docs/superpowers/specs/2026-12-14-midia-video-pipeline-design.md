# Pipeline de Mídia, Imagem, Voz e Vídeo — Design Spec

Data: 2026-12-14.
Branch alvo: `wt/pipeline-midia-spike`.
Escopo: Arquitetura unificada para evolução visual e vocal da Kairya, geração controlada de ativos (2D, áudio, música e vídeo modular) e composição editável em HyperFrames + Motion Design + FFmpeg ao longo das Fases A, B e C.

---

## 1. Problema e Objetivos

O KairyaQuest já possui um pipeline de arte estática (`docs/ART.md`: 32 arquivos em `frontend/public/art/` com teto de `200 KB` por WebP sem metadados) e de voz/SFX in-app (`docs/AUDIO.md`: 47 falas por idioma + 16 efeitos em MP3 mono `64 kbps`, `-18/-20 LUFS`, teto de `4 MB`), além da pendência **P-fase12-1** (Task 18 da Fase 12: cena `scenes/quiz.webp` e 12 falas do simulado).

Faltava, porém, uma arquitetura reproduzível para:
1. **Unificar a nova direção visual e vocal da Kairya** com realismo cinematográfico SDR e controle estrito de identidade original.
2. **Gerar clipes de vídeo curtos e modulares (1080p SDR)** com consistência de personagem entre planos `16:9` e `9:16`.
3. **Montar filmes promocionais, trailers de trilha/missão e provas visuais do produto real** com código HTML/GSAP editável em Studio (`HyperFrames 0.10.43`), legendas acessíveis e entrega Rec.709 verificável via `ffprobe`.
4. **Decidir com evidência (Spike A/B)** entre áudio/lip-sync nativo de vídeo (`gemini-omni-1.2-flash`) e cena muda dublada com voz autoral (`ElevenLabs`) + trilha (`lyria-3.5`) antes de comprometer orçamento maior na Fase B.

**Fora do escopo desta Fase A:** alterar o app React em produção (`frontend/public/`, `frontend/src/`, `src/kairyaquest/`), habilitar chamadas de vídeo/imagem em runtime no backend (a tutoria de produção continua estritamente em **Groq Free** `openai/gpt-oss-20b`), e rodar gerações pagas da Fase B sem aprovação explícita do responsável.

---

## 2. Nova Direção da Kairya (100% Original)

A Kairya permanece uma personagem **100% original** — Mestra do Dojo da Lanterna (~31 anos). Nenhum prompt, nome de arquivo, comentário ou documento pode mencionar personagens, jogos ou franquias de terceiros (`tests/unit/test_sem_franquia.py`).

### 2.1 Direção Visual Aprovada (`V1 Clássico` · Evolução Cinematográfica Realista AAA · SDR)

Visual-mestre aprovado pelo responsável em `media-studio/raw/images/kairya_v1_crimson_classic.png` (`1530×2720`, `2K High`):

- **Pessoa e rosto:** mulher leste-asiática (~30–32 anos), feições angulosas e marcantes (maçãs do rosto definidas, maxilar fino), olhos castanho-escuros com delineado escuro esfumado limpo, lábios em tom vinho/carmim fosco contido, olhar firme, calmo e enigmático.
- **Cabelo:** *bob* preto-ébano liso brilhante na altura do queixo, corte assimétrico com franja lateral limpa (sem adorno pendurado no cabelo).
- **Vestuário (`V1 Clássico`):**
  - Vestido-suéter *qipao* moderno ajustado de **mangas longas** em tricô canelado **carmim profundo** (`#8c1d2c` base / `#a62639` luz), gola Mandarin com acabamento preto acetinado, fecho diagonal discreto em nós pretos no peito superior e fendas laterais limpas.
  - Pequeno broche dourado fosco de lanterna (`#f2b950`) preso na borda da gola.
  - Cinto fino de couro preto na cintura (sem arnês volumoso no peito, sem faixas de pano no antebraço e **sem armas**).
  - Luvas de couro preto brilhante, meia-calça preta fumê translúcida e **botas de couro preto *over-the-knee* de salto fino com sola carmim**.
- **Cenário & Paleta:** fundo escuro neutro de estúdio ou Dojo-Biblioteca ao anoitecer em contraste *noir* frio (`#0d1520` / `#142030` / `#1c2b3d`), com luz quente de lanterna (`#f2b950` / `#f9dc9c`) apenas ao fundo e acentos pontuais em jade (`#6fd3a8`).
- **Acabamento:** renderização 3D fotorrealista de nível AAA, calibrada em **SDR** (alvo macOS SDR 500 nits, Rec.709 / sRGB — nunca HDR).

### 2.2 Direção Vocal (PT-BR e EN-US)

- **Registro e timbre:** contralto suave de registro médio-grave.
- **Cadência e postura:** pausada, articulada e controlada; confiança seca e calma, com calor contido.
- **Anti-padrões proibidos:** nunca exagerada, gritada, infantilizada, robótica ou açucarada.

---

## 3. Arquitetura do Pipeline (`media-studio/`)

O fluxo de produção separa o **estúdio de mídia (`media-studio/`)** do **bundle servido pelo app (`frontend/public/`)**:

```text
[Prompts + Manifestos]
        │
        ▼
  media-studio/scripts/
   ├── gen_images.py          ──▶ gemini-nano-banana-3 (2K PNG, thinking=high)
   ├── gen_video_omni.py      ──▶ gemini-omni-1.2-flash (1080p MP4, modular 3–15s)
   ├── gemini-api music/tts   ──▶ lyria-3.5 / gemini-3.8-flash-tts / ElevenLabs MCP
   └── postprocess_media.sh   ──▶ ffmpeg (Rec.709 bt709, -16 LUFS, contact-sheet, cwebp)
        │
        ▼  (arquivos gitignored em media-studio/raw/ e out/)
  media-studio/templates/     ──▶ HyperFrames 0.10.43 (HTML + GSAP + Alegreya .woff2)
   ├── hero-30s-16x9/             (1920×1080, 30fps, 30s)
   ├── hero-30s-9x16/             (1080×1920, 30fps, 30s, safe zone y=288..1248)
   ├── mission-short-16x9/        (1920×1080, 30fps, 10s)
   └── mission-short-9x16/        (1080×1920, 30fps, 10s, safe zone y=288..1248)
        │
        ▼  (check --json -> snapshot --review -> render --quality delivery)
  media-studio/renders/*.mp4  ──▶ postprocess_media.sh video-master (Rec.709 + ffprobe)
        │
        ▼  (promoção explícita após aprovação na Fase B)
  frontend/public/{art,audio}/ + docs/{ART,AUDIO}.md
```

### Decisões Arquiteturais Chave

1. **Workspace isolado com saídas pesadas gitignored:** `media-studio/raw/`, `media-studio/out/`, `media-studio/renders/`, `media-studio/.hyperframes/` e `media-studio/node_modules/` ficam fora do Git (`.gitignore`). Versionam-se apenas código, manifestos JSON de auditoria, templates autocontidos e documentação.
2. **Backend de geração padrão — Google AI Studio (`Paid Tier`, `v1beta`):** selecionado para Fases A e B por simplicidade operacional (`gemini-api` 0.7.0 com keyring local), acesso imediato a `gemini-nano-banana-3`, `gemini-omni-1.2-flash`, `lyria-3.5` e `gemini-3.8-flash-tts`, retenção sem treinamento no Paid Tier e Batch API (`50%` off) para lotes futuros. Migração para **Vertex AI** fica adiada para a Fase C caso surja exigência de VPC-SC, SLA contratual ou CMEK.
3. **Montagem modular no HyperFrames em vez de extensão até 30s no Omni:** clipes de `4–6s` em 1080p custam fração de uma geração contínua estendida, permitem intercalar UI real do KairyaQuest sem distorção de texto, mantêm ritmo *Calm-Sharp / Premium Dojo* e garantem sincronia frame a frame com áudio/legendas.
4. **Recomposição vertical dedicada (`9:16`):** tanto na geração (`gemini-nano-banana-3` e `gemini-omni-1.2-flash` ancorados no visual-mestre aprovado `-i kairya_v1_crimson_classic.png`) quanto nos templates HyperFrames (`hero-30s-9x16` e `mission-short-9x16`), o quadro é recomposto dentro de `y=288..1248, x=120..888` com fonte `>= 28px`, nunca recortado lateralmente de `16:9`.
5. **Pin explícito `hyperframes@0.10.43`:** o `plugin.json` local declara `"version": "1.0.0"` (inexistente no npm); toda invocação usa `npx --yes hyperframes@0.10.43 <comando>`.
6. **Entrega SDR Rec.709 verificada no Chrome e `ffprobe`:** toda saída final passa por tagueamento explícito `bt709` (`color_primaries`, `color_transfer`, `color_space`), `yuv420p`, `+faststart` e normalização `-16 LUFS / -1 dBTP` (nunca validada no QuickTime devido ao bug de gama ~1.96).

---

## 4. Escopo das Fases A, B e C

### Fase A — Fundação, Templates Editáveis & Spike A/B (Este PR)
- Documentação global (`~/.claude/knowledge/media-video-pipeline.md`), spec, plano, `docs/MEDIA_PIPELINE.md` e handoff.
- Scripts reutilizáveis em `media-studio/scripts/` (`gen_images.py`, `gen_video_omni.py`, `postprocess_media.sh`) e manifesto auditado (`media-studio/manifests/spike-ab.json`).
- 4 templates editáveis HyperFrames com fontes locais `Alegreya` e `Alegreya Sans` e variáveis parametrizadas (`check --json` com 0 erros).
- **Spike A/B + Audition Visual com teto rígido (`US$ 10–15` máx., gasto total `US$ 2,84`):**
  - 5 imagens base 2K HQ (`kairya_master_16x9.png`, `scene_quiz_16x9.png`, `scene_quiz_9x16.png`, `scene_missions_16x9.png`, `scene_missions_9x16.png`) + 6 gerações 2K da audition visual (`V1–V4`), consolidando **`kairya_v1_crimson_classic.png` (`V1 Clássico`)** como visual-mestre aprovado.
  - 1 trilha `lyria-3.5` (~96 BPM) + comparativo de voz (`gemini-3.8-flash-tts` vs `ElevenLabs` `eleven_v4` + audition Voice Design).
  - 4 clipes `gemini-omni-1.2-flash` 1080p: `A1` (5s 16:9 PT nativo), `A2` (5s 9:16 EN nativo), `B` (6s 16:9 mudo para dublagem ElevenLabs) e `C` (5s 16:9 R2V com recorte 3s de `B`, ou 3 refs de imagem se houver bloqueio regional).
  - Renders reais comparativos (`spike-ab-16x9.mp4` e `spike-ab-9x16.mp4`) inspecionados via `snapshot` e `ffprobe`.

### Fase B — Produção de Vídeos & Atualização de Ativos no App (Mediante OK do Responsável)
- **Decisão de voz/áudio:** adotar o vencedor do Spike A/B (Arm A nativo vs Arm B Omni mudo + ElevenLabs/TTS) para falas em cena; manter **ElevenLabs `eleven_v4`** para as falas determinísticas in-app (ou atualizar somente se houver aprovação expressa).
- **Task 18 pendente da Fase 12 (`P-fase12-1`):** promover `scenes/quiz.webp` (`1600×900`, `<= 204.800` B, zero metadados) a partir de `scene_quiz_16x9.png` + gravar e ligar as 12 falas do simulado (PT-BR e EN) respeitando `assets.test.ts` (29 → 30 artes), `lineAudio.assets.test.ts` (47 → 53 falas) e teto total `4.000.000` B em `frontend/public/audio/`.
- **Filme Hero 30s (`16:9` e `9:16`):** captura de telas reais do KairyaQuest (`hyperframes capture` / Playwright), composição dos 5 atos (*Hook → Dojo World → UI Proof → Kairya Payoff → End Card*), trilha `lyria-3.5`, legendas Whisper (`--model small --language pt` e `small.en`) e masterização Rec.709.
- **Pacote opcional de retratos/expressões evoluídos da Kairya:** caso aprovado, gerar via Batch API (`$0.0252/img` em 2K) as 6 poses/expressões (`portrait`, `neutral`, `listening`, `thinking`, `celebrating`, `concerned`) + `weekly-trial` seguindo `docs/kairya/personagem.md` (atualizando-o no mesmo PR) e `docs/ART.md`.

### Fase C — Automação Batch, QA Mecânico & Escala
- **Batch generation:** suporte a `--batch` (Omni jobs JSON e Gemini Batch API para lotes de imagens/TTS com 50% de desconto).
- **QA automatizado em `media-studio/`:** script de verificação de manifestos, limites de custo, tags Rec.709, loudness LUFS (`ebur128`), varredura anti-franquia e cobertura de `media-studio/scripts/*.py` no `ruff`/`mypy`.
- **Caminho Vertex AI:** guia e wrapper de configuração opcional para `google-genai` em GCP IAM + GCS URI caso requisitos corporativos futuros exijam VPC-SC ou SLA.

---

## 5. Critérios de Aceite da Fase A

1. Todos os 5 documentos exclusivos redigidos, consistentes entre si e atualizados com os resultados reais do Spike A/B.
2. Zero menções a franquias, jogos ou personagens de terceiros (`pytest tests/unit/test_sem_franquia.py` verde).
3. Zero caminhos pessoais absolutos da máquina nos arquivos versionados da worktree e zero segredos (`make check-secrets`).
4. 4 templates HyperFrames com `0` erros em `npx --yes hyperframes@0.10.43 check --json` e renders `spike-ab-16x9.mp4` + `spike-ab-9x16.mp4` validados por `snapshot` e `ffprobe` (`bt709`, `yuv420p`, áudio válido).
5. `TMPDIR=/tmp make check` integralmente aprovado na worktree antes de propor commit/PR.
