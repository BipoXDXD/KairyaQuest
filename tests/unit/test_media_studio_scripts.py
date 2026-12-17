"""Testes unitários dos scripts do media-studio (100% offline/mockados)."""

from __future__ import annotations

import base64
import hashlib
import importlib.util
import io
import json
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from email.message import Message
from pathlib import Path
from typing import Any

import pytest

ROOT = next(p for p in Path(__file__).resolve().parents if (p / ".git").exists())
SCRIPTS_DIR = ROOT / "media-studio" / "scripts"

# Tokens sintéticos de baixa entropia montados dinamicamente (sem disparo de gitleaks)
_FAKE_API_KEY = "AIza" + "0" * 16
_FAKE_API_KEY_ALT = "AIza" + "1" * 16
_FAKE_ACCESS_TOKEN = "ya29." + "a" * 12
_FAKE_ACCESS_TOKEN_ALT = "ya29." + "b" * 12
_FAKE_BEARER_VAL = "tok_" + "0" * 10
_FAKE_HEADER_VAL = "hdr_" + "0" * 10
_FAKE_QUERY_VAL = "qry_" + "0" * 10
_FAKE_ENV_VAL = "env_" + "0" * 10


def _load_script(name: str) -> Any:
    """Carrega módulo de media-studio/scripts garantindo instância única."""
    if str(SCRIPTS_DIR) not in sys.path:
        sys.path.insert(0, str(SCRIPTS_DIR))
    if name in sys.modules:
        return sys.modules[name]
    script_path = SCRIPTS_DIR / f"{name}.py"
    spec = importlib.util.spec_from_file_location(name, script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


media_common = _load_script("media_common")
gen_images = _load_script("gen_images")
gen_video_omni = _load_script("gen_video_omni")
run_batch_manifest = _load_script("run_batch_manifest")


# ---------------------------------------------------------------------------
# media_common
# ---------------------------------------------------------------------------


def test_repo_relative_dentro_e_fora_do_cwd(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workdir = tmp_path / "repo"
    workdir.mkdir()
    inside = workdir / "media-studio" / "raw" / "img.png"
    inside.parent.mkdir(parents=True)
    inside.write_bytes(b"png")

    outside = tmp_path / "segredo-pessoal" / "foto.png"
    outside.parent.mkdir(parents=True)
    outside.write_bytes(b"png")

    monkeypatch.chdir(workdir)
    assert media_common.repo_relative(inside) == "media-studio/raw/img.png"
    rel_outside = media_common.repo_relative(outside)
    assert rel_outside == "foto.png"
    assert "segredo-pessoal" not in rel_outside


def test_sha256_file_multiplos_blocos(tmp_path: Path) -> None:
    payload = b"kairya-media-chunk-" * 10_000
    target = tmp_path / "blob.bin"
    target.write_bytes(payload)
    expected = hashlib.sha256(payload).hexdigest()
    assert media_common.sha256_file(target) == expected


def test_manifesto_atomico_gasto_e_sanitizacao(tmp_path: Path) -> None:
    manifest_path = tmp_path / "state.json"
    manifest = media_common.load_manifest(manifest_path, default_budget_cap_usd=9.5)
    assert manifest["budget"]["hard_stop_usd"] == 9.5
    assert media_common.current_spend_usd(manifest) == 0.0

    media_common.append_manifest(
        manifest_path,
        manifest,
        {
            "step_id": "s1",
            "estimated_cost_usd": 0.0252,
            "status": "completed",
        },
    )
    media_common.append_manifest(
        manifest_path,
        manifest,
        {
            "step_id": "s2",
            "estimated_cost_usd": 0.0,
            "status": "failed",
            "error": f"Falha Bearer {_FAKE_ACCESS_TOKEN} e {_FAKE_API_KEY}",
        },
    )

    assert not list(tmp_path.glob(".*.tmp"))
    saved = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert saved["totals"]["call_count"] == 2
    assert saved["totals"]["estimated_cost_usd"] == 0.0252
    err_saved = saved["calls"][1]["error"]
    assert _FAKE_ACCESS_TOKEN not in err_saved
    assert _FAKE_API_KEY not in err_saved
    assert "[REDACTED]" in err_saved


def test_sanitize_secret_text_redige_padroes() -> None:
    raw = (
        f"Authorization: Bearer {_FAKE_BEARER_VAL} "
        f"x-goog-api-key: {_FAKE_HEADER_VAL} "
        f"url=https://x.test?key={_FAKE_QUERY_VAL} "
        f"{_FAKE_API_KEY} "
        f"{_FAKE_ACCESS_TOKEN} "
        f"GEMINI_API_KEY={_FAKE_ENV_VAL}"
    )
    clean = media_common.sanitize_secret_text(raw)
    for leaked in (
        _FAKE_BEARER_VAL,
        _FAKE_HEADER_VAL,
        _FAKE_QUERY_VAL,
        _FAKE_API_KEY,
        _FAKE_ACCESS_TOKEN,
        _FAKE_ENV_VAL,
    ):
        assert leaked not in clean


def test_validate_gcs_uri_valida_e_rejeita() -> None:
    valid = "gs://kairya-media-bucket/outputs/v1"
    assert media_common.validate_gcs_uri(valid) == valid

    for bad in (
        "https://storage.googleapis.com/bucket/a",
        "gs://bucket-only",
        "gs://bucket/",
        "gs://bucket/a/../secret",
        "gs://bucket/com espaco",
        "gs://bucket/ctrl\nchar",
        "gs://INVALID_UPPER/prefix",
    ):
        with pytest.raises(ValueError):
            media_common.validate_gcs_uri(bad)


def test_validate_https_url_anti_ssrf() -> None:
    allowed = (
        "generativelanguage.googleapis.com",
        "*aiplatform.googleapis.com",
    )
    assert (
        media_common.validate_https_url(
            "https://generativelanguage.googleapis.com/v1beta/models",
            allowed,
        )
        == "https://generativelanguage.googleapis.com/v1beta/models"
    )
    assert (
        media_common.validate_https_url(
            "https://aiplatform.googleapis.com/v1beta1/projects/p/locations/global/interactions",
            allowed,
        )
        is not None
    )
    assert (
        media_common.validate_https_url(
            "https://us-central1-aiplatform.googleapis.com/v1beta1/projects/p",
            allowed,
        )
        is not None
    )

    for bad in (
        "http://generativelanguage.googleapis.com/v1beta/models",
        "https://evil.example.com/v1beta/models",
        "https://notaiplatform.googleapis.com/v1beta1/x",
        "https://user:pass@generativelanguage.googleapis.com/v1beta",
        "https://aiplatform.googleapis.com.evil.com/x",
    ):
        with pytest.raises(ValueError):
            media_common.validate_https_url(bad, allowed)


def test_vertex_interactions_base_url_global_regional_e_invalidos() -> None:
    assert media_common.vertex_interactions_base_url("kairya-proj-1", "global") == (
        "https://aiplatform.googleapis.com/v1beta1/projects/"
        "kairya-proj-1/locations/global/interactions"
    )
    assert (
        media_common.vertex_interactions_base_url("kairya-proj-1", "us-central1")
        == "https://us-central1-aiplatform.googleapis.com/v1beta1/projects/"
        "kairya-proj-1/locations/us-central1/interactions"
    )

    for bad_project, bad_loc in (
        ("ab", "global"),
        ("proj/evil", "global"),
        ("proj?q=1", "global"),
        ("kairya-proj-1", "GLOBAL"),
        ("kairya-proj-1", "us-central1/../../x"),
    ):
        with pytest.raises(ValueError):
            media_common.vertex_interactions_base_url(bad_project, bad_loc)


def test_resolve_vertex_access_token_e_api_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GOOGLE_CLOUD_ACCESS_TOKEN", _FAKE_ACCESS_TOKEN)
    assert media_common.resolve_vertex_access_token() == _FAKE_ACCESS_TOKEN

    monkeypatch.delenv("GOOGLE_CLOUD_ACCESS_TOKEN", raising=False)

    def _fake_gcloud(*_args: Any, **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(
            args=["gcloud"],
            returncode=0,
            stdout=f"{_FAKE_ACCESS_TOKEN_ALT}\n",
            stderr="",
        )

    monkeypatch.setattr(media_common.subprocess, "run", _fake_gcloud)
    assert media_common.resolve_vertex_access_token() == _FAKE_ACCESS_TOKEN_ALT

    def _fail_gcloud(*_args: Any, **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(
            args=["gcloud"],
            returncode=1,
            stdout="",
            stderr=f"ERROR Bearer {_FAKE_ACCESS_TOKEN}",
        )

    monkeypatch.setattr(media_common.subprocess, "run", _fail_gcloud)
    with pytest.raises(RuntimeError) as exc_info:
        media_common.resolve_vertex_access_token()
    assert _FAKE_ACCESS_TOKEN not in str(exc_info.value)

    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    with pytest.raises(RuntimeError, match="GEMINI_API_KEY"):
        media_common.resolve_gemini_api_key()
    monkeypatch.setenv("GEMINI_API_KEY", _FAKE_API_KEY)
    assert media_common.resolve_gemini_api_key() == _FAKE_API_KEY


def test_parse_duration_seconds() -> None:
    assert media_common.parse_duration_seconds("15m") == 900.0
    assert media_common.parse_duration_seconds("30s") == 30.0
    assert media_common.parse_duration_seconds("1h") == 3600.0
    assert media_common.parse_duration_seconds("45") == 45.0
    for bad in ("", "0s", "-10s", "5d", "abc"):
        with pytest.raises(ValueError):
            media_common.parse_duration_seconds(bad)


def test_http_json_request_sanitiza_erro_e_bloqueia_redirect(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = media_common._RestrictedRedirectHandler(
        ("generativelanguage.googleapis.com",)
    )
    req = urllib.request.Request(
        "https://generativelanguage.googleapis.com/v1beta/models"
    )
    with pytest.raises(urllib.error.URLError, match="Redirect bloqueado"):
        handler.redirect_request(
            req,
            io.BytesIO(b""),
            302,
            "Found",
            {},
            "https://evil.example.com/steal",
        )

    class _FakeOpener:
        def open(self, *_args: Any, **_kwargs: Any) -> Any:
            raise urllib.error.HTTPError(
                url=f"https://generativelanguage.googleapis.com/v1beta/models?key={_FAKE_API_KEY}",
                code=403,
                msg="Forbidden",
                hdrs=Message(),
                fp=io.BytesIO(f"Denied Bearer {_FAKE_ACCESS_TOKEN}".encode()),
            )

    monkeypatch.setattr(
        media_common,
        "_build_safe_opener",
        lambda _hosts: _FakeOpener(),
    )
    with pytest.raises(RuntimeError) as exc_info:
        media_common.http_json_request(
            "POST",
            "https://generativelanguage.googleapis.com/v1beta/models",
            headers={"x-goog-api-key": _FAKE_API_KEY},
            body={"a": 1},
        )
    msg = str(exc_info.value)
    assert _FAKE_API_KEY not in msg
    assert _FAKE_ACCESS_TOKEN not in msg


# ---------------------------------------------------------------------------
# gen_images
# ---------------------------------------------------------------------------


def test_gen_images_ai_studio_padrao_grava_sha256(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    out_file = tmp_path / "hero.png"
    manifest_file = tmp_path / "manifest.json"
    img_bytes = b"\x89PNG\r\n\x1a\nfake-image"

    def _fake_run(cmd: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        assert cmd[0:2] == ["gemini-api", "image"]
        out_file.write_bytes(img_bytes)
        payload = {
            "status": "completed",
            "response_id": "resp-1",
            "path": str(out_file),
            "mime_type": "image/png",
            "size_bytes": len(img_bytes),
        }
        return subprocess.CompletedProcess(cmd, 0, json.dumps(payload), "")

    monkeypatch.setattr(gen_images.subprocess, "run", _fake_run)
    rc = gen_images.main(
        [
            "--prompt",
            "Dojo ao anoitecer",
            "--out",
            str(out_file),
            "--manifest",
            str(manifest_file),
            "--step-id",
            "hero_v1",
        ]
    )
    assert rc == 0
    rec = json.loads(capsys.readouterr().out)
    assert rec["sha256"] == hashlib.sha256(img_bytes).hexdigest()
    assert rec["estimated_cost_usd"] == 0.0504
    assert rec["provider"] == "ai-studio"

    saved = json.loads(manifest_file.read_text(encoding="utf-8"))
    assert len(saved["calls"]) == 1
    assert saved["calls"][0]["sha256"] == rec["sha256"]


def test_gen_images_rejeita_4k_orcamento_e_grava_erro_manifesto(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    with pytest.raises(SystemExit) as sys_exc:
        gen_images.parse_args(
            [
                "--prompt",
                "teste",
                "--image-size",
                "4K",
                "--out",
                str(tmp_path / "x.png"),
            ]
        )
    assert sys_exc.value.code == 2

    manifest_file = tmp_path / "m.json"
    manifest_file.write_text(
        json.dumps({"calls": [{"estimated_cost_usd": 1.0}]}),
        encoding="utf-8",
    )
    rc_budget = gen_images.main(
        [
            "--prompt",
            "teste",
            "--out",
            str(tmp_path / "o.png"),
            "--manifest",
            str(manifest_file),
            "--budget-cap",
            "1.02",
        ]
    )
    assert rc_budget == 3
    assert "BLOQUEADO" in capsys.readouterr().err

    def _fail_run(cmd: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(
            cmd,
            1,
            "",
            f"Erro x-goog-api-key: {_FAKE_API_KEY_ALT}",
        )

    monkeypatch.setattr(gen_images.subprocess, "run", _fail_run)
    rc_err = gen_images.main(
        [
            "--prompt",
            "teste erro",
            "--out",
            str(tmp_path / "fail.png"),
            "--manifest",
            str(manifest_file),
            "--budget-cap",
            "5.0",
        ]
    )
    assert rc_err == 1
    saved = json.loads(manifest_file.read_text(encoding="utf-8"))
    fail_call = saved["calls"][-1]
    assert fail_call["status"] == "failed"
    assert _FAKE_API_KEY_ALT not in fail_call["error"]


def test_gen_images_batch_rejeita_combinacoes_invalidas(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    rc1 = gen_images.main(
        [
            "--prompt",
            "teste",
            "--batch",
            "--backend",
            "vertex",
            "--project",
            "kairya-proj-1",
            "--out",
            str(tmp_path / "a.png"),
        ]
    )
    assert rc1 == 2
    assert "vertex" in capsys.readouterr().err.lower()

    rc2 = gen_images.main(
        [
            "--prompt",
            "teste",
            "--batch",
            "--previous-interaction-id",
            "prev-123",
            "--out",
            str(tmp_path / "b.png"),
        ]
    )
    assert rc2 == 2
    assert "previous-interaction-id" in capsys.readouterr().err


def test_gen_images_batch_dry_run_no_wait_inline_e_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    # 1. Dry-run sem GEMINI_API_KEY
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    rc_dry = gen_images.main(
        [
            "--prompt",
            "Lanterna quente no dojo",
            "--batch",
            "--dry-run",
            "--step-id",
            "lantern_1",
            "--out",
            str(tmp_path / "lantern.png"),
        ]
    )
    assert rc_dry == 0
    dry_payload = json.loads(capsys.readouterr().out)
    reqs = dry_payload["batch"]["input_config"]["requests"]["requests"]
    assert len(reqs) == 1
    assert reqs[0]["metadata"]["key"] == "lantern_1"

    # 2. --batch-no-wait
    monkeypatch.setenv("GEMINI_API_KEY", _FAKE_API_KEY)
    manifest_path = tmp_path / "batch_manifest.json"

    def _fake_submit(
        method: str,
        url: str,
        headers: dict[str, str],
        body: dict[str, Any] | None = None,
        **_kwargs: Any,
    ) -> dict[str, Any]:
        assert method == "POST"
        assert url.endswith(":batchGenerateContent")
        assert headers["x-goog-api-key"] == _FAKE_API_KEY
        assert body is not None
        return {
            "name": "batches/job-nowait-1",
            "metadata": {"state": "JOB_STATE_PENDING"},
        }

    monkeypatch.setattr(gen_images, "http_json_request", _fake_submit)
    rc_nowait = gen_images.main(
        [
            "--prompt",
            "Cena 1",
            "--batch",
            "--batch-no-wait",
            "--step-id",
            "cena_nowait",
            "--manifest",
            str(manifest_path),
            "--out",
            str(tmp_path / "cena1.png"),
        ]
    )
    assert rc_nowait == 0
    nowait_rec = json.loads(capsys.readouterr().out)
    assert nowait_rec["status"] == "submitted"
    assert nowait_rec["batch_job_name"] == "batches/job-nowait-1"
    assert nowait_rec["pricing_tier"] == "batch"
    assert nowait_rec["estimated_cost_usd"] == 0.0252

    # 3. Polling com resposta inline
    img_inline = b"PNG-INLINE-BATCH-BYTES"
    b64_inline = base64.b64encode(img_inline).decode("ascii")
    calls_inline: list[str] = []

    def _fake_inline_http(
        method: str,
        url: str,
        **_kwargs: Any,
    ) -> dict[str, Any]:
        calls_inline.append(f"{method} {url}")
        if method == "POST":
            return {
                "name": "batches/job-inline-2",
                "metadata": {"state": "JOB_STATE_PENDING"},
            }
        return {
            "name": "batches/job-inline-2",
            "metadata": {"state": "JOB_STATE_SUCCEEDED"},
            "response": {
                "inlinedResponses": {
                    "inlinedResponses": [
                        {
                            "metadata": {"key": "cena_inline"},
                            "response": {
                                "candidates": [
                                    {
                                        "content": {
                                            "parts": [
                                                {
                                                    "inlineData": {
                                                        "mimeType": "image/png",
                                                        "data": b64_inline,
                                                    }
                                                }
                                            ]
                                        }
                                    }
                                ]
                            },
                        }
                    ]
                }
            },
        }

    monkeypatch.setattr(gen_images, "http_json_request", _fake_inline_http)
    out_inline = tmp_path / "inline.png"
    rc_inline = gen_images.main(
        [
            "--prompt",
            "Cena inline",
            "--batch",
            "--batch-poll-interval",
            "0",
            "--step-id",
            "cena_inline",
            "--manifest",
            str(manifest_path),
            "--out",
            str(out_inline),
        ]
    )
    assert rc_inline == 0
    assert out_inline.read_bytes() == img_inline
    inline_rec = json.loads(capsys.readouterr().out)
    assert inline_rec["sha256"] == hashlib.sha256(img_inline).hexdigest()
    assert inline_rec["estimated_cost_usd"] == 0.0252
    assert len(calls_inline) == 2

    # 4. Polling com resposta via dest.fileName (download JSONL)
    img_file = b"PNG-FILE-DOWNLOAD-BATCH"
    b64_file = base64.b64encode(img_file).decode("ascii")

    def _fake_file_http(method: str, _url: str, **_kwargs: Any) -> dict[str, Any]:
        if method == "POST":
            return {"name": "batches/job-file-3", "state": "JOB_STATE_RUNNING"}
        return {
            "name": "batches/job-file-3",
            "state": "JOB_STATE_SUCCEEDED",
            "dest": {"fileName": "files/batch-out-3"},
        }

    jsonl_line = json.dumps(
        {
            "key": "cena_file",
            "response": {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "inlineData": {
                                        "mimeType": "image/png",
                                        "data": b64_file,
                                    }
                                }
                            ]
                        }
                    }
                ]
            },
        }
    ).encode("utf-8")

    monkeypatch.setattr(gen_images, "http_json_request", _fake_file_http)
    monkeypatch.setattr(
        gen_images,
        "http_download_bytes",
        lambda url, **_kw: jsonl_line if "batch-out-3" in url else b"",
    )
    out_file = tmp_path / "from_file.png"
    rc_file = gen_images.main(
        [
            "--prompt",
            "Cena arquivo",
            "--batch",
            "--batch-poll-interval",
            "0",
            "--step-id",
            "cena_file",
            "--manifest",
            str(manifest_path),
            "--out",
            str(out_file),
        ]
    )
    assert rc_file == 0
    assert out_file.read_bytes() == img_file
    file_rec = json.loads(capsys.readouterr().out)
    assert file_rec["sha256"] == hashlib.sha256(img_file).hexdigest()


def test_gen_images_vertex_global_regional_gcs_e_erros(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.delenv("GOOGLE_CLOUD_PROJECT", raising=False)
    monkeypatch.delenv("GCLOUD_PROJECT", raising=False)
    rc_no_proj = gen_images.main(
        [
            "--prompt",
            "Sem projeto",
            "--backend",
            "vertex",
            "--dry-run",
            "--out",
            str(tmp_path / "v.png"),
        ]
    )
    assert rc_no_proj == 2
    assert "--project" in capsys.readouterr().err

    # Dry-run global com gcs-uri
    rc_dry_global = gen_images.main(
        [
            "--prompt",
            "Vertex global",
            "--backend",
            "vertex",
            "--project",
            "kairya-proj-1",
            "--gcs-uri",
            "gs://kairya-bucket/img/out",
            "--dry-run",
            "--out",
            str(tmp_path / "vg.png"),
        ]
    )
    assert rc_dry_global == 0
    dry_g = json.loads(capsys.readouterr().out)
    assert dry_g["endpoint"] == (
        "https://aiplatform.googleapis.com/v1beta1/projects/"
        "kairya-proj-1/locations/global/interactions"
    )
    assert (
        dry_g["payload"]["response_format"]["gcs_uri"] == "gs://kairya-bucket/img/out"
    )

    # Execução real regional mockada
    vertex_bytes = b"VERTEX-IMAGE-DATA"
    b64_v = base64.b64encode(vertex_bytes).decode("ascii")
    manifest_file = tmp_path / "vertex_manifest.json"
    out_v = tmp_path / "v_reg.png"

    monkeypatch.setattr(
        gen_images,
        "resolve_vertex_access_token",
        lambda: _FAKE_ACCESS_TOKEN,
    )

    def _fake_vertex_post(
        method: str,
        url: str,
        headers: dict[str, str],
        body: dict[str, Any] | None = None,
        **_kwargs: Any,
    ) -> dict[str, Any]:
        assert method == "POST"
        assert "us-central1-aiplatform.googleapis.com" in url
        assert headers["Authorization"] == f"Bearer {_FAKE_ACCESS_TOKEN}"
        assert body is not None
        assert body["response_format"]["type"] == "image"
        return {
            "id": "vtx-img-1",
            "status": "completed",
            "outputs": [{"type": "image", "mime_type": "image/png", "data": b64_v}],
        }

    monkeypatch.setattr(gen_images, "http_json_request", _fake_vertex_post)
    rc_v = gen_images.main(
        [
            "--prompt",
            "Vertex regional",
            "--backend",
            "vertex",
            "--project",
            "kairya-proj-1",
            "--location",
            "us-central1",
            "--manifest",
            str(manifest_file),
            "--out",
            str(out_v),
        ]
    )
    assert rc_v == 0
    assert out_v.read_bytes() == vertex_bytes
    rec_v = json.loads(capsys.readouterr().out)
    assert rec_v["provider"] == "vertex-ai"
    assert rec_v["location"] == "us-central1"
    assert rec_v["sha256"] == hashlib.sha256(vertex_bytes).hexdigest()


# ---------------------------------------------------------------------------
# gen_video_omni
# ---------------------------------------------------------------------------


def test_gen_video_omni_ai_studio_padrao_e_validacoes(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    rc_bad_dur = gen_video_omni.main(
        [
            "--prompt",
            "Curto demais",
            "--duration",
            "2",
            "--out",
            str(tmp_path / "short.mp4"),
        ]
    )
    assert rc_bad_dur == 2
    assert "3 e 15" in capsys.readouterr().err

    manifest_file = tmp_path / "vid_manifest.json"
    manifest_file.write_text(
        json.dumps({"calls": [{"estimated_cost_usd": 1.0}]}),
        encoding="utf-8",
    )
    rc_cap = gen_video_omni.main(
        [
            "--prompt",
            "Acima do teto",
            "--duration",
            "5",
            "--resolution",
            "1080p",
            "--manifest",
            str(manifest_file),
            "--budget-cap",
            "1.10",
            "--out",
            str(tmp_path / "cap.mp4"),
        ]
    )
    assert rc_cap == 3
    assert "BLOQUEADO" in capsys.readouterr().err

    out_mp4 = tmp_path / "ok.mp4"
    mp4_bytes = b"\x00\x00\x00\x18ftypmp42fakevideo"

    def _fake_subproc(
        cmd: list[str], **_kwargs: Any
    ) -> subprocess.CompletedProcess[str]:
        if cmd[0] == "gemini-api":
            out_mp4.write_bytes(mp4_bytes)
            return subprocess.CompletedProcess(
                cmd,
                0,
                json.dumps(
                    {
                        "status": "completed",
                        "response_id": "vid-1",
                        "path": str(out_mp4),
                        "mime_type": "video/mp4",
                        "size_bytes": len(mp4_bytes),
                    }
                ),
                "",
            )
        assert cmd[0] == "ffprobe"
        return subprocess.CompletedProcess(
            cmd,
            0,
            json.dumps(
                {
                    "format": {"duration": "4.0", "size": str(len(mp4_bytes))},
                    "streams": [
                        {
                            "codec_type": "video",
                            "codec_name": "h264",
                            "width": 1920,
                            "height": 1080,
                        }
                    ],
                }
            ),
            "",
        )

    monkeypatch.setattr(gen_video_omni.subprocess, "run", _fake_subproc)
    rc_ok = gen_video_omni.main(
        [
            "--prompt",
            "Dojo silencioso",
            "--duration",
            "4",
            "--manifest",
            str(manifest_file),
            "--budget-cap",
            "5.0",
            "--out",
            str(out_mp4),
        ]
    )
    assert rc_ok == 0
    rec = json.loads(capsys.readouterr().out)
    assert rec["sha256"] == hashlib.sha256(mp4_bytes).hexdigest()
    assert rec["provider"] == "ai-studio"
    assert rec["estimated_cost_usd"] == 0.416


def test_gen_video_omni_vertex_dry_run_e_polling(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.delenv("GOOGLE_CLOUD_PROJECT", raising=False)
    monkeypatch.delenv("GCLOUD_PROJECT", raising=False)
    rc_no_proj = gen_video_omni.main(
        [
            "--prompt",
            "Sem projeto",
            "--backend",
            "vertex",
            "--dry-run",
            "--out",
            str(tmp_path / "v.mp4"),
        ]
    )
    assert rc_no_proj == 2

    # Dry-run regional com gcs-uri
    rc_dry = gen_video_omni.main(
        [
            "--prompt",
            "Plano aberto",
            "--backend",
            "vertex",
            "--project",
            "kairya-proj-1",
            "--location",
            "us-central1",
            "--duration",
            "4",
            "--gcs-uri",
            "gs://kairya-bucket/videos/v1",
            "--dry-run",
            "--out",
            str(tmp_path / "dry.mp4"),
        ]
    )
    assert rc_dry == 0
    dry_out = json.loads(capsys.readouterr().out)
    assert "us-central1-aiplatform.googleapis.com" in dry_out["endpoint"]
    assert dry_out["payload"]["background"] is True
    assert dry_out["payload"]["response_format"]["delivery"] == "uri"
    assert (
        dry_out["payload"]["response_format"]["gcs_uri"]
        == "gs://kairya-bucket/videos/v1"
    )

    # Polling real mockado (global)
    mp4_bytes = b"\x00\x00\x00\x20ftypisomvertexmp4"
    b64_mp4 = base64.b64encode(mp4_bytes).decode("ascii")
    manifest_file = tmp_path / "v_vid_manifest.json"
    out_mp4 = tmp_path / "hero_vertex.mp4"
    poll_calls: list[tuple[str, str]] = []

    monkeypatch.setattr(
        gen_video_omni,
        "resolve_vertex_access_token",
        lambda: _FAKE_ACCESS_TOKEN,
    )

    def _fake_vertex_http(
        method: str,
        url: str,
        **_kwargs: Any,
    ) -> dict[str, Any]:
        poll_calls.append((method, url))
        if method == "POST":
            return {"id": "inter-vid-42", "status": "in_progress"}
        assert url.endswith("/interactions/inter-vid-42")
        return {
            "id": "inter-vid-42",
            "status": "completed",
            "outputs": [{"type": "video", "mime_type": "video/mp4", "data": b64_mp4}],
        }

    monkeypatch.setattr(gen_video_omni, "http_json_request", _fake_vertex_http)
    monkeypatch.setattr(
        gen_video_omni,
        "_probe_video",
        lambda _p: {"duration_s": 4.0, "size_bytes": len(mp4_bytes)},
    )

    rc_v = gen_video_omni.main(
        [
            "--prompt",
            "Hero Vertex",
            "--backend",
            "vertex",
            "--project",
            "kairya-proj-1",
            "--location",
            "global",
            "--duration",
            "4",
            "--poll-interval",
            "0",
            "--manifest",
            str(manifest_file),
            "--out",
            str(out_mp4),
        ]
    )
    assert rc_v == 0
    assert len(poll_calls) == 2
    assert out_mp4.read_bytes() == mp4_bytes
    rec = json.loads(capsys.readouterr().out)
    assert rec["provider"] == "vertex-ai"
    assert rec["location"] == "global"
    assert rec["sha256"] == hashlib.sha256(mp4_bytes).hexdigest()
    assert rec["estimated_cost_usd"] == 0.416


# ---------------------------------------------------------------------------
# run_batch_manifest
# ---------------------------------------------------------------------------


def test_orchestrator_skip_idempotente_e_regeracao_por_sha256(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    ok_img = tmp_path / "ok.png"
    ok_img.write_bytes(b"valid-image-bytes")
    ok_sha = hashlib.sha256(b"valid-image-bytes").hexdigest()

    tampered_img = tmp_path / "tampered.png"
    tampered_img.write_bytes(b"modified-bytes")
    old_sha = hashlib.sha256(b"original-bytes").hexdigest()

    missing_img = tmp_path / "missing.png"

    manifest_path = tmp_path / "state.json"
    manifest_path.write_text(
        json.dumps(
            {
                "calls": [
                    {
                        "step_id": "img_ok",
                        "status": "completed",
                        "path": ok_img.name,
                        "sha256": ok_sha,
                        "estimated_cost_usd": 0.0252,
                    },
                    {
                        "step_id": "img_tampered",
                        "status": "completed",
                        "path": tampered_img.name,
                        "sha256": old_sha,
                        "estimated_cost_usd": 0.0252,
                    },
                ]
            }
        ),
        encoding="utf-8",
    )

    plan_path = tmp_path / "plan.json"
    plan_path.write_text(
        json.dumps(
            {
                "max_budget_usd": 5.0,
                "backend": "ai-studio",
                "batch_images": True,
                "items": [
                    {
                        "step_id": "img_ok",
                        "kind": "image",
                        "prompt": "ok",
                        "out": str(ok_img),
                    },
                    {
                        "step_id": "img_tampered",
                        "kind": "image",
                        "prompt": "tampered",
                        "out": str(tampered_img),
                    },
                    {
                        "step_id": "img_missing",
                        "kind": "image",
                        "prompt": "missing",
                        "out": str(missing_img),
                    },
                ],
            }
        ),
        encoding="utf-8",
    )

    batch_calls: list[list[str]] = []

    def _fake_batch_jobs(
        requests: list[Any],
        **_kwargs: Any,
    ) -> dict[str, Any]:
        batch_calls.append([r.step_id for r in requests])
        recs = []
        for req in requests:
            req.out.write_bytes(f"regen-{req.step_id}".encode())
            recs.append(
                {
                    "step_id": req.step_id,
                    "status": "completed",
                    "batch_job_name": "batches/grouped-1",
                    "sha256": media_common.sha256_file(req.out),
                    "estimated_cost_usd": 0.0252,
                }
            )
        return {
            "batch_job_name": "batches/grouped-1",
            "status": "completed",
            "records": recs,
        }

    monkeypatch.setattr(gen_images, "run_batch_image_jobs", _fake_batch_jobs)

    rc = run_batch_manifest.main(
        ["--plan", str(plan_path), "--manifest", str(manifest_path)]
    )
    assert rc == 0
    summary = json.loads(capsys.readouterr().out)
    assert [s["step_id"] for s in summary["skipped"]] == ["img_ok"]
    assert summary["skipped"][0]["status"] == "skipped_verified"
    assert summary["skipped"][0]["estimated_cost_usd"] == 0.0
    # 2 imagens pendentes agrupadas em 1 única chamada Batch API
    assert batch_calls == [["img_tampered", "img_missing"]]
    assert summary["estimated_pending_cost_usd"] == 0.0504
    assert [e["step_id"] for e in summary["executed"]] == [
        "img_tampered",
        "img_missing",
    ]


def test_orchestrator_recusa_batch_em_video_omni(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    plan_path = tmp_path / "bad_video_batch.json"
    plan_path.write_text(
        json.dumps(
            {
                "max_budget_usd": 5.0,
                "items": [
                    {
                        "step_id": "v1",
                        "kind": "video",
                        "prompt": "Video em batch proibido",
                        "out": str(tmp_path / "v1.mp4"),
                        "batch": True,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    rc = run_batch_manifest.main(["--plan", str(plan_path)])
    assert rc == 2
    err = capsys.readouterr().err
    assert "gemini-omni-1.2-flash" in err
    assert "Batch API" in err


def test_orchestrator_bloqueia_por_orcamento_e_suporta_dry_run(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    plan_path = tmp_path / "budget_plan.json"
    plan_path.write_text(
        json.dumps(
            {
                "max_budget_usd": 0.40,
                "items": [
                    {
                        "step_id": "vid_caro",
                        "kind": "video",
                        "prompt": "Video 1080p 5s ($0.52)",
                        "resolution": "1080p",
                        "duration": 5,
                        "out": str(tmp_path / "v.mp4"),
                    }
                ],
            }
        ),
        encoding="utf-8",
    )

    called = False

    def _should_not_run(_argv: list[str]) -> int:
        nonlocal called
        called = True
        return 0

    monkeypatch.setattr(gen_video_omni, "main", _should_not_run)

    rc_dry = run_batch_manifest.main(["--plan", str(plan_path), "--dry-run"])
    assert rc_dry == 0
    dry_summary = json.loads(capsys.readouterr().out)
    assert dry_summary["dry_run"] is True
    assert dry_summary["estimated_pending_cost_usd"] == 0.52
    assert dry_summary["executed"] == []
    assert not called

    rc_block = run_batch_manifest.main(["--plan", str(plan_path)])
    assert rc_block == 3
    assert "BLOQUEADO" in capsys.readouterr().err
    assert not called


def test_orchestrator_videos_concorrencia_2_preserva_manifesto(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    manifest_path = tmp_path / "concurrent_manifest.json"
    plan_path = tmp_path / "concurrent_plan.json"
    v1_out = tmp_path / "v1.mp4"
    v2_out = tmp_path / "v2.mp4"

    plan_path.write_text(
        json.dumps(
            {
                "max_budget_usd": 5.0,
                "items": [
                    {
                        "step_id": "vid_1",
                        "kind": "video",
                        "prompt": "Clipe 1",
                        "duration": 3,
                        "resolution": "720p",
                        "out": str(v1_out),
                    },
                    {
                        "step_id": "vid_2",
                        "kind": "video",
                        "prompt": "Clipe 2",
                        "duration": 3,
                        "resolution": "720p",
                        "out": str(v2_out),
                    },
                ],
            }
        ),
        encoding="utf-8",
    )

    def _fake_video_main(argv: list[str]) -> int:
        parsed = gen_video_omni.parse_args(argv)
        manifest = media_common.load_manifest(parsed.manifest)
        # Simula janela concorrente entre leitura e escrita do manifesto
        time.sleep(0.03)
        parsed.out.write_bytes(f"mp4-{parsed.step_id}".encode())
        media_common.append_manifest(
            parsed.manifest,
            manifest,
            {
                "step_id": parsed.step_id,
                "kind": "video",
                "status": "completed",
                "path": media_common.repo_relative(parsed.out),
                "sha256": media_common.sha256_file(parsed.out),
                "estimated_cost_usd": 0.21,
            },
        )
        return 0

    monkeypatch.setattr(gen_video_omni, "main", _fake_video_main)

    rc = run_batch_manifest.main(
        [
            "--plan",
            str(plan_path),
            "--manifest",
            str(manifest_path),
            "--concurrency",
            "2",
        ]
    )
    assert rc == 0
    summary = json.loads(capsys.readouterr().out)
    assert len(summary["executed"]) == 2
    assert summary["failed"] == []
    assert summary["total_spend_usd"] == 0.42

    saved = json.loads(manifest_path.read_text(encoding="utf-8"))
    step_ids = {c["step_id"] for c in saved["calls"]}
    assert step_ids == {"vid_1", "vid_2"}
    assert saved["totals"]["call_count"] == 2


def test_gen_images_batch_falha_grava_manifesto(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", _FAKE_API_KEY_ALT)
    manifest_path = tmp_path / "fail_batch.json"

    def _fake_fail(method: str, _url: str, **_kwargs: Any) -> dict[str, Any]:
        if method == "POST":
            return {"name": "batches/job-fail-1", "state": "JOB_STATE_PENDING"}
        return {
            "name": "batches/job-fail-1",
            "state": "JOB_STATE_FAILED",
            "error": {"message": f"Quota Bearer {_FAKE_ACCESS_TOKEN_ALT}"},
        }

    monkeypatch.setattr(gen_images, "http_json_request", _fake_fail)
    rc = gen_images.main(
        [
            "--prompt",
            "Vai falhar",
            "--batch",
            "--batch-poll-interval",
            "0",
            "--manifest",
            str(manifest_path),
            "--out",
            str(tmp_path / "f.png"),
        ]
    )
    assert rc == 1
    saved = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert saved["calls"][-1]["status"] == "failed"
    assert saved["calls"][-1]["batch_job_name"] == "batches/job-fail-1"
    assert _FAKE_ACCESS_TOKEN_ALT not in saved["calls"][-1]["error"]


def test_execucao_direta_cli_scripts_dry_run(tmp_path: Path) -> None:
    proc_img = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS_DIR / "gen_images.py"),
            "--prompt",
            "CLI direto batch",
            "--batch",
            "--dry-run",
            "--out",
            str(tmp_path / "cli.png"),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc_img.returncode == 0
    assert "batch" in json.loads(proc_img.stdout)

    proc_vid = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS_DIR / "gen_video_omni.py"),
            "--prompt",
            "CLI direto vertex",
            "--backend",
            "vertex",
            "--project",
            "kairya-proj-1",
            "--dry-run",
            "--out",
            str(tmp_path / "cli.mp4"),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc_vid.returncode == 0
    vid_json = json.loads(proc_vid.stdout)
    assert vid_json["payload"]["background"] is True

    expected_file = tmp_path / "done.png"
    expected_file.write_bytes(b"done-image")
    plan_path = tmp_path / "cli_plan.json"
    plan_path.write_text(
        json.dumps(
            {
                "max_budget_usd": 2.0,
                "items": [
                    {
                        "step_id": "already_done",
                        "kind": "image",
                        "prompt": "ok",
                        "out": str(expected_file),
                        "expected_sha256": hashlib.sha256(b"done-image").hexdigest(),
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    proc_orch = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS_DIR / "run_batch_manifest.py"),
            "--plan",
            str(plan_path),
            "--dry-run",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc_orch.returncode == 0
    orch_json = json.loads(proc_orch.stdout)
    assert len(orch_json["skipped"]) == 1
    assert orch_json["estimated_pending_cost_usd"] == 0.0


# ---------------------------------------------------------------------------
# Regressões de segurança, robustez e concorrência (B2, M1-M8, MINORs)
# ---------------------------------------------------------------------------


def test_b2_orcamento_nan_infinity_negativo_e_manifesto_estrito(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert media_common.validate_budget_cap(1.5) == 1.5
    for bad in (0, -1.0, float("nan"), float("inf"), float("-inf"), True, False):
        with pytest.raises(ValueError):
            media_common.validate_budget_cap(bad)

    for bad_json in (
        '{"max_budget_usd": NaN}',
        '{"max_budget_usd": Infinity}',
        '{"max_budget_usd": -Infinity}',
    ):
        with pytest.raises(ValueError, match="não finita"):
            media_common.loads_strict_json(bad_json, "teste")

    for bad_cost in (float("nan"), float("inf"), -0.5, True, "1.0"):
        with pytest.raises(ValueError):
            media_common.current_spend_usd(
                {"calls": [{"estimated_cost_usd": bad_cost}]}
            )

    bad_manifest = tmp_path / "nan_manifest.json"
    bad_manifest.write_text(
        '{"calls": [{"estimated_cost_usd": NaN}]}', encoding="utf-8"
    )
    with pytest.raises(ValueError):
        media_common.load_manifest(bad_manifest)

    rc_img = gen_images.main(
        [
            "--prompt",
            "teste",
            "--budget-cap",
            "nan",
            "--out",
            str(tmp_path / "x.png"),
        ]
    )
    assert rc_img == 2
    assert "budget-cap" in capsys.readouterr().err

    rc_vid = gen_video_omni.main(
        [
            "--prompt",
            "teste",
            "--budget-cap",
            "inf",
            "--out",
            str(tmp_path / "x.mp4"),
        ]
    )
    assert rc_vid == 2
    assert "budget-cap" in capsys.readouterr().err

    nan_plan = tmp_path / "nan_plan.json"
    nan_plan.write_text('{"max_budget_usd": Infinity, "items": []}', encoding="utf-8")
    rc_plan = run_batch_manifest.main(["--plan", str(nan_plan)])
    assert rc_plan == 2
    assert "plano" in capsys.readouterr().err.lower()


def test_m1_model_resource_traversal_e_gcs_query_fragment(tmp_path: Path) -> None:
    assert media_common.validate_model_name("gemini-nano-banana-3") == (
        "gemini-nano-banana-3"
    )
    assert media_common.validate_model_name("gemini-omni-1.2-flash") == (
        "gemini-omni-1.2-flash"
    )
    for bad_model in (
        "",
        "../evil",
        "models/x",
        "m?key=1",
        "m#frag",
        "a..b",
        "-leading-dash",
    ):
        with pytest.raises(ValueError):
            media_common.validate_model_name(bad_model)

    assert media_common.validate_resource_name("files/abc123", "files/") == (
        "files/abc123"
    )
    assert media_common.validate_resource_name("batches/job-1", "batches/") == (
        "batches/job-1"
    )
    for bad_res in (
        "other/abc",
        "files/",
        "files/../secret",
        "files/a?key=1",
        "files/a#frag",
        "files/com espaco",
        "files/https://evil.test/x",
    ):
        with pytest.raises(ValueError):
            media_common.validate_resource_name(bad_res, "files/")

    for bad_gcs in (
        "gs://kairya-bucket/out?alt=media",
        "gs://kairya-bucket/out#frag",
        "gs://kairya-bucket/a..b/out",
    ):
        with pytest.raises(ValueError):
            media_common.validate_gcs_uri(bad_gcs)

    req_bad_model = gen_images.BatchImageRequest(
        step_id="s1",
        prompt="teste",
        out=tmp_path / "a.png",
        model="../evil/model",
    )
    with pytest.raises(ValueError):
        gen_images.run_batch_image_jobs([req_bad_model], dry_run=True)

    req_bad_file = gen_images.BatchImageRequest(
        step_id="s2",
        prompt="teste",
        out=tmp_path / "b.png",
        inputs=("files/../../secret?x=1",),
    )
    with pytest.raises(ValueError):
        gen_images.run_batch_image_jobs([req_bad_file], dry_run=True)


def test_m2_redirect_cross_host_remove_credenciais_e_valida_porta() -> None:
    allowed = (
        "aiplatform.googleapis.com",
        "storage.googleapis.com",
    )
    assert (
        media_common.validate_https_url(
            "https://storage.googleapis.com:443/bucket/obj",
            allowed,
        )
        == "https://storage.googleapis.com:443/bucket/obj"
    )
    for bad_port_url in (
        "https://storage.googleapis.com:8443/a",
        "https://storage.googleapis.com:80/a",
        "https://storage.googleapis.com:abc/a",
    ):
        with pytest.raises(ValueError):
            media_common.validate_https_url(bad_port_url, allowed)

    handler = media_common._RestrictedRedirectHandler(allowed)
    req = urllib.request.Request(
        "https://aiplatform.googleapis.com/v1beta1/resource",
        headers={
            "Authorization": f"Bearer {_FAKE_ACCESS_TOKEN}",
            "x-goog-api-key": _FAKE_API_KEY,
            "Cookie": "sid=abc",
            "Accept": "application/octet-stream",
        },
    )
    redirected = handler.redirect_request(
        req,
        io.BytesIO(b""),
        302,
        "Found",
        {},
        "https://storage.googleapis.com/bucket/media.mp4",
    )
    assert redirected is not None
    all_keys_lower = {
        k.lower()
        for k in list(redirected.headers.keys())
        + list(redirected.unredirected_hdrs.keys())
    }
    assert "authorization" not in all_keys_lower
    assert "x-goog-api-key" not in all_keys_lower
    assert "cookie" not in all_keys_lower
    assert "accept" in all_keys_lower


def test_m3_prompt_comecando_com_hifen_usa_separador_e_safe_cli_path(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ref_img = tmp_path / "-weird-input.png"
    ref_img.write_bytes(b"png")
    out_img = tmp_path / "-out.png"
    seen_img_cmds: list[tuple[list[str], float | None]] = []

    def _fake_img_run(
        cmd: list[str], **kwargs: Any
    ) -> subprocess.CompletedProcess[str]:
        seen_img_cmds.append((cmd, kwargs.get("timeout")))
        out_img.write_bytes(b"img-data")
        return subprocess.CompletedProcess(
            cmd,
            0,
            json.dumps({"status": "completed", "path": str(out_img)}),
            "",
        )

    monkeypatch.setattr(gen_images.subprocess, "run", _fake_img_run)
    rc_img = gen_images.main(
        [
            "--prompt=-prompt-flag-injection",
            "-i",
            str(ref_img),
            "--out",
            str(out_img),
        ]
    )
    assert rc_img == 0
    img_cmd, img_timeout = seen_img_cmds[0]
    assert img_cmd[-2:] == ["--", "-prompt-flag-injection"]
    assert img_timeout is not None and img_timeout > 0
    out_idx = img_cmd.index("--out") + 1
    in_idx = img_cmd.index("-i") + 1
    assert img_cmd[out_idx].startswith("/")
    assert img_cmd[in_idx].startswith("/")

    out_vid = tmp_path / "-out.mp4"
    seen_vid_cmds: list[tuple[list[str], float | None]] = []

    def _fake_vid_run(
        cmd: list[str], **kwargs: Any
    ) -> subprocess.CompletedProcess[str]:
        seen_vid_cmds.append((cmd, kwargs.get("timeout")))
        if cmd[0] == "gemini-api":
            out_vid.write_bytes(b"mp4-data")
            return subprocess.CompletedProcess(
                cmd,
                0,
                json.dumps({"status": "completed", "path": str(out_vid)}),
                "",
            )
        return subprocess.CompletedProcess(
            cmd,
            0,
            json.dumps({"format": {"duration": "3.0", "size": "8"}, "streams": []}),
            "",
        )

    monkeypatch.setattr(gen_video_omni.subprocess, "run", _fake_vid_run)
    rc_vid = gen_video_omni.main(
        [
            "--prompt=-video-flag-injection",
            "--duration",
            "3",
            "--out",
            str(out_vid),
        ]
    )
    assert rc_vid == 0
    vid_cmd, vid_timeout = seen_vid_cmds[0]
    assert vid_cmd[-2:] == ["--", "-video-flag-injection"]
    assert vid_timeout is not None and vid_timeout > 0
    ffprobe_cmd, ffprobe_timeout = seen_vid_cmds[1]
    assert ffprobe_cmd[0] == "ffprobe"
    assert ffprobe_cmd[-1].startswith("/")
    assert ffprobe_timeout == 60.0


def test_m4_sanitize_secret_text_json_com_aspas() -> None:
    payload = json.dumps(
        {
            "x-goog-api-key": _FAKE_HEADER_VAL,
            "GEMINI_API_KEY": _FAKE_API_KEY,
            "GOOGLE_CLOUD_ACCESS_TOKEN": _FAKE_ACCESS_TOKEN,
            "authorization": f"Bearer {_FAKE_BEARER_VAL}",
        }
    )
    clean = media_common.sanitize_secret_text(payload)
    for leaked in (
        _FAKE_HEADER_VAL,
        _FAKE_API_KEY,
        _FAKE_ACCESS_TOKEN,
        _FAKE_BEARER_VAL,
    ):
        assert leaked not in clean
    parsed = json.loads(clean)
    assert parsed["x-goog-api-key"] == "[REDACTED]"
    assert parsed["GEMINI_API_KEY"] == "[REDACTED]"
    assert parsed["GOOGLE_CLOUD_ACCESS_TOKEN"] == "[REDACTED]"
    assert parsed["authorization"] == "[REDACTED]"


def test_m5_toctou_orcamento_em_concorrencia_bloqueia_segunda_thread(
    tmp_path: Path,
) -> None:
    manifest_path = tmp_path / "toctou_manifest.json"
    started = threading.Event()
    release = threading.Event()
    outcomes: list[str] = []
    outcomes_lock = threading.Lock()

    def _worker() -> None:
        try:
            with media_common.check_and_reserve_budget(
                manifest_path,
                estimated_cost_usd=0.60,
                budget_cap_usd=1.00,
                dry_run=False,
            ) as manifest:
                assert manifest is not None
                started.set()
                release.wait(timeout=2.0)
                media_common.append_manifest(
                    manifest_path,
                    manifest,
                    {
                        "step_id": "v_ok",
                        "status": "completed",
                        "estimated_cost_usd": 0.60,
                    },
                )
            with outcomes_lock:
                outcomes.append("ok")
        except media_common.BudgetExceededError:
            with outcomes_lock:
                outcomes.append("blocked")

    t1 = threading.Thread(target=_worker)
    t2 = threading.Thread(target=_worker)
    t1.start()
    assert started.wait(timeout=2.0)
    t2.start()
    t2.join(timeout=2.0)
    release.set()
    t1.join(timeout=2.0)

    assert sorted(outcomes) == ["blocked", "ok"]
    saved = media_common.load_manifest(manifest_path)
    assert media_common.current_spend_usd(saved) == 0.60


def test_m6_falha_parcial_em_lote_batch_preserva_itens_concluidos(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", _FAKE_API_KEY)
    manifest_path = tmp_path / "partial_manifest.json"
    out1 = tmp_path / "item1.png"
    out2 = tmp_path / "item2.png"
    out3 = tmp_path / "item3.png"
    b1 = b"PNG-ITEM-1"
    b3 = b"PNG-ITEM-3"

    def _fake_partial_http(method: str, _url: str, **_kwargs: Any) -> dict[str, Any]:
        if method == "POST":
            return {"name": "batches/job-partial-1", "state": "JOB_STATE_PENDING"}
        return {
            "name": "batches/job-partial-1",
            "state": "JOB_STATE_SUCCEEDED",
            "response": {
                "inlinedResponses": [
                    {
                        "metadata": {"key": "step_1"},
                        "response": {
                            "candidates": [
                                {
                                    "content": {
                                        "parts": [
                                            {
                                                "inlineData": {
                                                    "mimeType": "image/png",
                                                    "data": base64.b64encode(b1).decode(
                                                        "ascii"
                                                    ),
                                                }
                                            }
                                        ]
                                    }
                                }
                            ]
                        },
                    },
                    {
                        "metadata": {"key": "step_2"},
                        "error": {"code": 400, "message": "Safety filter blocked"},
                    },
                    {
                        "metadata": {"key": "step_3"},
                        "response": {
                            "candidates": [
                                {
                                    "content": {
                                        "parts": [
                                            {
                                                "inlineData": {
                                                    "mimeType": "image/png",
                                                    "data": base64.b64encode(b3).decode(
                                                        "ascii"
                                                    ),
                                                }
                                            }
                                        ]
                                    }
                                }
                            ]
                        },
                    },
                ]
            },
        }

    monkeypatch.setattr(gen_images, "http_json_request", _fake_partial_http)

    plan_path = tmp_path / "partial_plan.json"
    plan_path.write_text(
        json.dumps(
            {
                "max_budget_usd": 5.0,
                "backend": "ai-studio",
                "batch_images": True,
                "batch_poll_interval": 0.0,
                "items": [
                    {
                        "step_id": "step_1",
                        "kind": "image",
                        "prompt": "p1",
                        "out": str(out1),
                    },
                    {
                        "step_id": "step_2",
                        "kind": "image",
                        "prompt": "p2",
                        "out": str(out2),
                    },
                    {
                        "step_id": "step_3",
                        "kind": "image",
                        "prompt": "p3",
                        "out": str(out3),
                    },
                ],
            }
        ),
        encoding="utf-8",
    )

    rc = run_batch_manifest.main(
        ["--plan", str(plan_path), "--manifest", str(manifest_path)]
    )
    assert rc == 1
    assert out1.read_bytes() == b1
    assert not out2.exists()
    assert out3.read_bytes() == b3

    summary = json.loads(capsys.readouterr().out)
    assert [e["step_id"] for e in summary["executed"]] == ["step_1", "step_3"]
    assert [f["step_id"] for f in summary["failed"]] == ["step_2"]

    saved = media_common.load_manifest(manifest_path)
    statuses = {c["step_id"]: c["status"] for c in saved["calls"]}
    assert statuses == {
        "step_1": "completed",
        "step_2": "failed",
        "step_3": "completed",
    }
    assert "thinking_level" not in saved["calls"][0]


def test_m7_upload_file_uri_extrai_segmento_de_url_https_completa(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sample = tmp_path / "clip.mp4"
    sample.write_bytes(b"mp4")
    captured_cmds: list[tuple[list[str], float | None]] = []

    def _fake_upload(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        captured_cmds.append((cmd, kwargs.get("timeout")))
        return subprocess.CompletedProcess(
            cmd,
            0,
            json.dumps(
                {"uri": "https://generativelanguage.googleapis.com/v1beta/files/xyz123"}
            ),
            "",
        )

    monkeypatch.setattr(media_common.subprocess, "run", _fake_upload)
    ref = media_common.upload_file_uri(sample)
    assert ref == "files/xyz123"
    assert not ref.startswith("files/https://")
    assert captured_cmds[0][0][3].startswith("/")
    assert captured_cmds[0][1] == 300.0


def test_m8_vertex_gcs_uri_delivery_e_download_sem_reler_ram(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    # 1. Dry-run em gen_images deve incluir delivery="uri" com --gcs-uri
    rc_dry = gen_images.main(
        [
            "--prompt",
            "Vertex gcs delivery",
            "--backend",
            "vertex",
            "--project",
            "kairya-proj-1",
            "--gcs-uri",
            "gs://kairya-bucket/img/out",
            "--dry-run",
            "--out",
            str(tmp_path / "vg.png"),
        ]
    )
    assert rc_dry == 0
    dry_out = json.loads(capsys.readouterr().out)
    assert dry_out["payload"]["response_format"]["delivery"] == "uri"
    assert (
        dry_out["payload"]["response_format"]["gcs_uri"] == "gs://kairya-bucket/img/out"
    )

    # 2. save_vertex_output_to_path com gs:// usa gcloud storage cp sem reler RAM
    out_file = tmp_path / "gcs_image.png"
    gcloud_calls: list[tuple[list[str], float | None]] = []

    def _fake_gcloud_cp(
        cmd: list[str], **kwargs: Any
    ) -> subprocess.CompletedProcess[str]:
        gcloud_calls.append((cmd, kwargs.get("timeout")))
        Path(cmd[-1]).write_bytes(b"STREAMED-GCS-CONTENT")
        return subprocess.CompletedProcess(cmd, 0, "", "")

    def _forbid_read_bytes(self: Path) -> bytes:
        raise AssertionError("Não deve ler arquivo GCS inteiro para RAM via read_bytes")

    monkeypatch.setattr(media_common.subprocess, "run", _fake_gcloud_cp)
    monkeypatch.setattr(Path, "read_bytes", _forbid_read_bytes)

    saved = media_common.save_vertex_output_to_path(
        {"uri": "gs://kairya-bucket/img/out.png"},
        out_file,
        headers={"Authorization": f"Bearer {_FAKE_ACCESS_TOKEN}"},
        allowed_hosts=media_common.VERTEX_ALLOWED_HOSTS,
    )
    assert saved == out_file
    assert gcloud_calls[0][0][:4] == ["gcloud", "storage", "cp", "--"]
    assert gcloud_calls[0][0][4] == "gs://kairya-bucket/img/out.png"
    assert gcloud_calls[0][0][5].startswith("/")
    assert gcloud_calls[0][1] == 300.0
    assert media_common.sha256_file(out_file) == (
        hashlib.sha256(b"STREAMED-GCS-CONTENT").hexdigest()
    )


def test_minors_json_invalido_output_path_poll_interval_e_parsed_plan(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    # MINOR 1: gen_images trata extract_json_payload inválido retornando exit 1
    monkeypatch.setattr(
        gen_images.subprocess,
        "run",
        lambda cmd, **_kw: subprocess.CompletedProcess(cmd, 0, "not-json", ""),
    )
    rc_bad_json = gen_images.main(
        ["--prompt", "teste", "--out", str(tmp_path / "bad.png")]
    )
    assert rc_bad_json == 1
    assert "não-JSON" in capsys.readouterr().err

    # MINOR 2: validate_poll_interval e parse_duration_seconds
    for bad_poll in (-1.0, float("nan"), float("inf"), True):
        with pytest.raises(ValueError):
            media_common.validate_poll_interval(bad_poll)

    # MINOR 4: resolve_cli_output_path ignora path divergente ou vazio
    expected = tmp_path / "expected.png"
    assert media_common.resolve_cli_output_path({"path": ""}, expected) == expected
    assert media_common.resolve_cli_output_path({"path": "   "}, expected) == expected
    assert (
        media_common.resolve_cli_output_path(
            {"path": str(tmp_path / "other.png")}, expected
        )
        == expected
    )
    assert (
        media_common.resolve_cli_output_path({"path": str(expected)}, expected)
        == expected
    )

    # ParsedPlan dataclass
    parsed = run_batch_manifest._parse_plan(
        {
            "max_budget_usd": 3.0,
            "items": [
                {
                    "step_id": "s1",
                    "kind": "image",
                    "prompt": "p",
                    "out": str(tmp_path / "p.png"),
                }
            ],
        },
        cli_max_budget=None,
    )
    assert isinstance(parsed, run_batch_manifest.ParsedPlan)
    assert parsed.max_budget_usd == 3.0
    assert len(parsed.items) == 1
