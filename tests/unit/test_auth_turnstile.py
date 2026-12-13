"""Testes unitários do cliente fail-closed de verificação Cloudflare Turnstile."""

import logging
from urllib.parse import parse_qs

import httpx2
import pytest
from pydantic import HttpUrl, SecretStr

from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.modules.users import auth_turnstile
from kairyaquest.modules.users.auth_errors import TurnstileVerificationError

SITEKEY = "0x4AAAAAAA_test_sitekey"
SECRET = "turnstile-secret-never-logged"
HOSTNAME = "study.example.org"
TOKEN = "turnstile.token.valido.001"


def _auth_config(
    *,
    enabled: bool = True,
    site_key: str | None = SITEKEY,
    secret_key: str | None = SECRET,
    origin: str | None = f"https://{HOSTNAME}",
) -> ConfiguracaoDeAuth:
    if enabled and site_key and secret_key and origin:
        return ConfiguracaoDeAuth(
            _env_file=None,
            auth_turnstile_enabled=True,
            auth_turnstile_site_key=site_key,
            auth_turnstile_secret_key=SecretStr(secret_key),
            auth_public_origin=HttpUrl(origin),
        )
    return ConfiguracaoDeAuth(
        _env_file=None,
        auth_turnstile_enabled=False,
        auth_turnstile_site_key=site_key,
        auth_turnstile_secret_key=SecretStr(secret_key) if secret_key else None,
        auth_public_origin=HttpUrl(origin) if origin else None,
    )


def test_turnstile_helpers_de_configuracao() -> None:
    cfg = _auth_config()
    assert auth_turnstile.turnstile_is_configured(cfg) is True
    assert auth_turnstile.turnstile_site_key(cfg) == SITEKEY
    assert auth_turnstile.expected_turnstile_hostname(cfg) == HOSTNAME

    cfg_off = _auth_config(enabled=False)
    assert auth_turnstile.turnstile_is_configured(cfg_off) is False
    assert auth_turnstile.turnstile_site_key(cfg_off) is None

    cfg_no_origin = _auth_config(enabled=False, origin=None)
    assert auth_turnstile.turnstile_is_configured(cfg_no_origin) is False
    assert auth_turnstile.turnstile_site_key(cfg_no_origin) is None
    assert isinstance(
        auth_turnstile.HttpxTurnstileClient()._transport, httpx2.HTTPTransport
    )


@pytest.mark.parametrize(
    "token",
    [
        "",
        "   ",
        "tok\r\nen",
        "tok\nen",
        "tok\ten",
        "tok\x00en",
        "tok\x7fen",
        "a" * (auth_turnstile.MAX_TURNSTILE_TOKEN_LENGTH + 1),
    ],
)
def test_turnstile_recusa_token_invalido_antes_da_rede(token: str) -> None:
    called = False

    def handler(_request: httpx2.Request) -> httpx2.Response:
        nonlocal called
        called = True
        return httpx2.Response(200, json={"success": True})

    client = auth_turnstile.HttpxTurnstileClient(
        transport=httpx2.MockTransport(handler)
    )
    with pytest.raises(TurnstileVerificationError):
        client.verify(
            token=token,
            secret=SECRET,
            expected_hostname=HOSTNAME,
            expected_action=auth_turnstile.TURNSTILE_REGISTER_ACTION,
            remote_ip="203.0.113.10",
            timeout_seconds=5.0,
        )
    assert called is False


@pytest.mark.parametrize("remote_ip", ["203.0.113.10", "invalido-nao-ip", None])
def test_turnstile_sucesso_envia_form_urlencoded_e_filtra_remoteip(
    remote_ip: str | None,
) -> None:
    captured: dict[str, object] = {}

    def handler(request: httpx2.Request) -> httpx2.Response:
        captured["url"] = str(request.url)
        captured["method"] = request.method
        captured["content_type"] = request.headers.get("content-type")
        captured["form"] = parse_qs(request.content.decode("utf-8"))
        return httpx2.Response(
            200,
            json={
                "success": True,
                "action": "register",
                "hostname": "STUDY.EXAMPLE.ORG",
            },
        )

    client = auth_turnstile.HttpxTurnstileClient(
        transport=httpx2.MockTransport(handler)
    )
    client.verify(
        token=TOKEN,
        secret=SECRET,
        expected_hostname=HOSTNAME,
        expected_action="register",
        remote_ip=remote_ip,
        timeout_seconds=4.0,
    )

    assert captured["url"] == auth_turnstile.TURNSTILE_VERIFY_URL
    assert captured["method"] == "POST"
    assert "application/x-www-form-urlencoded" in str(captured["content_type"])
    form = captured["form"]
    assert isinstance(form, dict)
    assert form["secret"] == [SECRET]
    assert form["response"] == [TOKEN]
    if remote_ip == "203.0.113.10":
        assert form["remoteip"] == ["203.0.113.10"]
    else:
        assert "remoteip" not in form


@pytest.mark.parametrize(
    "scenario",
    [
        "status_502",
        "invalid_json",
        "non_dict_json",
        "success_false",
        "success_false_no_codes",
        "success_non_bool",
        "action_mismatch",
        "hostname_missing",
        "hostname_mismatch",
        "timeout",
        "connect_error",
    ],
)
def test_turnstile_fail_closed_e_logs_saneados(
    scenario: str, caplog: pytest.LogCaptureFixture
) -> None:
    def handler(request: httpx2.Request) -> httpx2.Response:
        if scenario == "timeout":
            raise httpx2.ReadTimeout("timeout", request=request)
        if scenario == "connect_error":
            raise httpx2.ConnectError("network down", request=request)
        if scenario == "status_502":
            return httpx2.Response(502, text="bad gateway")
        if scenario == "invalid_json":
            return httpx2.Response(200, content=b"{invalid")
        if scenario == "non_dict_json":
            return httpx2.Response(200, json=["unexpected"])
        if scenario == "success_false":
            return httpx2.Response(
                200,
                json={
                    "success": False,
                    "error-codes": ["invalid-input-response", "bad\ncode"],
                    "action": "register",
                    "hostname": HOSTNAME,
                },
            )
        if scenario == "success_false_no_codes":
            return httpx2.Response(
                200,
                json={"success": False, "action": "register", "hostname": HOSTNAME},
            )
        if scenario == "success_non_bool":
            return httpx2.Response(
                200,
                json={"success": "true", "action": "register", "hostname": HOSTNAME},
            )
        if scenario == "action_mismatch":
            return httpx2.Response(
                200,
                json={"success": True, "action": "login", "hostname": HOSTNAME},
            )
        if scenario == "hostname_missing":
            return httpx2.Response(200, json={"success": True, "action": "register"})
        return httpx2.Response(
            200,
            json={
                "success": True,
                "action": "register",
                "hostname": "evil.example.org",
            },
        )

    client = auth_turnstile.HttpxTurnstileClient(
        transport=httpx2.MockTransport(handler)
    )
    with (
        caplog.at_level(
            logging.WARNING, logger="kairyaquest.modules.users.auth_turnstile"
        ),
        pytest.raises(TurnstileVerificationError),
    ):
        client.verify(
            token=TOKEN,
            secret=SECRET,
            expected_hostname=HOSTNAME,
            expected_action="register",
            remote_ip="203.0.113.10",
            timeout_seconds=5.0,
        )

    logs = "\n".join(rec.getMessage() for rec in caplog.records)
    assert logs
    assert SECRET not in logs
    assert TOKEN not in logs
    assert "203.0.113.10" not in logs
