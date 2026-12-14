#!/usr/bin/env python3
"""Gera ou edita imagens 2K HQ via `gemini-api image` com controle de teto de custo."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

DEFAULT_MODEL = "gemini-nano-banana-3"
DEFAULT_BUDGET_CAP_USD = 12.0
COST_ESTIMATE_USD: dict[tuple[str, str], float] = {
    ("gemini-nano-banana-3", "512"): 0.0252,
    ("gemini-nano-banana-3", "1K"): 0.0336,
    ("gemini-nano-banana-3", "2K"): 0.0504,
}


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """Analisa argumentos de linha de comando."""
    parser = argparse.ArgumentParser(
        description="Gera imagens 2K via gemini-api image e registra no manifesto.",
    )
    prompt_group = parser.add_mutually_exclusive_group(required=True)
    prompt_group.add_argument("--prompt", help="Prompt textual completo da imagem.")
    prompt_group.add_argument(
        "--prompt-file",
        type=Path,
        help="Arquivo UTF-8 contendo o prompt.",
    )
    parser.add_argument(
        "--model",
        default=DEFAULT_MODEL,
        help=f"Modelo de imagem (padrão: {DEFAULT_MODEL}).",
    )
    parser.add_argument(
        "--aspect-ratio",
        default="16:9",
        help="Proporção da imagem (ex.: 16:9, 9:16, 1:1, 3:4).",
    )
    parser.add_argument(
        "--image-size",
        default="2K",
        choices=["512", "1K", "2K"],
        help="Resolução alvo; 4K bloqueado pela política de mídia (padrão: 2K).",
    )
    parser.add_argument(
        "--thinking-level",
        default="high",
        choices=["minimal", "medium", "high"],
        help="Nível de raciocínio do gerador (padrão: high).",
    )
    parser.add_argument(
        "--output-mime-type",
        default="image/png",
        choices=["image/png", "image/jpeg"],
        help="MIME type de saída (padrão: image/png).",
    )
    parser.add_argument(
        "-i",
        "--input",
        dest="inputs",
        action="append",
        default=[],
        help="Caminho local ou files/<id> de referência (repetível).",
    )
    parser.add_argument(
        "--previous-interaction-id",
        default=None,
        help="ID da interação anterior para edição iterativa.",
    )
    parser.add_argument(
        "--out",
        type=Path,
        required=True,
        help="Caminho do arquivo de imagem de saída.",
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        default=None,
        help="Manifesto JSON para checar teto e registrar a chamada.",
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
    total = _current_spend_usd(manifest)
    manifest["totals"] = {
        "estimated_cost_usd": total,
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
        raise RuntimeError("Saída vazia de gemini-api image.")
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        if not lines:
            raise RuntimeError("Saída vazia de gemini-api image.") from None
        try:
            parsed = json.loads(lines[-1])
        except json.JSONDecodeError as exc:
            raise RuntimeError(
                f"Saída não-JSON de gemini-api image: {text[:400]}"
            ) from exc
    if not isinstance(parsed, dict):
        raise RuntimeError("JSON inesperado de gemini-api image.")
    return parsed


def main(argv: list[str] | None = None) -> int:
    """Ponto de entrada principal."""
    args = parse_args(argv)
    prompt = (
        args.prompt_file.read_text(encoding="utf-8").strip()
        if args.prompt_file is not None
        else args.prompt.strip()
    )
    if not prompt:
        print("Erro: prompt vazio.", file=sys.stderr)
        return 2

    est_cost = COST_ESTIMATE_USD.get((args.model, args.image_size), 0.0504)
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

    local_bytes = 0
    for item in args.inputs:
        if not item.startswith("files/"):
            p = Path(item)
            if not p.is_file():
                print(f"Erro: arquivo de entrada ausente: {item}", file=sys.stderr)
                return 2
            local_bytes += p.stat().st_size

    resolved_inputs: list[str] = []
    recorded_inputs: list[str] = []
    use_files_api = not args.dry_run and local_bytes > 10_000_000
    for item in args.inputs:
        if item.startswith("files/"):
            resolved_inputs.append(item)
            recorded_inputs.append(item)
        else:
            p = Path(item)
            recorded_inputs.append(_repo_relative(p))
            resolved_inputs.append(_upload_file_uri(p) if use_files_api else item)

    if not args.dry_run:
        args.out.parent.mkdir(parents=True, exist_ok=True)

    cmd: list[str] = [
        "gemini-api",
        "image",
        prompt,
        "-m",
        args.model,
        "--aspect-ratio",
        args.aspect_ratio,
        "--image-size",
        args.image_size,
        "--thinking-level",
        args.thinking_level,
        "--output-mime-type",
        args.output_mime_type,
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
                    "kind": "image",
                    "model": args.model,
                    "status": "failed",
                    "timestamp": datetime.now(UTC).isoformat(),
                    "aspect_ratio": args.aspect_ratio,
                    "image_size": args.image_size,
                    "inputs": recorded_inputs,
                    "previous_interaction_id": args.previous_interaction_id,
                    "prompt": prompt,
                    "estimated_cost_usd": 0.0,
                    "error": err_msg[:800],
                },
            )
        print(f"Erro gemini-api image ({proc.returncode}): {err_msg}", file=sys.stderr)
        return proc.returncode

    payload = _extract_json_payload(proc.stdout)
    if args.dry_run:
        print(json.dumps(payload, indent=2, ensure_ascii=False))
        return 0

    output_path_raw = payload.get("path")
    output_path = (
        Path(output_path_raw) if isinstance(output_path_raw, str) else args.out
    )
    record = {
        "step_id": args.step_id or output_path.stem,
        "kind": "image",
        "model": args.model,
        "status": payload.get("status", "completed"),
        "response_id": payload.get("response_id"),
        "timestamp": datetime.now(UTC).isoformat(),
        "path": _repo_relative(output_path),
        "mime_type": payload.get("mime_type", args.output_mime_type),
        "size_bytes": payload.get("size_bytes"),
        "aspect_ratio": args.aspect_ratio,
        "image_size": args.image_size,
        "thinking_level": args.thinking_level,
        "inputs": recorded_inputs,
        "previous_interaction_id": args.previous_interaction_id,
        "prompt": prompt,
        "estimated_cost_usd": est_cost,
    }
    if manifest is not None and args.manifest is not None:
        _append_manifest(args.manifest, manifest, record)

    print(json.dumps(record, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
