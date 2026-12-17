#!/usr/bin/env python3
"""Orquestrador idempotente de lotes de mídia (imagens Batch API e vídeos Omni)."""

from __future__ import annotations

import argparse
import json
import sys
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
from typing import Any

_SCRIPTS_DIR = Path(__file__).resolve().parent
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

import gen_images  # noqa: E402
import gen_video_omni  # noqa: E402
from media_common import (  # noqa: E402
    current_spend_usd,
    load_manifest,
    loads_strict_json,
    parse_duration_seconds,
    repo_relative,
    resolve_gcp_project,
    sanitize_secret_text,
    sha256_file,
    suppress_stdout_output,
    validate_budget_cap,
    validate_gcs_uri,
    validate_model_name,
    validate_poll_interval,
    vertex_interactions_base_url,
)

_VALID_BACKENDS = frozenset({"ai-studio", "vertex"})
_VALID_KINDS = frozenset({"image", "video"})
_VALID_IMAGE_SIZES = frozenset({"512", "1K", "2K"})
_VALID_VIDEO_RESOLUTIONS = frozenset({"360p", "720p", "1080p"})


@dataclass(frozen=True)
class PlannedItem:
    """Item validado de um plano de geração de mídia."""

    step_id: str
    kind: str
    prompt: str
    out: Path
    inputs: tuple[str, ...]
    aspect_ratio: str
    model: str
    image_size: str
    output_mime_type: str
    thinking_level: str
    resolution: str
    duration: int
    task: str | None
    poll_timeout: str
    poll_interval: float
    use_batch: bool
    expected_sha256: str | None
    estimated_cost_usd: float


@dataclass(frozen=True)
class ParsedPlan:
    """Plano JSON validado e normalizado para execução em lote."""

    max_budget_usd: float
    backend: str
    project: str | None
    location: str
    gcs_uri: str | None
    batch_poll_interval: float
    batch_timeout_s: float
    batch_no_wait: bool
    items: tuple[PlannedItem, ...]


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """Analisa argumentos de linha de comando."""
    parser = argparse.ArgumentParser(
        description=(
            "Executa plano de geração de imagens e vídeos com idempotência por "
            "SHA-256, agrupamento Batch API e trava de orçamento pré-execução."
        ),
    )
    parser.add_argument(
        "--plan",
        type=Path,
        required=True,
        help="Arquivo JSON descrevendo o lote de itens.",
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        default=None,
        help="Manifesto de estado JSON (opcional; padrão: próprio arquivo do plano).",
    )
    parser.add_argument(
        "--max-budget-usd",
        type=float,
        default=None,
        help="Sobrescreve o teto max_budget_usd definido no plano.",
    )
    parser.add_argument(
        "--concurrency",
        type=int,
        default=1,
        help="Concorrência para vídeos pendentes (1 a 3; padrão: 1).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Valida, calcula pendências e orçamento sem disparar chamadas à API.",
    )
    return parser.parse_args(argv)


def _read_prompt(item: dict[str, Any], step_id: str) -> str:
    """Resolve prompt inline ou via prompt_file garantindo texto não vazio."""
    raw_prompt = item.get("prompt")
    raw_file = item.get("prompt_file")
    if raw_prompt is not None and raw_file is not None:
        raise ValueError(
            f"Item {step_id!r}: informe apenas 'prompt' ou 'prompt_file', não ambos."
        )
    if raw_file is not None:
        if not isinstance(raw_file, str) or not raw_file.strip():
            raise ValueError(f"Item {step_id!r}: 'prompt_file' inválido.")
        prompt_path = Path(raw_file)
        if not prompt_path.is_file():
            raise ValueError(f"Item {step_id!r}: arquivo de prompt ausente: {raw_file}")
        text = prompt_path.read_text(encoding="utf-8").strip()
    elif isinstance(raw_prompt, str):
        text = raw_prompt.strip()
    else:
        raise ValueError(f"Item {step_id!r}: 'prompt' ou 'prompt_file' é obrigatório.")
    if not text:
        raise ValueError(f"Item {step_id!r}: prompt não pode ser vazio.")
    return text


