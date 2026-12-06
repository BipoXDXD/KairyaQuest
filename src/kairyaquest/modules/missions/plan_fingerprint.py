"""Impressão estável do corpo normalizado da criação de um plano semanal."""

import hashlib
import json
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from kairyaquest.modules.missions.cycle_schemas import PlanCreate


def creation_fingerprint(plan: PlanCreate) -> str:
    """SHA-256 de JSON ordenado/compacto em UTF-8, sem normalizar Unicode."""
    canonical = json.dumps(
        plan.model_dump(mode="json"),
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()
