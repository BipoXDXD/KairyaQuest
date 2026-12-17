#!/usr/bin/env python3
"""Gera ou edita imagens 2K HQ (AI Studio, Batch API 50% off ou Vertex AI)."""

from __future__ import annotations

import argparse
import base64
import json
import math
import subprocess
import sys
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

_SCRIPTS_DIR = Path(__file__).resolve().parent
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

from media_common import (  # noqa: E402
    AI_STUDIO_ALLOWED_HOSTS,
    DEFAULT_BUDGET_CAP_USD,
    VERTEX_ALLOWED_HOSTS,
    BudgetExceededError,
    append_manifest,
    check_and_reserve_budget,
    current_spend_usd,
    encode_file_base64,
    extract_json_payload,
    guess_mime_type,
    http_download_bytes,
    http_json_request,
    is_stdout_suppressed,
    parse_duration_seconds,
    repo_relative,
    resolve_cli_output_path,
    resolve_gcp_project,
    resolve_gemini_api_key,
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

DEFAULT_MODEL = "gemini-nano-banana-3"
COST_ESTIMATE_USD: dict[tuple[str, str], float] = {
    ("gemini-nano-banana-3", "512"): 0.0252,
    ("gemini-nano-banana-3", "1K"): 0.0336,
    ("gemini-nano-banana-3", "2K"): 0.0504,
}
COST_ESTIMATE_BATCH_USD: dict[tuple[str, str], float] = {
    key: round(cost / 2.0, 6) for key, cost in COST_ESTIMATE_USD.items()
}

_BATCH_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
_BATCH_DOWNLOAD_BASE_URL = "https://generativelanguage.googleapis.com/download/v1beta"
_BATCH_TERMINAL_FAILURE_STATES = frozenset(
    {"JOB_STATE_FAILED", "JOB_STATE_CANCELLED", "JOB_STATE_EXPIRED"}
)
_CLI_IMAGE_TIMEOUT_S = 300.0


@dataclass(frozen=True)
class BatchImageRequest:
    """Especificação de uma imagem dentro de um job Gemini Batch API."""

    step_id: str
    prompt: str
    out: Path
    model: str = DEFAULT_MODEL
    aspect_ratio: str = "16:9"
    image_size: str = "2K"
    output_mime_type: str = "image/png"
    thinking_level: str = "high"
    inputs: tuple[str, ...] = ()


def estimate_image_cost_usd(
    model: str,
    image_size: str,
    *,
    batch: bool = False,
) -> float:
    """Retorna o custo estimado da imagem (50% de desconto em modo Batch)."""
    if batch:
        return COST_ESTIMATE_BATCH_USD.get((model, image_size), 0.0252)
    return COST_ESTIMATE_USD.get((model, image_size), 0.0504)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """Analisa argumentos de linha de comando."""
    parser = argparse.ArgumentParser(
        description=(
            "Gera imagens 2K via AI Studio, Batch API ou Vertex AI com manifesto."
        ),
    )
    prompt_group = parser.add_mutually_exclusive_group(required=True)
    prompt_group.add_argument("--prompt", help="Prompt textual completo da imagem.")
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
        "--batch",
        action="store_true",
        help="Usa Gemini Batch API (ai-studio) com 50%% de desconto.",
    )
    parser.add_argument(
        "--batch-poll-interval",
        type=float,
        default=10.0,
        help="Intervalo em segundos entre consultas no modo --batch (padrão: 10.0).",
    )
    parser.add_argument(
        "--batch-timeout",
        default="30m",
        help="Prazo máximo de espera no modo --batch (padrão: 30m).",
    )
    parser.add_argument(
        "--batch-no-wait",
        action="store_true",
        help="Envia o job Batch e registra status='submitted' sem aguardar conclusão.",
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
        help="Caminho local, files/<id> ou gs:// de referência (repetível).",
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


def _build_batch_request_entry(
    req: BatchImageRequest,
) -> tuple[dict[str, Any], list[str]]:
    """Constrói item batchGenerateContent (envia responseModalities e imageConfig).

    Campos enviados em generationConfig:
    - responseModalities: ["IMAGE"]
    - imageConfig.aspectRatio: req.aspect_ratio
    - imageConfig.imageSize: req.image_size
    """
    parts: list[dict[str, Any]] = [{"text": req.prompt}]
    recorded_inputs: list[str] = []
    for item in req.inputs:
        if item.startswith("files/"):
            safe_file_ref = validate_resource_name(item, "files/")
            recorded_inputs.append(safe_file_ref)
            parts.append(
                {
                    "file_data": {
                        "file_uri": f"{_BATCH_BASE_URL}/{safe_file_ref}",
                    }
                }
            )
            continue
        local = Path(item)
        if not local.is_file():
            raise ValueError(f"Arquivo de entrada ausente: {item}")
        recorded_inputs.append(repo_relative(local))
        parts.append(
            {
                "inline_data": {
                    "mime_type": guess_mime_type(local, "image/png"),
                    "data": encode_file_base64(local),
                }
            }
        )

    entry: dict[str, Any] = {
        "request": {
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": {
                "responseModalities": ["IMAGE"],
                "imageConfig": {
                    "aspectRatio": req.aspect_ratio,
                    "imageSize": req.image_size,
                },
            },
        },
        "metadata": {"key": req.step_id},
    }
    return entry, recorded_inputs


