# Pipeline de Mídia, Voz e Vídeo — KairyaQuest

Documento de referência operacional do KairyaQuest para evolução visual e vocal da Kairya, geração controlada de ativos (imagem, áudio, música e vídeo) e composição editável em vídeo (`HyperFrames 0.10.43` + `Motion Design` + `FFmpeg`). Complementa [`docs/ART.md`](ART.md), [`docs/AUDIO.md`](AUDIO.md), [`DESIGN.md`](../DESIGN.md) e o guia técnico global em `~/.claude/knowledge/media-video-pipeline.md`.

---

## 1. Nova Direção da Kairya (100% Original)

A Kairya é uma personagem original — Mestra do Dojo da Lanterna (~31 anos). Nenhum prompt, nome de arquivo, comentário, template ou documento pode citar franquias, jogos ou personagens de terceiros (`tests/unit/test_sem_franquia.py`).

### 1.1 Direção Visual Aprovada (`V1 Clássico` · Cinematográfico Realista AAA · SDR)

Visual-mestre aprovado pelo responsável em `media-studio/raw/images/kairya_v1_crimson_classic.png` (`1530×2720`, `2K High`, `gemini-nano-banana-3`):

| Atributo | Especificação (`V1 Clássico`) | Referência / Hex |
|---|---|---|
| **Rosto & expressão** | Mulher leste-asiática (~30–32 anos), feições angulosas e marcantes (maçãs do rosto definidas, maxilar fino), olhos castanho-escuros com delineado escuro esfumado limpo, lábios em tom vinho/carmim fosco contido e olhar firme, calmo e enigmático | — |
| **Cabelo** | *Bob* preto-ébano liso brilhante na altura do queixo, corte assimétrico com franja lateral limpa (sem adorno pendurado no cabelo) | Preto-ébano `#0d0f14` |
| **Vestuário** | Vestido-suéter *qipao* moderno ajustado de **mangas longas** em tricô canelado **carmim profundo**, gola Mandarin com acabamento preto acetinado, fecho diagonal discreto em nós pretos no peito superior, fendas laterais limpas e cinto fino de couro preto na cintura (sem arnês volumoso no peito, sem faixas de pano no antebraço e **sem armas**) | Carmim `#8c1d2c` / `#a62639` |
| **Emblema discreto** | Pequeno broche dourado fosco de lanterna preso na borda da gola | Lanterna `#f2b950` |
| **Acessórios & calçados** | Luvas de couro preto brilhante, meia-calça preta fumê translúcida e **botas de couro preto *over-the-knee* de salto fino com sola carmim** | Couro `#121418` / Sola `#8c1d2c` |
| **Ambiente & luz** | Fundo neutro escuro de estúdio ou Dojo-Biblioteca ao anoitecer em contraste *noir* frio com luz quente de lanterna apenas ao fundo | `#0d1520` / `#142030` / `#f2b950` |
| **Calibração** | Renderização 3D fotorrealista de nível AAA em **SDR** (alvo macOS SDR 500 nits, Rec.709 / sRGB — nunca HDR) | `bt709` / sRGB |

### 1.2 Direção Vocal (PT-BR e EN-US)

- **Timbre e registro:** contralto suave de registro médio-grave.
- **Cadência e tom:** pausada e controlada, confiança seca e calma, calor contido (nunca exagerada, gritada ou açucarada).
- **Regra no produto:** as falas do app mantêm frases curtas sem números ou nomes dinâmicos, tratam por "você"/"you" e evitam culpa ou contagem regressiva (`docs/kairya/voz.md`).

---

## 2. Arquitetura do Estúdio de Mídia (`media-studio/`)

O workspace `media-studio/` separa ferramentas de produção de vídeo e geração experimental do código/assets servidos em `frontend/public/`:

