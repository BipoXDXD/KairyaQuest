# 2026-12-17 — Fase C do Pipeline de Mídia: Batch API, `qa_media.py` e Vertex AI (`wt/fase-c-midia`)

## Objetivo

Concluir a Fase C do [plano de pipeline de mídia e vídeo](../superpowers/plans/2026-12-14-midia-video-pipeline-plan.md), entregando:
1. **Batch API (50% de desconto) e orquestração idempotente por manifesto:** suporte a `--batch` em `media-studio/scripts/gen_images.py` e novo orquestrador `media-studio/scripts/run_batch_manifest.py` com verificação de integridade por **SHA-256**, trava pré-execução `max_budget_usd` e controle de concorrência para vídeos Omni.
2. **QA mecânico automatizado (`media-studio/scripts/qa_media.py`):** CLI sob demanda para auditar WebPs (parser RIFF/WebP puro sem exigir `exiftool`/`magick`), vídeos MP4 Rec.709/LUFS (`ffprobe` + `ebur128`) e templates HyperFrames em série com remoção garantida de `.hyperframes/`.
3. **Suporte oficial a Vertex AI (`--backend vertex`):** integrado a `gen_images.py`, `gen_video_omni.py` e `run_batch_manifest.py` via HTTP REST (`v1beta1/interactions`) e token OAuth2 (`gcloud`), preservando `uv.lock` sem novas dependências e a separação total do backend de tutoria em produção (`ProvedorGroq` em Groq Free).
4. **Guardas de qualidade no repositório:** inclusão dos 5 scripts Python de `media-studio/scripts/` no `mypy --strict` do `Makefile` (`check-api`) e ampliação de `tests/unit/test_sem_franquia.py` para varrer os arquivos versionados de `media-studio/`.

## Revisão-base

- `main` em `44932334` (PR `#280`, Turntable 3D Cycles Metal + Fase B.3). Nenhuma alteração em `src/kairyaquest/`, `pyproject.toml`, `uv.lock`, migrations (`0026`), frontend ou provedor Groq Free em produção.

## Decisões (e por quê)

1. **HTTP REST com stdlib Python 3.14 + `gcloud auth print-access-token` (zero nova dependência no `uv.lock`):**
   os scripts de `media-studio/` são ferramentas editoriais offline e não devem adicionar `google-genai` ou pacotes extras ao ambiente/contêiner da API de produção. Toda comunicação Batch API e Vertex AI usa `urllib.request` com allowlist HTTPS, remoção de credenciais em redirect cross-host, timeouts explícitos e sanitização de segredos em erros.
2. **Módulo compartilhado `media_common.py` e travas anti-TOCTOU:**
   extraiu-se a base comum (manifesto atômico via `NamedTemporaryFile` + `os.replace`, `loads_strict_json` rejeitando `NaN`/`Infinity`, `validate_budget_cap`, reserva de orçamento `check_and_reserve_budget` com lock por manifesto, `sha256_file`, `validate_model_name`, `validate_resource_name`, `validate_gcs_uri`, `safe_cli_path` e `save_vertex_output_to_path` sem reler arquivos GCS inteiros em RAM).
3. **Calibração real do `qa_media.py` nos ativos existentes:**
   - WebP: `--max-width 1600`, `--max-height 2400` (acomoda `trial/weekly-trial.webp` `1600×2133` aprovado na Fase B.2 bloqueando 4K), `--max-bytes 204800`, zero chunks `EXIF`/`XMP `/`ICCP` e flags `VP8X`.
   - Vídeo: `-17.0` a `-13.5 LUFS` e True Peak `<= -1.0 dBTP` (absorve a variação natural `-16.8` a `-16.4 LUFS` do `loudnorm -16` single-pass nos 8 masters aprovados da Fase B.3), saída JSON estrita (`allow_nan=False`).
   - Templates: execução serial de `npx --yes hyperframes@0.10.43 check --json --strict` com limpeza obrigatória de `.hyperframes/` em `try/finally`, falhando explicitamente se o cache persistir.
4. **Cobertura de `mypy --strict` e `test_sem_franquia.py`:**
   todos os scripts Python de `media-studio/scripts/` entram no `mypy --strict` em `Makefile` e `docs/QUALITY.md`, e os arquivos versionados de `media-studio/` (`scripts/`, `templates/`, `manifests/`, `README.md`) passam a ser varridos em `tests/unit/test_sem_franquia.py` (ignorando `.hyperframes` e `node_modules`).

## Alterações principais

