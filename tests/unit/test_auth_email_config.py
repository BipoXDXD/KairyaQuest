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


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("email_daily_limit", -1),
        ("email_monthly_limit", -1),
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