- **Versionado no Git:**
  - `media-studio/README.md` — guia de uso e pré-requisitos locais.
  - `media-studio/scripts/media_common.py` — base compartilhada (manifesto atômico thread-safe, cálculo de gasto, SHA-256, sanitização de segredos em erros, validação anti-SSRF de URLs HTTPS/`gs://` e resolução de token `gcloud`).
  - `media-studio/scripts/gen_images.py` — geração/edição 2K (`gemini-nano-banana-3`, bloqueando `4K`), modo `--batch` (50% de desconto via Gemini Batch API), suporte opcional `--backend vertex` (`v1beta1/interactions`), upload automático via Files API acima de `10 MB` inline, trava de orçamento (`--budget-cap`, padrão `US$ 12,00`) e registro atômico com `sha256` no manifesto.
  - `media-studio/scripts/gen_video_omni.py` — geração/edição/R2V 1080p (`gemini-omni-1.2-flash`), envio de `response_format.duration` (`"3s"`–`"15s"`), `--upload-videos` / upload acima de `12 MB`, suporte opcional `--backend vertex` (`background=True` + polling assíncrono), trava de orçamento e coleta automática de `ffprobe` + `sha256`.
  - `media-studio/scripts/run_batch_manifest.py` — orquestrador idempotente por manifesto JSON: pula itens já verificados por `sha256`, impõe trava pré-execução `max_budget_usd`, agrupa imagens em lote Batch API (`50%` desc.), recusa `batch=True` em vídeo Omni e executa vídeos com concorrência controlada (`--concurrency 1..3`, padrão `1`).
  - `media-studio/scripts/qa_media.py` — validador mecânico sob demanda (`webp`, `video`, `templates`, `all`, saída humana ou `--json`): parser RIFF/WebP puro (`<= 204.800` B, dimensões e zero `EXIF`/`XMP `/`ICCP`), `ffprobe` (`h264`, `yuv420p`, `bt709`, FPS constante, áudio) + `ebur128` (`-17.0` a `-13.5 LUFS`, TP `<= -1.0 dBTP`) e `hyperframes@0.10.43 check --json --strict` em série com remoção garantida de `.hyperframes/`.
  - `media-studio/scripts/postprocess_media.sh` — subcomandos `webp` (Lanczos + `cwebp -metadata none <= 204.800 B`), `video-master` (`libx264` CRF 18 `yuv420p` + `setparams=bt709` + `+faststart` + `loudnorm -16 LUFS`), `video-web` (CRF 24 `1280px` + `bt709`), `normalize-video-audio` e `contact-sheet`.
  - `media-studio/manifests/` — registros auditáveis de chamadas (`spike-ab.json`, `b2-kairya-v1.json`, `b3-videos-v1.json`), `response_id`, métricas `ffprobe`/`ebur128` e custos.
  - `media-studio/templates/` — 4 templates editáveis e autocontidos (`hero-30s-16x9`, `hero-30s-9x16`, `mission-short-16x9`, `mission-short-9x16`) + `shared/fonts/` (`Alegreya` e `Alegreya Sans` `.woff2` de `frontend/public/fonts/`).
- **Ignorado pelo Git (`.gitignore`):** `media-studio/raw/`, `media-studio/out/`, `media-studio/renders/`, `media-studio/.hyperframes/` e `media-studio/node_modules/`.
- **Separação da IA de tutoria do produto:** a tutora em produção (`src/kairyaquest/modules/tutoring/groq_provider.py`) opera exclusivamente em **Groq Free** (`openai/gpt-oss-20b`), sem chaves ou chamadas da API Gemini/ElevenLabs em runtime no backend. Toda geração de mídia é offline/editorial, disparada via CLI sob aprovação explícita de orçamento.

---

## 3. Provedores, Modelos e Contratos de API

### 3.1 Google AI Studio vs Vertex AI

| Critério | Google AI Studio (Adotado nas Fases A/B) | Vertex AI (Opção Enterprise · Fase C) |
|---|---|---|
| **Autenticação** | `GEMINI_API_KEY` ou keyring do SO (`gemini-api 0.7.0`); validar sempre com `gemini-api whoami` | GCP IAM, Service Account, OAuth2 / Workload Identity Federation |
| **Faturamento** | Paid Tier pay-as-you-go / pré-pago com teto de gasto (Free Tier não habilita Nano Banana 3 nem Omni 1.2) | Cloud Billing GCP + Provisioned Throughput opcional |
| **Endpoint & API** | `generativelanguage.googleapis.com`; SDK `>= 3.0.0` usa `v1` padrão (`Interactions API`), `v1beta` para recursos avançados de imagem/voz | `aiplatform.googleapis.com`; `delivery="uri"` usa `gcs_uri` no Cloud Storage |
| **Interactions API** | `store=True` padrão (55 dias Paid / 1 dia Free); encadeamento por `previous_interaction_id` | Estado gerenciado via projeto/buckets GCP |
| **Files API** | Upload reutilizável (`gemini-api files upload --wait`), **TTL 48h**, limite **2 GB** (50 MB PDFs); obrigatório acima de 100 MB totais; URIs intercambiáveis entre `v1` e `v1beta` | GCS (`gs://...`) com ciclo de vida configurável |
| **Batch API** | **50% de desconto** (suportado em `gemini-nano-banana-3` e `gemini-3.8-flash-tts`; **não suportado** em `gemini-omni-1.2-flash`) | Batch Prediction Jobs integrados a GCS/BigQuery |
| **Compliance & SLA** | Endpoints públicos; sem SLA formal; **Paid Tier não usa dados para treinar modelos** | **VPC-SC**, Private Service Connect, **SLA formal**, CMEK, residência regional, nunca treina |

