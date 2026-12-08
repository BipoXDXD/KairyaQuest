"""Testes unitários do fluxo OAuth 2.0 + PKCE Google (cookie, JWT e cliente HTTP)."""

import base64
import hashlib
import json
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse

import httpx2
import pytest
from pydantic import HttpUrl, SecretStr

from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.modules.users import auth_google
from kairyaquest.modules.users.auth_errors import GoogleOAuthError

NOW = datetime(2026, 12, 7, 18, 0, tzinfo=UTC)
SECRET = b"s" * 32
CLIENT_ID = "client-123.apps.googleusercontent.com"
CLIENT_SECRET = "google-client-secret-test"
REDIRECT_URI = "https://study.example.org/api/auth/google/callback"


def _auth_config(
    *,
    enabled: bool = True,
    client_id: str | None = CLIENT_ID,
    client_secret: str | None = CLIENT_SECRET,
    origin: str | None = "https://study.example.org",
    csrf_secret: str | None = "c" * 32,
    abuse_secret: str | None = "a" * 32,
) -> ConfiguracaoDeAuth:
    return ConfiguracaoDeAuth(
        _env_file=None,
        database_url="postgresql+psycopg://u:p@localhost:55432/d",
        auth_google_enabled=enabled,
        auth_google_client_id=client_id,
        auth_google_client_secret=SecretStr(client_secret) if client_secret else None,
        auth_public_origin=HttpUrl(origin) if origin else None,
        auth_csrf_secret=SecretStr(csrf_secret) if csrf_secret else None,
        auth_abuse_secret=SecretStr(abuse_secret) if abuse_secret else None,
    )


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _fake_id_token(claims: object) -> str:
    header = _b64(b'{"alg":"RS256","typ":"JWT"}')
    payload = _b64(json.dumps(claims).encode("utf-8"))
    return f"{header}.{payload}.sig"


def test_google_oauth_is_configured_exige_todos_os_campos() -> None:
    assert auth_google.google_oauth_is_configured(_auth_config()) is True
    assert auth_google.google_oauth_is_configured(_auth_config(enabled=False)) is False
    assert auth_google.google_oauth_is_configured(_auth_config(client_id=None)) is False
    assert (
        auth_google.google_oauth_is_configured(_auth_config(client_secret=None))
        is False
    )
    assert auth_google.google_oauth_is_configured(_auth_config(origin=None)) is False
    assert (
        auth_google.google_oauth_is_configured(_auth_config(csrf_secret=None)) is False
    )
    assert (
        auth_google.google_oauth_is_configured(_auth_config(abuse_secret=None)) is False
    )
    assert auth_google.google_redirect_uri(_auth_config(origin="https://k.io/")) == (
        "https://k.io/api/auth/google/callback"
    )


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (None, "/headquarters"),
        ("", "/headquarters"),
        ("   ", "/headquarters"),
        ("https://evil.example/steal", "/headquarters"),
        ("//evil.example/steal", "/headquarters"),
        ("/\\evil.example", "/headquarters"),
        ("/" + "a" * 200, "/headquarters"),
        ("/journal\r\nLocation: evil", "/headquarters"),
        ("/journal\x00bad", "/headquarters"),
        ("/journal\\bad", "/headquarters"),
        ("/\t/evil.example", "/headquarters"),
        ("/\x0b/evil.example", "/headquarters"),
        ("/ journal", "/headquarters"),
        ("/café", "/headquarters"),
        ("  /journal?tab=recent  ", "/journal?tab=recent"),
    ],
)
def test_sanitize_return_to_bloqueia_open_redirect(
    raw: str | None, expected: str
) -> None:
    assert auth_google.sanitize_return_to(raw) == expected


def test_build_authorize_url_e_cookie_pkce_valido() -> None:
    config = _auth_config()
    url, cookie_val = auth_google.build_google_authorize_url(
        config, now=NOW, return_to="/subjects"
    )
    parsed = urlparse(url)
    assert f"{parsed.scheme}://{parsed.netloc}{parsed.path}" == (
        auth_google.GOOGLE_AUTH_URL
    )
    params = parse_qs(parsed.query)
    assert params["client_id"] == [CLIENT_ID]
    assert params["redirect_uri"] == [REDIRECT_URI]
    assert params["response_type"] == ["code"]
    assert params["scope"] == ["openid email profile"]
    assert params["code_challenge_method"] == ["S256"]
    assert params["prompt"] == ["select_account"]

    decoded = auth_google.decode_oauth_cookie(
        cookie_val, secret=b"c" * 32, now=NOW + timedelta(seconds=30)
    )
    assert decoded.state == params["state"][0]
    assert decoded.nonce == params["nonce"][0]
    assert decoded.return_to == "/subjects"
    expected_challenge = _b64(
        hashlib.sha256(decoded.code_verifier.encode("ascii")).digest()
    )
    assert params["code_challenge"] == [expected_challenge]
    assert decoded.state not in repr(decoded)


