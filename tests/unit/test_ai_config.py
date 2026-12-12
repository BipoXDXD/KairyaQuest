"""Configuracao minima de politica de IA: defaults seguros e validacao estrita."""

import os
from dataclasses import fields
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

import kairyaquest.modules.ai_usage.dependencies as ai_usage_dependencies
import kairyaquest.modules.flashcards.dependencies as flashcards_dependencies
import kairyaquest.modules.tutoring.dependencies as dependencies
from kairyaquest.core.config import ConfiguracaoDeIA, Settings
from kairyaquest.core.prompts import PromptInvalidoError
from kairyaquest.main import app
from kairyaquest.modules.ai_usage.domain import AIPolicy

RAIZ = Path(__file__).resolve().parents[2]

AI_DEFAULT_VALUES: dict[str, int] = {
    "ai_user_daily_requests": 6,
    "ai_global_daily_requests": 0,
    "ai_user_daily_tokens": 0,
    "ai_global_daily_tokens": 0,
    "ai_global_requests_per_minute": 0,
    "ai_global_tokens_per_minute": 0,
    "ai_user_concurrency": 1,
    "ai_global_concurrency": 0,
    "ai_reserved_ttl_seconds": 120,
}
# A fila e da API, e nao da reserva: estes campos ficam fora do `AIPolicy`.
QUEUE_DEFAULT_VALUES: dict[str, int] = {
    "ai_queue_wait_seconds": 60,
    "ai_queue_max_waiting": 3,
}