### 3.2 Imagem — Nano Banana 3 (`gemini-nano-banana-3`)

- **Acesso e custo (Paid Tier):**
  - `2K`: **`$0.0504/imagem`** Standard (`1.680` output tokens a `$30/1M`) · **`$0.0252/imagem`** Batch (`50%` desc.). Input `$1.50/1M` Std (`$0.75` Batch). *(1K: `$0.0336`; 4K: `$0.113`; 8K: `$0.3402`.)*
- **Parâmetros obrigatórios do pipeline:**
  - `--image-size 2K`, `--thinking-level high` (nunca `low` — retorna `400`), `--output-mime-type image/png` (sem override, opacos retornam `.jpg`). Nunca enviar `max_output_tokens`.
  - Até **14 imagens de referência** por chamada (`-i`).
  - **Recomposição vertical dedicada (`9:16`):** sempre gerar cena `9:16` dedicada usando o visual-mestre aprovado `-i kairya_v1_crimson_classic.png` (Fases B/C) — **nunca** recortar (`crop`) uma imagem `16:9`.
  - Recursos `v1beta` (`google-genai >= 3.8.0`): transparência RGBA (`--background transparent`), decomposição em 3–6 camadas em tela cheia, `--task upscale`, `--task svg_layering` e edição por máscara binária (`--mask` / `image_metadata`).
- **Promoção para o app (`frontend/public/art/`):** redução Lanczos apenas se acima do teto, seguida de `cwebp -q 84 -m 6 -sharp_yuv -metadata none` garantindo `<= 204.800` bytes (200 KB) e zero `EXIF`/`XMP`/`ICC` (`assets.test.ts`).

### 3.3 Vídeo — Gemini Omni 1.2 Flash (`gemini-omni-1.2-flash`)

- **Acesso e custo (Paid Tier only; sem Batch API):**
  - Output vídeo `$12.00/1M` tokens (texto `$9.00/1M`, input `$1.50/1M`):
  - **`1080p`** (upsampled): **`$0.104/s`** (`8.688 tok/s` → `~$0.52`/5s, `~$1.04`/10s).
  - **`720p`** (padrão): `$0.070/s` (`5.792 tok/s`).
  - **`360p`**: `$0.023/s` (`1.931 tok/s`). *(4K: `$0.209/s` a `17.376 tok/s`.)*
- **Modos e limites:**
  - Proporções: `16:9` e `9:16`.
  - Duração: **`3–15s`** por chamada (padrão `10s`); interpolação de dois quadros (`first_frame` + `last_frame`) limitada a `3–10s`.
  - Extensão: **`3–10s` por turno** (lê até os últimos `10s`), até **`30s` acumulados** (`--previous-interaction-id`). **Omitir `generation_config.video_config.task`** na extensão por prompt para continuar aceitando até **6 imagens de referência (`--image`)** (`task="extend"` bloqueia imagens ref).
  - Referências: até **6 imagens (`--image`)** em geração, edição e extensão por prompt; até **3 vídeos de referência (`--video-reference`, ideal `~3s`)** em clipes de `3–10s` e **máx. 1 vídeo** em `11–15s`, **somente na geração de vídeo novo**.
  - **Natural-language binding:** ligar imagens/vídeos por ordem em linguagem natural no prompt; **nunca** usar tags legadas (`<FIRST_FRAME>`, `<IMAGE_REF_N>` etc.).
  - **Áudio:** nativo com lip-sync vs `--strip-audio` + dublagem externa (na edição, stream de áudio presente tenta preservar o original; `--strip-audio` força regeneração). Para saídas `> 4 MB` (`> 720p`), usar `delivery="uri"` com `store=true`.
  - **Restrição regional:** upload de vídeo para edição/extensão/referência é bloqueado no EEE (EEA), Suíça, Reino Unido e alguns estados dos EUA (retorno rápido com `total_output_tokens: 0`). Extensão por `previous_interaction_id` de clipes gerados pelo modelo opera normalmente.
- **Estratégia modular vs 30s contínuos:** este pipeline gera planos curtos de `4–6s` em 1080p e monta o filme de `10–30s` no **HyperFrames**, reduzindo custo de *rerolls*, permitindo intercalar UI real e garantindo sync exato de fala e música.

### 3.4 Áudio, Voz & Música

