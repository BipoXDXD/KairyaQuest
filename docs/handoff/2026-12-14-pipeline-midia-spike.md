# 2026-12-14 — Pipeline de Mídia, Vídeo e Spike A/B (`wt/pipeline-midia-spike`)

## Objetivo

Estruturar o pipeline completo de criação e edição de mídia e vídeo do KairyaQuest (`media-studio/` + templates editáveis `HyperFrames 0.10.43` + pós-processamento `FFmpeg` Rec.709 / WebP), registrar a nova direção visual e vocal original da Kairya e executar o Spike A/B controlado (áudio/lip-sync nativo no `gemini-omni-1.2-flash` vs clipe mudo dublado com `ElevenLabs` + trilha `lyria-3.5`) para validar qualidade, consistência e custo real antes da Fase B.

## Revisão-base

- `main` em `ca459974` (PR `#276`, consolidação de handoffs). Nenhuma alteração de schema de banco, endpoints da API ou bundle de produção `frontend/public/`.

## Decisões (e por quê)

1. **Workspace `media-studio/` isolado e saídas pesadas gitignored:**
   scripts, manifestos e templates editáveis ficam versionados em `media-studio/`, enquanto `raw/`, `out/`, `renders/`, `.hyperframes/` e `node_modules/` ficam no `.gitignore` para não inflar o repositório com binários intermediários. Ativos para o app só entram em `frontend/public/` na Fase B após aprovação explícita e pós-processamento (`cwebp -metadata none <= 200 KB` e `encode-audio.sh <= 64 KB`).
2. **Montagem modular (`HyperFrames 0.10.43`) em vez de extensão até 30s no Omni:**
   gerar planos curtos de 4–6s em 1080p SDR e montar em código HTML/GSAP editável reduz o custo de *rerolls*, permite misturar UI real do KairyaQuest sem texto inventado, garante ritmo *Calm-Sharp / Premium Dojo* e mantém sincronia exata entre voz, trilha e legendas.
3. **Invocação explícita `npx --yes hyperframes@0.10.43`:**
   o `plugin.json` local do plugin HyperFrames declara `"version": "1.0.0"` (inexistente no npm); fixar `0.10.43` evita falha de resolução em terminal/CI.
4. **Recomposição dedicada `9:16` e entrega Rec.709 SDR (`bt709`):**
   clipes e templates verticais são recompostos na zona segura `y=288..1248, x=120..888` (fonte `>= 28 px`) e nunca recortados de `16:9`. Masters de vídeo recebem tags explícitas `bt709` + `yuv420p` + `+faststart` + `-16 LUFS` e são aprovados via Chrome e `ffprobe` (evitando o bug de gama ~1.96 do QuickTime).
5. **Preservação da tutoria em Groq Free (`openai/gpt-oss-20b`):**
   o pipeline de mídia opera exclusivamente fora da API de runtime; nenhuma chave Gemini ou ElevenLabs entra no backend de produção ou no `.env.example` do app.

## Alterações principais

- **Documentação global e do projeto:**
  - `~/.claude/knowledge/media-video-pipeline.md` (guia global reutilizável: AI Studio vs Vertex AI, Nano Banana 3, Omni 1.2 Flash, ElevenLabs/Gemini TTS/Lyria 3.5, HyperFrames 0.10.43, Motion Design, Shot Composition, Beat-Sync, Color Management e receitas FFmpeg).
  - `docs/MEDIA_PIPELINE.md` (especificação operacional vigente no repositório, visual-mestre **`V1 Clássico`** aprovado em `kairya_v1_crimson_classic.png`, resultados completos e veredito do Spike A/B).
  - `docs/superpowers/specs/2026-12-14-midia-video-pipeline-design.md` e `docs/superpowers/plans/2026-12-14-midia-video-pipeline-plan.md` (design e plano completo das Fases A, B e C).
  - Este handoff (`docs/handoff/2026-12-14-pipeline-midia-spike.md`).
- **Estúdio de mídia, scripts e manifesto:**
  - `.gitignore` (ignora `media-studio/raw/`, `media-studio/out/`, `media-studio/renders/`, `media-studio/.hyperframes/` e `media-studio/node_modules/`).
  - `media-studio/README.md`, `media-studio/scripts/gen_images.py`, `media-studio/scripts/gen_video_omni.py`, `media-studio/scripts/postprocess_media.sh` (`webp`, `video-master`, `video-web`, `normalize-video-audio`, `contact-sheet`) e `media-studio/manifests/spike-ab.json`.
- **Templates HyperFrames 0.10.43 (`media-studio/templates/`) & correção cirúrgica de E2E:**
  - `shared/fonts/` (cópia das fontes `.woff2` `Alegreya` e `Alegreya Sans` e licenças OFL de `frontend/public/fonts/`).
  - `hero-30s-16x9/`, `hero-30s-9x16/`, `mission-short-16x9/` e `mission-short-9x16/` (parametrizados por variáveis, paleta `tokens.css` + carmim `#8c1d2c`, personalidade *Calm-Sharp / Premium Dojo* e safe zone `9:16`).
  - `frontend/tests/e2e/phase12-quiz.spec.ts` (fix cirúrgico pós-auditoria): seleciona explicitamente `"Esta semana"` em `week-summary` e confirma `aria-pressed="true"` antes de verificar a linha de simulados, corrigindo falha pré-existente da `main` às segundas-feiras quando `src/kairyaquest/modules/progression/weekly.py` (`semana_inicial`) abre em `Semana.PREVIOUS`.

