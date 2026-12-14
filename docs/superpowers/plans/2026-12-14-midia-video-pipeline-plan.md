# Pipeline de Mídia, Imagem, Voz e Vídeo — Plano de Implementação (Fases A, B e C)

> **For agentic workers:** Siga TDD e verificação antes de declarar conclusão. Use passos com checkbox (`- [ ]`) para acompanhar execução. Rode apenas **um comando pesado por vez** (regra de 16 GB de RAM no macOS) e sempre passe `TMPDIR=/tmp` no `pytest` e `make check`.

**Goal:** Estruturar o pipeline completo de geração e pós-produção de mídia/vídeo do KairyaQuest (`media-studio/` + templates `HyperFrames 0.10.43` + `FFmpeg` Rec.709), executar o Spike A/B controlado e planejar a execução segura das Fases B (produção de filmes e Task 18) e C (escala batch, QA automatizado e migração Vertex AI).

**Architecture:** `media-studio/` concentra scripts Python/Bash de geração (`gemini-nano-banana-3`, `gemini-omni-1.2-flash`, `lyria-3.5`, `gemini-3.8-flash-tts`), pós-processo (`FFmpeg` / `cwebp`), manifestos de custo/procedência e templates editáveis `HyperFrames`. Saídas brutas e renders ficam gitignored; apenas ativos aprovados são promovidos para `frontend/public/` na Fase B.

**Tech Stack:** `gemini-api` CLI `0.7.0` (Google AI Studio `v1beta`), `ElevenLabs` (`eleven_v4` / `eleven_ttv_v3`), `hyperframes@0.10.43` (HTML5 + GSAP + Whisper), `ffmpeg`/`ffprobe`, `cwebp`, Python 3.14 (`ruff`, `mypy --strict`, `pytest`), React/Vite (`assets.test.ts`, `lineAudio.assets.test.ts`).

**Spec:** `docs/superpowers/specs/2026-12-14-midia-video-pipeline-design.md`

---

## Global Constraints