| Provedor / Modelo | Custo verificado | Uso no pipeline | Padrão de entrega |
|---|---|---|---|
| **ElevenLabs (`eleven_v4` / `eleven_ttv_v3`)** | Créditos da conta (tags como `[warmly]` contam caracteres) | Voz autoral da Kairya (`Kairya PT`: `ammaQj63LoLEE4PB1dxU`, `Kairya EN`: `nDPrY1ROoHMmgN9arroD`) + Voice Design | Vídeo: mix `-16 a -14 LUFS` · App: MP3 mono 64 kbps `-18 LUFS` via `scripts/encode-audio.sh` (`<= 64 KB`/fala, teto `4 MB`) |
| **Gemini 3.8 Flash TTS (`gemini-3.8-flash-tts`)** | **`$0.00225 / 10s`** promo até 31/12/2026 (`$0.50/1M` in, `$9/1M` out; passa a `$0.0045/10s` em 01/01/2027; Batch 50% desc.) | Comparativo no Spike A/B, narrações rápidas e Voice Design (`POST /v1beta/voices`) | WAV 24 kHz mono padrão (ou PCM `audio/l16` em stream) |
| **Lyria 3.5 (`lyria-3.5`)** | **`$0.08 / faixa`** (Paid Tier only; `lyria-3-clip-preview` 30s `$0.04`) | Cama musical instrumental (~96 BPM, dojo-biblioteca ao anoitecer, sem vocais) | MP3 estéreo 44.1 kHz, ducked para **`0.14`** sob narração no vídeo |

---

## 4. Composição, Motion Design & Pós-processo (`HyperFrames` + `FFmpeg`)

- **Invocação fixa da CLI:** sempre usar **`npx --yes hyperframes@0.10.43 <comando>`** (o `plugin.json` local fixa `1.0.0`, inexistente no npm).
- **Contrato dos templates (`media-studio/templates/`):**
  - `.clip`, `data-start`, `data-duration`, `window.__timelines["<id>"] = tl` (timeline pausada com `gsap.fromTo`, nunca `from`), zero `Date.now()` / `Math.random()` / timers / `repeat: -1`.
  - Sem `visibility`/`display`/`autoAlpha` em `.clip` (animar filho); zero `transform` CSS em alvo GSAP; zero `transition: all`.
  - `<video>` com áudio exige `data-has-audio="true"`, senão `muted`; todo `<audio>` exige `id` único; sem `crossorigin`; fontes `Alegreya` e `Alegreya Sans` (`.woff2` de `frontend/public/fonts/`) via `@font-face` local; sub-composições em `<template>` com `#root { inset: 0 }` e variáveis `data-var-text` / `data-var-src`.
- **Safe Zones:**
  - `16:9` (`1920×1080`, `30 fps`): grade de 12 colunas (margem 80–120 px, gutter 24–32 px, baseline 8 px); legendas a 80–120 px da base.
  - `9:16` (`1080×1920`, `30 fps`): todo texto, legenda e UI essencial dentro de **`y = 288..1248, x = 120..888`** (`x <= 780` abaixo de `y = 840`); fonte **`>= 28 px`**.
- **Transcrição e legendas:** `npx --yes hyperframes@0.10.43 transcribe` usa `small.en` por padrão (traduzindo áudio não-inglês). Para PT-BR, passar **`--model small --language pt`**; para EN, **`--model small.en`**.
- **Motion Personality (*Calm-Sharp / Premium Dojo*):**
  - Entradas com desaceleração longa (`expo.out` / `power4.out`), câmera `power2.inOut`, saídas `power3.in` 40–50% mais curtas.
  - **0% bounce em UI e títulos** (títulos param imóveis após pousar); acting/overshoot/respiração exclusivos da personagem Kairya.
  - Terços (`33%/67%`), 3 camadas (`bg 0.2x / mid 0.6x / fg 1.2x`), beat-sync cumulativo `(60 / BPM) * fps` (a 96 BPM / 30 fps = `18.75` frames/beat), J-cuts (`4–12f`) / L-cuts (`12–24f`) e match cuts motivados.
- **Color Management & FFmpeg:**
  - Interpolação de gradientes/cores em **OKLCH** (`in oklch` / `@property`).
  - Entrega final SDR via `postprocess_media.sh video-master` com tags explícitas **Rec.709** (`-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv`, `-pix_fmt yuv420p`, `-movflags +faststart`, `-af "loudnorm=I=-16:TP=-1.0:LRA=7"`).
  - **QuickTime gamma bug:** nunca fazer color grading nem aprovar renders pelo QuickTime (aplica gama ~`1.96` extra); aprovar sempre no **Google Chrome** + **`ffprobe`**.