@pytest.fixture
def clean_ai_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Remove KAIRYAQUEST_* do ambiente e muda para diretorio vazio sem .env."""
    for name in list(os.environ):
        if name.startswith("KAIRYAQUEST_"):
            monkeypatch.delenv(name, raising=False)
    monkeypatch.chdir(tmp_path)


@pytest.mark.usefixtures("clean_ai_env")
def test_defaults_seguros_sem_env_file() -> None:
    config = ConfiguracaoDeIA(_env_file=None)
    assert issubclass(Settings, ConfiguracaoDeIA)

    ai_fields = {
        name for name in ConfiguracaoDeIA.model_fields if name.startswith("ai_")
    }
    assert ai_fields == set(AI_DEFAULT_VALUES) | set(QUEUE_DEFAULT_VALUES)
    assert {name.removeprefix("ai_") for name in AI_DEFAULT_VALUES} == {
        field.name for field in fields(AIPolicy)
    }
    for name, expected in (AI_DEFAULT_VALUES | QUEUE_DEFAULT_VALUES).items():
        assert getattr(config, name) == expected

    settings = Settings(_env_file=None, database_url="postgresql+psycopg://u:p@h/d")
    for name, expected in AI_DEFAULT_VALUES.items():
        assert getattr(settings, name) == expected

    # Preserva o teto diario existente do chat e os defaults fechados de auth/email.
    assert settings.tutor_daily_turn_limit == 60
    assert settings.email_enabled is False
    assert settings.auth_public_origin is None

    # Nao adiciona configuracao de provedor, modelo ou endpoint.
    assert not any(
        any(token in field for token in ("provider", "model", "endpoint"))
        for field in ConfiguracaoDeIA.model_fields
    )


@pytest.mark.usefixtures("clean_ai_env")
@pytest.mark.parametrize("field_name", [*AI_DEFAULT_VALUES, *QUEUE_DEFAULT_VALUES])
@pytest.mark.parametrize("bad_value", [-1, "abc", 1.5, True, False])
def test_valores_invalidos_recusados_sem_ecoar_entrada(
    field_name: str, bad_value: Any
) -> None:
    with pytest.raises(ValidationError) as error:
        ConfiguracaoDeIA(_env_file=None, **{field_name: bad_value})
    assert error.value.errors()[0]["loc"] == (field_name,)
    assert "input_value" not in str(error.value)


@pytest.mark.usefixtures("clean_ai_env")
@pytest.mark.parametrize("field_name", list(QUEUE_DEFAULT_VALUES))
def test_fila_recusa_zero(field_name: str) -> None:
    valores: dict[str, Any] = {field_name: 0}
    with pytest.raises(ValidationError) as error:
        ConfiguracaoDeIA(_env_file=None, **valores)
    assert error.value.errors()[0]["loc"] == (field_name,)


@pytest.mark.usefixtures("clean_ai_env")
def test_settings_rejeita_variavel_ai_desconhecida(tmp_path: Path) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text(
        "KAIRYAQUEST_DATABASE_URL=postgresql+psycopg://u:p@h/d\n"
        "KAIRYAQUEST_AI_PROVIDER=groq\n",
        encoding="utf-8",
    )
    with pytest.raises(ValidationError) as error:
        Settings(_env_file=env_file)
    assert [err["type"] for err in error.value.errors()] == ["extra_forbidden"]


def test_env_example_declara_exatamente_os_campos_seguros() -> None:
    declared: dict[str, str] = {}
    for line in (RAIZ / ".env.example").read_text(encoding="utf-8").splitlines():
        if line.startswith("KAIRYAQUEST_AI_") and "=" in line:
            key, val = line.split("=", 1)
            declared[key] = val

    expected = {
        f"KAIRYAQUEST_{k.upper()}": str(v)
        for k, v in (AI_DEFAULT_VALUES | QUEUE_DEFAULT_VALUES).items()
    }
    assert declared == expected


@pytest.mark.usefixtures("clean_ai_env")
def test_get_tutoria_injeta_politica_ia_do_settings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(dependencies, "_tutoria", None)
    monkeypatch.setenv("KAIRYAQUEST_DATABASE_URL", "postgresql+psycopg://u:p@h/d")
    monkeypatch.setenv("KAIRYAQUEST_GROQ_API_KEY", "gsk-teste")

    padrao = dependencies.get_tutoria()
    assert padrao is not None
    assert padrao.max_tokens == 2048
    assert padrao.politica_ia == AIPolicy(
        user_daily_requests=6,
        global_daily_requests=0,
        user_daily_tokens=0,
        global_daily_tokens=0,
        global_requests_per_minute=0,
        global_tokens_per_minute=0,
        user_concurrency=1,
        global_concurrency=0,
        reserved_ttl_seconds=120,
    )

    monkeypatch.setattr(dependencies, "_tutoria", None)
    monkeypatch.setenv("KAIRYAQUEST_AI_GLOBAL_DAILY_REQUESTS", "500")
    monkeypatch.setenv("KAIRYAQUEST_AI_USER_DAILY_TOKENS", "50000")
    monkeypatch.setenv("KAIRYAQUEST_AI_GLOBAL_DAILY_TOKENS", "200000")
    monkeypatch.setenv("KAIRYAQUEST_AI_GLOBAL_REQUESTS_PER_MINUTE", "30")
    monkeypatch.setenv("KAIRYAQUEST_AI_GLOBAL_TOKENS_PER_MINUTE", "10000")
    monkeypatch.setenv("KAIRYAQUEST_AI_USER_CONCURRENCY", "2")
    monkeypatch.setenv("KAIRYAQUEST_AI_GLOBAL_CONCURRENCY", "8")
    monkeypatch.setenv("KAIRYAQUEST_AI_RESERVED_TTL_SECONDS", "90")

    custom = dependencies.get_tutoria()
    assert custom is not None
    assert custom.politica_ia == AIPolicy(
        user_daily_requests=6,
        global_daily_requests=500,
        user_daily_tokens=50000,
        global_daily_tokens=200000,
        global_requests_per_minute=30,
        global_tokens_per_minute=10000,
        user_concurrency=2,
        global_concurrency=8,
        reserved_ttl_seconds=90,
    )
    monkeypatch.setattr(dependencies, "_tutoria", None)


@pytest.mark.usefixtures("clean_ai_env")
def test_flashcards_get_ai_policy_usa_configuracao_real(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Nao exige KAIRYAQUEST_DATABASE_URL e usa defaults fechados de ConfiguracaoDeIA.
    padrao = flashcards_dependencies.get_ai_policy()
    assert padrao == AIPolicy(
        user_daily_requests=6,
        global_daily_requests=0,
        user_daily_tokens=0,
        global_daily_tokens=0,
        global_requests_per_minute=0,
        global_tokens_per_minute=0,
        user_concurrency=1,
        global_concurrency=0,
        reserved_ttl_seconds=120,
    )

    monkeypatch.setenv("KAIRYAQUEST_AI_GLOBAL_DAILY_REQUESTS", "250")
    monkeypatch.setenv("KAIRYAQUEST_AI_USER_DAILY_TOKENS", "40000")
    monkeypatch.setenv("KAIRYAQUEST_AI_GLOBAL_DAILY_TOKENS", "150000")
    monkeypatch.setenv("KAIRYAQUEST_AI_GLOBAL_REQUESTS_PER_MINUTE", "20")
    monkeypatch.setenv("KAIRYAQUEST_AI_GLOBAL_TOKENS_PER_MINUTE", "8000")
    monkeypatch.setenv("KAIRYAQUEST_AI_USER_CONCURRENCY", "3")
    monkeypatch.setenv("KAIRYAQUEST_AI_GLOBAL_CONCURRENCY", "6")
    monkeypatch.setenv("KAIRYAQUEST_AI_RESERVED_TTL_SECONDS", "60")
    custom = flashcards_dependencies.get_ai_policy()
    assert ai_usage_dependencies.get_quota_policy() == custom

    monkeypatch.setattr(dependencies, "_tutoria", None)
    monkeypatch.setenv("KAIRYAQUEST_DATABASE_URL", "postgresql+psycopg://u:p@h/d")
    monkeypatch.setenv("KAIRYAQUEST_GROQ_API_KEY", "gsk-teste")
    tutoria = dependencies.get_tutoria()
    assert tutoria is not None
    assert custom == tutoria.politica_ia
    monkeypatch.setattr(dependencies, "_tutoria", None)


def test_startup_valida_prompts_de_flashcards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fastapi.testclient import TestClient

    def _falha() -> None:
        raise PromptInvalidoError("prompt vazio: cards.pt-BR.md")

    monkeypatch.setattr("kairyaquest.main.cards_prompts", _falha)
    cliente = TestClient(app)
    with pytest.raises(PromptInvalidoError, match=r"cards\.pt-BR\.md"):
        cliente.__enter__()