def _parse_plan(
    plan_data: dict[str, Any],
    *,
    cli_max_budget: float | None,
) -> ParsedPlan:
    """Valida o esquema completo do plano JSON e retorna ParsedPlan normalizado."""
    raw_budget = (
        cli_max_budget
        if cli_max_budget is not None
        else plan_data.get("max_budget_usd")
    )
    if raw_budget is None:
        raise ValueError(
            "Campo 'max_budget_usd' deve ser número finito maior que zero."
        )
    max_budget_usd = validate_budget_cap(raw_budget, "max_budget_usd")

    backend = str(plan_data.get("backend", "ai-studio"))
    if backend not in _VALID_BACKENDS:
        raise ValueError(
            f"Backend inválido {backend!r}; esperado 'ai-studio' ou 'vertex'."
        )

    raw_project = plan_data.get("project")
    if raw_project is not None and not isinstance(raw_project, str):
        raise ValueError("Campo 'project' deve ser string.")
    project = resolve_gcp_project(raw_project)
    location = str(plan_data.get("location", "global"))
    raw_gcs = plan_data.get("gcs_uri")
    if raw_gcs is not None:
        if not isinstance(raw_gcs, str):
            raise ValueError("Campo 'gcs_uri' deve ser string.")
        validate_gcs_uri(raw_gcs)

    if backend == "vertex":
        if not project:
            raise ValueError(
                "Backend 'vertex' exige 'project' no plano ou "
                "GOOGLE_CLOUD_PROJECT/GCLOUD_PROJECT no ambiente."
            )
        vertex_interactions_base_url(project, location)

    default_batch_images = backend == "ai-studio"
    raw_batch_images = plan_data.get("batch_images", default_batch_images)
    if not isinstance(raw_batch_images, bool):
        raise ValueError("Campo 'batch_images' deve ser booleano.")
    if backend == "vertex" and raw_batch_images:
        raise ValueError(
            "Campo 'batch_images=true' não é suportado com backend 'vertex'."
        )

    raw_batch_poll = plan_data.get("batch_poll_interval", 10.0)
    batch_poll_interval = validate_poll_interval(
        raw_batch_poll,
        "batch_poll_interval",
    )
    batch_timeout_raw = str(plan_data.get("batch_timeout", "30m"))
    batch_timeout_s = parse_duration_seconds(batch_timeout_raw)
    batch_no_wait = bool(plan_data.get("batch_no_wait", False))

    raw_items = plan_data.get("items")
    if not isinstance(raw_items, list) or not raw_items:
        raise ValueError("Plano deve conter lista não vazia em 'items'.")

    seen_steps: set[str] = set()
    planned: list[PlannedItem] = []

    for idx, entry in enumerate(raw_items):
        if not isinstance(entry, dict):
            raise ValueError(f"Item #{idx} deve ser objeto JSON.")
        step_id = entry.get("step_id")
        if not isinstance(step_id, str) or not step_id.strip():
            raise ValueError(f"Item #{idx}: 'step_id' obrigatório.")
        step_id = step_id.strip()
        if step_id in seen_steps:
            raise ValueError(f"Item duplicado: step_id={step_id!r}.")
        seen_steps.add(step_id)

        kind = entry.get("kind")
        if not isinstance(kind, str) or kind not in _VALID_KINDS:
            raise ValueError(f"Item {step_id!r}: 'kind' deve ser 'image' ou 'video'.")

        out_raw = entry.get("out")
        if not isinstance(out_raw, str) or not out_raw.strip():
            raise ValueError(f"Item {step_id!r}: 'out' é obrigatório.")
        out_path = Path(out_raw)

        prompt = _read_prompt(entry, step_id)

        raw_inputs = entry.get("inputs", [])
        if not isinstance(raw_inputs, list) or not all(
            isinstance(x, str) for x in raw_inputs
        ):
            raise ValueError(f"Item {step_id!r}: 'inputs' deve ser lista de strings.")
        inputs = tuple(raw_inputs)

        aspect_ratio = str(entry.get("aspect_ratio", "16:9"))
        expected_sha = entry.get("expected_sha256")
        if expected_sha is not None and not isinstance(expected_sha, str):
            raise ValueError(f"Item {step_id!r}: 'expected_sha256' deve ser string.")
        normalized_expected_sha = (
            expected_sha.strip().lower() if isinstance(expected_sha, str) else None
        )

        item_batch = entry.get("batch")
        if item_batch is not None and not isinstance(item_batch, bool):
            raise ValueError(f"Item {step_id!r}: 'batch' deve ser booleano.")

        if kind == "video":
            if item_batch is True:
                raise ValueError(
                    f"Item {step_id!r}: gemini-omni-1.2-flash não suporta Batch API "
                    "(defina batch=false ou omita 'batch' para vídeos)."
                )
            model = validate_model_name(
                str(entry.get("model", gen_video_omni.DEFAULT_MODEL))
            )
            resolution = str(entry.get("resolution", "1080p"))
            if resolution not in _VALID_VIDEO_RESOLUTIONS:
                raise ValueError(
                    f"Item {step_id!r}: resolução inválida {resolution!r} "
                    "(permitido: 360p, 720p, 1080p)."
                )
            raw_dur = entry.get("duration", 5)
            if isinstance(raw_dur, bool) or not isinstance(raw_dur, int):
                raise ValueError(f"Item {step_id!r}: 'duration' deve ser inteiro.")
            if not 3 <= raw_dur <= 15:
                raise ValueError(
                    f"Item {step_id!r}: 'duration' precisa estar entre 3 e 15s."
                )
            task_raw = entry.get("task")
            if task_raw is not None and not isinstance(task_raw, str):
                raise ValueError(f"Item {step_id!r}: 'task' deve ser string.")
            poll_timeout = str(entry.get("poll_timeout", "15m"))
            parse_duration_seconds(poll_timeout)
            poll_interval = validate_poll_interval(
                entry.get("poll_interval", 5.0),
                f"Item {step_id!r} poll_interval",
            )
            est_cost = gen_video_omni.estimate_video_cost_usd(resolution, raw_dur)
            planned.append(
                PlannedItem(
                    step_id=step_id,
                    kind="video",
                    prompt=prompt,
                    out=out_path,
                    inputs=inputs,
                    aspect_ratio=aspect_ratio,
                    model=model,
                    image_size="2K",
                    output_mime_type="video/mp4",
                    thinking_level="high",
                    resolution=resolution,
                    duration=raw_dur,
                    task=task_raw,
                    poll_timeout=poll_timeout,
                    poll_interval=poll_interval,
                    use_batch=False,
                    expected_sha256=normalized_expected_sha,
                    estimated_cost_usd=est_cost,
                )
            )
            continue

        # kind == "image"
        image_size = str(entry.get("image_size", "2K"))
        if image_size not in _VALID_IMAGE_SIZES:
            raise ValueError(
                f"Item {step_id!r}: image_size inválido {image_size!r} "
                "(4K bloqueado; permitido: 512, 1K, 2K)."
            )
        use_batch = raw_batch_images if item_batch is None else item_batch
        if use_batch and backend == "vertex":
            raise ValueError(
                f"Item {step_id!r}: Batch API não é suportada com backend 'vertex'."
            )
        model = validate_model_name(str(entry.get("model", gen_images.DEFAULT_MODEL)))
        output_mime_type = str(entry.get("output_mime_type", "image/png"))
        thinking_level = str(entry.get("thinking_level", "high"))
        est_cost = gen_images.estimate_image_cost_usd(
            model,
            image_size,
            batch=use_batch,
        )
        planned.append(
            PlannedItem(
                step_id=step_id,
                kind="image",
                prompt=prompt,
                out=out_path,
                inputs=inputs,
                aspect_ratio=aspect_ratio,
                model=model,
                image_size=image_size,
                output_mime_type=output_mime_type,
                thinking_level=thinking_level,
                resolution="1080p",
                duration=5,
                task=None,
                poll_timeout="15m",
                poll_interval=5.0,
                use_batch=use_batch,
                expected_sha256=normalized_expected_sha,
                estimated_cost_usd=est_cost,
            )
        )

    return ParsedPlan(
        max_budget_usd=max_budget_usd,
        backend=backend,
        project=project,
        location=location,
        gcs_uri=raw_gcs,
        batch_poll_interval=batch_poll_interval,
        batch_timeout_s=batch_timeout_s,
        batch_no_wait=batch_no_wait,
        items=tuple(planned),
    )