- **Higiene local (16 GB RAM) & limpeza pós-render:** rodar apenas **1 render ou check pesado por vez**. Após concluir `check`/`render` com HyperFrames, **remova os diretórios `.hyperframes/`** dentro dos projetos de render antes de rodar varreduras ou commitar: `.hyperframes/cache/check.json` grava chaves hex de 64 caracteres (`{"key": "..."}`) que disparam falso positivo `generic-api-key` no `gitleaks dir .` (`make check-secrets`), mesmo em pastas gitignored.

---

## 5. Resultados do Spike A/B (2026-12-14)

Spike executado integralmente na branch `wt/pipeline-midia-spike` dentro da meta de orçamento (`~US$ 2,60`, teto aprovado `US$ 10–15`, hard-stop `US$ 12,00`) e registrado em `media-studio/manifests/spike-ab.json`.

### 5.1 Custos Reais Medidos

| Provedor / Etapa | Chamadas | Consumo / Duração | Custo real |
|---|---:|---|---:|
| **Nano Banana 3 (`gemini-nano-banana-3`, 2K PNG)** | 11 concluídas (5 Spike inicial + 6 audition visual `V1–V4`; +1 erro local CLI 20 MB sem custo) | 11 gerações 2K (`5` base + `6` refinamentos de personagem) | **`$0,5544`** (`$0,0504/img`) |
| **Lyria 3.5 (`lyria-3.5`)** | 1 | `150,05s` MP3 estéreo 44,1 kHz (`dojo_bed.mp3`) | **`$0,0800`** |
| **Gemini 3.8 Flash TTS (`gemini-3.8-flash-tts`)** | 4 (`quizStart` + `quizDone1`, PT/EN) | 4 falas WAV 24 kHz mono (`3,86s`–`5,40s`) | **`$0,0090`** (`$0,00225/fala`) |
| **Gemini Omni 1.2 Flash (`gemini-omni-1.2-flash`, 1080p)** | 4 (`A1`, `A2`, `B`, `C`) | `21,14s` medidos (`5,035s + 5,035s + 6,037s + 5,035s`) | **`$2,1986`** (`$0,104/s`) |
| **Total Gemini API** | **20 concluídas** | — | **`$2,8420`** |
| **ElevenLabs (`eleven_v4` + `eleven_ttv_v3`)** | 4 falas + 3 prévias audition | 4 falas (`4,40s`–`5,36s`) + 3 prévias (`12,2s`–`15,5s`) | **`158,0` créditos** (`$0,00` extra Gemini) |

### 5.2 Ativos Gerados & Métricas Técnicas (`ffprobe` / `cwebp` / `ebur128`)

- **Audition visual `V1–V4` em 2K HQ (`gemini-nano-banana-3`, `1530×2720`, PNG, `$0,3024` nas 6 chamadas):**
  - Quatro direções visuais geradas a partir de 4 referências de ângulos (`kairya_v1_crimson_classic.png`, `kairya_v2_noir_trench.png`, `kairya_v3_imperial_crimson.png`, `kairya_v4_obsidian_ruby.png`), preservando traços faciais, cabelo *bob* preto e realismo 3D sem armas.
  - **Aprovado pelo responsável como visual-mestre das Fases B e C:** `media-studio/raw/images/kairya_v1_crimson_classic.png` (`5.209.988 B`, `1530×2720`, **`V1 Clássico`** — vestido-suéter *qipao* carmim de mangas longas, gola Mandarin preta com broche dourado de lanterna, cinto fino, luvas pretas, meia-calça fumê e botas *over-the-knee* com sola carmim).
- **5 imagens base do Spike inicial 2K HQ + WebP (`<= 204.800 B`, zero metadados):**
  - `kairya_master_16x9`: `6.663.501 B` PNG → `106.998 B` WebP (`1600×900`, protótipo pré-audition `V1 Clássico` utilizado apenas nos clipes de benchmark `A1`, `A2`, `B` e `C`).
  - `scene_quiz_16x9`: `10.385.884 B` PNG → `194.058 B` WebP (`1600×900`).
  - `scene_quiz_9x16`: `7.131.033 B` PNG → `171.822 B` WebP (`900×1600`, recomposição dedicada com Kairya à mesa de estudo na zona segura central).
  - `scene_missions_16x9`: `7.095.721 B` PNG → `181.406 B` WebP (`1600×900`).
  - `scene_missions_9x16`: `6.853.044 B` PNG → `145.416 B` WebP (`900×1600`).