def _extract_image_from_generate_response(
    response_obj: dict[str, Any],
    default_mime: str,
) -> tuple[bytes, str]:
    """Extrai bytes e mime_type de uma resposta GenerateContent ou Interactions."""
    candidates = response_obj.get("candidates")
    if isinstance(candidates, list):
        for cand in candidates:
            if not isinstance(cand, dict):
                continue
            content = cand.get("content")
            if not isinstance(content, dict):
                continue
            parts = content.get("parts")
            if not isinstance(parts, list):
                continue
            for part in parts:
                if not isinstance(part, dict):
                    continue
                inline = part.get("inlineData") or part.get("inline_data")
                if isinstance(inline, dict):
                    data_b64 = inline.get("data")
                    if isinstance(data_b64, str) and data_b64:
                        mime = (
                            inline.get("mimeType")
                            or inline.get("mime_type")
                            or default_mime
                        )
                        return base64.b64decode(data_b64), str(mime)

    outputs = response_obj.get("outputs")
    if isinstance(outputs, list):
        for out_item in outputs:
            if not isinstance(out_item, dict):
                continue
            data_b64 = out_item.get("data")
            if isinstance(data_b64, str) and data_b64:
                mime = out_item.get("mime_type") or out_item.get("mimeType")
                return base64.b64decode(data_b64), str(mime or default_mime)

    raise RuntimeError("Resposta sem imagem inline decodificável.")


def _extract_batch_state(job_resp: dict[str, Any]) -> str:
    """Extrai o estado atual de um job Gemini Batch API."""
    metadata = job_resp.get("metadata")
    if isinstance(metadata, dict):
        state = metadata.get("state")
        if isinstance(state, str) and state:
            return state
    state_top = job_resp.get("state")
    if isinstance(state_top, str) and state_top:
        return state_top
    if job_resp.get("done") is True:
        if job_resp.get("error"):
            return "JOB_STATE_FAILED"
        return "JOB_STATE_SUCCEEDED"
    return "JOB_STATE_PENDING"


def _extract_batch_inline_items(
    job_resp: dict[str, Any],
) -> list[dict[str, Any]] | None:
    """Localiza lista de respostas inline em diferentes variantes do schema Batch."""
    response_block = job_resp.get("response")
    if isinstance(response_block, dict):
        for outer_key in ("inlinedResponses", "inlined_responses"):
            container = response_block.get(outer_key)
            if isinstance(container, list):
                return [item for item in container if isinstance(item, dict)]
            if isinstance(container, dict):
                inner = container.get(outer_key)
                if isinstance(inner, list):
                    return [item for item in inner if isinstance(item, dict)]

    dest = job_resp.get("dest")
    if isinstance(dest, dict):
        for key in ("inlinedResponses", "inlined_responses"):
            container = dest.get(key)
            if isinstance(container, list):
                return [item for item in container if isinstance(item, dict)]
            if isinstance(container, dict):
                inner = container.get(key)
                if isinstance(inner, list):
                    return [item for item in inner if isinstance(item, dict)]
    return None