def _is_verified_on_disk(
    item: PlannedItem,
    manifest: dict[str, Any],
) -> str | None:
    """Retorna SHA-256 se o arquivo existe e está íntegro conforme manifesto/item."""
    if not item.out.is_file():
        return None
    actual_sha = sha256_file(item.out)
    if item.expected_sha256 and actual_sha == item.expected_sha256:
        return actual_sha

    rel_out = repo_relative(item.out)
    calls = manifest.get("calls", [])
    if not isinstance(calls, list):
        return None
    for call in reversed(calls):
        if not isinstance(call, dict):
            continue
        if call.get("status") != "completed":
            continue
        recorded_sha = call.get("sha256")
        if not isinstance(recorded_sha, str) or recorded_sha.lower() != actual_sha:
            continue
        if call.get("step_id") == item.step_id or call.get("path") == rel_out:
            return actual_sha
    return None


def _build_image_cli_argv(
    item: PlannedItem,
    *,
    backend: str,
    project: str | None,
    location: str,
    gcs_uri: str | None,
    manifest_path: Path,
    budget_cap: float,
) -> list[str]:
    """Monta argv para chamada de `gen_images.main`."""
    argv: list[str] = [
        f"--prompt={item.prompt}",
        "--backend",
        backend,
        "--model",
        item.model,
        "--aspect-ratio",
        item.aspect_ratio,
        "--image-size",
        item.image_size,
        "--thinking-level",
        item.thinking_level,
        "--output-mime-type",
        item.output_mime_type,
        "--out",
        str(item.out),
        "--manifest",
        str(manifest_path),
        "--step-id",
        item.step_id,
        "--budget-cap",
        str(budget_cap),
    ]
    if backend == "vertex":
        if project:
            argv.extend(["--project", project])
        argv.extend(["--location", location])
        if gcs_uri:
            argv.extend(["--gcs-uri", gcs_uri])
    for inp in item.inputs:
        argv.extend(["-i", inp])
    return argv