- **4 clipes brutos Omni 1.2 Flash (`1080p`, `24 fps`, `h264`, `yuv420p`, `aac 48 kHz stereo`):**
  - **A1 (`clip_a1_pt_16x9.mp4`, `1920×1080`, `5,035s`, `7.589.396 B`):** fala PT-BR nativa com lip-sync e push-in sutil (`I=-19,5 LUFS`, pico `-7,1 dBFS`).
  - **A2 (`clip_a2_en_9x16.mp4`, `1080×1920`, `5,035s`, `7.409.655 B`):** fala EN-US nativa em recomposição vertical (`I=-21,5 LUFS`, pico `-6,6 dBFS`).
  - **B (`clip_b_silent_16x9.mp4`, `1920×1080`, `6,037s`, `8.993.769 B`):** clipe sem fala para dublagem externa — Kairya vira-se para a câmera com boca fechada durante todo o plano (`I=-45,7 LUFS`, pico `-14,3 dBFS`).
  - **C (`clip_c_r2v_16x9.mp4`, `1920×1080`, `5,035s`, `7.251.184 B`):** R2V encadeado com `-i kairya_master_16x9.png -i clipB_ref3s.mp4` (`3,0s`, `1280×720`) **executado sem bloqueio regional**, mantendo consistência facial, vestuário e lanterna na galeria (`I=-34,9 LUFS`, pico `-9,1 dBFS`).
- **Comparativo de áudio in-app (`media-studio/out/audio/*_norm18.mp3`, `64 kbps` mono):**
  - ElevenLabs (`el_kairya_*`): `31.973` a `40.333 B`, `-18,2` a `-17,3 LUFS`.
  - Gemini TTS (`tts_gemini_*`): `31.137` a `43.258 B`, `-18,4` a `-17,9 LUFS`.
- **4 templates editáveis (`media-studio/templates/`):** `hero-30s-16x9` (contraste `34/34`), `hero-30s-9x16` (contraste `29/29`), `mission-short-16x9` (contraste `13/13`) e `mission-short-9x16` (contraste `13/13`), todos aprovados em `npx --yes hyperframes@0.10.43 check --json --strict` (`ok: true`, `0` erros e `0` avisos).
- **2 renders protótipo finais (`HyperFrames delivery` + `postprocess_media.sh video-master`):**
  - `media-studio/renders/spike-ab-16x9.mp4`: `1920×1080`, `30 fps`, `12,50s`, `14.516.506 B` (`~9,29 Mbps`), `h264` `yuv420p`, `bt709`/`bt709`/`bt709`, `aac 48 kHz stereo`, `-15,2 LUFS` integrados, true peak `-1,5 dBTP`, `0` clipping (`check --strict`: `ok: true`, contraste `10/10`, faceCheck `7` faces / `0` overlaps).
  - `media-studio/renders/spike-ab-9x16.mp4`: `1080×1920`, `30 fps`, `6,00s`, `6.910.266 B` (`~9,21 Mbps`), `h264` `yuv420p`, `bt709`/`bt709`/`bt709`, `aac 48 kHz stereo`, `-16,2 LUFS` integrados, true peak `-1,5 dBTP`, `0` clipping (`check --strict`: `ok: true`, contraste `10/10`, faceCheck `7` faces / `0` overlaps).

### 5.3 Achados Técnicos & Armadilhas Descobertas

1. **Orçamento inline de 20 MB na CLI `gemini-api`:** passar dois PNGs 2K brutos locais via `-i` estourou o limite de `20 MB` base64 (`CLI_VALIDATION` sem cobrança). **Solução:** enviar referências maiores ou múltiplas via `gemini-api files upload --wait` (`files/<id>`) — já automatizado em `gen_images.py` (`> 10 MB`) e `gen_video_omni.py` (`> 12 MB` / `--upload-videos`).
2. **Tags de cor mistas no bruto do Omni:** os MP4s crus do `gemini-omni-1.2-flash` chegam com `color_space=smpte170m`, `color_transfer=iec61966-2-1`, `color_primaries=bt709` e GOP esparso (`5s/6s`). **Solução:** `postprocess_media.sh video-master` aplica `-vf "...setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv"` + flags do contêiner, normalizando `bt709` nos 3 campos.
3. **MIME de saída do `lyria-3.5`:** a CLI retorna `audio/mpeg` (MP3 estéreo `44,1 kHz`, `-11,8 LUFS`, pico `0,0 dBFS`) e acusa `extension_mismatch` se `--out` terminar em `.wav`. Usar `.mp3` diretamente e manter `data-volume="0.14"` (ou `loudnorm`) sob voz para evitar saturação.
4. **Posicionamento do CTA em `9:16` (`end-callout`):** na inspeção visual do frame final de `spike-ab-9x16.mp4`, o pill âmbar `"Train one step at a time · kairyaquest.io"` respeitou `y=288..1248, x=120..780` sem cobrir o rosto nem a mesa, mas cruzou o peito superior sobre o bordado da lanterna; na Fase B, posicionar o callout sobre a zona inferior do tronco/tampo da mesa ou em end card dedicado.