## Comandos e resultados

- **Spike A/B + Audition Visual Gemini API (via `media-studio/manifests/spike-ab.json`):** **`$2,8420`** totais em 20 chamadas concluídas (`14` do Spike A/B = `$2,5396` + `6` gerações 2K da audition visual `V1–V4` = `$0,3024`, mais `1` erro local CLI `20 MB` sem custo; abaixo do teto `US$ 12,00`):
  - `gemini-nano-banana-3` (11 imagens 2K PNG: `5` do Spike base + `6` da audition visual `V1–V4`, com aprovação do visual-mestre **`V1 Clássico`** em `media-studio/raw/images/kairya_v1_crimson_classic.png`, `1530×2720`): `$0,5544` (`$0,0504/img`; 5 WebPs base `106.998`–`194.058 B` sem metadados).
  - `lyria-3.5` (1 faixa instrumental `150,05s` MP3 `44,1 kHz` estéreo): `$0,0800`.
  - `gemini-3.8-flash-tts` (4 falas WAV `24 kHz` mono): `$0,0090` (`$0,00225/fala`).
  - `gemini-omni-1.2-flash` (4 clipes `1080p` `24 fps` = `21,14s` medidos: `A1` PT 16:9, `A2` EN 9:16, `B` mudo 16:9, `C` R2V com `clipB_ref3s.mp4` sem bloqueio regional, gerados no benchmark pré-aprovação de `V1 Clássico`): `$2,1986` (`$0,104/s`).
- **ElevenLabs (via coordenador):** `158,0` créditos (`eleven_v4` 4 falas `Kairya PT`/`Kairya EN` + `eleven_ttv_v3` 3 prévias de audition Voice Design contralto PT-BR).
- **HyperFrames `0.10.43` (`check --json --strict`, `snapshot --review`, `render --quality delivery` + `postprocess_media.sh video-master`):**
  - 4 templates aprovados com `0` erros/avisos (`hero-30s-16x9` contraste `34/34`, `hero-30s-9x16` `29/29`, `mission-short-{16x9,9x16}` `13/13` cada).
  - `media-studio/renders/spike-ab-16x9.mp4`: `1920×1080`, `30 fps`, `12,50s`, `14.516.506 B`, `h264` `yuv420p`, `bt709`/`bt709`/`bt709`, `aac 48 kHz stereo`, `-15,2 LUFS`, `-1,5 dBTP`, `0` clipping.
  - `media-studio/renders/spike-ab-9x16.mp4`: `1080×1920`, `30 fps`, `6,00s`, `6.910.266 B`, `h264` `yuv420p`, `bt709`/`bt709`/`bt709`, `aac 48 kHz stereo`, `-16,2 LUFS`, `-1,5 dBTP`, `0` clipping.
- **Verificações rápidas em documentação & limpeza de cache pós-render:** `TMPDIR=/tmp uv run pytest tests/unit/test_sem_franquia.py` (`22 passed`) e ausência de caminhos pessoais absolutos da máquina ou termos proibidos em `docs/MEDIA_PIPELINE.md`, spec, plano e handoff. Após falso positivo `generic-api-key` no `gitleaks dir .` causado por chaves hex de 64 chars em `media-studio/renders/spike-project-{16x9,9x16}/.hyperframes/cache/check.json`, os diretórios `.hyperframes/` em `media-studio/renders/` foram removidos (regra documentada em `docs/MEDIA_PIPELINE.md` e `~/.claude/knowledge/media-video-pipeline.md`) e `TMPDIR=/tmp make check-secrets` revalidou limpo (`181.27 MB`, `no leaks found`).
- **Gate completo (`TMPDIR=/tmp make check`):** aprovado integralmente na worktree após todos os ajustes pós-auditoria (`exit 0`, zero `skip`): `check-handoff` ok, `check-supply-chain-npm` ok, `check-web` (`291` arquivos / `5820 passed`, cobertura `100%`), `check-api` (`uv lock --check`, `ruff`, `mypy --strict` `498` arquivos, `pytest` `5793 passed, 56 subtests passed`, cobertura `100.00%`), `check-proxy` (`41 tests` ok), `check-e2e` (`436 passed` em `desktop 1440x900` e `mobile 390x844`, incluindo `phase12-quiz.spec.ts`), `check-secrets` (`gitleaks dir .` `181.25 MB`, `no leaks found`), `check-wheel` (`6` prompts no wheel) e `test_sem_franquia.py` (`22 passed`).

## Pendências

- **P-pipeline-midia-spike-1:** escuta humana pelo responsável (comparativo `el_kairya_pt_quizStart.mp3`, `el_audition_contralto_pt_{0,1,2}.mp3`, `tts_gemini_quizStart_pt.wav` e `clip_a1_pt_16x9.mp4`), validação do veredito híbrido (Braço B padrão + Braço A pontual) e autorização de orçamento para a Fase B já ancorada no visual-mestre **`V1 Clássico`** (`kairya_v1_crimson_classic.png`) e com ajuste de posição do CTA em `9:16` para não cruzar o peito da personagem.
- **P-pipeline-midia-spike-2:** automação Batch API, suíte QA `qa_media.py` e adaptador opcional Vertex AI planejados para a Fase C.
- **Relacionado:** `P-fase12-1` (Task 18 da Fase 12 — `scenes/quiz.webp` + 12 falas do simulado) segue planejada para execução na Fase B após aprovação.
