#!/usr/bin/env python3
"""Gera vídeos 1080p via `gemini-api video` (Gemini Omni 1.2 Flash) com ffprobe."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

DEFAULT_MODEL = "gemini-omni-1.2-flash"
DEFAULT_BUDGET_CAP_USD = 12.0
RATE_PER_SECOND_USD: dict[str, float] = {
    "360p": 0.023,
    "720p": 0.070,
    "1080p": 0.104,
}


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """Analisa argumentos de linha de comando."""
    parser = argparse.ArgumentParser(
        description="Gera/estende clipes via gemini-omni-1.2-flash com registro.",
    )
    prompt_group = parser.add_mutually_exclusive_group(required=True)
    prompt_group.add_argument("--prompt", help="Prompt em linguagem natural.")
    prompt_group.add_argument(
        "--prompt-file",
        type=Path,
        help="Arquivo UTF-8 contendo o prompt.",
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
        help="Imagem/vídeo local ou files/<id> (ordem vinculada ao prompt).",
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
        help="Prazo de polling do CLI (padrão: 15m).",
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


def _repo_relative(path: Path) -> str:
    """Converte caminho para relativo ao diretório corrente quando possível."""
    resolved = path.resolve()
    cwd = Path.cwd().resolve()
    try:
        return resolved.relative_to(cwd).as_posix()
    except ValueError:
        return path.as_posix()


def _load_manifest(path: Path) -> dict[str, Any]:
    """Lê manifesto existente ou inicializa estrutura padrão."""
    if not path.exists():
        return {
            "schema_version": 1,
            "budget": {
                "target_usd": 2.60,
                "approved_max_usd": 15.00,
                "hard_stop_usd": DEFAULT_BUDGET_CAP_USD,
            },
            "calls": [],
            "assets": {},
            "totals": {"estimated_cost_usd": 0.0, "call_count": 0},
        }
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"Manifesto inválido (esperado objeto JSON): {path}")
    return data


def _current_spend_usd(manifest: dict[str, Any]) -> float:
    """Soma o custo acumulado registrado no manifesto."""
    calls = manifest.get("calls", [])
    if not isinstance(calls, list):
        return 0.0
    total = 0.0
    for entry in calls:
        if isinstance(entry, dict):
            val = entry.get("estimated_cost_usd", 0.0)
            if isinstance(val, int | float):
                total += float(val)
    return round(total, 6)


def _append_manifest(
    manifest_path: Path,
    manifest: dict[str, Any],
    call_record: dict[str, Any],
) -> None:
    """Atualiza e persiste manifesto de forma atômica."""
    calls = manifest.setdefault("calls", [])
    if not isinstance(calls, list):
        raise ValueError("Campo 'calls' do manifesto precisa ser lista.")
    calls.append(call_record)
    manifest["totals"] = {
        "estimated_cost_usd": _current_spend_usd(manifest),
        "call_count": len(calls),
        "updated_at": datetime.now(UTC).isoformat(),
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = manifest_path.with_suffix(".json.tmp")
    tmp_path.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    tmp_path.replace(manifest_path)


def _upload_file_uri(local_path: Path) -> str:
    """Envia mídia pela Files API e aguarda status ACTIVE."""
    proc = subprocess.run(
        ["gemini-api", "files", "upload", str(local_path), "--wait", "-o", "json"],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        detail = proc.stderr.strip() or proc.stdout.strip()
        raise RuntimeError(f"Falha no files upload de {local_path}: {detail}")
    raw = proc.stdout.strip()
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            uri = parsed.get("name") or parsed.get("uri") or parsed.get("id")
            if isinstance(uri, str) and uri:
                return uri if uri.startswith("files/") else f"files/{uri}"
    except json.JSONDecodeError:
        pass
    if raw.startswith("files/"):
        return raw
    raise RuntimeError(f"Resposta inesperada em files upload: {raw[:300]}")


def _extract_json_payload(stdout: str) -> dict[str, Any]:
    """Extrai objeto JSON da saída do gemini-api (suporta NDJSON de dry-run)."""
    text = stdout.strip()
    if not text:
        raise RuntimeError("Saída vazia de gemini-api video.")
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        if not lines:
            raise RuntimeError("Saída vazia de gemini-api video.") from None
        try:
            parsed = json.loads(lines[-1])
        except json.JSONDecodeError as exc:
            raise RuntimeError(
                f"Saída não-JSON de gemini-api video: {text[:400]}"
            ) from exc
    if not isinstance(parsed, dict):
        raise RuntimeError("JSON inesperado de gemini-api video.")
    return parsed


def _probe_video(path: Path) -> dict[str, Any]:
    """Coleta metadados técnicos do MP4 gerado via ffprobe."""
    if not path.is_file():
        return {}
    proc = subprocess.run(
        [
            "ffprobe",
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return {"ffprobe_error": proc.stderr.strip()[:300]}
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


def main(argv: list[str] | None = None) -> int:
    """Ponto de entrada principal."""
    args = parse_args(argv)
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
    manifest: dict[str, Any] | None = None
    if args.manifest is not None:
        manifest = _load_manifest(args.manifest)
        spent = _current_spend_usd(manifest)
        if not args.dry_run and (spent + est_cost) > args.budget_cap:
            print(
                f"BLOQUEADO: acumulado ${spent:.4f} + estimado ${est_cost:.4f} "
                f"ultrapassa teto de ${args.budget_cap:.2f}. Acione @coordinator.",
                file=sys.stderr,
            )
            return 3

    resolved_inputs: list[str] = []
    recorded_inputs: list[str] = []
    for item in args.inputs:
        if item.startswith("files/"):
            resolved_inputs.append(item)
            recorded_inputs.append(item)
            continue
        local = Path(item)
        if not local.is_file():
            print(f"Erro: arquivo de entrada ausente: {item}", file=sys.stderr)
            return 2
        recorded_inputs.append(_repo_relative(local))
        is_video = local.suffix.lower() in {".mp4", ".mov", ".webm"}
        should_upload = not args.dry_run and (
            (args.upload_videos and is_video) or local.stat().st_size > 12_000_000
        )
        if should_upload:
            resolved_inputs.append(_upload_file_uri(local))
        else:
            resolved_inputs.append(str(local))

    if not args.dry_run:
        args.out.parent.mkdir(parents=True, exist_ok=True)

    body: dict[str, Any] = {"response_format": {"duration": f"{args.duration}s"}}
    if args.task is not None:
        body["generation_config"] = {"video_config": {"task": args.task}}

    cmd: list[str] = [
        "gemini-api",
        "video",
        prompt,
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
        str(args.out),
        "-o",
        "json",
    ]
    for item in resolved_inputs:
        cmd.extend(["-i", item])
    if args.previous_interaction_id:
        cmd.extend(["--previous-interaction-id", args.previous_interaction_id])
    if args.dry_run:
        cmd.append("--dry-run")

    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        err_msg = proc.stderr.strip() or proc.stdout.strip()
        if manifest is not None and args.manifest is not None and not args.dry_run:
            _append_manifest(
                args.manifest,
                manifest,
                {
                    "step_id": args.step_id or args.out.stem,
                    "kind": "video",
                    "model": args.model,
                    "status": "failed",
                    "timestamp": datetime.now(UTC).isoformat(),
                    "aspect_ratio": args.aspect_ratio,
                    "resolution": args.resolution,
                    "requested_duration_s": args.duration,
                    "inputs": recorded_inputs,
                    "resolved_inputs": resolved_inputs,
                    "previous_interaction_id": args.previous_interaction_id,
                    "prompt": prompt,
                    "estimated_cost_usd": 0.0,
                    "error": err_msg[:1200],
                },
            )
        print(f"Erro gemini-api video ({proc.returncode}): {err_msg}", file=sys.stderr)
        return proc.returncode

    try:
        payload = _extract_json_payload(proc.stdout)
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        return 1

    if args.dry_run:
        print(json.dumps(payload, indent=2, ensure_ascii=False))
        return 0

    output_raw = payload.get("path")
    output_path = Path(output_raw) if isinstance(output_raw, str) else args.out
    probe = _probe_video(output_path)
    actual_dur = probe.get("duration_s")
    billed_dur = (
        round(float(actual_dur), 3)
        if isinstance(actual_dur, int | float) and actual_dur > 0
        else float(args.duration)
    )
    actual_est_cost = round(rate * billed_dur, 4)

    record = {
        "step_id": args.step_id or output_path.stem,
        "kind": "video",
        "model": args.model,
        "status": payload.get("status", "completed"),
        "response_id": payload.get("response_id"),
        "timestamp": datetime.now(UTC).isoformat(),
        "path": _repo_relative(output_path),
        "mime_type": payload.get("mime_type", "video/mp4"),
        "size_bytes": payload.get("size_bytes", probe.get("size_bytes")),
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
        _append_manifest(args.manifest, manifest, record)

    print(json.dumps(record, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