### 5.4 Veredito A/B e Recomendação para a Fase B

- **Estratégia híbrida recomendada:**
  - **Usar Braço B (clipe Omni mudo + ElevenLabs `eleven_v4` + trilha Lyria em `0.14`) como padrão principal** em trailers multi-plano e vídeos de produto: preserva identidade vocal única entre cenas e com o app in-app, evita variação de sotaque PT-BR, libera câmera/enquadramento em movimento (como caminhada com lanterna na galeria) e dá controle exato de corte, ducking e transcrição.
  - **Reservar Braço A (Omni áudio + lip-sync nativo) para planos curtos (3–6s) de fala direta à câmera**, especialmente em **EN-US** (onde o Omni tem suporte pleno), reduzindo atrito de sincronia labial quando o rosto ocupa o plano principal.

---

## 6. Fase B.3 — Masters SDR Rec.709 (Hero 30s e Mission Short 12s)

Concluída em **2026-12-14** no ciclo combinado com a atualização do Turntable 3D (Cycles Metal GPU), seguindo o **Braço B** homologado acima:

- **Provedor de vídeo (`gemini-omni-1.2-flash`, 1080p, silencioso):** como o Google AI Studio atingiu o limite diário do Tier 1 (40 req/dia), a geração dos 8 clipes-base (`4× 16:9` + `4× 9:16`) foi executada via **Vertex AI** (`location=global`, Interactions API `v1beta1`), registrada integralmente em `media-studio/manifests/b3-videos-v1.json` (`$4,29` reais dentro do teto aprovado de `$9,00`). Os clipes brutos descartáveis foram removidos após a aprovação dos 8 masters editados.
- **Narração (`ElevenLabs eleven_v4`) e trilha:** 16 falas dedicadas gravadas nas vozes oficiais (`Kairya PT` `ammaQj63LoLEE4PB1dxU` e `Kairya EN` `nDPrY1ROoHMmgN9arroD`, 2 takes por fala = `910` créditos dentro do teto de `3.000`), auditadas via `hyperframes@0.10.43 transcribe` (`--model small --language pt` para PT-BR; `--model small.en` para EN-US), mixadas sobre `dojo_bed.mp3` (`0.14`) e SFX reais do app (`lantern_lit`, `panel_open`, `level_up`, `focus_chime`).
- **UI real (zero mockup):** capturas 2× DPR da aplicação real em execução (`1440×900` e `390×844`), em PT-BR e EN-US, mostrando o Quartel-General com `V1 Clássico` e o Simulado (Fase 12).
- **Templates atualizados:** os 4 `assets/art/portrait.webp` em `media-studio/templates/{hero-30s,mission-short}-{16x9,9x16}/` foram sincronizados com `frontend/public/art/kairya/portrait.webp` (`V1 Clássico`, `134.940` B).
- **8 masters SDR Rec.709 aprovados (salvos localmente em `media-studio/renders/final/`, fora do Git e fora do bundle Docker):**
  - `hero-30s-16x9-{pt,en}.mp4` (`1920×1080`, `30.00s`, `30 fps`, `yuv420p`, `bt709/bt709/bt709`, `-16.4` / `-16.5 LUFS`, TP `<= -1.4 dBFS`).
  - `hero-30s-9x16-{pt,en}.mp4` (`1080×1920`, `30.00s`, `30 fps`, `yuv420p`, `bt709/bt709/bt709`, `-16.4` / `-16.5 LUFS`, TP `<= -1.4 dBFS`, texto/legendas abaixo do busto/fecho e end-card centralizado).
  - `mission-short-16x9-{pt,en}.mp4` (`1920×1080`, `12.00s`, `30 fps`, `yuv420p`, `bt709/bt709/bt709`, `-16.8` / `-16.4 LUFS`, TP `<= -2.3 dBFS`).
  - `mission-short-9x16-{pt,en}.mp4` (`1080×1920`, `12.00s`, `30 fps`, `yuv420p`, `bt709/bt709/bt709`, `-16.8` / `-16.4 LUFS`, TP `<= -2.3 dBFS`).


---

## 7. Fase C — Escala Batch, QA Mecânico e Opção Vertex AI

Todas as capacidades abaixo usam exclusivamente a biblioteca padrão do Python 3.14 (sem adicionar `google-genai` ou outras dependências ao `pyproject.toml`/`uv.lock` da aplicação), preservando a separação total em relação ao backend de tutoria em produção (`ProvedorGroq` em Groq Free).

### 7.1 Batch API (50% de desconto) & Orquestração Idempotente

