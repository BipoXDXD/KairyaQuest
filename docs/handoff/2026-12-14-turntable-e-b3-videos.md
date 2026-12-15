# 2026-12-14 — Turntable 3D (Cycles Metal) + Fase B.3 (Hero 30s e Shorts 12s) (`wt/midia-turntable-b3`)

## Objetivo

Concluir em um único PR combinado as duas frentes finais de mídia da Kairya:
1. **Turntable 3D da Kairya (`frontend/public/art/kairya/turntable.{webm,webp}`):** substituir o último ativo 3D da Fase F3/#208 por um modelo PBR multi-view (4 vistas 2K no `gemini-nano-banana-3` → Hi3D Studio `v3.0 quality` 2M polígonos / texturas 8K), atualizando `scripts/kairya_turntable.py` para render em **Cycles Metal GPU** (estúdio de 6 pontos + ambiente especular separado via `Light Path`, `AgX - Medium High Contrast`, supersampling 2× `960×1200`) e `scripts/encode-turntable.sh` (`scale=480:600:flags=lanczos`, `crf=26`, `-strip` no poster WebP).
2. **Fase B.3 — Vídeos finais SDR Rec.709:** produzir os **8 masters finais** (`Hero 30s` e `Mission Short 12s` × `16:9` e `9:16` × `PT-BR` e `EN-US`) em `media-studio/renders/final/` (fora do Git e fora do bundle Docker), sincronizar os 4 `portrait.webp` dos templates em `media-studio/templates/` para `V1 Clássico`, versionar o manifesto `media-studio/manifests/b3-videos-v1.json` e documentar tudo em `docs/ART.md` e `docs/MEDIA_PIPELINE.md`.

## Revisão-base

- `main` em `07edd928` (PR `#279`, Fase B.2 — retratos `V1 Clássico`). Nenhuma alteração em backend Python, schema de banco (migration `0026`), contratos HTTP ou provedor Groq Free em runtime.

## Decisões (e por quê)

1. **Migração do render de turntable para Cycles Metal GPU + supersampling 2× (`scripts/kairya_turntable.py` e `scripts/encode-turntable.sh`):**
   o script anterior decimava malhas de 2M polígonos para 80k faces (degradando UVs/normais), renderizava em Eevee `480×600` com `Standard / Look: None` sem ambiente especular e codificava VP9 em `crf=36`. Preservar a malha 8K em Cycles Metal GPU (`36` amostras + denoiser), usar lente retrato `68mm`, iluminação de estúdio de 6 pontos + `Light Path` separando o fundo `#142030` dos reflexos especulares, `AgX - Medium High Contrast` e supersampling `960×1200` → Lanczos `480×600` em `crf=26` restaurou totalmente nitidez, cor e brilho PBR dentro dos tetos de tamanho (`335.655 B <= 1.572.864 B`; poster `14.594 B <= 204.800 B` com `-strip`).
2. **Modelo 3D multi-view (4 vistas 2K → Hi3D `v3.0 quality`, `45` pontos):**
   o responsável enviou 4 vistas de referência que foram recriadas em `2K High` no `gemini-nano-banana-3` (`media-studio/raw/images/kairya_4views_2k/`, fora do Git) e convertidas em um único `.glb` multi-view (`media-studio/raw/3d/kairya_v2_4views.glb`, `48.362.732 B`, fora do Git), aprovado pelo responsável após calibração no Blender.
3. **Fase B.3 via Braço B (Vertex AI `gemini-omni-1.2-flash` + ElevenLabs `eleven_v4` + UI real):**
   como o Google AI Studio atingiu o limite diário do Tier 1 (40 req/dia) no Omni 1.2 Flash, os 8 clipes-base silenciosos 1080p foram gerados na Vertex AI (`location=global`, `$4,29` reais de `$9,00` aprovados) e descartados após a aprovação dos 8 masters editados (conforme instrução do responsável). As 16 falas dedicadas (`8 PT-BR + 8 EN-US`, 2 takes cada = `910` créditos de `3.000` aprovados) foram auditadas via Whisper (`--model small --language pt` e `--model small.en`) e mixadas sobre `dojo_bed.mp3` (`0.14`) e SFX reais. A UI nos vídeos usa exclusivamente capturas reais 2× DPR (`1440×900` e `390×844`) em PT-BR e EN-US.
4. **Atualização dos 4 templates HyperFrames:**
   os `portrait.webp` da Fase 7 que ainda residiam em `media-studio/templates/*/assets/art/portrait.webp` foram atualizados para o `V1 Clássico` atual (`134.940 B`) e revalidados com `hyperframes@0.10.43 check --json --strict`.

## Alterações principais