def test_decode_oauth_cookie_recusa_adulteracao_expiracao_e_tipos() -> None:
    with pytest.raises(GoogleOAuthError):
        auth_google.decode_oauth_cookie(None, secret=SECRET, now=NOW)
    with pytest.raises(GoogleOAuthError):
        auth_google.decode_oauth_cookie("sem-ponto", secret=SECRET, now=NOW)

    valid_state = auth_google.OAuthCookieState(
        state="s1",
        nonce="n1",
        code_verifier="v1",
        return_to="/journal",
        expires_at=int(NOW.timestamp()) + 120,
    )
    cookie = auth_google.encode_oauth_cookie(valid_state, secret=SECRET)
    with pytest.raises(GoogleOAuthError):
        auth_google.decode_oauth_cookie(cookie + "x", secret=SECRET, now=NOW)
    with pytest.raises(GoogleOAuthError):
        auth_google.decode_oauth_cookie(cookie, secret=b"x" * 32, now=NOW)
    with pytest.raises(GoogleOAuthError):
        auth_google.decode_oauth_cookie(
            cookie, secret=SECRET, now=NOW + timedelta(seconds=120)
        )

    def _signed_raw(raw_bytes: bytes) -> str:
        b64 = _b64(raw_bytes)
        return f"{b64}.{auth_google._sign_payload(b64, SECRET)}"

    bad_payloads: list[bytes] = [
        b"{not-json",
        b"\xff\xfe",
        b'["lista"]',
        json.dumps(
            {
                "state": 1,
                "nonce": "n",
                "code_verifier": "v",
                "return_to": "/",
                "exp": 9999999999,
            }
        ).encode(),
        json.dumps(
            {
                "state": "s",
                "nonce": "n",
                "code_verifier": "v",
                "return_to": "/",
                "exp": True,
            }
        ).encode(),
    ]
    for raw in bad_payloads:
        with pytest.raises(GoogleOAuthError):
            auth_google.decode_oauth_cookie(_signed_raw(raw), secret=SECRET, now=NOW)


def test_httpx_google_oauth_client_default_init_e_sucesso() -> None:
    default_client = auth_google.HttpxGoogleOAuthClient()
    assert default_client._transport is not None

    base_claims = {
        "iss": "https://accounts.google.com",
        "aud": CLIENT_ID,
        "exp": int((NOW + timedelta(minutes=5)).timestamp()),
        "nonce": "nonce-123",
        "sub": "sub-google-1",
        "email_verified": True,
        "email": "Ana.Silva@example.org",
        "name": "Ana via Claims",
    }

    def handler(request: httpx2.Request) -> httpx2.Response:
        if str(request.url) == auth_google.GOOGLE_TOKEN_URL:
            return httpx2.Response(
                200,
                json={
                    "access_token": "acc-123",
                    "id_token": _fake_id_token(base_claims),
                },
            )
        assert str(request.url) == auth_google.GOOGLE_USERINFO_URL
        assert request.headers["authorization"] == "Bearer acc-123"
        return httpx2.Response(
            200,
            json={
                "sub": "sub-google-1",
                "email_verified": True,
                "email": "ana.silva@example.org",
                "name": "Ana Userinfo",
            },
        )

    client = auth_google.HttpxGoogleOAuthClient(transport=httpx2.MockTransport(handler))
    identity = client.exchange_and_verify(
        code="code-1",
        code_verifier="verif-1",
        expected_nonce="nonce-123",
        redirect_uri=REDIRECT_URI,
        client_id=CLIENT_ID,
        client_secret=CLIENT_SECRET,
        now=NOW,
    )
    assert identity == auth_google.GoogleUserIdentity(
        subject="sub-google-1",
        email="ana.silva@example.org",
        display_name="Ana Userinfo",
        email_verified=True,
    )
    assert "ana.silva@example.org" not in repr(identity)


def test_httpx_google_oauth_client_fallback_nome() -> None:
    claims = {
        "iss": "accounts.google.com",
        "aud": CLIENT_ID,
        "exp": int((NOW + timedelta(minutes=5)).timestamp()),
        "nonce": "n-1",
        "sub": "sub-1",
        "email_verified": True,
        "email": "a@example.org",
        "name": "Nome Claims",
    }

    def _run_with_names(claim_name: object, ui_name: object) -> str:
        c = dict(claims)
        c["name"] = claim_name

        def handler(request: httpx2.Request) -> httpx2.Response:
            if str(request.url) == auth_google.GOOGLE_TOKEN_URL:
                return httpx2.Response(
                    200, json={"access_token": "tok", "id_token": _fake_id_token(c)}
                )
            return httpx2.Response(
                200,
                json={
                    "sub": "sub-1",
                    "email_verified": True,
                    "email": "a@example.org",
                    "name": ui_name,
                },
            )

        res = auth_google.HttpxGoogleOAuthClient(
            transport=httpx2.MockTransport(handler)
        ).exchange_and_verify(
            code="c",
            code_verifier="v",
            expected_nonce="n-1",
            redirect_uri=REDIRECT_URI,
            client_id=CLIENT_ID,
            client_secret=CLIENT_SECRET,
            now=NOW,
        )
        return res.display_name

    assert _run_with_names("Nome Claims", None) == "Nome Claims"
    assert _run_with_names(123, 456) == ""