- **Scripts de mídia (`media-studio/scripts/`):**
  - `media_common.py` (criado): utilitários comuns, validações de segurança e escrita atômica de manifesto.
  - `gen_images.py` (atualizado): `--batch` (50% desc., `run_batch_image_jobs` com tratamento de falha parcial por item), `--backend vertex` (`delivery="uri"` com `--gcs-uri`) e `sha256` nos registros.
  - `gen_video_omni.py` (atualizado): `--backend vertex` (`background=True` + polling, `--gcs-uri`), `safe_cli_path` + timeouts e `sha256` nos registros.
  - `run_batch_manifest.py` (criado): orquestrador idempotente por SHA-256, trava pré-execução `max_budget_usd`, agrupamento Batch de imagens, recusa explícita de `batch=true` em vídeo Omni e `--concurrency 1..3`.
  - `qa_media.py` (criado): auditoria CLI (`webp`, `video`, `templates`, `all`, `--json`).
- **Testes e gate:**
  - `tests/unit/test_media_studio_scripts.py` (criado): testes unitários determinísticos com dublês (zero chamada paga/real).
  - `tests/unit/test_qa_media.py` (criado): testes unitários com WebPs binários sintéticos e dublês de `ffprobe`/`ffmpeg`/`npx`.
  - `tests/unit/test_sem_franquia.py` (atualizado): varredura dos arquivos versionados de `media-studio/`.
  - `Makefile` e `docs/QUALITY.md` (atualizados): `media-studio/scripts/*.py` no `mypy --strict` do `check-api`.
- **Documentação:**
  - `docs/MEDIA_PIPELINE.md` (seção 7 — Fase C, Batch, `qa_media.py` e configuração enterprise Vertex AI/IAM/VPC-SC) e `media-studio/README.md`.
- **Segurança npm (`check-supply-chain-npm`):**
  - `frontend/package.json` e `frontend/package-lock.json`: atualização cirúrgica `vite` `8.3.3` → `8.3.8` (`~8.3.7`) corrigindo `CVE-2026-140097` (`GHSA-p4f5-76q4-ffq7`, CRITICAL) e preservando o backport vendorizado de `picomatch 4.0.7`.

## Comandos e resultados

- **Custos de API paga:** `$0,00` (nenhuma chamada real à API Gemini, Vertex AI ou ElevenLabs; toda a validação usa dublês determinísticos e ativos locais existentes).
- **Validação real do `qa_media.py` nos ativos locais:**
  - `uv run python media-studio/scripts/qa_media.py webp frontend/public/art`: `31 aprovado(s), 0 falha(s)`.
  - `uv run python media-studio/scripts/qa_media.py video media-studio/renders/final`: `8 aprovado(s), 0 falha(s)`.
  - `uv run python media-studio/scripts/qa_media.py templates media-studio/templates`: `4 aprovado(s), 0 falha(s)` (zero diretórios `.hyperframes/` remanescentes).
- **Testes direcionados:**
  - `TMPDIR=/tmp uv run pytest tests/unit/test_media_studio_scripts.py tests/unit/test_qa_media.py tests/unit/test_sem_franquia.py -v`: `108 passed` (`1.14s`).
  - `docker build -f docker/web.Dockerfile`: aprovado (`41.1s`, imagem temporária removida).
- **Revisão independente (`/code-review` e `/security-review`):** após a 1ª rodada, todos os achados (2 BLOCKERs: `gitleaks` em literais sintéticos de teste e bypass de orçamento via `NaN`/`Infinity`; 9 MAJORs: traversal em URL/`gs://`, remoção de credenciais em redirect cross-host, porta HTTPS, flag/protocol injection + timeouts em `subprocess.run`, sanitização JSON, TOCTOU + `NamedTemporaryFile` no manifesto, isolamento de falha parcial em Batch, `upload_file_uri` com URL HTTPS, `delivery="uri"` + gravação GCS sem reler em RAM e JSON estrito `allow_nan=False` em `qa_media.py`; além dos MINORs 1–8) foram corrigidos e revalidados com parecer **APROVADO**.
- **Gate completo (`TMPDIR=/tmp make check`, `31m52s`):** `exit 0`, zero `skip` — `check-handoff` ok, `check-supply-chain-npm` ok (`vite 8.3.8`, zero HIGH/CRITICAL), `check-web` (`291` arquivos / `5847 passed`, cobertura `100%`), `check-api` (`uv lock --check`, `ruff`, `mypy --strict` `505` arquivos, `pytest` `5879 passed, 56 subtests passed`, cobertura `100%`), `check-proxy` (`41 tests` ok), `check-e2e` (`436 passed` em `16.1m`), `check-secrets` (`gitleaks dir .` `78,69 MB`, `no leaks found`) e `check-wheel` (`6` prompts presentes no wheel).

## Pendências

- **Verba nova da Groq (`P-fase10-1` restante e divisão de missão):** apenas com autorização explícita do responsável.
- **Consolidação de handoffs (`docs/HANDOFF.md`):** PR próprio para consolidar `#277`–`#281` quando desejado.
