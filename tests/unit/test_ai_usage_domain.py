"""A guarda recusa números inválidos antes de chegar ao PostgreSQL."""

from dataclasses import replace

import pytest

from kairyaquest.modules.ai_usage.domain import AIObservedUsage, AIPolicy

POLICY = AIPolicy(1, 1, 1, 1, 1, 1, 1, 1, 1)


@pytest.mark.parametrize("field", list(AIPolicy.__dataclass_fields__))
@pytest.mark.parametrize("invalid", [-1, True])
def test_policy_recusa_campo_negativo_ou_booleano(field: str, invalid: int) -> None:
    with pytest.raises(ValueError):
        replace(POLICY, **{field: invalid})


@pytest.mark.parametrize("field", ["input_tokens", "output_tokens"])
@pytest.mark.parametrize("invalid", [-1, True])
def test_usage_recusa_numero_negativo_ou_booleano(field: str, invalid: int) -> None:
    with pytest.raises(ValueError):
        AIObservedUsage(**{"input_tokens": 0, "output_tokens": 0, field: invalid})


def test_zero_e_aceito_pela_policy_para_representar_ia_desabilitada() -> None:
    assert replace(POLICY, global_daily_tokens=0).global_daily_tokens == 0
    assert AIObservedUsage(0, 0).input_tokens == 0