- **Imagens em lote (`gen_images.py --batch`):** usa o endpoint REST `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:batchGenerateContent` no Google AI Studio com **50% de desconto** (`2K`: `$0.0252/imagem`, `1K`: `$0.0168`, `512`: `$0.0126`). Suporta `--dry-run` (sem chave nem rede), `--batch-no-wait` (envio assíncrono) e polling até `JOB_STATE_SUCCEEDED`. Não é permitido combinar `--batch` com `--backend vertex` ou `--previous-interaction-id`.
- **Orquestrador por manifesto (`run_batch_manifest.py`):**
  - Lê um plano JSON (`--plan`) e um manifesto de estado (`--manifest`), conferindo o hash **SHA-256** de cada arquivo já existente no disco contra registros `status == "completed"` (ou `expected_sha256`): arquivos íntegros são pulados (`skipped_verified`, custo `$0`), evitando regerações acidentais.
  - Calcula o gasto acumulado + custo estimado dos pendentes antes de disparar qualquer chamada; se ultrapassar `max_budget_usd` (ou `--max-budget-usd`), aborta com código `3`.
  - Agrupa imagens pendentes elegíveis em **um único job Batch API** quando `backend="ai-studio"` e `batch_images=true`.
  - Recusa explicitamente `batch=true` em itens de vídeo (`gemini-omni-1.2-flash` não suporta Batch API) e executa vídeos com concorrência controlada (`--concurrency 1..3`, padrão `1` para respeitar máquinas de 16 GB RAM).

### 7.2 QA Mecânico Automatizado (`qa_media.py`)

Ferramenta CLI sob demanda (`uv run python media-studio/scripts/qa_media.py <webp|video|templates|all> ...`, com `--json` opcional):

- **`webp`:** parser binário RIFF/WebP puro (sem exigir `exiftool` ou `magick`) que valida assinatura `RIFF`/`WEBP`, teto de tamanho (`<= 204.800` B padrão), dimensões (`VP8X`/`VP8 `/`VP8L` dentro de `--max-width`/`--max-height`) e ausência absoluta de chunks `EXIF`, `XMP `, `ICCP` e das flags equivalentes em `VP8X`.
- **`video`:** executa `ffprobe` (`h264`, `yuv420p`, `bt709` em `color_primaries`/`color_transfer`/`color_space`, FPS constante com desvio `<= 0.05` e presença de stream de áudio salvo `--allow-silent`) e `ffmpeg -af ebur128=peak=true` validando loudness integrado em **`-17.0` a `-13.5 LUFS`** (calibrado para absorver a variação natural de single-pass `loudnorm -16` observada nos masters B.3, ajustável via `--min-lufs`/`--max-lufs`) e True Peak **`<= -1.0 dBTP`**.
- **`templates`:** descobre projetos com `index.html` e executa `npx --yes hyperframes@0.10.43 check --json --strict` **em série**, removendo `.hyperframes/` dentro de `try/finally` mesmo em falha para não deixar hashes hex que disparam falso positivo no `gitleaks`.

### 7.3 Configuração Enterprise — Vertex AI (`--backend vertex`)

Tanto `gen_images.py` quanto `gen_video_omni.py` (e `run_batch_manifest.py`) aceitam `--backend vertex --project <id> --location global` (ou região específica, como `us-central1`) e `--gcs-uri gs://<bucket>/<prefixo>` opcional:

- **Endpoint:** `https://aiplatform.googleapis.com/v1beta1/projects/{project}/locations/global/interactions` (para `global`) ou `https://{location}-aiplatform.googleapis.com/v1beta1/projects/{project}/locations/{location}/interactions` (para regiões dedicadas), validados contra allowlist HTTPS em `media_common.py`.
- **Autenticação:** token OAuth2 de curta duração via `GOOGLE_CLOUD_ACCESS_TOKEN` ou `gcloud auth print-access-token` (nunca gravado em manifesto e sanitizado em mensagens de erro).
- **IAM mínimo:** papel `roles/aiplatform.user` no projeto GCP; quando `--gcs-uri` (`delivery="uri"`) for usado para saídas grandes, conceder `roles/storage.objectAdmin` (ou `objectCreator` + `objectViewer`) restrito ao bucket temporário dedicado com política de ciclo de vida curta (ex.: exclusão após 7 dias).
- **Governança e compliance:** compatível com **VPC Service Controls (VPC-SC)**, Private Service Connect, CMEK e SLA contratual do Google Cloud; dados enviados à Vertex AI não são usados para treinar modelos Google. Em produção, a aplicação continua usando apenas `ProvedorGroq` (Groq Free), sem credenciais GCP ou Gemini no contêiner da API.
