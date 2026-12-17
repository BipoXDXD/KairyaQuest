# KairyaQuest Media Studio

Workspace local para geração, pós-processamento e composição de ativos 2D, áudio, música e vídeo da KairyaQuest.

> **Regra de versionamento:** apenas scripts (`scripts/`), templates (`templates/`), manifestos (`manifests/`) e este `README.md` entram no Git. Os diretórios `raw/`, `out/`, `renders/`, `.hyperframes/` e `node_modules/` são ignorados no `.gitignore` raiz. Nunca grave chaves de API, tokens ou caminhos absolutos de usuário nos arquivos versionados.

## Estrutura

```text
media-studio/
├── README.md
├── manifests/
│   ├── spike-ab.json            # registro auditável do Spike A/B
│   ├── b2-kairya-v1.json        # registro auditável dos retratos V1 Clássico
│   └── b3-videos-v1.json        # registro auditável dos clipes-base B.3 (Vertex AI)
├── scripts/
│   ├── media_common.py          # utilitários compartilhados (manifesto, SHA-256, Vertex/HTTP)
│   ├── gen_images.py            # geração/edição 2K (AI Studio, --batch 50% off e --backend vertex)
│   ├── gen_video_omni.py        # geração/edição/R2V 1080p (AI Studio e --backend vertex)
│   ├── run_batch_manifest.py    # orquestrador idempotente por SHA-256 com trava de orçamento
│   ├── qa_media.py              # auditoria mecânica de WebP, MP4 Rec.709/LUFS e HyperFrames
│   └── postprocess_media.sh     # WebP sem metadados, Rec.709 bt709, loudnorm e contact-sheet
├── templates/                   # templates editáveis do HyperFrames (16:9 e 9:16)
├── raw/                         # (gitignored) brutos gerados: images/, audio/, video/
├── out/                         # (gitignored) ativos pós-processados prontos para uso/comparação
├── renders/                     # (gitignored) projetos e MP4s finais do HyperFrames
└── .hyperframes/                # (gitignored) cache local do HyperFrames CLI
```

## Pré-requisitos locais

- `gemini-api` (`>= 0.7.0`) autenticado no keyring (`gemini-api whoami`, versão de API `v1beta`).
- `ffmpeg` e `ffprobe` (Rec.709 `bt709`, `loudnorm`, `tile`).
- `cwebp` (`libsharpyuv`) e `magick` (redução Lanczos e WebP `<= 200 KB` sem `EXIF`/`XMP`/`ICC`).
- `npx --yes hyperframes@0.10.43` (sempre fixado na versão exata publicada no npm).
- Python 3.14 (via `.venv` / `uv run`) para os scripts em `scripts/`.

## Uso rápido

### 1. Imagens 2K HQ (`gemini-nano-banana-3`)

Teto de resolução do projeto: **2K** (`--image-size 2K`, nunca `4K`), saída PNG para preservação de matriz antes do WebP ou vídeo.

```bash
uv run python media-studio/scripts/gen_images.py \
  --step-id img_kairya_master_16x9 \
  --aspect-ratio 16:9 \
  --image-size 2K \
  --thinking-level high \
  --output-mime-type image/png \
  --out media-studio/raw/images/kairya_master_16x9.png \
  --manifest media-studio/manifests/spike-ab.json \
  --prompt "Cinematic portrait..."
```

Para iteração sobre imagem anterior via `--previous-interaction-id` ou referência com `-i`:

```bash
uv run python media-studio/scripts/gen_images.py \
  --step-id img_scene_quiz_9x16 \
  -i media-studio/raw/images/kairya_master_16x9.png \
  --aspect-ratio 9:16 \
  --out media-studio/raw/images/scene_quiz_9x16.png \
  --manifest media-studio/manifests/spike-ab.json \
  --prompt "Dedicated 9:16 vertical recomposition..."
```

### 2. Música e TTS via Gemini (`lyria-3.5` e `gemini-3.8-flash-tts`)

```bash
gemini-api music "Calm dojo library evening ambiance..." \
  -m lyria-3.5 --out media-studio/raw/audio/dojo_bed.wav -o json

gemini-api tts "Simulado aberto. Responde com calma, uma pergunta de cada vez." \
  -m gemini-3.8-flash-tts --language pt-BR -v pt-br-tutor-10 \
  --style "soft low-mid contralto, measured calm pacing, contained warmth" \
  --out media-studio/raw/audio/tts_gemini_quizStart_pt.wav -o json
```

### 3. Clipes de vídeo 1080p (`gemini-omni-1.2-flash`)

O parâmetro `duration` segue o schema da Interactions API em `response_format.duration` (formato `"5s"`, `"6s"`, etc.), e referências são vinculadas em linguagem natural pela ordem dos `-i` (sem tags legadas).

