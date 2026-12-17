#!/usr/bin/env python3
"""Gera vídeos 1080p via Gemini Omni 1.2 Flash (AI Studio ou Vertex AI) com ffprobe."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

_SCRIPTS_DIR = Path(__file__).resolve().parent
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

from media_common import (  # noqa: E402
    DEFAULT_BUDGET_CAP_USD,
    VERTEX_ALLOWED_HOSTS,
    BudgetExceededError,
    append_manifest,
    check_and_reserve_budget,
    encode_file_base64,
    extract_json_payload,
    guess_mime_type,
    http_json_request,
    is_stdout_suppressed,
    parse_duration_seconds,
    repo_relative,
    resolve_cli_output_path,
    resolve_gcp_project,
    resolve_vertex_access_token,
    safe_cli_path,
    sanitize_secret_text,
    save_vertex_output_to_path,
    sha256_file,
    upload_file_uri,
    validate_budget_cap,
    validate_gcs_uri,
    validate_https_url,
    validate_model_name,
    validate_poll_interval,
    validate_resource_name,
    vertex_interactions_base_url,
)

DEFAULT_MODEL = "gemini-omni-1.2-flash"
RATE_PER_SECOND_USD: dict[str, float] = {
    "360p": 0.023,
    "720p": 0.070,
    "1080p": 0.104,
}
_VIDEO_EXTENSIONS = frozenset({".mp4", ".mov", ".webm"})
_VERTEX_FAILURE_STATUSES = frozenset({"failed", "cancelled", "canceled", "error"})
_VERTEX_SUCCESS_STATUSES = frozenset({"completed", "succeeded"})
_FFPROBE_TIMEOUT_S = 60.0


def estimate_video_cost_usd(resolution: str, duration_s: int | float) -> float:
    """Calcula custo estimado em USD para resolução e duração."""
    rate = RATE_PER_SECOND_USD[resolution]
    return round(rate * float(duration_s), 4)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """Analisa argumentos de linha de comando."""
    parser = argparse.ArgumentParser(
        description=(
            "Gera/estende clipes via gemini-omni-1.2-flash (AI Studio ou Vertex AI)."
        ),
    )
    prompt_group = parser.add_mutually_exclusive_group(required=True)
    prompt_group.add_argument("--prompt", help="Prompt em linguagem natural.")
    prompt_group.add_argument(
        "--prompt-file",
        type=Path,
        help="Arquivo UTF-8 contendo o prompt.",
    )
    parser.add_argument(
        "--backend",
        choices=["ai-studio", "vertex"],
        default="ai-studio",
        help="Backend de geração (padrão: ai-studio).",
    )
    parser.add_argument(
        "--project",
        default=None,
        help="Projeto GCP para --backend vertex (fallback GOOGLE_CLOUD_PROJECT).",
    )
    parser.add_argument(
        "--location",
        default="global",
        help="Região Vertex AI (padrão: global).",
    )
    parser.add_argument(
        "--gcs-uri",
        default=None,
        help="URI gs://<bucket>/<prefix> opcional para entrega no Vertex AI.",
    )
    parser.add_argument(
        "--poll-interval",
        type=float,
        default=5.0,
        help="Intervalo em segundos entre consultas no Vertex AI (padrão: 5.0).",
    )
    parser.add_argument(
        "--model",
        default=DEFAULT_MODEL,
        help=f"Modelo de vídeo (padrão: {DEFAULT_MODEL}).",
    )
    parser.add_argument(
        "--aspect-ratio",
        default="16:9",
        choices=["16:9", "9:16"],
        help="Proporção do vídeo (padrão: 16:9).",
    )
    parser.add_argument(
        "--resolution",
        default="1080p",
        choices=["360p", "720p", "1080p"],
        help="Resolução alvo (padrão: 1080p; 4K fora do escopo do spike).",
    )
    parser.add_argument(
        "--duration",
        type=int,
        default=5,
        help="Duração alvo em segundos (3 a 15; enviada em response_format.duration).",
    )
    parser.add_argument(
        "-i",
        "--input",
        dest="inputs",
        action="append",
        default=[],
        help="Imagem/vídeo local, files/<id> ou gs:// (ordem vinculada ao prompt).",
    )
    parser.add_argument(
        "--upload-videos",
        action="store_true",
        help="Faz upload via `gemini-api files upload --wait` para entradas de vídeo.",
    )
    parser.add_argument(
        "--previous-interaction-id",
        default=None,
        help="ID de interação anterior para extensão/edição.",
    )
    parser.add_argument(
        "--task",
        default=None,
        choices=[
            "text_to_video",
            "image_to_video",
            "reference_to_video",
            "edit",
            "extend",
            "upscale",
        ],
        help="Fallback explícito para generation_config.video_config.task (opcional).",
    )
    parser.add_argument(
        "--poll-timeout",
        default="15m",
        help="Prazo de polling (padrão: 15m).",
    )
    parser.add_argument(
        "--out",
        type=Path,
        required=True,
        help="Caminho do MP4 de saída.",
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        default=None,
        help="Manifesto JSON para checar teto e registrar chamada.",
    )
    parser.add_argument(
        "--step-id",
        default=None,
        help="Identificador lógico da chamada no manifesto.",
    )
    parser.add_argument(
        "--budget-cap",
        type=float,
        default=DEFAULT_BUDGET_CAP_USD,
        help=f"Teto rígido acumulado em USD (padrão: {DEFAULT_BUDGET_CAP_USD:.2f}).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Valida e imprime o JSON da requisição sem chamar a API.",
    )
    return parser.parse_args(argv)


def _probe_video(path: Path) -> dict[str, Any]:
    """Coleta metadados técnicos do MP4 gerado via ffprobe."""
    if not path.is_file():
        return {}
    try:
        proc = subprocess.run(
            [
                "ffprobe",
                "-v",
                "quiet",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                safe_cli_path(path),
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=_FFPROBE_TIMEOUT_S,
        )
    except subprocess.TimeoutExpired:
        return {"ffprobe_error": f"Timeout ({_FFPROBE_TIMEOUT_S:.0f}s) no ffprobe."}
    if proc.returncode != 0:
        return {"ffprobe_error": sanitize_secret_text(proc.stderr.strip())[:300]}
    try:
        info = json.loads(proc.stdout)
    except json.JSONDecodeError:
        return {}
    fmt = info.get("format", {})
    streams = info.get("streams", [])
    video_stream = next(
        (s for s in streams if isinstance(s, dict) and s.get("codec_type") == "video"),
        None,
    )
    audio_stream = next(
        (s for s in streams if isinstance(s, dict) and s.get("codec_type") == "audio"),
        None,
    )
    summary: dict[str, Any] = {
        "duration_s": float(fmt["duration"]) if "duration" in fmt else None,
        "size_bytes": int(fmt["size"]) if "size" in fmt else path.stat().st_size,
        "bit_rate": int(fmt["bit_rate"]) if "bit_rate" in fmt else None,
    }
    if video_stream:
        summary["video"] = {
            "codec": video_stream.get("codec_name"),
            "width": video_stream.get("width"),
            "height": video_stream.get("height"),
            "pix_fmt": video_stream.get("pix_fmt"),
            "r_frame_rate": video_stream.get("r_frame_rate"),
            "color_space": video_stream.get("color_space"),
            "color_primaries": video_stream.get("color_primaries"),
            "color_transfer": video_stream.get("color_transfer"),
        }
    if audio_stream:
        summary["audio"] = {
            "codec": audio_stream.get("codec_name"),
            "sample_rate": audio_stream.get("sample_rate"),
            "channels": audio_stream.get("channels"),
        }
    else:
        summary["audio"] = None
    return summary


def _extract_interaction_id(resp: dict[str, Any]) -> str:
    """Extrai e valida o identificador da interação para polling seguro."""
    raw = resp.get("id") or resp.get("name")
    if not isinstance(raw, str) or not raw.strip():
        raise RuntimeError("Resposta Vertex AI sem identificador de interação.")
    value = raw.strip()
    if "/interactions/" in value:
        value = value.rsplit("/interactions/", 1)[-1]
    if (
        not value
        or "/" in value
        or ".." in value
        or any(ch in value for ch in ("?", "#", " ", "\n", "\r", "\t"))
    ):
        raise RuntimeError(f"Identificador de interação inválido: {raw!r}.")
    return value


def _save_vertex_video_output(
    resp: dict[str, Any],
    token: str,
    out_path: Path,
) -> tuple[Path, str]:
    """Salva MP4 a partir de resposta Vertex AI direto em out_path sem duplicar RAM."""
    outputs = resp.get("outputs")
    if isinstance(outputs, list):
        for item in outputs:
            if not isinstance(item, dict):
                continue
            item_type = str(item.get("type", "")).lower()
            mime = str(item.get("mime_type") or item.get("mimeType") or "video/mp4")
            if item_type and item_type != "video" and not mime.startswith("video/"):
                continue
            if item.get("uri") or item.get("data"):
                saved = save_vertex_output_to_path(
                    item,
                    out_path,
                    headers={"Authorization": f"Bearer {token}"},
                    allowed_hosts=VERTEX_ALLOWED_HOSTS,
                )
                return saved, mime
    raise RuntimeError("Resposta Vertex AI concluída sem vídeo em 'outputs'.")


def _build_failed_video_record(
    *,
    step_id: str,
    model: str,
    provider: str,
    aspect_ratio: str,
    resolution: str,
    duration: int,
    inputs: list[str],
    prompt: str,
    error: str,
    resolved_inputs: list[str] | None = None,
    previous_interaction_id: str | None = None,
    location: str | None = None,
) -> dict[str, Any]:
    """Monta registro de falha de vídeo para o manifesto."""
    rec: dict[str, Any] = {
        "step_id": step_id,
        "kind": "video",
        "provider": provider,
        "model": model,
        "status": "failed",
        "timestamp": datetime.now(UTC).isoformat(),
        "aspect_ratio": aspect_ratio,
        "resolution": resolution,
        "requested_duration_s": duration,
        "inputs": inputs,
        "previous_interaction_id": previous_interaction_id,
        "prompt": prompt,
        "estimated_cost_usd": 0.0,
        "error": sanitize_secret_text(error)[:1200],
    }
    if resolved_inputs is not None:
        rec["resolved_inputs"] = resolved_inputs
    if location is not None:
        rec["location"] = location
    return rec


def _run_vertex_video(
    args: argparse.Namespace,
    prompt: str,
    rate: float,
    manifest: dict[str, Any] | None,
) -> int:
    """Executa geração assíncrona de vídeo via Vertex AI Interactions API."""
    project = resolve_gcp_project(args.project)
    if not project:
        print(
            "Erro: --project (ou GOOGLE_CLOUD_PROJECT/GCLOUD_PROJECT) é obrigatório "
            "com --backend vertex.",
            file=sys.stderr,
        )
        return 2

    try:
        poll_interval = validate_poll_interval(args.poll_interval, "--poll-interval")
        endpoint = vertex_interactions_base_url(project, args.location)
        timeout_s = parse_duration_seconds(args.poll_timeout)
        if args.gcs_uri is not None:
            validate_gcs_uri(args.gcs_uri)
    except ValueError as exc:
        print(f"Erro: {exc}", file=sys.stderr)
        return 2

    input_parts: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
    recorded_inputs: list[str] = []
    for item in args.inputs:
        if item.startswith("gs://"):
            try:
                validate_gcs_uri(item)
            except ValueError as exc:
                print(f"Erro: {exc}", file=sys.stderr)
                return 2
            recorded_inputs.append(item)
            suffix = Path(item).suffix.lower()
            media_type = "video" if suffix in _VIDEO_EXTENSIONS else "image"
            default_mime = "video/mp4" if media_type == "video" else "image/png"
            input_parts.append(
                {
                    "type": media_type,
                    "uri": item,
                    "mime_type": guess_mime_type(Path(item), default_mime),
                }
            )
            continue

        local = Path(item)
        if not local.is_file():
            print(f"Erro: arquivo de entrada ausente: {item}", file=sys.stderr)
            return 2
        recorded_inputs.append(repo_relative(local))
        is_video = local.suffix.lower() in _VIDEO_EXTENSIONS
        media_type = "video" if is_video else "image"
        default_mime = "video/mp4" if is_video else "image/png"
        input_parts.append(
            {
                "type": media_type,
                "mime_type": guess_mime_type(local, default_mime),
                "data": encode_file_base64(local),
            }
        )

    response_format: dict[str, Any] = {
        "type": "video",
        "aspect_ratio": args.aspect_ratio,
        "resolution": args.resolution,
        "duration": f"{args.duration}s",
    }
    if args.gcs_uri is not None:
        response_format["delivery"] = "uri"
        response_format["gcs_uri"] = args.gcs_uri

    payload: dict[str, Any] = {
        "model": args.model,
        "background": True,
        "input": input_parts,
        "response_format": response_format,
    }
    if args.task is not None:
        payload["generation_config"] = {"video_config": {"task": args.task}}
    if args.previous_interaction_id:
        payload["previous_interaction_id"] = args.previous_interaction_id

    if args.dry_run:
        print(
            json.dumps(
                {"endpoint": endpoint, "payload": payload},
                indent=2,
                ensure_ascii=False,
            )
        )
        return 0

    try:
        token = resolve_vertex_access_token()
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        }
        resp = http_json_request(
            "POST",
            endpoint,
            headers=headers,
            body=payload,
            allowed_hosts=VERTEX_ALLOWED_HOSTS,
        )
        interaction_id = _extract_interaction_id(resp)
        poll_url = f"{endpoint}/{interaction_id}"
        validate_https_url(poll_url, VERTEX_ALLOWED_HOSTS)

        deadline = time.monotonic() + timeout_s
        status = str(resp.get("status", "")).lower()
        while status not in _VERTEX_SUCCESS_STATUSES:
            if status in _VERTEX_FAILURE_STATUSES:
                err_detail = sanitize_secret_text(
                    json.dumps(resp.get("error", status), ensure_ascii=False)
                )
                raise RuntimeError(
                    f"Interação Vertex AI {interaction_id} falhou ({status}): "
                    f"{err_detail}"
                )
            if time.monotonic() >= deadline:
                raise RuntimeError(
                    f"Timeout ({timeout_s:.1f}s) aguardando vídeo Vertex AI "
                    f"({interaction_id})."
                )
            sleep_s = min(poll_interval, max(0.0, deadline - time.monotonic()))
            if sleep_s > 0:
                time.sleep(sleep_s)
            resp = http_json_request(
                "GET",
                poll_url,
                headers={"Authorization": f"Bearer {token}"},
                allowed_hosts=VERTEX_ALLOWED_HOSTS,
            )
            status = str(resp.get("status", "")).lower()

        saved_path, mime_type = _save_vertex_video_output(resp, token, args.out)
    except RuntimeError as exc:
        err_msg = sanitize_secret_text(str(exc))
        if manifest is not None and args.manifest is not None:
            append_manifest(
                args.manifest,
                manifest,
                _build_failed_video_record(
                    step_id=args.step_id or args.out.stem,
                    model=args.model,
                    provider="vertex-ai",
                    location=args.location,
                    aspect_ratio=args.aspect_ratio,
                    resolution=args.resolution,
                    duration=args.duration,
                    inputs=recorded_inputs,
                    previous_interaction_id=args.previous_interaction_id,
                    prompt=prompt,
                    error=err_msg,
                ),
            )
        print(f"Erro Vertex AI vídeo: {err_msg}", file=sys.stderr)
        return 1

    size_bytes = saved_path.stat().st_size
    probe = _probe_video(saved_path)
    actual_dur = probe.get("duration_s")
    billed_dur = (
        round(float(actual_dur), 3)
        if isinstance(actual_dur, int | float) and actual_dur > 0
        else float(args.duration)
    )
    actual_est_cost = round(rate * billed_dur, 4)
    digest = sha256_file(saved_path)

    record: dict[str, Any] = {
        "step_id": args.step_id or saved_path.stem,
        "kind": "video",
        "provider": "vertex-ai",
        "location": args.location,
        "model": args.model,
        "status": "completed",
        "response_id": interaction_id,
        "timestamp": datetime.now(UTC).isoformat(),
        "path": repo_relative(saved_path),
        "mime_type": mime_type,
        "size_bytes": size_bytes,
        "sha256": digest,
        "aspect_ratio": args.aspect_ratio,
        "resolution": args.resolution,
        "requested_duration_s": args.duration,
        "inputs": recorded_inputs,
        "previous_interaction_id": args.previous_interaction_id,
        "prompt": prompt,
        "ffprobe": probe,
        "estimated_cost_usd": actual_est_cost,
    }
    if args.gcs_uri is not None:
        record["gcs_uri"] = args.gcs_uri
    if manifest is not None and args.manifest is not None:
        append_manifest(args.manifest, manifest, record)

    if not is_stdout_suppressed():
        print(json.dumps(record, indent=2, ensure_ascii=False))
    return 0


def main(argv: list[str] | None = None) -> int:
    """Ponto de entrada principal."""
    args = parse_args(argv)
    try:
        args.budget_cap = validate_budget_cap(args.budget_cap, "--budget-cap")
        validate_model_name(args.model)
        poll_timeout_s = parse_duration_seconds(args.poll_timeout)
    except ValueError as exc:
        print(f"Erro: {exc}", file=sys.stderr)
        return 2

    if not 3 <= args.duration <= 15:
        print("Erro: --duration precisa estar entre 3 e 15 segundos.", file=sys.stderr)
        return 2

    prompt = (
        args.prompt_file.read_text(encoding="utf-8").strip()
        if args.prompt_file is not None
        else args.prompt.strip()
    )
    if not prompt:
        print("Erro: prompt vazio.", file=sys.stderr)
        return 2

    rate = RATE_PER_SECOND_USD[args.resolution]
    est_cost = round(rate * args.duration, 4)

    try:
        with check_and_reserve_budget(
            args.manifest,
            est_cost,
            args.budget_cap,
            dry_run=args.dry_run,
        ) as manifest:
            if args.backend == "vertex":
                return _run_vertex_video(args, prompt, rate, manifest)

            resolved_inputs: list[str] = []
            recorded_inputs: list[str] = []
            for item in args.inputs:
                if item.startswith("files/"):
                    try:
                        safe_ref = validate_resource_name(item, "files/")
                    except ValueError as exc:
                        print(f"Erro: {exc}", file=sys.stderr)
                        return 2
                    resolved_inputs.append(safe_ref)
                    recorded_inputs.append(safe_ref)
                    continue
                local = Path(item)
                if not local.is_file():
                    print(f"Erro: arquivo de entrada ausente: {item}", file=sys.stderr)
                    return 2
                recorded_inputs.append(repo_relative(local))
                is_video = local.suffix.lower() in _VIDEO_EXTENSIONS
                should_upload = not args.dry_run and (
                    (args.upload_videos and is_video)
                    or local.stat().st_size > 12_000_000
                )
                if should_upload:
                    resolved_inputs.append(upload_file_uri(local))
                else:
                    resolved_inputs.append(safe_cli_path(local))

            if not args.dry_run:
                args.out.parent.mkdir(parents=True, exist_ok=True)

            body: dict[str, Any] = {
                "response_format": {"duration": f"{args.duration}s"}
            }
            if args.task is not None:
                body["generation_config"] = {"video_config": {"task": args.task}}

            cmd: list[str] = [
                "gemini-api",
                "video",
                "-m",
                args.model,
                "--aspect-ratio",
                args.aspect_ratio,
                "--resolution",
                args.resolution,
                "--poll-timeout",
                args.poll_timeout,
                "--body",
                json.dumps(body),
                "--out",
                safe_cli_path(args.out),
                "-o",
                "json",
            ]
            for item in resolved_inputs:
                cmd.extend(["-i", item])
            if args.previous_interaction_id:
                cmd.extend(["--previous-interaction-id", args.previous_interaction_id])
            if args.dry_run:
                cmd.append("--dry-run")
            cmd.extend(["--", prompt])

            cli_timeout_s = max(300.0, poll_timeout_s + 60.0)
            try:
                proc = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    check=False,
                    timeout=cli_timeout_s,
                )
            except subprocess.TimeoutExpired:
                err_msg = (
                    f"Timeout ({cli_timeout_s:.1f}s) ao executar gemini-api video."
                )
                if (
                    manifest is not None
                    and args.manifest is not None
                    and not args.dry_run
                ):
                    append_manifest(
                        args.manifest,
                        manifest,
                        _build_failed_video_record(
                            step_id=args.step_id or args.out.stem,
                            model=args.model,
                            provider="ai-studio",
                            aspect_ratio=args.aspect_ratio,
                            resolution=args.resolution,
                            duration=args.duration,
                            inputs=recorded_inputs,
                            resolved_inputs=resolved_inputs,
                            previous_interaction_id=args.previous_interaction_id,
                            prompt=prompt,
                            error=err_msg,
                        ),
                    )
                print(f"Erro gemini-api video: {err_msg}", file=sys.stderr)
                return 1

            if proc.returncode != 0:
                err_msg = sanitize_secret_text(
                    proc.stderr.strip() or proc.stdout.strip()
                )
                if (
                    manifest is not None
                    and args.manifest is not None
                    and not args.dry_run
                ):
                    append_manifest(
                        args.manifest,
                        manifest,
                        _build_failed_video_record(
                            step_id=args.step_id or args.out.stem,
                            model=args.model,
                            provider="ai-studio",
                            aspect_ratio=args.aspect_ratio,
                            resolution=args.resolution,
                            duration=args.duration,
                            inputs=recorded_inputs,
                            resolved_inputs=resolved_inputs,
                            previous_interaction_id=args.previous_interaction_id,
                            prompt=prompt,
                            error=err_msg,
                        ),
                    )
                print(
                    f"Erro gemini-api video ({proc.returncode}): {err_msg}",
                    file=sys.stderr,
                )
                return proc.returncode

            try:
                payload = extract_json_payload(proc.stdout, "gemini-api video")
            except RuntimeError as exc:
                print(str(exc), file=sys.stderr)
                return 1

            if args.dry_run:
                print(json.dumps(payload, indent=2, ensure_ascii=False))
                return 0

            output_path = resolve_cli_output_path(payload, args.out)
            probe = _probe_video(output_path)
            actual_dur = probe.get("duration_s")
            billed_dur = (
                round(float(actual_dur), 3)
                if isinstance(actual_dur, int | float) and actual_dur > 0
                else float(args.duration)
            )
            actual_est_cost = round(rate * billed_dur, 4)
            digest = sha256_file(output_path) if output_path.is_file() else None

            record = {
                "step_id": args.step_id or output_path.stem,
                "kind": "video",
                "provider": "ai-studio",
                "model": args.model,
                "status": payload.get("status", "completed"),
                "response_id": payload.get("response_id"),
                "timestamp": datetime.now(UTC).isoformat(),
                "path": repo_relative(output_path),
                "mime_type": payload.get("mime_type", "video/mp4"),
                "size_bytes": payload.get("size_bytes", probe.get("size_bytes")),
                "sha256": digest,
                "aspect_ratio": args.aspect_ratio,
                "resolution": args.resolution,
                "requested_duration_s": args.duration,
                "inputs": recorded_inputs,
                "resolved_inputs": resolved_inputs,
                "previous_interaction_id": args.previous_interaction_id,
                "prompt": prompt,
                "ffprobe": probe,
                "estimated_cost_usd": actual_est_cost,
            }
            if manifest is not None and args.manifest is not None:
                append_manifest(args.manifest, manifest, record)

            if not is_stdout_suppressed():
                print(json.dumps(record, indent=2, ensure_ascii=False))
            return 0
    except BudgetExceededError as exc:
        print(str(exc), file=sys.stderr)
        return 3
    except ValueError as exc:
        print(f"Erro: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
