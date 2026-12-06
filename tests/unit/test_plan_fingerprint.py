"""Vetores compartilhados com TypeScript: normalização, Unicode e ordem."""

import json
from pathlib import Path
from typing import Any

import pytest

from kairyaquest.modules.missions.cycle_schemas import PlanCreate
from kairyaquest.modules.missions.plan_fingerprint import creation_fingerprint

FIXTURES = Path(__file__).parents[1] / "fixtures/plan_creation_fingerprints.json"
CASES: list[dict[str, Any]] = json.loads(FIXTURES.read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_fingerprint_confere_vetores_canonicos(case: dict[str, Any]) -> None:
    plan = PlanCreate.model_validate(case["input"])
    assert plan.model_dump(mode="json") == case["normalized"]
    assert creation_fingerprint(plan) == case["sha256"]
    reordered = {key: case["input"][key] for key in reversed(case["input"])}
    assert creation_fingerprint(PlanCreate.model_validate(reordered)) == case["sha256"]


def test_ordem_dos_dias_faz_parte_da_criacao() -> None:
    plan = PlanCreate.model_validate(CASES[0]["input"])
    plan.days.reverse()
    assert creation_fingerprint(plan) != CASES[0]["sha256"]


def test_espacos_nao_sao_aparados_no_fingerprint() -> None:
    plan = PlanCreate.model_validate(CASES[1]["input"])
    plan.days[0].instructions = plan.days[0].instructions.strip()
    assert creation_fingerprint(plan) != CASES[1]["sha256"]
