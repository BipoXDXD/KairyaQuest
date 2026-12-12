"""Configuração de e-mail segura e independente da URL do banco."""

import os
from types import ModuleType

import pytest
from pydantic import ValidationError

from kairyaquest.core import config


@pytest.fixture
def email_config(monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    for name in os.environ:
        if name.startswith("KAIRYAQUEST_"):
            monkeypatch.delenv(name)
    return config


def test_defaults_sem_banco_mantem_email_inerte(email_config: ModuleType) -> None:
    cls = getattr(email_config, "ConfiguracaoDeEmail", None)
    assert cls is not None, "A3 ainda não declara configuração independente de e-mail"
    value = cls(_env_file=None)
    assert value.email_enabled is False
    assert value.email_api_key is None
    assert value.email_from is None
    assert value.email_public_base_url is None
    assert value.email_daily_limit == 0
    assert value.email_monthly_limit == 0
    assert value.email_max_attempts == 3
    assert value.email_timeout_seconds == 10
    assert value.email_lease_seconds == 60
    assert value.email_reserved_daily == 0
    assert value.email_reserved_monthly == 0


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("email_daily_limit", -1),
        ("email_monthly_limit", -1),
        ("email_reserved_daily", -1),
        ("email_reserved_monthly", True),
        ("email_max_attempts", 0),
        ("email_max_attempts", 4),
        ("email_timeout_seconds", 0),
        ("email_timeout_seconds", 11),
        ("email_lease_seconds", 59),
        ("email_from", "endereco-invalido"),
        ("email_api_key", "   "),
        ("email_public_base_url", "http://study.example.org"),
        ("email_public_base_url", "https://user:secret@study.example.org"),
        ("email_public_base_url", "https://study.example.org/private"),
        ("email_public_base_url", "https://study.example.org/?token=segredo"),
        ("email_public_base_url", "https://study.example.org/#segredo"),
    ],
)
def test_valor_invalido_e_recusado_sem_expor_segredo(
    email_config: ModuleType, field: str, value: object
) -> None:
    cls = getattr(email_config, "ConfiguracaoDeEmail", None)
    assert cls is not None, "A3 ainda não declara configuração independente de e-mail"
    with pytest.raises(ValidationError) as error:
        cls(_env_file=None, **{field: value})
    assert error.value.errors()[0]["loc"] == (field,)
    assert "input_value" not in str(error.value)
    assert "user:secret" not in str(error.value)


def test_settings_aceita_campos_no_env_e_oculta_chave(
    email_config: ModuleType, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_EMAIL_ENABLED", "true")
    monkeypatch.setenv("KAIRYAQUEST_EMAIL_API_KEY", "re_only_a_test")
    monkeypatch.setenv("KAIRYAQUEST_EMAIL_FROM", "noreply@example.org")
    monkeypatch.setenv("KAIRYAQUEST_EMAIL_PUBLIC_BASE_URL", "https://study.example.org")
    value = email_config.Settings(
        database_url="postgresql+psycopg://u:p@h/d", _env_file=None
    )
    assert getattr(value, "email_enabled", None) is True
    assert value.email_from == "noreply@example.org"
    assert value.email_api_key.get_secret_value() == "re_only_a_test"
    assert "re_only_a_test" not in repr(value)


@pytest.mark.parametrize("janela", ["daily", "monthly"])
@pytest.mark.parametrize("reserva", [50, 51])
def test_reserva_que_toma_o_limite_inteiro_e_recusada(
    email_config: ModuleType, janela: str, reserva: int
) -> None:
    with pytest.raises(ValidationError, match=f"email_reserved_{janela}"):
        email_config.ConfiguracaoDeEmail(
            _env_file=None,
            **{f"email_{janela}_limit": 50, f"email_reserved_{janela}": reserva},
        )


def test_reserva_menor_que_o_limite_e_aceita(email_config: ModuleType) -> None:
    value = email_config.ConfiguracaoDeEmail(
        _env_file=None,
        email_daily_limit=50,
        email_reserved_daily=49,
        email_monthly_limit=1000,
        email_reserved_monthly=300,
    )
    assert (value.email_reserved_daily, value.email_reserved_monthly) == (49, 300)


def test_com_limite_zero_a_reserva_nao_e_conferida(email_config: ModuleType) -> None:
    """Limite zero ja impede todo envio: a reserva nao tem o que tomar."""
    value = email_config.ConfiguracaoDeEmail(
        _env_file=None, email_reserved_daily=20, email_reserved_monthly=300
    )
    assert value.email_reserved_daily == 20
