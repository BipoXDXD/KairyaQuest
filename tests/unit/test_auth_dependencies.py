"""Endereço de abuso só pode vir de cadeia explicitamente confiável."""

from typing import Any

import pytest
from starlette.requests import Request

from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.modules.users.auth_dependencies import trusted_client_origin
from kairyaquest.modules.users.auth_errors import CsrfRejectedError


@pytest.mark.parametrize(
    "peer,forwarded,proxies,expected",
    [
        ("10.0.0.1", "203.0.113.1", (), "10.0.0.1"),
        (None, "203.0.113.1", (), "unknown"),
        ("10.0.0.1", None, ("10.0.0.1",), "10.0.0.1"),
        ("10.0.0.1", "203.0.113.1, 10.0.0.2", ("10.0.0.1", "10.0.0.2"), "203.0.113.1"),
        ("10.0.0.1", "198.51.100.9, 203.0.113.1", ("10.0.0.1",), "203.0.113.1"),
        ("10.0.0.1", "10.0.0.2", ("10.0.0.1", "10.0.0.2"), "10.0.0.2"),
    ],
)
def test_origem_de_abuso_confiavel(
    peer: str | None, forwarded: str | None, proxies: tuple[str, ...], expected: str
) -> None:
    scope: dict[str, Any] = {
        "type": "http",
        "client": None if peer is None else (peer, 1234),
        "headers": []
        if forwarded is None
        else [(b"x-forwarded-for", forwarded.encode())],
    }
    config = ConfiguracaoDeAuth(_env_file=None, auth_trusted_proxy_ips=proxies)
    assert trusted_client_origin(Request(scope), config) == expected


def test_header_invalido_de_proxy_recusado() -> None:
    request = Request(
        {
            "type": "http",
            "client": ("10.0.0.1", 1234),
            "headers": [(b"x-forwarded-for", b"not-an-ip")],
        }
    )
    with pytest.raises(CsrfRejectedError):
        trusted_client_origin(
            request,
            ConfiguracaoDeAuth(_env_file=None, auth_trusted_proxy_ips=("10.0.0.1",)),
        )