```bash
uv run python media-studio/scripts/gen_video_omni.py \
  --step-id vid_a1_omni_pt_16x9 \
  -i media-studio/raw/images/kairya_master_16x9.png \
  --aspect-ratio 16:9 \
  --resolution 1080p \
  --duration 5 \
  --out media-studio/raw/video/clip_a1_pt_16x9.mp4 \
  --manifest media-studio/manifests/spike-ab.json \
  --prompt "Single continuous unbroken shot..."
```

### 4. Pós-processamento e auditoria (`postprocess_media.sh`)

```bash
# WebP <= 204.800 bytes sem EXIF/XMP/ICC (largura máx 1600 px para cenários)
media-studio/scripts/postprocess_media.sh webp \
  media-studio/raw/images/scene_quiz_16x9.png \
  media-studio/out/scene_quiz_16x9.webp 1600 204800

# Master MP4 H.264 Rec.709 (bt709, yuv420p, +faststart, áudio -16 LUFS quando presente)
media-studio/scripts/postprocess_media.sh video-master \
  media-studio/renders/spike-ab-16x9-raw.mp4 \
  media-studio/renders/spike-ab-16x9.mp4

# Versão web comprimida (CRF 24, teto 1280px opcional, Rec.709)
media-studio/scripts/postprocess_media.sh video-web \
  media-studio/renders/spike-ab-16x9.mp4 \
  media-studio/out/spike-ab-16x9-web.mp4 1280

# Normalização isolada de áudio em MP4 preservando stream de vídeo (-16 LUFS, -1.5 dBTP)
media-studio/scripts/postprocess_media.sh normalize-video-audio \
  media-studio/raw/video/clip_a1_pt_16x9.mp4 \
  media-studio/out/clip_a1_pt_16x9_norm.mp4 -16

# Grade de inspeção visual em PNG (cols x rows, padrão 4x3)
media-studio/scripts/postprocess_media.sh contact-sheet \
  media-studio/raw/video/clip_a1_pt_16x9.mp4 \
  media-studio/out/clip_a1_pt_16x9_sheet.png 4 3
```

### 5. Lotes com Batch API (50% desc.), Vertex AI e QA (`Fase C`)

```bash
# Dry-run de imagem em Batch API (50% de desconto no AI Studio, sem chamada real)
uv run python media-studio/scripts/gen_images.py \
  --batch --dry-run --aspect-ratio 3:4 --image-size 2K \
  --out media-studio/raw/images/teste.png \
  --prompt "Portrait study..."

# Dry-run de vídeo via Vertex AI (location=global, entrega opcional via GCS)
uv run python media-studio/scripts/gen_video_omni.py \
  --backend vertex --project meu-projeto-gcp --location global \
  --gcs-uri gs://meu-bucket-temp/kairya/ \
  --dry-run --duration 5 --resolution 1080p \
  --out media-studio/raw/video/teste.mp4 \
  --prompt "Single continuous silent shot..."

# Orquestrador idempotente por manifesto (pula itens com SHA-256 íntegro)
uv run python media-studio/scripts/run_batch_manifest.py \
  --plan media-studio/raw/plano-lote.json \
  --manifest media-studio/manifests/lote.json \
  --max-budget-usd 5.0 --concurrency 1 --dry-run

# QA mecânico de WebP, MP4 Rec.709/LUFS e templates HyperFrames (limpa .hyperframes/)
uv run python media-studio/scripts/qa_media.py webp frontend/public/art
uv run python media-studio/scripts/qa_media.py video media-studio/renders/final
uv run python media-studio/scripts/qa_media.py templates media-studio/templates
uv run python media-studio/scripts/qa_media.py all \
  --webp-dir frontend/public/art \
  --templates-dir media-studio/templates --json
```

## Orçamento e governança

- Toda chamada paga deve informar `--manifest` (ou ser registrada manualmente em `manifests/spike-ab.json`) com `response_id`, parâmetros, duração/resolução, uso de tokens (quando retornado) e custo unitário estimado/real.
- Os scripts `gen_images.py` e `gen_video_omni.py` recusam iniciar nova chamada paga se o acumulado no manifesto atingir ou ultrapassar `--budget-cap` (padrão `12.00` USD).
- Todos os ativos visuais e de voz seguem exclusivamente os traços originais da Kairya, sem referência a obras ou personagens externos.
- **Higiene pós-render (`gitleaks` / `make check-secrets`):** o cache local do HyperFrames grava chaves hexadecimais de 64 caracteres em `.hyperframes/cache/check.json` que disparam falso positivo `generic-api-key` na varredura do diretório (`gitleaks dir .`). Após finalizar `render`, remova quaisquer diretórios `.hyperframes/` dentro de `media-studio/renders/` ou `media-studio/templates/` antes de rodar `make check-secrets` ou `make check`.