def _extract_batch_output_file(job_resp: dict[str, Any]) -> str | None:
    """Localiza nome de arquivo de saída do Batch (dest.fileName ou responsesFile)."""
    dest = job_resp.get("dest")
    if isinstance(dest, dict):
        for key in ("fileName", "file_name"):
            val = dest.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
    response_block = job_resp.get("response")
    if isinstance(response_block, dict):
        for key in ("responsesFile", "responses_file"):
            val = response_block.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
    return None


def _load_batch_result_entries(
    job_resp: dict[str, Any],
    api_key: str,
) -> list[dict[str, Any]]:
    """Retorna lista de entradas de resultado do job Batch (inline ou JSONL)."""
    inline_items = _extract_batch_inline_items(job_resp)
    if inline_items is not None:
        return inline_items

    file_name = _extract_batch_output_file(job_resp)
    if file_name is None:
        raise RuntimeError(
            "Job Batch concluído sem 'inlinedResponses' nem 'dest.fileName'."
        )
    safe_file = validate_resource_name(file_name, "files/")
    download_url = f"{_BATCH_DOWNLOAD_BASE_URL}/{safe_file}:download?alt=media"
    raw = http_download_bytes(
        download_url,
        headers={"x-goog-api-key": api_key},
        allowed_hosts=AI_STUDIO_ALLOWED_HOSTS,
    )
    entries: list[dict[str, Any]] = []
    for line in raw.decode("utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        parsed = json.loads(stripped)
        if isinstance(parsed, dict):
            entries.append(parsed)
    return entries


def _match_batch_entry(
    entries: list[dict[str, Any]],
    step_id: str,
    index: int,
) -> dict[str, Any]:
    """Localiza a resposta de um item por key/metadata.key ou posição."""
    for entry in entries:
        if entry.get("key") == step_id:
            return entry
        meta = entry.get("metadata")
        if isinstance(meta, dict) and meta.get("key") == step_id:
            return entry
    if index < len(entries):
        return entries[index]
    raise RuntimeError(f"Resposta ausente no job Batch para step_id={step_id!r}.")


def run_batch_image_jobs(
    requests: list[BatchImageRequest],
    *,
    manifest_path: Path | None = None,
    manifest: dict[str, Any] | None = None,
    budget_cap: float = DEFAULT_BUDGET_CAP_USD,
    poll_interval_s: float = 10.0,
    timeout_s: float = 1800.0,
    no_wait: bool = False,
    dry_run: bool = False,
    display_name: str | None = None,
) -> dict[str, Any]:
    """Submete e (opcionalmente) aguarda múltiplas imagens em 1 job Batch API."""
    if not requests:
        raise ValueError("Lista de requisições Batch não pode ser vazia.")
    validated_cap = validate_budget_cap(budget_cap, "budget_cap")
    validated_poll = validate_poll_interval(poll_interval_s, "--batch-poll-interval")
    if (
        isinstance(timeout_s, bool)
        or not isinstance(timeout_s, int | float)
        or not math.isfinite(timeout_s)
        or timeout_s <= 0
    ):
        raise ValueError("--batch-timeout deve ser um número finito maior que zero.")

    model = validate_model_name(requests[0].model)
    for req in requests:
        if validate_model_name(req.model) != model:
            raise ValueError(
                "Todos os itens de um job Batch precisam usar o mesmo modelo."
            )
        if req.image_size not in {"512", "1K", "2K"}:
            raise ValueError(f"image_size inválido {req.image_size!r}; 4K é bloqueado.")

    item_costs = [
        estimate_image_cost_usd(req.model, req.image_size, batch=True)
        for req in requests
    ]
    total_batch_cost = round(sum(item_costs), 6)

    batch_entries: list[dict[str, Any]] = []
    recorded_inputs_list: list[list[str]] = []
    for req in requests:
        entry, rec_inputs = _build_batch_request_entry(req)
        batch_entries.append(entry)
        recorded_inputs_list.append(rec_inputs)

    job_display = display_name or (
        requests[0].step_id
        if len(requests) == 1
        else f"kairyaquest-batch-{len(requests)}-images"
    )
    payload: dict[str, Any] = {
        "batch": {
            "display_name": job_display,
            "input_config": {
                "requests": {
                    "requests": batch_entries,
                }
            },
        }
    }
    endpoint = f"{_BATCH_BASE_URL}/models/{model}:batchGenerateContent"
    validate_https_url(endpoint, AI_STUDIO_ALLOWED_HOSTS)

    if dry_run:
        return {
            "dry_run": True,
            "endpoint": endpoint,
            "payload": payload,
            "estimated_cost_usd": total_batch_cost,
            "records": [],
            "completed_records": [],
            "failed_records": [],
        }

    if manifest_path is None and manifest is not None:
        spent = current_spend_usd(manifest)
        if round(spent + total_batch_cost, 6) > validated_cap:
            raise BudgetExceededError(
                f"BLOQUEADO: acumulado ${spent:.4f} + estimado Batch "
                f"${total_batch_cost:.4f} ultrapassa teto de ${validated_cap:.2f}. "
                "Acione @coordinator."
            )

    with check_and_reserve_budget(
        manifest_path,
        total_batch_cost,
        validated_cap,
        dry_run=False,
    ) as reserved_manifest:
        active_manifest = reserved_manifest if manifest_path is not None else manifest

        api_key = resolve_gemini_api_key()
        headers = {
            "x-goog-api-key": api_key,
            "Content-Type": "application/json",
        }
        submit_resp = http_json_request(
            "POST",
            endpoint,
            headers=headers,
            body=payload,
            allowed_hosts=AI_STUDIO_ALLOWED_HOSTS,
        )
        job_name = submit_resp.get("name")
        if not isinstance(job_name, str) or not job_name.strip():
            raise RuntimeError("Resposta do Batch API sem campo 'name'.")
        safe_job_name = validate_resource_name(job_name, "batches/")

        if no_wait:
            submitted_records: list[dict[str, Any]] = []
            for req, rec_inputs, cost in zip(
                requests, recorded_inputs_list, item_costs, strict=True
            ):
                rec: dict[str, Any] = {
                    "step_id": req.step_id,
                    "kind": "image",
                    "provider": "ai-studio",
                    "pricing_tier": "batch",
                    "batch_job_name": safe_job_name,
                    "model": req.model,
                    "status": "submitted",
                    "timestamp": datetime.now(UTC).isoformat(),
                    "path": repo_relative(req.out),
                    "aspect_ratio": req.aspect_ratio,
                    "image_size": req.image_size,
                    "inputs": rec_inputs,
                    "prompt": req.prompt,
                    "estimated_cost_usd": cost,
                }
                if active_manifest is not None and manifest_path is not None:
                    append_manifest(manifest_path, active_manifest, rec)
                submitted_records.append(rec)
            return {
                "batch_job_name": safe_job_name,
                "status": "submitted",
                "records": submitted_records,
                "completed_records": submitted_records,
                "failed_records": [],
            }

        poll_url = f"{_BATCH_BASE_URL}/{safe_job_name}"
        validate_https_url(poll_url, AI_STUDIO_ALLOWED_HOSTS)
        deadline = time.monotonic() + float(timeout_s)
        job_resp = submit_resp
        state = _extract_batch_state(job_resp)

        while state != "JOB_STATE_SUCCEEDED":
            if state in _BATCH_TERMINAL_FAILURE_STATES:
                err_detail = sanitize_secret_text(
                    json.dumps(job_resp.get("error", state), ensure_ascii=False)
                )
                _record_batch_failures(
                    requests,
                    recorded_inputs_list,
                    safe_job_name,
                    f"Batch job terminou em {state}: {err_detail}",
                    manifest_path,
                    active_manifest,
                )
                raise RuntimeError(
                    f"Batch job {safe_job_name} falhou ({state}): {err_detail}"
                )

            if time.monotonic() >= deadline:
                msg = (
                    f"Timeout ({timeout_s:.1f}s) aguardando Batch job {safe_job_name}."
                )
                _record_batch_failures(
                    requests,
                    recorded_inputs_list,
                    safe_job_name,
                    msg,
                    manifest_path,
                    active_manifest,
                )
                raise RuntimeError(msg)

            sleep_s = min(validated_poll, max(0.0, deadline - time.monotonic()))
            if sleep_s > 0:
                time.sleep(sleep_s)

            job_resp = http_json_request(
                "GET",
                poll_url,
                headers={"x-goog-api-key": api_key},
                allowed_hosts=AI_STUDIO_ALLOWED_HOSTS,
            )
            state = _extract_batch_state(job_resp)

        result_entries = _load_batch_result_entries(job_resp, api_key)
        records: list[dict[str, Any]] = []
        completed_records: list[dict[str, Any]] = []
        failed_records: list[dict[str, Any]] = []

        for idx, (req, rec_inputs, cost) in enumerate(
            zip(requests, recorded_inputs_list, item_costs, strict=True)
        ):
            try:
                entry = _match_batch_entry(result_entries, req.step_id, idx)
                if isinstance(entry.get("error"), dict) and entry["error"]:
                    err_txt = sanitize_secret_text(
                        json.dumps(entry["error"], ensure_ascii=False)
                    )
                    raise RuntimeError(f"Erro no item Batch {req.step_id!r}: {err_txt}")

                resp_obj = entry.get("response")
                if not isinstance(resp_obj, dict):
                    resp_obj = entry
                img_bytes, mime_type = _extract_image_from_generate_response(
                    resp_obj,
                    req.output_mime_type,
                )
                req.out.parent.mkdir(parents=True, exist_ok=True)
                req.out.write_bytes(img_bytes)
                digest = sha256_file(req.out)
                rec = {
                    "step_id": req.step_id,
                    "kind": "image",
                    "provider": "ai-studio",
                    "pricing_tier": "batch",
                    "batch_job_name": safe_job_name,
                    "model": req.model,
                    "status": "completed",
                    "timestamp": datetime.now(UTC).isoformat(),
                    "path": repo_relative(req.out),
                    "mime_type": mime_type,
                    "size_bytes": len(img_bytes),
                    "sha256": digest,
                    "aspect_ratio": req.aspect_ratio,
                    "image_size": req.image_size,
                    "inputs": rec_inputs,
                    "prompt": req.prompt,
                    "estimated_cost_usd": cost,
                }
                if active_manifest is not None and manifest_path is not None:
                    append_manifest(manifest_path, active_manifest, rec)
                records.append(rec)
                completed_records.append(rec)
            except (RuntimeError, ValueError, OSError) as exc:
                err_txt = sanitize_secret_text(str(exc))
                fail_rec = _build_failed_image_record(
                    step_id=req.step_id,
                    model=req.model,
                    provider="ai-studio",
                    aspect_ratio=req.aspect_ratio,
                    image_size=req.image_size,
                    inputs=rec_inputs,
                    prompt=req.prompt,
                    error=err_txt,
                    pricing_tier="batch",
                    batch_job_name=safe_job_name,
                )
                if active_manifest is not None and manifest_path is not None:
                    append_manifest(manifest_path, active_manifest, fail_rec)
                records.append(fail_rec)
                failed_records.append(fail_rec)

        if not failed_records:
            overall_status = "completed"
        elif completed_records:
            overall_status = "partial_failure"
        else:
            overall_status = "failed"

        return {
            "batch_job_name": safe_job_name,
            "status": overall_status,
            "records": records,
            "completed_records": completed_records,
            "failed_records": failed_records,
        }


def _build_failed_image_record(
    *,
    step_id: str,
    model: str,
    provider: str,
    aspect_ratio: str,
    image_size: str,
    inputs: list[str],
    prompt: str,
    error: str,
    previous_interaction_id: str | None = None,
    location: str | None = None,
    pricing_tier: str | None = None,
    batch_job_name: str | None = None,
) -> dict[str, Any]:
    """Monta registro padronizado de falha para o manifesto."""
    rec: dict[str, Any] = {
        "step_id": step_id,
        "kind": "image",
        "provider": provider,
        "model": model,
        "status": "failed",
        "timestamp": datetime.now(UTC).isoformat(),
        "aspect_ratio": aspect_ratio,
        "image_size": image_size,
        "inputs": inputs,
        "previous_interaction_id": previous_interaction_id,
        "prompt": prompt,
        "estimated_cost_usd": 0.0,
        "error": sanitize_secret_text(error)[:800],
    }
    if location is not None:
        rec["location"] = location
    if pricing_tier is not None:
        rec["pricing_tier"] = pricing_tier
    if batch_job_name is not None:
        rec["batch_job_name"] = batch_job_name
    return rec


def _record_batch_failures(
    requests: list[BatchImageRequest],
    recorded_inputs_list: list[list[str]],
    job_name: str,
    error_msg: str,
    manifest_path: Path | None,
    manifest: dict[str, Any] | None,
) -> None:
    """Registra falha de todos os itens de um job Batch no manifesto."""
    if manifest_path is None or manifest is None:
        return
    for req, rec_inputs in zip(requests, recorded_inputs_list, strict=True):
        append_manifest(
            manifest_path,
            manifest,
            _build_failed_image_record(
                step_id=req.step_id,
                model=req.model,
                provider="ai-studio",
                aspect_ratio=req.aspect_ratio,
                image_size=req.image_size,
                inputs=rec_inputs,
                prompt=req.prompt,
                error=error_msg,
                pricing_tier="batch",
                batch_job_name=job_name,
            ),
        )


def _save_vertex_image_output(
    resp: dict[str, Any],
    token: str,
    out_path: Path,
    default_mime: str,
) -> tuple[Path, str]:
    """Salva imagem de uma resposta Vertex AI direto em out_path sem duplicar RAM."""
    outputs = resp.get("outputs")
    if isinstance(outputs, list):
        for item in outputs:
            if not isinstance(item, dict):
                continue
            item_type = str(item.get("type", "")).lower()
            mime = str(item.get("mime_type") or item.get("mimeType") or default_mime)
            if item_type and item_type != "image" and not mime.startswith("image/"):
                continue
            if item.get("uri") or item.get("data"):
                saved = save_vertex_output_to_path(
                    item,
                    out_path,
                    headers={"Authorization": f"Bearer {token}"},
                    allowed_hosts=VERTEX_ALLOWED_HOSTS,
                )
                return saved, mime
    img_bytes, mime = _extract_image_from_generate_response(resp, default_mime)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(img_bytes)
    return out_path, mime


def _run_vertex_image(
    args: argparse.Namespace,
    prompt: str,
    est_cost: float,
    manifest: dict[str, Any] | None,
) -> int:
    """Executa geração de imagem pela Vertex AI Interactions API."""
    project = resolve_gcp_project(args.project)
    if not project:
        print(
            "Erro: --project (ou GOOGLE_CLOUD_PROJECT/GCLOUD_PROJECT) é obrigatório "
            "com --backend vertex.",
            file=sys.stderr,
        )
        return 2

    try:
        endpoint = vertex_interactions_base_url(project, args.location)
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
            input_parts.append(
                {
                    "type": "image",
                    "uri": item,
                    "mime_type": guess_mime_type(Path(item), "image/png"),
                }
            )
            continue
        local = Path(item)
        if not local.is_file():
            print(f"Erro: arquivo de entrada ausente: {item}", file=sys.stderr)
            return 2
        recorded_inputs.append(repo_relative(local))
        input_parts.append(
            {
                "type": "image",
                "mime_type": guess_mime_type(local, "image/png"),
                "data": encode_file_base64(local),
            }
        )

    response_format: dict[str, Any] = {
        "type": "image",
        "aspect_ratio": args.aspect_ratio,
        "image_size": args.image_size,
        "mime_type": args.output_mime_type,
    }
    if args.gcs_uri is not None:
        response_format["delivery"] = "uri"
        response_format["gcs_uri"] = args.gcs_uri

    payload: dict[str, Any] = {
        "model": args.model,
        "input": input_parts,
        "response_format": response_format,
    }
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
        resp = http_json_request(
            "POST",
            endpoint,
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
            },
            body=payload,
            allowed_hosts=VERTEX_ALLOWED_HOSTS,
        )
        saved_path, mime_type = _save_vertex_image_output(
            resp,
            token,
            args.out,
            args.output_mime_type,
        )
    except RuntimeError as exc:
        err_msg = sanitize_secret_text(str(exc))
        if manifest is not None and args.manifest is not None:
            append_manifest(
                args.manifest,
                manifest,
                _build_failed_image_record(
                    step_id=args.step_id or args.out.stem,
                    model=args.model,
                    provider="vertex-ai",
                    location=args.location,
                    aspect_ratio=args.aspect_ratio,
                    image_size=args.image_size,
                    inputs=recorded_inputs,
                    previous_interaction_id=args.previous_interaction_id,
                    prompt=prompt,
                    error=err_msg,
                ),
            )
        print(f"Erro Vertex AI imagem: {err_msg}", file=sys.stderr)
        return 1

    size_bytes = saved_path.stat().st_size
    digest = sha256_file(saved_path)

    record: dict[str, Any] = {
        "step_id": args.step_id or saved_path.stem,
        "kind": "image",
        "provider": "vertex-ai",
        "location": args.location,
        "model": args.model,
        "status": resp.get("status", "completed"),
        "response_id": resp.get("id") or resp.get("response_id"),
        "timestamp": datetime.now(UTC).isoformat(),
        "path": repo_relative(saved_path),
        "mime_type": mime_type,
        "size_bytes": size_bytes,
        "sha256": digest,
        "aspect_ratio": args.aspect_ratio,
        "image_size": args.image_size,
        "thinking_level": args.thinking_level,
        "inputs": recorded_inputs,
        "previous_interaction_id": args.previous_interaction_id,
        "prompt": prompt,
        "estimated_cost_usd": est_cost,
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
    except ValueError as exc:
        print(f"Erro: {exc}", file=sys.stderr)
        return 2

    prompt = (
        args.prompt_file.read_text(encoding="utf-8").strip()
        if args.prompt_file is not None
        else args.prompt.strip()
    )
    if not prompt:
        print("Erro: prompt vazio.", file=sys.stderr)
        return 2

    if args.batch and args.backend == "vertex":
        print(
            "Erro: --batch é suportado apenas com --backend ai-studio "
            "(não compatível com --backend vertex).",
            file=sys.stderr,
        )
        return 2
    if args.batch and args.previous_interaction_id:
        print(
            "Erro: --batch não pode ser combinado com --previous-interaction-id.",
            file=sys.stderr,
        )
        return 2

    if args.batch:
        try:
            timeout_s = parse_duration_seconds(args.batch_timeout)
            poll_interval = validate_poll_interval(
                args.batch_poll_interval,
                "--batch-poll-interval",
            )
        except ValueError as exc:
            print(f"Erro: {exc}", file=sys.stderr)
            return 2

        req = BatchImageRequest(
            step_id=args.step_id or args.out.stem,
            prompt=prompt,
            out=args.out,
            model=args.model,
            aspect_ratio=args.aspect_ratio,
            image_size=args.image_size,
            output_mime_type=args.output_mime_type,
            thinking_level=args.thinking_level,
            inputs=tuple(args.inputs),
        )
        try:
            batch_result = run_batch_image_jobs(
                [req],
                manifest_path=args.manifest,
                budget_cap=args.budget_cap,
                poll_interval_s=poll_interval,
                timeout_s=timeout_s,
                no_wait=args.batch_no_wait,
                dry_run=args.dry_run,
            )
        except BudgetExceededError as exc:
            print(str(exc), file=sys.stderr)
            return 3
        except ValueError as exc:
            print(f"Erro: {exc}", file=sys.stderr)
            return 2
        except RuntimeError as exc:
            print(
                f"Erro Batch API imagem: {sanitize_secret_text(str(exc))}",
                file=sys.stderr,
            )
            return 1

        if args.dry_run:
            print(json.dumps(batch_result["payload"], indent=2, ensure_ascii=False))
            return 0
        failed_recs = batch_result.get("failed_records", [])
        if failed_recs:
            err_msg = sanitize_secret_text(str(failed_recs[0].get("error", "falha")))
            print(f"Erro Batch API imagem: {err_msg}", file=sys.stderr)
            return 1
        if not is_stdout_suppressed():
            records = batch_result["records"]
            output_obj = records[0] if len(records) == 1 else batch_result
            print(json.dumps(output_obj, indent=2, ensure_ascii=False))
        return 0

    est_cost = estimate_image_cost_usd(args.model, args.image_size, batch=False)
    try:
        with check_and_reserve_budget(
            args.manifest,
            est_cost,
            args.budget_cap,
            dry_run=args.dry_run,
        ) as manifest:
            if args.backend == "vertex":
                return _run_vertex_image(args, prompt, est_cost, manifest)

            local_bytes = 0
            for item in args.inputs:
                if item.startswith("files/"):
                    try:
                        validate_resource_name(item, "files/")
                    except ValueError as exc:
                        print(f"Erro: {exc}", file=sys.stderr)
                        return 2
                else:
                    p = Path(item)
                    if not p.is_file():
                        print(
                            f"Erro: arquivo de entrada ausente: {item}",
                            file=sys.stderr,
                        )
                        return 2
                    local_bytes += p.stat().st_size

            resolved_inputs: list[str] = []
            recorded_inputs: list[str] = []
            use_files_api = not args.dry_run and local_bytes > 10_000_000
            for item in args.inputs:
                if item.startswith("files/"):
                    safe_ref = validate_resource_name(item, "files/")
                    resolved_inputs.append(safe_ref)
                    recorded_inputs.append(safe_ref)
                else:
                    p = Path(item)
                    recorded_inputs.append(repo_relative(p))
                    resolved_inputs.append(
                        upload_file_uri(p) if use_files_api else safe_cli_path(p)
                    )

            if not args.dry_run:
                args.out.parent.mkdir(parents=True, exist_ok=True)

            cmd: list[str] = [
                "gemini-api",
                "image",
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

            try:
                proc = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    check=False,
                    timeout=_CLI_IMAGE_TIMEOUT_S,
                )
            except subprocess.TimeoutExpired:
                err_msg = (
                    f"Timeout ({_CLI_IMAGE_TIMEOUT_S:.1f}s) ao executar "
                    "gemini-api image."
                )
                if (
                    manifest is not None
                    and args.manifest is not None
                    and not args.dry_run
                ):
                    append_manifest(
                        args.manifest,
                        manifest,
                        _build_failed_image_record(
                            step_id=args.step_id or args.out.stem,
                            model=args.model,
                            provider="ai-studio",
                            aspect_ratio=args.aspect_ratio,
                            image_size=args.image_size,
                            inputs=recorded_inputs,
                            previous_interaction_id=args.previous_interaction_id,
                            prompt=prompt,
                            error=err_msg,
                        ),
                    )
                print(f"Erro gemini-api image: {err_msg}", file=sys.stderr)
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
                        _build_failed_image_record(
                            step_id=args.step_id or args.out.stem,
                            model=args.model,
                            provider="ai-studio",
                            aspect_ratio=args.aspect_ratio,
                            image_size=args.image_size,
                            inputs=recorded_inputs,
                            previous_interaction_id=args.previous_interaction_id,
                            prompt=prompt,
                            error=err_msg,
                        ),
                    )
                print(
                    f"Erro gemini-api image ({proc.returncode}): {err_msg}",
                    file=sys.stderr,
                )
                return proc.returncode

            try:
                payload = extract_json_payload(proc.stdout, "gemini-api image")
            except RuntimeError as exc:
                print(str(exc), file=sys.stderr)
                return 1

            if args.dry_run:
                print(json.dumps(payload, indent=2, ensure_ascii=False))
                return 0

            output_path = resolve_cli_output_path(payload, args.out)
            digest = sha256_file(output_path) if output_path.is_file() else None
            record = {
                "step_id": args.step_id or output_path.stem,
                "kind": "image",
                "provider": "ai-studio",
                "model": args.model,
                "status": payload.get("status", "completed"),
                "response_id": payload.get("response_id"),
                "timestamp": datetime.now(UTC).isoformat(),
                "path": repo_relative(output_path),
                "mime_type": payload.get("mime_type", args.output_mime_type),
                "size_bytes": payload.get(
                    "size_bytes",
                    output_path.stat().st_size if output_path.is_file() else None,
                ),
                "sha256": digest,
                "aspect_ratio": args.aspect_ratio,
                "image_size": args.image_size,
                "thinking_level": args.thinking_level,
                "inputs": recorded_inputs,
                "previous_interaction_id": args.previous_interaction_id,
                "prompt": prompt,
                "estimated_cost_usd": est_cost,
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
