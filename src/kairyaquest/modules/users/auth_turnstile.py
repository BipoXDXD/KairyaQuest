"""Verificação anti-robô via Cloudflare Turnstile Siteverify (fail-closed)."""

import logging
import re
from ipaddress import ip_address
from typing import Protocol

import httpx2

from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.modules.users.auth_errors import TurnstileVerificationError

_log = logging.getLogger(__name__)

TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
TURNSTILE_REGISTER_ACTION = "register"
MAX_TURNSTILE_TOKEN_LENGTH = 2048


def turnstile_is_configured(config: ConfiguracaoDeAuth) -> bool:
    """Verdadeiro somente com Turnstile habilitado, chaves e origem pública válidas."""
    return bool(
        config.auth_turnstile_enabled
        and config.auth_turnstile_site_key is not None
        and config.auth_turnstile_secret_key is not None
        and config.auth_public_origin is not None
    )


def turnstile_site_key(config: ConfiguracaoDeAuth) -> str | None:
    """Chave pública para o widget, ou `None` quando o Turnstile está desligado."""
    if not turnstile_is_configured(config):
        return None
    return config.auth_turnstile_site_key


def expected_turnstile_hostname(config: ConfiguracaoDeAuth) -> str:
    """Hostname esperado no retorno de Siteverify, derivado da origem pública."""
    assert config.auth_public_origin is not None
    assert config.auth_public_origin.host is not None
    return config.auth_public_origin.host.lower()


def _valid_remote_ip(value: str | None) -> str | None:
    if value is None:
        return None
    try:
        return str(ip_address(value))
    except ValueError:
        return None


def _sanitize_code(code: object) -> str:
    return re.sub(r"[^A-Za-z0-9._:-]", "?", str(code)[:32])


class TurnstileClient(Protocol):
    def verify(
        self,
        *,
        token: str,
        secret: str,
        expected_hostname: str,
        expected_action: str,
        remote_ip: str | None,
        timeout_seconds: float,
    ) -> None: ...


class HttpxTurnstileClient:
    """Valida o token Turnstile diretamente com a Cloudflare, sem redirecionamento."""

    def __init__(self, *, transport: httpx2.BaseTransport | None = None) -> None:
        self._transport = (
            transport
            if transport is not None
            else httpx2.HTTPTransport(retries=0, trust_env=False)
        )

    def verify(
        self,
        *,
        token: str,
        secret: str,
        expected_hostname: str,
        expected_action: str,
        remote_ip: str | None,
        timeout_seconds: float,
    ) -> None:
        if (
            not token
            or not token.strip()
            or len(token) > MAX_TURNSTILE_TOKEN_LENGTH
            or any(ord(ch) <= 0x1F or 0x7F <= ord(ch) <= 0x9F for ch in token)
        ):
            raise TurnstileVerificationError

        form_data: dict[str, str] = {"secret": secret, "response": token}
        valid_ip = _valid_remote_ip(remote_ip)
        if valid_ip is not None:
            form_data["remoteip"] = valid_ip

        try:
            with httpx2.Client(
                transport=self._transport,
                timeout=timeout_seconds,
                trust_env=False,
                follow_redirects=False,
            ) as client:
                response = client.post(TURNSTILE_VERIFY_URL, data=form_data)
        except httpx2.HTTPError as exc:
            _log.warning(
                "verificacao turnstile falhou no transporte (%s)", type(exc).__name__
            )
            raise TurnstileVerificationError from exc

        if response.status_code != 200:
            _log.warning(
                "verificacao turnstile retornou status %s", response.status_code
            )
            raise TurnstileVerificationError

        try:
            payload = response.json()
        except ValueError as exc:
            _log.warning("verificacao turnstile retornou JSON invalido")
            raise TurnstileVerificationError from exc

        if not isinstance(payload, dict):
            _log.warning("verificacao turnstile retornou corpo inesperado")
            raise TurnstileVerificationError

        if payload.get("success") is not True:
            raw_codes = payload.get("error-codes")
            codes = (
                ",".join(_sanitize_code(item) for item in raw_codes[:5])
                if isinstance(raw_codes, list)
                else ""
            )
            _log.warning(
                "verificacao turnstile recusada (%s)", codes or "success_false"
            )
            raise TurnstileVerificationError

        if payload.get("action") != expected_action:
            _log.warning("verificacao turnstile com action divergente")
            raise TurnstileVerificationError

        hostname = payload.get("hostname")
        if (
            not isinstance(hostname, str)
            or hostname.lower() != expected_hostname.lower()
        ):
            _log.warning("verificacao turnstile com hostname divergente")
            raise TurnstileVerificationError
