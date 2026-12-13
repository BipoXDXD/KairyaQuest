"""Configuração de auth valida política e recusa configuração insegura."""

from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from kairyaquest.core.config import ConfiguracaoDeAuth, Settings

RAIZ = Path(__file__).resolve().parents[2]


def test_defaults_fechados_e_prazos_coerentes(monkeypatch: pytest.MonkeyPatch) -> None:
    for field in ConfiguracaoDeAuth.model_fields:
        if field.startswith("auth_"):
            monkeypatch.delenv("KAIRYAQUEST_" + field.upper(), raising=False)
    config = ConfiguracaoDeAuth(_env_file=None)
    assert config.auth_public_origin is None
    assert config.auth_csrf_secret is None and config.auth_abuse_secret is None
    assert config.auth_trusted_proxy_ips == ()
    assert (
        config.auth_offline_seconds,
        config.auth_session_idle_seconds,
        config.auth_session_absolute_seconds,
    ) == (86400, 604800, 2592000)
    assert (
        config.auth_login_email_per_minute,
        config.auth_login_origin_per_minute,
        config.auth_request_email_per_hour,
        config.auth_request_origin_per_hour,
    ) == (5, 30, 3, 20)
    assert config.auth_pre_session_seconds == 1800
    assert (
        Settings(_env_file=None, database_url="unused").auth_session_idle_seconds
        == 604800
    )


@pytest.mark.parametrize(
    "values",
    [
        {"auth_csrf_secret": "short"},
        {"auth_abuse_secret": " " * 32},
        {"auth_csrf_secret": "x" * 32, "auth_abuse_secret": "x" * 32},
        {"auth_public_origin": "http://example.org"},
        {"auth_public_origin": "https://example.org/path"},
        {"auth_public_origin": "https://user:pass@example.org"},
        {"auth_public_origin": "https://example.org?q=x"},
        {"auth_session_idle_seconds": 0},
        {"auth_offline_seconds": 604801},
        {"auth_session_absolute_seconds": 1},
        {"auth_pre_session_seconds": -1},
        {"auth_login_email_per_minute": 0},
        {"auth_login_origin_per_minute": 0},
        {"auth_request_email_per_hour": 0},
        {"auth_request_origin_per_hour": 0},
        {"auth_session_idle_seconds": True},
        {"auth_login_email_per_minute": False},
        {"auth_pre_session_seconds": 1.5},
        {"auth_request_origin_per_hour": "abc"},
        {"email_daily_limit": True},
        {"email_max_attempts": False},
        {"auth_trusted_proxy_ips": ["*"]},
    ],
)
def test_recusa_valor_inseguro_sem_ecoa_segredo(values: dict[str, Any]) -> None:
    with pytest.raises(ValidationError) as error:
        ConfiguracaoDeAuth(_env_file=None, **values)
    assert "input_value" not in str(error.value)


def test_settings_recusa_chave_auth_desconhecida(tmp_path: Path) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text(
        "KAIRYAQUEST_DATABASE_URL=postgresql+psycopg://u:p@h/d\n"
        "KAIRYAQUEST_AUTH_UNKNOWN_KNOB=1\n",
        encoding="utf-8",
    )
    with pytest.raises(ValidationError) as error:
        Settings(_env_file=env_file)
    assert [err["type"] for err in error.value.errors()] == ["extra_forbidden"]


def test_env_example_declara_defaults_fechados_auth_e_email() -> None:
    declared = dict(
        line.split("=", 1)
        for line in (RAIZ / ".env.example").read_text(encoding="utf-8").splitlines()
        if line.startswith(("KAIRYAQUEST_AUTH_", "KAIRYAQUEST_EMAIL_")) and "=" in line
    )
    assert declared == {
        "KAIRYAQUEST_EMAIL_ENABLED": "false",
        "KAIRYAQUEST_EMAIL_PROVIDER": "resend",
        "KAIRYAQUEST_EMAIL_API_KEY": "",
        "KAIRYAQUEST_EMAIL_FROM": "",
        "KAIRYAQUEST_EMAIL_PUBLIC_BASE_URL": "",
        "KAIRYAQUEST_EMAIL_DAILY_LIMIT": "0",
        "KAIRYAQUEST_EMAIL_MONTHLY_LIMIT": "0",
        "KAIRYAQUEST_EMAIL_RESERVED_DAILY": "0",
        "KAIRYAQUEST_EMAIL_RESERVED_MONTHLY": "0",
        "KAIRYAQUEST_EMAIL_MAX_ATTEMPTS": "3",
        "KAIRYAQUEST_EMAIL_TIMEOUT_SECONDS": "10",
        "KAIRYAQUEST_EMAIL_LEASE_SECONDS": "60",
        "KAIRYAQUEST_AUTH_PUBLIC_ORIGIN": "",
        "KAIRYAQUEST_AUTH_CSRF_SECRET": "",
        "KAIRYAQUEST_AUTH_ABUSE_SECRET": "",
        "KAIRYAQUEST_AUTH_TRUSTED_PROXY_IPS": "[]",
        "KAIRYAQUEST_AUTH_REQUIRE_TRUSTED_PROXY": "false",
        "KAIRYAQUEST_AUTH_SESSION_IDLE_SECONDS": "604800",
        "KAIRYAQUEST_AUTH_SESSION_ABSOLUTE_SECONDS": "2592000",
        "KAIRYAQUEST_AUTH_OFFLINE_SECONDS": "86400",
        "KAIRYAQUEST_AUTH_PRE_SESSION_SECONDS": "1800",
        "KAIRYAQUEST_AUTH_LOGIN_EMAIL_PER_MINUTE": "5",
        "KAIRYAQUEST_AUTH_LOGIN_ORIGIN_PER_MINUTE": "30",
        "KAIRYAQUEST_AUTH_REQUEST_EMAIL_PER_HOUR": "3",
        "KAIRYAQUEST_AUTH_REQUEST_ORIGIN_PER_HOUR": "20",
        "KAIRYAQUEST_AUTH_GOOGLE_ENABLED": "false",
        "KAIRYAQUEST_AUTH_GOOGLE_CLIENT_ID": "",
        "KAIRYAQUEST_AUTH_GOOGLE_CLIENT_SECRET": "",
        "KAIRYAQUEST_AUTH_TURNSTILE_ENABLED": "false",
        "KAIRYAQUEST_AUTH_TURNSTILE_SITE_KEY": "",
        "KAIRYAQUEST_AUTH_TURNSTILE_SECRET_KEY": "",
        "KAIRYAQUEST_AUTH_TURNSTILE_TIMEOUT_SECONDS": "5",
    }


def test_proxies_sao_enderecos_exatos() -> None:
    config = ConfiguracaoDeAuth(
        _env_file=None, auth_trusted_proxy_ips=["127.0.0.1", "2001:0db8::1"]
    )
    assert config.auth_trusted_proxy_ips == ("127.0.0.1", "2001:db8::1")