- **Ativos do app:**
  - `frontend/public/art/kairya/turntable.webm` (`480×600`, `24 fps`, `3.0s`, VP9 `crf=26`, `yuv420p`, `bt709`, sem áudio, `335.655 B`).
  - `frontend/public/art/kairya/turntable.webp` (`480×600`, `q=88`, `-strip`, zero `EXIF`/`XMP`/`ICC`, `14.594 B`).
  - Total de `frontend/public/art/`: `33` arquivos, `3.401.829` bytes.
- **Scripts de turntable:**
  - `scripts/kairya_turntable.py` (Cycles Metal GPU, estúdio de 6 pontos, `Light Path`, `AgX - Medium High Contrast`, calibração PBR, supersampling 2×).
  - `scripts/encode-turntable.sh` (`CRF=26`, `scale=480:600:flags=lanczos`, `magick -strip -filter Lanczos -resize 480x600! -quality 88`).
- **Templates e manifesto de mídia:**
  - `media-studio/templates/{hero-30s,mission-short}-{16x9,9x16}/assets/art/portrait.webp` (atualizados para `V1 Clássico`, `134.940 B`).
  - `media-studio/manifests/b3-videos-v1.json` (registro auditável sem caminhos pessoais ou segredos).
- **Documentação:**
  - `docs/ART.md`, `docs/MEDIA_PIPELINE.md` e este handoff.

## Comandos e resultados

- **Custos reais aprovados (todos abaixo dos tetos):**
  - Hi3D Studio (`v3.0 quality`, PBR, private): `90` pts totais (`45` pts tentativa inicial V1 + `45` pts multi-view 4 vistas final; teto `180` pts).
  - Gemini Nano Banana 3 (`2K High`, 4 vistas): `~$0,20`.
  - Vertex AI (`gemini-omni-1.2-flash`, 1080p, manifesto `b3-videos-v1.json`): `$4,29` (teto `$9,00`).
  - ElevenLabs (`eleven_v4`, 16 falas × 2 takes): `910` créditos (teto `3.000` cr).
- **Validação dos 8 masters SDR Rec.709 (`media-studio/renders/final/`, fora do Git):**
  - `hyperframes@0.10.43 check --json --strict`: `ok: true` nos 8 projetos.
  - `ffprobe` + `ebur128`: `bt709/bt709/bt709`, `yuv420p`, `30 fps`, `-16.4` a `-16.8 LUFS`, True Peak `-1.4` a `-3.3 dBFS`.
- **Testes direcionados:**
  - `TMPDIR=/tmp uv run pytest tests/unit/test_turntable_params.py tests/unit/test_sem_franquia.py`: `35 passed` (`0.49s`).
  - Vitest (`turntable.test.ts`, `KairyaTurntable.test.tsx`, `assets.test.ts`): `35 passed` (`0.77s`).
  - E2E (`frontend/tests/e2e/turntable.spec.ts`): aprovado (`2 passed`).
  - `docker build -f docker/web.Dockerfile`: aprovado (`26.7s`, `turntable.webm` `335.655 B` e `turntable.webp` `14.594 B` confirmados no Nginx; imagem temporária removida).
  - `hyperframes@0.10.43 check --json --strict` nos 4 templates atualizados: `4/4 ok` (`.hyperframes/` removidos em seguida).
- **Revisão independente (`/code-review`, `/design-critique`, `/security-review`):** achado bloqueador corrigido em `scripts/kairya_turntable.py` (`try/except (KeyError, TypeError)` + reset `"NONE"` no fallback CPU fora do macOS), além das sugestões aplicadas (deduplicação de materiais com `seen`, retorno `None` em `_scale_and_center`, `setparams=bt709` em `scripts/encode-turntable.sh` e precisão de texto em `docs/ART.md`). Zero vazamentos de segredos ou caminhos pessoais (`make check-secrets` limpo).
- **Gate completo (`TMPDIR=/tmp make check`, `26m11s`):** `exit 0`, zero `skip` — `check-handoff` ok, `check-supply-chain-npm` ok, `check-web` (`291` arquivos / `5847 passed`, cobertura `100%`), `check-api` (`uv lock --check`, `ruff`, `mypy --strict` `498` arquivos, `pytest` `5793 passed, 56 subtests passed`, cobertura `100%`), `check-proxy` (`41 tests` ok), `check-e2e` (`436 passed` em `14,0m`), `check-secrets` (`gitleaks dir .` `77,89 MB`, `no leaks found`) e `check-wheel` (`6` prompts presentes no wheel).

## Pendências

- **Fase C (opcional):** escala Batch API, `qa_media.py` e opção Vertex AI formalizada no CLI (`docs/superpowers/plans/2026-12-14-midia-video-pipeline-plan.md`).
- **Verba nova da Groq (`P-fase10-1` restante e divisão de missão):** apenas com aprovação prévia.