- **Base:** `main` em `ca459974` (pós-PR #276, consolidação de handoffs). Branch de trabalho `wt/pipeline-midia-spike` em worktree isolada.
- **Anti-franquia (`tests/unit/test_sem_franquia.py`):** ZERO menções a franquias, jogos ou personagens de terceiros em qualquer arquivo, prompt, template ou manifesto. Descrever a Kairya exclusivamente pelos traços originais da Seção 2 da Spec.
- **Higiene e segurança:** ZERO segredos, tokens, IPs/endereços de VPS e ZERO caminhos pessoais absolutos da máquina em qualquer arquivo versionado da worktree (usar `~/.claude/knowledge/...` ou caminhos relativos).
- **Orçamento Fase A (Spike A/B):** alvo `~US$ 2,60`; teto máximo `US$ 10–15`; **parada obrigatória em `US$ 12,00`**; cada chamada paga registrada em `media-studio/manifests/spike-ab.json`. Fase B e Fase C exigem aprovação explícita do orçamento pelo responsável antes de rodar chamadas pagas.
- **HyperFrames CLI:** invocar sempre com `npx --yes hyperframes@0.10.43 <cmd>` (contorna o pin inexistente `1.0.0` em `plugin.json`).
- **Qualidade:** `media-studio/scripts/*.py` deve passar em `ruff check .` e `ruff format --check .`; `make check` completo (sem `--no-verify` nem `SKIP`) antes de propor commit ou PR.
- **Não tocar nesta fase:** `docs/HANDOFF.md` (guardado por `make check-handoff`), `AGENTS.md`, `docs/kairya/personagem.md`, `docs/kairya/voz.md`, `compose.override.yaml`, `docs/INGRESSO_API.md`, `docs/skills/`.

---

# FASE A — Fundação, Templates & Spike A/B (Escopo deste PR)

### Task A1: Documentação global, Spec, Plano e `docs/MEDIA_PIPELINE.md` (Rascunho)

**Files:**
- Create `~/.claude/knowledge/media-video-pipeline.md` (conhecimento global reutilizável)
- Create `docs/superpowers/specs/2026-12-14-midia-video-pipeline-design.md`
- Create `docs/superpowers/plans/2026-12-14-midia-video-pipeline-plan.md`
- Create `docs/MEDIA_PIPELINE.md` (incluindo seção `## Resultados do Spike A/B` reservada)
- Create `docs/handoff/2026-12-14-pipeline-midia-spike.md`

- [ ] **Step 1:** Redigir `~/.claude/knowledge/media-video-pipeline.md` cobrindo AI Studio vs Vertex AI, Nano Banana 3, Omni 1.2 Flash, TTS/Lyria/ElevenLabs, HyperFrames 0.10.43, Motion Design (*Calm-Sharp*), Shot Composition, Beat-Sync, Color Management (OKLCH, Rec.709 `bt709`, QuickTime gamma bug) e receitas FFmpeg.
- [ ] **Step 2:** Redigir Spec, Plano (Fases A/B/C), rascunho de `docs/MEDIA_PIPELINE.md` e handoff inicial.
- [ ] **Step 3:** Validar ausência de termos proibidos e caminhos pessoais absolutos na árvore `docs/`.

### Task A2: Infraestrutura `media-studio/` e Scripts de Geração/Pós-processo

**Files:**
- Modify `.gitignore` (ignorar `media-studio/raw/`, `media-studio/out/`, `media-studio/renders/`, `media-studio/.hyperframes/`, `media-studio/node_modules/`)
- Create `media-studio/README.md`
- Create `media-studio/scripts/gen_images.py`
- Create `media-studio/scripts/gen_video_omni.py`
- Create `media-studio/scripts/postprocess_media.sh` (`chmod +x`)
- Create `media-studio/manifests/spike-ab.json`

- [ ] **Step 1:** Atualizar `.gitignore` mantendo todo código/manifesto/template versionado e artefatos pesados ignorados.
- [ ] **Step 2:** Implementar `gen_images.py` usando `gemini-api image -m gemini-nano-banana-3 --image-size 2K --thinking-level high --output-mime-type image/png` com validação estrita de caminhos, zero vazamento de chaves em logs e registro opcional de metadados.
- [ ] **Step 3:** Implementar `gen_video_omni.py` usando `gemini-api video -m gemini-omni-1.2-flash --resolution 1080p` com suporte a `--body` (`response_format.duration` / `delivery`), `--previous-interaction-id`, múltiplas referências `-i`, `--dry-run` e fallback claro em erro regional de vídeo-ref.
- [ ] **Step 4:** Implementar `postprocess_media.sh` com subcomandos:
  - `webp`: redimensionamento Lanczos opcional + `cwebp -q 84 -m 6 -sharp_yuv -metadata none` garantindo `<= 204.800` B;
  - `video-master`: `libx264 -crf 18 -preset slow -pix_fmt yuv420p` + tags explícitas `-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv` + `-movflags +faststart` + `loudnorm=I=-16:TP=-1.0:LRA=7` (quando houver áudio);
  - `video-web`: variante leve H.264/AAC `+faststart` `bt709`;
  - `normalize-video-audio`: normalização dedicada `-16 LUFS / -1 dBTP`;
  - `contact-sheet`: grade PNG `tile` via `ffmpeg` para inspeção visual.
- [ ] **Step 5:** Verificar `ruff check media-studio/` e `ruff format --check media-studio/`.

### Task A3: 4 Templates Editáveis HyperFrames 0.10.43

**Files:**
- Create `media-studio/templates/shared/fonts/*` (cópia das `.woff2` e licenças OFL de `frontend/public/fonts/`)
- Create `media-studio/templates/hero-30s-16x9/` (`SPEC.md`, `index.html`, `compositions/*`)
- Create `media-studio/templates/hero-30s-9x16/` (`SPEC.md`, `index.html`, `compositions/*`)
- Create `media-studio/templates/mission-short-16x9/` (`SPEC.md`, `index.html`, `compositions/*`)
- Create `media-studio/templates/mission-short-9x16/` (`SPEC.md`, `index.html`, `compositions/*`)

- [ ] **Step 1:** Rodar `npx --yes hyperframes@0.10.43 doctor --json` e `browser ensure` se necessário.
- [ ] **Step 2:** Construir os 4 templates com variáveis `data-var-text` / `data-var-src` / `var(--*)`, paleta exata de `frontend/src/styles/tokens.css` + carmim `#8c1d2c` da Kairya, contrato estrito (`.clip`, `window.__timelines`, `<template>`, `#root { inset: 0 }`, `@font-face`), personalidade *Calm-Sharp / Premium Dojo* e safe zone `9:16` (`y=288..1248, x=120..888`, fonte `>= 28px`).
- [ ] **Step 3:** Rodar `npx --yes hyperframes@0.10.43 check --json` nos 4 templates e corrigir até atingir `0` erros.

### Task A4: Execução do Spike A/B Pago & Protótipos Comparativos

**Outputs (gitignored) & Manifest:** `media-studio/raw/{images,audio,video}/`, `media-studio/renders/spike-ab-{16x9,9x16}.mp4`, `media-studio/manifests/spike-ab.json`

- [ ] **Step 1 (Imagens 2K):** Gerar `kairya_master_16x9.png` (`16:9`) e inspecionar visualmente via `read_file` antes de encadear; gerar `scene_quiz_16x9.png`, `scene_quiz_9x16.png` (`-i kairya_master_16x9.png`), `scene_missions_16x9.png` e `scene_missions_9x16.png`, inspecionando todas as 5 PNGs.
- [ ] **Step 2 (Áudio & Música):** Gerar trilha `dojo_bed` via `lyria-3.5` (~96 BPM, sem vocais, `$0.08`), falas `quizStart` e `quizDone1` (PT-BR e EN) via `gemini-3.8-flash-tts`, e audition/falas via ElevenLabs (`Kairya PT` `ammaQj63LoLEE4PB1dxU`, `Kairya EN` `nDPrY1ROoHMmgN9arroD` + preview Voice Design).
- [ ] **Step 3 (Clipes Omni 1080p):** Gerar `A1` (5s 16:9 PT nativo), `A2` (5s 9:16 EN nativo), `B` (6s 16:9 mudo para dublagem) e `C` (5s 16:9 com trecho 3s de `B` ou fallback 3 imagens ref se bloqueio regional), inspecionando contact-sheets e `ffprobe`.
- [ ] **Step 4 (Montagem Spike A/B):** Renderizar `spike-ab-16x9.mp4` (Arm A vs Arm B) e `spike-ab-9x16.mp4` via HyperFrames (`1` render por vez), aplicar `postprocess_media.sh video-master` se faltarem tags `bt709`, inspecionar `snapshot --review` + `ffprobe`.

### Task A5: Consolidação de Resultados & Verificação Final (Gate)

**Files:**
- Modify `docs/MEDIA_PIPELINE.md` (preencher `## Resultados do Spike A/B` com custos, métricas `ffprobe` e veredito real)
- Modify `docs/handoff/2026-12-14-pipeline-midia-spike.md`

- [ ] **Step 1:** Atualizar `docs/MEDIA_PIPELINE.md` e `docs/handoff/2026-12-14-pipeline-midia-spike.md` com todos os números reais medidos no Spike A/B.
- [ ] **Step 2:** Revisão independente (`verifier`): `git status`, checagem de ausência de caminhos pessoais em `docs/` e `media-studio/`, revisão de segurança de `media-studio/scripts/`, `TMPDIR=/tmp uv run pytest tests/unit/test_sem_franquia.py` e `TMPDIR=/tmp make check` integral.

---

# FASE B — Produção de Filmes & Integração de Ativos no App (PR Próprio após OK do Responsável)

> **Pré-requisito:** Aprovação explícita do responsável com teto de orçamento baseado no veredito do Spike A/B da Fase A.

### Task B1: Fechar Pendência P-fase12-1 (Task 18 da Fase 12 — Cena & 12 Falas do Simulado)

**Files:**
- Create `frontend/public/art/scenes/quiz.webp`
- Create `frontend/public/audio/{pt-BR,en}/quiz_{start,time_up,grading,done_1,done_2,requeued}.mp3` (ou IDs exatos da Task 18)
- Modify `frontend/src/shared/ui/art.ts`, `frontend/src/styles/base.css`, `frontend/src/pages/{AreaHero,Flashcards}.tsx`, `frontend/src/features/kairya/{lines,events}.ts`, `frontend/src/features/quizzes/QuizPanel.tsx`
- Modify `docs/ART.md`, `docs/AUDIO.md`
- Tests: `assets.test.ts` (29 → 30), `lineAudio.assets.test.ts` (47 → 53), `recordingScript.test.ts` (94 → 106)

- [ ] **Step 1:** Confirmar saldo ElevenLabs e orçamento com o responsável (estimativa ~800 cr, teto 1.600 cr; cena a partir de `scene_quiz_16x9.png` ou ref aprovada).
- [ ] **Step 2:** Converter `scene_quiz_16x9.png` via `media-studio/scripts/postprocess_media.sh webp` para `frontend/public/art/scenes/quiz.webp` (`1600×900`, `<= 204.800` B, zero EXIF/XMP/ICC).
- [ ] **Step 3:** Gravar 2 falas de medição no ElevenLabs (`eleven_v4`), validar duração/transcrição, concluir as 10 restantes e processar todas com `scripts/encode-audio.sh ... voice trim` (`-18 LUFS`, `64 kbps` mono, `<= 64 KB`/arquivo, total `<= 4.000.000` B).
- [ ] **Step 4:** Ligar gatilhos em `QuizPanel.tsx` e `features/kairya/`, registrar procedência completa em `docs/ART.md` e `docs/AUDIO.md`, rodar `make check`.

### Task B2: Filme Hero 30s (`16:9` + `9:16`) & Shorts de Missão (`10s`)

**Files:**
- Capture assets (gitignored): capturas reais do KairyaQuest via `npx --yes hyperframes@0.10.43 capture` / Playwright em ambiente de preview local
- Project instances: `media-studio/renders/hero-30s-{16x9,9x16}/` e `mission-short-{16x9,9x16}/`
- Update `docs/MEDIA_PIPELINE.md` (registro de entrega e custos)

- [ ] **Step 1:** Capturar fluxos reais do app em `1440×900` / `1920×1080` e `390×844` (QG, Missões, Flashcards/Simulado, Painel da Kairya — nunca mockups inventados).
- [ ] **Step 2:** Gerar planos faltantes via `gen_video_omni.py` ancorados no visual-mestre aprovado `media-studio/raw/images/kairya_v1_crimson_classic.png` (`V1 Clássico`) usando a arquitetura vencedora do Spike A/B (Braço B padrão + Braço A pontual) e gerar cama musical definitiva `lyria-3.5` (~96 BPM, instrumental).
- [ ] **Step 3:** Instanciar `media-studio/templates/hero-30s-16x9/` e `hero-30s-9x16/`, gerar transcrição Whisper (`--model small --language pt` e `small.en`), ajustar beat-grid (`(60/96)*30 = 18.75` f/beat), rodar `check --json`, `snapshot --review` e `render --quality delivery`.
- [ ] **Step 4:** Pós-processar com `postprocess_media.sh video-master`, validar `ffprobe` (`bt709`, `yuv420p`, `-16 a -14 LUFS`, `<= -1 dBTP`) e aprovar visualmente no Google Chrome.

### Task B3: Evolução Opcional dos Retratos In-App da Kairya

**Files:**
- Modify (se aprovado pelo responsável): `docs/kairya/personagem.md`, `docs/ART.md`, `frontend/public/art/kairya/{portrait,avatar,neutral,listening,thinking,celebrating,concerned}.webp`, `frontend/public/art/trial/weekly-trial.webp`

- [ ] **Step 1:** Submeter ao responsável a comparação entre os retratos atuais in-app (`docs/ART.md` Fase 7) e os novos ativos gerados a partir do visual-mestre aprovado `V1 Clássico` (`media-studio/raw/images/kairya_v1_crimson_classic.png`).
- [ ] **Step 2:** Somente com aprovação explícita, gerar as 6 expressões + `weekly-trial` via Batch API Nano Banana 3 (`$0.0252/img` 2K) ancoradas em `media-studio/raw/images/kairya_v1_crimson_classic.png` (`V1 Clássico`), converter em WebP `<= 200 KB` sem metadados, re-renderizar turntable se aplicável e atualizar `docs/kairya/personagem.md` + `docs/ART.md` no mesmo PR.

---

# FASE C — Escala Batch, QA Mecânico & Caminho Vertex AI

### Task C1: Suporte a Batch API (50% desconto) & Orquestração por Manifesto

**Files:**
- Modify `media-studio/scripts/gen_images.py` (subcomando/flag `--batch` via Gemini Batch API para lotes de 2K)
- Create `media-studio/scripts/run_batch_manifest.py` (orquestrador idempotente que lê manifesto JSON, evita regerar arquivos já aprovados pelo hash SHA-256 e impõe teto máximo de gasto em USD)
- Tests: `tests/unit/test_media_studio_scripts.py` (ou suíte isolada de `media-studio/`, sem chamadas reais à API)

- [ ] **Step 1:** Implementar modo `--batch` em `gen_images.py` (economizando 50% em lotes não urgentes de imagens 2K; documentar que Omni 1.2 Flash não suporta Batch API e usa `--concurrency` controlado).
- [ ] **Step 2:** Implementar `run_batch_manifest.py` com trava de orçamento (`max_budget_usd`) e verificação de integridade SHA-256 antes de chamar a API.
- [ ] **Step 3:** Escrever testes unitários com dublês determinísticos (`monkeypatch`/`subprocess` falso) garantindo cobertura em todas as guardas de orçamento e sanitização.

### Task C2: QA Mecânico Automatizado do Pipeline de Mídia

**Files:**
- Create `media-studio/scripts/qa_media.py`
- Modify `tests/unit/test_sem_franquia.py` (avaliar inclusão de `media-studio/templates` e `media-studio/manifests` na varredura, caso aprovado)

- [ ] **Step 1:** Implementar `qa_media.py` validando automaticamente:
  - Imagens WebP para app: dimensões, `<= 204.800` B, zero `EXIF`/`XMP`/`ICC` (`identify -verbose` / `exiftool` ou parser binário RIFF/WebP);
  - Vídeos master MP4: `ffprobe` confirmando `color_primaries=bt709`, `color_transfer=bt709`, `color_space=bt709`, `pix_fmt=yuv420p`, FPS constante e stream de áudio presente;
  - Loudness de vídeo: filtro `ebur128` confirmando integrado entre `-16.5` e `-13.5 LUFS` e true peak `<= -1.0 dBTP`;
  - Templates HyperFrames: execução em série de `npx --yes hyperframes@0.10.43 check --json` com zero erros.
- [ ] **Step 2:** Integrar execução de `qa_media.py` aos fluxos de revisão antes de cada entrega da Fase B.

### Task C3: Adaptador Vertex AI (Opcional / Enterprise-Ready)

**Files:**
- Modify `docs/MEDIA_PIPELINE.md` (seção de configuração Vertex AI)
- Modify `media-studio/scripts/gen_images.py` e `gen_video_omni.py` (suporte opcional a `--backend vertex --project ... --location ... --gcs-uri gs://...` via SDK `google-genai`)

- [ ] **Step 1:** Adicionar suporte opcional a `genai.Client(vertexai=True, project=..., location=...)` mantendo AI Studio (`gemini-api`) como padrão local.
- [ ] **Step 2:** Documentar IAM mínimo (`roles/aiplatform.user` + escrita em bucket GCS temporário quando `delivery="uri"`), VPC-SC e política de retenção sem treinamento, preservando a separação total em relação ao backend de tutoria da aplicação (`ProvedorGroq` em produção).

---

## Self-Review

- **Cobertura da Spec:** Fase A (documentação global, scripts, 4 templates, Spike A/B pago, manifestos, atualização com resultados reais e gate `make check`), Fase B (Task 18 P-fase12-1, Hero 30s 16:9/9:16, evolução opcional de retratos), Fase C (Batch API, QA mecânico `ffprobe`/LUFS/RIFF, opção Vertex AI).
- **Segurança & Gate:** zero credenciais no código, zero menções externas, zero edição em `docs/HANDOFF.md`, paridade `ruff`/`mypy`/`make check`.
