# 2026-12-14 — Fase B.2: Retratos e Cena da Kairya no Visual `V1 Clássico` (`wt/fase-b2-retratos-kairya-v1`)

## Objetivo

Atualizar os 8 arquivos WebP 2D da personagem Kairya no app (`kairya/{portrait,avatar,neutral,listening,thinking,celebrating,concerned}.webp` e `trial/weekly-trial.webp`) para o visual-mestre aprovado **`V1 Clássico`** (`docs/MEDIA_PIPELINE.md` §1.1), padronizar todas as 5 expressões em `864×1152` (`3:4` exato) e alinhar `faceArt.ts`, textos alternativos (`kairya.face.*`), `docs/kairya/personagem.md`, `docs/ART.md` e testes com 100% de cobertura.

## Revisão-base

- `main` em `d7dc9b20` (PR `#278`, Fase B.1 — mídia do simulado `P-fase12-1`). Nenhuma alteração em backend Python, schema de banco, contratos HTTP ou turntable 3D (`kairya/turntable.{webm,webp}` mantido para PR separado).

## Decisões (e por quê)

1. **Geração Standard iterativa em 2 checkpoints visuais (`gemini-nano-banana-3`, `2K High`, `3:4`):**
   primeiro gerou-se `kairya_portrait.png` ancorado em `kairya_v1_crimson_classic.png` + `scenes/hq.webp` (aprovado no Checkpoint #1 junto ao recorte `avatar`), e depois derivaram-se as 4 expressões restantes (`listening`, `thinking`, `celebrating`, `concerned`) e `weekly_trial` diretamente do `portrait` aprovado (aprovadas no Checkpoint #2). O próprio `portrait` serviu como `neutral` (broche fosco sem brilho), economizando 1 geração e garantindo câmera/rosto pixel-locked entre humores.
2. **Padronização `864×1152` (`3:4`) em `faceArt.ts`:**
   antes, 4 expressões eram `864×1184` e `celebrating` era `864×1152`. Padronizar todas em `864×1152` elimina o override especial em `faceArt.ts` e evita salto de altura no painel da Kairya.
3. **Fidelidade dos textos `alt` (`kairya.face.*`) e da bíblia (`docs/kairya/personagem.md`):**
   removida a referência obsoleta a "grampo de jade" / "jade clip" em `kairya.face.thinking` (substituída pela nova pose com a mão sob o queixo) e atualizada `kairya.face.concerned` + `personagem.md` §3/§5/§6 para refletir o visual `V1 Clássico`, mantendo 100% de originalidade (`test_sem_franquia.py`).
4. **Turntable 3D fora deste PR:**
   `kairya/turntable.webm` e `kairya/turntable.webp` permanecem na versão F3/#208 para manter o PR B.2 enxuto e sem custo adicional de malha 3D.

## Alterações principais

- **Ativos WebP (`<= 204.800` B, chunk único `VP8 `, zero `EXIF`/`XMP`/`ICC`):**
  - `frontend/public/art/kairya/portrait.webp` (`864×1152`, `134.940` B, `q=85`).
  - `frontend/public/art/kairya/neutral.webp` (`864×1152`, `134.940` B, `q=85`).
  - `frontend/public/art/kairya/avatar.webp` (`128×160`, `5.466` B, `q=85`, recorte `920×1150` em `+416+170`).
  - `frontend/public/art/kairya/listening.webp` (`864×1152`, `138.628` B, `q=85`).
  - `frontend/public/art/kairya/thinking.webp` (`864×1152`, `132.458` B, `q=85`).
  - `frontend/public/art/kairya/celebrating.webp` (`864×1152`, `136.828` B, `q=85`).
  - `frontend/public/art/kairya/concerned.webp` (`864×1152`, `138.512` B, `q=85`).
  - `frontend/public/art/trial/weekly-trial.webp` (`1600×2133`, `192.120` B, `q=75`).
  - Total de `frontend/public/art/`: `33` arquivos, `3.194.806` bytes.
- **Frontend e testes:**
  - `frontend/src/features/kairya/faceArt.ts` (`LARGE = { width: 864, height: 1152 }`).
  - `frontend/src/shared/i18n/messages/{pt-BR,en}.ts` (`kairya.face.*`).
  - `frontend/src/features/kairya/{faceArt,KairyaFace}.test.ts(x)`, `frontend/src/features/tutoring/TutorPanel.test.tsx`, `frontend/src/test/readSource.test.ts` (`5466` B).
- **Documentação e manifesto:**
  - `docs/kairya/personagem.md`, `docs/ART.md`, `media-studio/manifests/b2-kairya-v1.json` e este handoff.

## Comandos e resultados

- **Gemini API (`gemini-nano-banana-3`, `2K High`, `3:4`, manifesto `media-studio/manifests/b2-kairya-v1.json`):** **`$0,3024`** reais em `6` gerações concluídas (teto aprovado `$1,00`, zero refação).
- **Originalidade (`TMPDIR=/tmp uv run pytest tests/unit/test_sem_franquia.py`):** `22 passed`.
- **Build Docker do frontend (`docker build -f docker/web.Dockerfile`):** aprovado (`35,4s`, imagem temporária removida).
- **E2E focado (`presenca.spec.ts` em `1440×900` e `390×844`):** `6 passed` em `14,0s` (incluindo `axe` em light/dark e viewport do composer).
- **Revisão independente (Code Review + Design Critique + Security Review):** **APROVADA** sem bloqueadores; aplicado o ajuste de precisão em `docs/ART.md` registrando que `neutral.webp` reutiliza a mesma fonte de `portrait.webp`.
- **Gate completo (`TMPDIR=/tmp make check`, `32m22s`):** `exit 0`, zero `skip` — `check-handoff` ok, `check-supply-chain-npm` ok, `check-web` (`291` arquivos / `5847 passed`, cobertura `100%` Statements/Branches/Functions/Lines), `check-api` (`uv lock --check`, `ruff`, `mypy --strict` `498` arquivos, `pytest` `5793 passed, 56 subtests passed`, cobertura `100%`), `check-proxy` (`41 tests` ok), `check-e2e` (`436 passed` em `15,6m`), `check-secrets` (`gitleaks dir .` `77,12 MB`, `no leaks found`) e `check-wheel` (`6` prompts presentes no wheel).

## Pendências

- **Turntable 3D (`kairya/turntable.{webm,webp}`):** regeneração opcional em PR próprio (Hi3D + Blender) a partir do novo `portrait.webp` `V1 Clássico`.
- **Fase B.3:** Filme Hero 30s + Shorts 5–15s (`16:9` e `9:16`).
