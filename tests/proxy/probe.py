"""Contrato HTTP do Nginx real; a autorização do backend tem sua matriz A/B."""

import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection, HTTPMessage

COOKIE = "__Host-kairyaquest-session"
ORIGIN = "https://study.example.org"
EXPECTED_CSP_DIRECTIVES = {
    "default-src": "'self'",
    "script-src": "'self'",
    "style-src": "'self' 'unsafe-inline'",
    "img-src": "'self' data: blob:",
    "font-src": "'self'",
    "media-src": "'self' blob:",
    "connect-src": "'self'",
    "worker-src": "'self'",
    "manifest-src": "'self'",
    "object-src": "'none'",
    "base-uri": "'self'",
    "frame-ancestors": "'none'",
    "form-action": "'self'",
}
EXPECTED_PERMISSIONS_POLICY = (
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
)


def request(
    method: str, path: str, headers: dict[str, str] | None = None, body: bytes = b""
) -> tuple[int, HTTPMessage, bytes]:
    connection = HTTPConnection("proxy", 8080, timeout=5)
    try:
        connection.request(method, path, headers=headers or {}, body=body)
        with connection.getresponse() as response:
            return response.status, response.headers, response.read()
    finally:
        connection.close()


class PublicShellPrivateApiTest(unittest.TestCase):
    def assert_security_headers(self, headers: HTTPMessage) -> None:
        csp = headers.get("Content-Security-Policy")
        self.assertIsNotNone(csp)
        assert csp is not None
        directives: dict[str, str] = {}
        for part in csp.split(";"):
            entry = part.strip()
            if not entry:
                continue
            name, _, value = entry.partition(" ")
            directives[name] = value.strip()
        self.assertEqual(directives, EXPECTED_CSP_DIRECTIVES)
        self.assertNotIn("'unsafe-inline'", directives["script-src"])
        self.assertNotIn("'unsafe-eval'", directives["script-src"])
        self.assertEqual(headers.get("Permissions-Policy"), EXPECTED_PERMISSIONS_POLICY)

    def assert_no_store(self, headers: HTTPMessage) -> None:
        self.assertEqual(headers.get_all("Cache-Control"), ["private, no-store"])
        self.assertIsNone(headers.get("WWW-Authenticate"))
        self.assertIsNone(headers.get("Access-Control-Allow-Origin"))
        self.assertEqual(headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(headers.get("X-Frame-Options"), "DENY")
        self.assertEqual(headers.get("Referrer-Policy"), "same-origin")
        self.assertEqual(headers.get("X-Robots-Tag"), "noindex, nofollow")
        self.assert_security_headers(headers)

    def test_html_and_api_enforce_strict_csp_and_permissions_policy(self) -> None:
        for method, path, req_headers in (
            ("GET", "/", {}),
            ("GET", "/headquarters", {}),
            ("GET", "/api/me", {}),
            ("GET", "/api/me", {"Cookie": f"{COOKIE}=account-a"}),
            ("GET", "/api/status/500", {"Cookie": f"{COOKIE}=account-a"}),
        ):
            with self.subTest(method=method, path=path, req_headers=req_headers):
                _status, headers, _body = request(method, path, req_headers)
                self.assert_security_headers(headers)

    def test_public_shell_is_identical_for_anonymous_and_two_accounts(self) -> None:
        bodies = []
        for cookie in (None, "account-a", "account-b"):
            for path in ("/", "/headquarters", "/flashcards/synthetic-deck"):
                with self.subTest(cookie=cookie, path=path):
                    status, headers, body = request(
                        "GET",
                        path,
                        {} if cookie is None else {"Cookie": f"{COOKIE}={cookie}"},
                    )
                    self.assertEqual(status, 200)
                    self.assert_no_store(headers)
                    self.assertTrue(
                        headers.get("Content-Type", "").startswith("text/html")
                    )
                    bodies.append(body)
        self.assertEqual(len(set(bodies)), 1)
        self.assertIn(b"KairyaQuest synthetic public shell", bodies[0])
        self.assertNotIn(b"account-a", bodies[0])
        self.assertNotIn(b"account-b", bodies[0])

    def test_public_installation_files_have_real_mime_types(self) -> None:
        for path, content_type, marker in (
            ("/sw.js", "application/javascript", b"synthetic-worker"),
            (
                "/manifest.webmanifest",
                "application/manifest+json",
                b"synthetic-manifest",
            ),
        ):
            with self.subTest(path=path):
                status, headers, body = request("GET", path)
                self.assertEqual(status, 200)
                self.assertTrue(
                    headers.get("Content-Type", "").startswith(content_type)
                )
                self.assertIn(marker, body)
                self.assert_no_store(headers)

    def test_anonymous_and_basic_requests_reach_cookie_authorization(self) -> None:
        for headers in ({}, {"Authorization": "Basic c3ludGhldGljOnRlc3Q="}):
            with self.subTest(headers=headers):
                status, response_headers, body = request("GET", "/api/me", headers)
                self.assertEqual(status, 401)
                self.assert_no_store(response_headers)
                self.assertEqual(json.loads(body), {"code": "authentication_required"})

    def test_same_url_returns_the_cookie_account_without_cacheable_response(
        self,
    ) -> None:
        for account in ("account-a", "account-b", "account-a"):
            with self.subTest(account=account):
                status, headers, body = request(
                    "GET", "/api/me", {"Cookie": f"{COOKIE}={account}"}
                )
                self.assertEqual(status, 200)
                self.assert_no_store(headers)
                self.assertEqual(json.loads(body), {"account": account})

    def test_other_account_resource_retains_backend_404(self) -> None:
        status, headers, body = request(
            "GET", "/api/only-a", {"Cookie": f"{COOKIE}=account-b"}
        )
        self.assertEqual(status, 404)
        self.assertEqual(json.loads(body), {"code": "not_found"})
        self.assert_no_store(headers)

    def test_private_errors_have_no_store_even_when_upstream_offers_public_cache(
        self,
    ) -> None:
        for expected in (400, 403, 409, 415, 422, 429, 500, 503):
            with self.subTest(status=expected):
                status, headers, body = request(
                    "GET", f"/api/status/{expected}", {"Cookie": f"{COOKIE}=account-a"}
                )
                self.assertEqual(status, expected)
                self.assertEqual(json.loads(body), {"status": expected})
                self.assert_no_store(headers)

    def test_cookie_csrf_session_origin_and_multiple_set_cookie_survive_proxy(
        self,
    ) -> None:
        status, headers, body = request(
            "POST",
            "/api/probe",
            {
                "Cookie": f"{COOKIE}=account-a",
                "X-CSRF-Token": "synthetic-csrf",
                "X-Session-ID": "synthetic-session",
                "Origin": ORIGIN,
                "Content-Type": "application/json",
                "Authorization": "Bearer discarded",
            },
            b'{"synthetic":"body"}',
        )
        self.assertEqual(status, 200)
        self.assert_no_store(headers)
        self.assertEqual(
            headers.get_all("Set-Cookie"),
            [
                "synthetic-one=a; Secure; HttpOnly; SameSite=Lax; Path=/",
                "synthetic-two=b; Secure; HttpOnly; SameSite=Lax; Path=/",
            ],
        )
        self.assertEqual(
            json.loads(body),
            {
                "authorization_present": False,
                "cookie_matches": True,
                "csrf_matches": True,
                "session_matches": True,
                "origin_matches": True,
                "json_body_matches": True,
            },
        )

    def test_external_preflight_does_not_receive_cors_permission(self) -> None:
        status, headers, body = request(
            "OPTIONS",
            "/api/me",
            {
                "Origin": "https://attacker.invalid",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type,x-csrf-token",
            },
        )
        self.assertEqual(status, 405)
        self.assertEqual(json.loads(body), {"code": "method_not_allowed"})
        self.assert_no_store(headers)
        self.assertIsNone(headers.get("Access-Control-Allow-Headers"))
        self.assertIsNone(headers.get("Access-Control-Allow-Credentials"))

    def test_health_and_ready_are_public_get_only(self) -> None:
        for path in ("/health", "/ready"):
            with self.subTest(path=path):
                status, headers, body = request("GET", path)
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body), {"status": "ok"})
                self.assert_no_store(headers)
                status, headers, _ = request("POST", path)
                self.assertEqual(status, 403)
                self.assert_no_store(headers)

    def test_z_health_rate_limit_still_refuses_excess_without_cache(self) -> None:
        # Último cenário: a janela de saúde é compartilhada por IP e não deve
        # interferir nos GETs funcionais acima. Nenhum sleep ou quota exata.
        with ThreadPoolExecutor(max_workers=16) as pool:
            responses = list(pool.map(lambda _: request("GET", "/health"), range(32)))
        statuses = {status for status, _, _ in responses}
        self.assertIn(503, statuses)
        self.assertLessEqual(statuses, {200, 503})
        for _, headers, _ in responses:
            self.assert_no_store(headers)


if __name__ == "__main__":
    unittest.main()