def _build_video_cli_argv(
    item: PlannedItem,
    *,
    backend: str,
    project: str | None,
    location: str,
    gcs_uri: str | None,
    manifest_path: Path,
    budget_cap: float,
) -> list[str]:
    """Monta argv para chamada de `gen_video_omni.main`."""
    argv: list[str] = [
        f"--prompt={item.prompt}",
        "--backend",
        backend,
        "--model",
        item.model,
        "--aspect-ratio",
        item.aspect_ratio,
        "--resolution",
        item.resolution,
        "--duration",
        str(item.duration),
        "--poll-timeout",
        item.poll_timeout,
        "--out",
        str(item.out),
        "--manifest",
        str(manifest_path),
        "--step-id",
        item.step_id,
        "--budget-cap",
        str(budget_cap),
    ]
    if backend == "vertex":
        if project:
            argv.extend(["--project", project])
        argv.extend(["--location", location])
        argv.extend(["--poll-interval", str(item.poll_interval)])
        if gcs_uri:
            argv.extend(["--gcs-uri", gcs_uri])
    if item.task:
        argv.extend(["--task", item.task])
    for inp in item.inputs:
        argv.extend(["-i", inp])
    return argv


def main(argv: list[str] | None = None) -> int:
    """Ponto de entrada do orquestrador de lotes."""
    args = parse_args(argv)
    if not 1 <= args.concurrency <= 3:
        print("Erro: --concurrency deve estar entre 1 e 3.", file=sys.stderr)
        return 2
    if not args.plan.is_file():
        print(f"Erro: arquivo de plano ausente: {args.plan}", file=sys.stderr)
        return 2

    try:
        plan_data = loads_strict_json(
            args.plan.read_text(encoding="utf-8"),
            f"plano {args.plan.name}",
        )
        if not isinstance(plan_data, dict):
            raise ValueError("Plano JSON deve ser um objeto na raiz.")
        plan = _parse_plan(plan_data, cli_max_budget=args.max_budget_usd)
    except ValueError as exc:
        print(f"Erro de validação do plano: {exc}", file=sys.stderr)
        return 2

    manifest_path = args.manifest
    if manifest_path is None:
        raw_manifest = plan_data.get("manifest")
        manifest_path = (
            Path(raw_manifest)
            if isinstance(raw_manifest, str) and raw_manifest.strip()
            else args.plan
        )

    try:
        manifest = load_manifest(
            manifest_path,
            default_budget_cap_usd=plan.max_budget_usd,
        )
        already_spent = current_spend_usd(manifest)
    except ValueError as exc:
        print(f"Erro ao carregar manifesto: {exc}", file=sys.stderr)
        return 2

    skipped: list[dict[str, Any]] = []
    pending: list[PlannedItem] = []
    for item in plan.items:
        verified_sha = _is_verified_on_disk(item, manifest)
        if verified_sha is not None:
            skipped.append(
                {
                    "step_id": item.step_id,
                    "kind": item.kind,
                    "status": "skipped_verified",
                    "path": repo_relative(item.out),
                    "sha256": verified_sha,
                    "estimated_cost_usd": 0.0,
                }
            )
        else:
            pending.append(item)

    estimated_pending_cost = round(
        sum(item.estimated_cost_usd for item in pending),
        6,
    )

    if (
        not args.dry_run
        and round(already_spent + estimated_pending_cost, 6) > plan.max_budget_usd
    ):
        print(
            f"BLOQUEADO: gasto atual ${already_spent:.4f} + pendente estimado "
            f"${estimated_pending_cost:.4f} ultrapassa max_budget_usd "
            f"${plan.max_budget_usd:.2f}. Nenhum job foi disparado.",
            file=sys.stderr,
        )
        return 3

    if args.dry_run:
        summary = {
            "dry_run": True,
            "backend": plan.backend,
            "max_budget_usd": plan.max_budget_usd,
            "skipped": skipped,
            "pending": [
                {
                    "step_id": item.step_id,
                    "kind": item.kind,
                    "out": repo_relative(item.out),
                    "use_batch": item.use_batch,
                    "estimated_cost_usd": item.estimated_cost_usd,
                }
                for item in pending
            ],
            "executed": [],
            "failed": [],
            "estimated_pending_cost_usd": estimated_pending_cost,
            "total_spend_usd": already_spent,
        }
        print(json.dumps(summary, indent=2, ensure_ascii=False))
        return 0

    executed: list[dict[str, Any]] = []
    failed: list[dict[str, Any]] = []
    summary_lock = threading.Lock()

    batch_image_groups: dict[str, list[PlannedItem]] = {}
    standard_images: list[PlannedItem] = []
    pending_videos: list[PlannedItem] = []
    for item in pending:
        if item.kind == "image" and item.use_batch and plan.backend == "ai-studio":
            batch_image_groups.setdefault(item.model, []).append(item)
        elif item.kind == "image":
            standard_images.append(item)
        else:
            pending_videos.append(item)

    # 1. Imagens agrupadas em 1 job Batch API por modelo
    for _model, group in batch_image_groups.items():
        batch_reqs = [
            gen_images.BatchImageRequest(
                step_id=it.step_id,
                prompt=it.prompt,
                out=it.out,
                model=it.model,
                aspect_ratio=it.aspect_ratio,
                image_size=it.image_size,
                output_mime_type=it.output_mime_type,
                thinking_level=it.thinking_level,
                inputs=it.inputs,
            )
            for it in group
        ]
        try:
            res = gen_images.run_batch_image_jobs(
                batch_reqs,
                manifest_path=manifest_path,
                manifest=manifest,
                budget_cap=plan.max_budget_usd,
                poll_interval_s=plan.batch_poll_interval,
                timeout_s=plan.batch_timeout_s,
                no_wait=plan.batch_no_wait,
                dry_run=False,
            )
            completed_recs = res.get("completed_records")
            failed_recs = res.get("failed_records")
            if completed_recs is None and failed_recs is None:
                all_recs = res.get("records", [])
                completed_recs = [r for r in all_recs if r.get("status") != "failed"]
                failed_recs = [r for r in all_recs if r.get("status") == "failed"]

            for rec in completed_recs or []:
                executed.append(
                    {
                        "step_id": rec.get("step_id"),
                        "kind": "image",
                        "status": rec.get("status", "completed"),
                        "pricing_tier": "batch",
                        "batch_job_name": rec.get("batch_job_name"),
                        "sha256": rec.get("sha256"),
                        "estimated_cost_usd": rec.get("estimated_cost_usd", 0.0),
                    }
                )
            for rec in failed_recs or []:
                failed.append(
                    {
                        "step_id": rec.get("step_id"),
                        "kind": "image",
                        "status": "failed",
                        "pricing_tier": "batch",
                        "batch_job_name": rec.get("batch_job_name"),
                        "error": sanitize_secret_text(str(rec.get("error", ""))),
                    }
                )
        except (RuntimeError, ValueError, OSError) as exc:
            err_msg = sanitize_secret_text(str(exc))
            already_executed_ids = {e.get("step_id") for e in executed}
            already_failed_ids = {f.get("step_id") for f in failed}
            for it in group:
                if (
                    it.step_id in already_executed_ids
                    or it.step_id in already_failed_ids
                ):
                    continue
                failed.append(
                    {
                        "step_id": it.step_id,
                        "kind": "image",
                        "status": "failed",
                        "error": err_msg,
                    }
                )

    # 2. Imagens sem Batch API (standard ou Vertex AI)
    for it in standard_images:
        img_argv = _build_image_cli_argv(
            it,
            backend=plan.backend,
            project=plan.project,
            location=plan.location,
            gcs_uri=plan.gcs_uri,
            manifest_path=manifest_path,
            budget_cap=plan.max_budget_usd,
        )
        with suppress_stdout_output():
            rc = gen_images.main(img_argv)
        if rc == 0:
            executed.append(
                {
                    "step_id": it.step_id,
                    "kind": "image",
                    "status": "completed",
                    "path": repo_relative(it.out),
                    "sha256": sha256_file(it.out) if it.out.is_file() else None,
                    "estimated_cost_usd": it.estimated_cost_usd,
                }
            )
        else:
            failed.append(
                {
                    "step_id": it.step_id,
                    "kind": "image",
                    "status": "failed",
                    "returncode": rc,
                }
            )

    # 3. Vídeos pendentes (sequencial ou ThreadPoolExecutor limitado a 1..3)
    def _exec_video(video_item: PlannedItem) -> tuple[PlannedItem, int]:
        vid_argv = _build_video_cli_argv(
            video_item,
            backend=plan.backend,
            project=plan.project,
            location=plan.location,
            gcs_uri=plan.gcs_uri,
            manifest_path=manifest_path,
            budget_cap=plan.max_budget_usd,
        )
        with suppress_stdout_output():
            rc = gen_video_omni.main(vid_argv)
        return video_item, rc

    def _record_video_outcome(video_item: PlannedItem, rc: int) -> None:
        with summary_lock:
            if rc == 0:
                executed.append(
                    {
                        "step_id": video_item.step_id,
                        "kind": "video",
                        "status": "completed",
                        "path": repo_relative(video_item.out),
                        "sha256": (
                            sha256_file(video_item.out)
                            if video_item.out.is_file()
                            else None
                        ),
                        "estimated_cost_usd": video_item.estimated_cost_usd,
                    }
                )
            else:
                failed.append(
                    {
                        "step_id": video_item.step_id,
                        "kind": "video",
                        "status": "failed",
                        "returncode": rc,
                    }
                )

    if len(pending_videos) <= 1 or args.concurrency == 1:
        for vid_item in pending_videos:
            item_done, rc = _exec_video(vid_item)
            _record_video_outcome(item_done, rc)
    else:
        with ThreadPoolExecutor(max_workers=args.concurrency) as executor:
            futures = [executor.submit(_exec_video, v) for v in pending_videos]
            for fut in as_completed(futures):
                item_done, rc = fut.result()
                _record_video_outcome(item_done, rc)

    latest_manifest = load_manifest(
        manifest_path,
        default_budget_cap_usd=plan.max_budget_usd,
    )
    total_spend = current_spend_usd(latest_manifest)
    summary = {
        "dry_run": False,
        "backend": plan.backend,
        "max_budget_usd": plan.max_budget_usd,
        "skipped": skipped,
        "executed": executed,
        "failed": failed,
        "estimated_pending_cost_usd": estimated_pending_cost,
        "total_spend_usd": total_spend,
    }
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0 if not failed else 1


if __name__ == "__main__":
    raise SystemExit(main())