@pytest.mark.parametrize(
    "scenario",
    [
        "token_500",
        "token_non_dict",
        "token_missing_fields",
        "token_bad_jwt_parts",
        "token_bad_jwt_b64",
        "token_bad_jwt_utf8",
        "token_jwt_non_dict",
        "claims_bad_iss",
        "claims_bad_aud",
        "claims_exp_bool",
        "claims_exp_expired",
        "claims_bad_nonce",
        "claims_empty_sub",
        "claims_unverified",
        "claims_bad_email",
        "userinfo_401",
        "userinfo_non_dict",
        "userinfo_sub_mismatch",
        "userinfo_unverified",
        "userinfo_email_non_str",
        "userinfo_email_mismatch",
        "httpx_network_error",
        "token_invalid_json",
    ],
)
def test_httpx_google_oauth_client_recusa_respostas_invalidas(scenario: str) -> None:
    claims: dict[str, object] = {
        "iss": "https://accounts.google.com",
        "aud": CLIENT_ID,
        "exp": int((NOW + timedelta(minutes=5)).timestamp()),
        "nonce": "nonce-123",
        "sub": "sub-1",
        "email_verified": True,
        "email": "a@example.org",
    }

    def handler(request: httpx2.Request) -> httpx2.Response:
        is_token = str(request.url) == auth_google.GOOGLE_TOKEN_URL
        if scenario == "httpx_network_error":
            raise httpx2.ConnectError("tls fail", request=request)
        if is_token:
            if scenario == "token_500":
                return httpx2.Response(500, json={"error": "down"})
            if scenario == "token_non_dict":
                return httpx2.Response(200, json=["bad"])
            if scenario == "token_invalid_json":
                return httpx2.Response(200, content=b"{bad-json")
            if scenario == "token_missing_fields":
                return httpx2.Response(200, json={"access_token": "ok"})
            if scenario == "token_bad_jwt_parts":
                return httpx2.Response(
                    200, json={"access_token": "ok", "id_token": "only.two"}
                )
            if scenario == "token_bad_jwt_b64":
                return httpx2.Response(
                    200, json={"access_token": "ok", "id_token": "a.!!!.c"}
                )
            if scenario == "token_bad_jwt_utf8":
                return httpx2.Response(
                    200,
                    json={"access_token": "ok", "id_token": f"a.{_b64(b'\xff\xfe')}.c"},
                )
            if scenario == "token_jwt_non_dict":
                return httpx2.Response(
                    200,
                    json={
                        "access_token": "ok",
                        "id_token": f"a.{_b64(b'["list"]')}.c",
                    },
                )
            if scenario == "claims_bad_iss":
                claims["iss"] = "https://evil.example"
            elif scenario == "claims_bad_aud":
                claims["aud"] = "other-client"
            elif scenario == "claims_exp_bool":
                claims["exp"] = True
            elif scenario == "claims_exp_expired":
                claims["exp"] = int(NOW.timestamp())
            elif scenario == "claims_bad_nonce":
                claims["nonce"] = "wrong-nonce"
            elif scenario == "claims_empty_sub":
                claims["sub"] = ""
            elif scenario == "claims_unverified":
                claims["email_verified"] = False
            elif scenario == "claims_bad_email":
                claims["email"] = 99
            return httpx2.Response(
                200,
                json={"access_token": "ok", "id_token": _fake_id_token(claims)},
            )

        if scenario == "userinfo_401":
            return httpx2.Response(401, json={"error": "denied"})
        if scenario == "userinfo_non_dict":
            return httpx2.Response(200, json=["list"])
        userinfo: dict[str, object] = {
            "sub": "sub-1",
            "email_verified": True,
            "email": "a@example.org",
        }
        if scenario == "userinfo_sub_mismatch":
            userinfo["sub"] = "sub-2"
        elif scenario == "userinfo_unverified":
            userinfo["email_verified"] = False
        elif scenario == "userinfo_email_non_str":
            userinfo["email"] = None
        elif scenario == "userinfo_email_mismatch":
            userinfo["email"] = "other@example.org"
        return httpx2.Response(200, json=userinfo)

    client = auth_google.HttpxGoogleOAuthClient(transport=httpx2.MockTransport(handler))
    with pytest.raises(GoogleOAuthError):
        client.exchange_and_verify(
            code="code",
            code_verifier="verifier",
            expected_nonce="nonce-123",
            redirect_uri=REDIRECT_URI,
            client_id=CLIENT_ID,
            client_secret=CLIENT_SECRET,
            now=NOW,
        )


def test_sanitize_display_name() -> None:
    assert auth_google._sanitize_display_name("  Ana\x00\nSilva  ", "ana@x.org") == (
        "AnaSilva"
    )
    assert len(auth_google._sanitize_display_name("A" * 100, "ana@x.org")) == 80
    assert auth_google._sanitize_display_name("\x00\x7f   ", "aluno.dojo@x.org") == (
        "aluno.dojo"
    )
