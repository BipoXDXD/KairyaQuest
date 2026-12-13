"""Contrato HTTP do Nginx real; a autorização do backend tem sua matriz A/B."""

import gzip
import json
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection, HTTPMessage
from threading import Barrier

COOKIE = "__Host-kairyaquest-session"
# Endereços dentro das faixas publicadas pela Cloudflare.
CLOUDFLARE_EDGE = "173.245.48.10"
CLOUDFLARE_OTHER_EDGE = "104.16.0.10"
CLOUDFLARE_IPV6_EDGE = "2606:4700::10"
ORIGIN = "https://study.example.org"
EXPECTED_CSP_DIRECTIVES = {
    "default-src": "'self'",
    "script-src": "'self' https://challenges.cloudflare.com",
    "style-src": "'self' 'unsafe-inline'",
    "img-src": "'self' data: blob:",
    "font-src": "'self'",
    "media-src": "'self' blob:",
    "connect-src": "'self' https://challenges.cloudflare.com",
    "frame-src": "https://challenges.cloudflare.com",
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


class ProxyTestCase(unittest.TestCase):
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
        self.assert_cache_policy(headers, "private, no-store")

    def assert_cache_policy(self, headers: HTTPMessage, policy: str) -> None:
        self.assertEqual(headers.get_all("Cache-Control"), [policy])
        self.assertIsNone(headers.get("WWW-Authenticate"))
        self.assertIsNone(headers.get("Access-Control-Allow-Origin"))
        self.assertEqual(headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(headers.get("X-Frame-Options"), "DENY")
        self.assertEqual(headers.get("Referrer-Policy"), "same-origin")
        self.assertEqual(headers.get("X-Robots-Tag"), "noindex, nofollow")
        self.assert_security_headers(headers)


def origin(client: str, student: str | None = None) -> dict[str, str]:
    """Cabeçalhos como chegam do Traefik: ele só grava quem falou com ele."""
    headers = {"X-Forwarded-For": client}
    if student is not None:
        headers["CF-Connecting-IP"] = student
    return headers


class PublicShellPrivateApiTest(ProxyTestCase):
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
            self.assertIsNone(headers.get("Retry-After"))


class OriginLimitsTest(ProxyTestCase):
    """Cada cenário usa origens próprias: os limites não vazam entre testes.

    O cliente do teste está numa rede privada, como o proxy da borda em produção;
    por isso o `X-Forwarded-For` dele é aceito.
    """

    def responses(
        self,
        path: str,
        count: int,
        client: str,
        method: str = "GET",
        student: str | None = None,
    ) -> list[tuple[int, HTTPMessage, bytes]]:
        # 32 em paralelo: longe do teto de simultâneas, que tem teste próprio.
        with ThreadPoolExecutor(max_workers=32) as pool:
            return list(
                pool.map(
                    lambda _: request(method, path, origin(client, student)),
                    range(count),
                )
            )

    def burst(
        self,
        path: str,
        count: int,
        client: str,
        method: str = "GET",
        student: str | None = None,
    ) -> set[int]:
        responses = self.responses(path, count, client, method, student)
        return {status for status, _, _ in responses}

    def resolved_origin(self, client: str, student: str | None = None) -> str:
        status, _, body = request(
            "GET",
            "/api/echo-ip",
            {**origin(client, student), "X-Real-IP": "198.51.100.200"},
        )
        self.assertEqual(status, 200)
        echoed = json.loads(body)
        self.assertEqual(echoed["other_origins"], [])
        self.assertEqual(len(echoed["forwarded_for"]), 1)
        resolved = echoed["forwarded_for"][0]
        assert isinstance(resolved, str)
        return resolved

    def together(self, path: str, count: int, client: str) -> list[int]:
        barrier = Barrier(count)

        def send(_: int) -> int:
            barrier.wait(timeout=10)
            return request("GET", path, {"X-Forwarded-For": client})[0]

        with ThreadPoolExecutor(max_workers=count) as pool:
            return list(pool.map(send, range(count)))

    def assert_rate_limited(self, headers: HTTPMessage, body: bytes) -> None:
        self.assertEqual(
            json.loads(body), {"detail": "Too many requests", "code": "rate_limited"}
        )
        self.assertEqual(headers.get_all("Content-Type"), ["application/json"])
        self.assertEqual(headers.get_all("Retry-After"), ["1"])
        self.assert_no_store(headers)

    def test_different_origins_do_not_share_the_limit(self) -> None:
        self.assertIn(429, self.burst("/api/me", 600, client="203.0.113.7"))
        self.assertEqual(self.burst("/api/me", 20, client="203.0.113.8"), {401})

    def test_same_ipv6_64_prefix_shares_the_limit(self) -> None:
        self.assertIn(429, self.burst("/api/me", 600, client="2001:db8:1:2::a"))
        self.assertIn(429, self.burst("/api/me", 20, client="2001:db8:1:2:ffff::b"))
        self.assertEqual(self.burst("/api/me", 20, client="2001:db8:1:3::a"), {401})

    def test_ipv6_prefix_with_a_zero_group_is_isolated(self) -> None:
        self.assertIn(429, self.burst("/api/me", 600, client="2001:db8:0:a0a::a"))
        self.assertIn(429, self.burst("/api/me", 20, client="2001:db8:0:a0a:a::b"))
        self.assertEqual(self.burst("/api/me", 20, client="2001:db8:0:a0b::a"), {401})

    def test_hundred_reads_together_pass(self) -> None:
        statuses = self.together("/api/me", 100, client="203.0.113.20")
        self.assertEqual(set(statuses), {401})

    def test_ai_calls_have_their_own_limit(self) -> None:
        for index, path in enumerate(
            (
                "/api/tutoring/messages",
                "/api/ai/queue",
                "/api/flashcards/suggestions",
                "/api/missions/42/evaluation",
                "/api/tutoring/actions/42/confirm",
            )
        ):
            client = f"203.0.113.{30 + index}"
            with self.subTest(path=path):
                statuses = [
                    status
                    for status, _, _ in self.responses(path, 60, client, method="POST")
                ]
                self.assertEqual(set(statuses), {401, 429})
                self.assertGreaterEqual(statuses.count(401), 40)
                # O limite da IA não fecha o resto do app para a mesma origem.
                self.assertEqual(self.burst("/api/me", 1, client=client), {401})

    def test_other_spellings_do_not_escape_the_ai_limit(self) -> None:
        for index, path in enumerate(
            (
                "/api/missions/+42/evaluation",
                "/api//tutoring//messages",
                "/api/tutoring/%6dessages",
            )
        ):
            client = f"203.0.113.{110 + index}"
            with self.subTest(path=path):
                self.assertIn(
                    429,
                    self.burst("/api/tutoring/messages", 60, client, method="POST"),
                )
                self.assertIn(429, self.burst(path, 10, client, method="POST"))

    def test_same_ipv6_64_prefix_shares_the_ai_limit(self) -> None:
        path = "/api/tutoring/messages"
        self.assertIn(429, self.burst(path, 60, "2001:db8:e:1::a", method="POST"))
        self.assertIn(429, self.burst(path, 10, "2001:db8:e:1:b::", method="POST"))
        self.assertEqual(self.burst(path, 10, "2001:db8:e:2::a", method="POST"), {401})

    def test_reads_and_other_mutations_do_not_spend_the_ai_limit(self) -> None:
        client = "203.0.113.40"
        for method, path in (
            ("GET", "/api/tutoring/messages"),
            ("POST", "/api/missions/42/complete"),
        ):
            with self.subTest(method=method, path=path):
                self.assertEqual(self.burst(path, 60, client, method=method), {401})

    def test_excess_follows_the_public_contract(self) -> None:
        for index, (method, path, count) in enumerate(
            (("GET", "/api/me", 600), ("POST", "/api/tutoring/messages", 60))
        ):
            with self.subTest(path=path):
                refused = [
                    (headers, body)
                    for status, headers, body in self.responses(
                        path, count, f"203.0.113.{50 + index}", method=method
                    )
                    if status == 429
                ]
                self.assertTrue(refused)
                for headers, body in refused:
                    self.assert_rate_limited(headers, body)

    def test_upstream_429_is_not_rewritten(self) -> None:
        status, headers, body = request(
            "GET",
            "/api/status/429",
            {"Cookie": f"{COOKIE}=account-a", "X-Forwarded-For": "203.0.113.60"},
        )
        self.assertEqual(status, 429)
        self.assertEqual(json.loads(body), {"status": 429})
        self.assertIsNone(headers.get("Retry-After"))

    def test_upstream_retry_after_passes_once(self) -> None:
        status, headers, body = request("GET", "/api/limited", origin("203.0.113.61"))
        self.assertEqual(status, 429)
        self.assertEqual(json.loads(body), {"code": "ai_limit_exceeded"})
        self.assertEqual(headers.get_all("Retry-After"), ["37"])

    def test_request_above_hundred_simultaneous_is_refused(self) -> None:
        client = "203.0.113.70"
        statuses = self.together("/api/slow", 101, client)
        self.assertEqual(statuses.count(200), 100)
        self.assertEqual(statuses.count(429), 1)
        # As conexões terminaram: a mesma origem volta a ser atendida.
        self.assertEqual(self.burst("/api/me", 1, client=client), {401})

    def test_simultaneous_excess_follows_the_public_contract(self) -> None:
        client = "203.0.113.71"
        with ThreadPoolExecutor(max_workers=110) as pool:
            responses = list(
                pool.map(
                    lambda _: request("GET", "/api/slow", {"X-Forwarded-For": client}),
                    range(110),
                )
            )
        refused = [item for item in responses if item[0] == 429]
        self.assertTrue(refused)
        for _, headers, body in refused:
            self.assert_rate_limited(headers, body)

    def test_api_receives_only_the_resolved_origin(self) -> None:
        for sent, resolved in (
            ("198.51.100.1, 203.0.113.9", "203.0.113.9"),
            ("198.51.100.1, 203.0.113.9, 10.1.2.3", "203.0.113.9"),
            ("2001:db8::9", "2001:db8::9"),
        ):
            with self.subTest(sent=sent):
                self.assertEqual(self.resolved_origin(sent), resolved)

    def test_students_behind_the_same_cloudflare_edge_do_not_share_the_limit(
        self,
    ) -> None:
        edge = CLOUDFLARE_EDGE
        self.assertIn(429, self.burst("/api/me", 600, edge, student="198.51.100.10"))
        self.assertEqual(
            self.burst("/api/me", 20, edge, student="198.51.100.11"), {401}
        )

    def test_student_keeps_the_limit_across_cloudflare_edges(self) -> None:
        student = "198.51.100.20"
        self.assertIn(429, self.burst("/api/me", 600, CLOUDFLARE_EDGE, student=student))
        for edge in (CLOUDFLARE_OTHER_EDGE, CLOUDFLARE_IPV6_EDGE):
            with self.subTest(edge=edge):
                self.assertIn(429, self.burst("/api/me", 20, edge, student=student))

    def test_forged_cloudflare_header_does_not_escape_the_limit(self) -> None:
        attacker = "203.0.113.90"
        self.assertIn(
            429, self.burst("/api/me", 600, attacker, student="198.51.100.30")
        )
        self.assertIn(429, self.burst("/api/me", 20, attacker, student="198.51.100.31"))
        # O aluno cujo endereço foi forjado não paga pelo atacante.
        self.assertEqual(
            self.burst("/api/me", 20, CLOUDFLARE_EDGE, student="198.51.100.30"), {401}
        )

    def test_cloudflare_header_is_used_only_from_cloudflare(self) -> None:
        for client, student, resolved in (
            (CLOUDFLARE_EDGE, "198.51.100.40", "198.51.100.40"),
            (CLOUDFLARE_IPV6_EDGE, "2001:db8:5::40", "2001:db8:5::40"),
            (CLOUDFLARE_EDGE, "2001:db8:5:6:7:8:9:a", "2001:db8:5:6:7:8:9:a"),
            (CLOUDFLARE_EDGE, "2001:DB8:5::4A", "2001:DB8:5::4A"),
            (CLOUDFLARE_EDGE, "1:2:3:4:5:6:7::", "1:2:3:4:5:6:7::"),
            (CLOUDFLARE_EDGE, "::2:3:4:5:6:7:8", "::2:3:4:5:6:7:8"),
            (CLOUDFLARE_EDGE, "::ffff:198.51.100.41", "198.51.100.41"),
            ("203.0.113.91", "198.51.100.40", "203.0.113.91"),
            # Vizinhos imediatos de 173.245.48.0/20.
            ("173.245.47.255", "198.51.100.40", "173.245.47.255"),
            ("173.245.64.0", "198.51.100.40", "173.245.64.0"),
        ):
            with self.subTest(client=client, student=student):
                self.assertEqual(self.resolved_origin(client, student), resolved)

    def test_missing_or_invalid_cloudflare_header_falls_back_to_the_peer(self) -> None:
        for student in (
            None,
            "",
            "unknown",
            "198.51.100.1, 198.51.100.2",
            "198.51.100.1:443",
            "198.51.100.256",
            "198.51.100",
            "198.51.100.01",
            "1:2:3",
            "1:2:3:4:5:6:7:8:9",
            "1:2:3:4:5:6:7:8::",
            "2001:db8::1::2",
            "2001:db8:::1",
            "2001:db8::12345",
            "2001:db8::g",
            "[2001:db8::1]",
        ):
            with self.subTest(student=student):
                self.assertEqual(
                    self.resolved_origin(CLOUDFLARE_EDGE, student), CLOUDFLARE_EDGE
                )

    def test_students_in_the_same_64_share_the_limit(self) -> None:
        for first, same, other in (
            ("2001:db8:a:1::a", "2001:db8:a:1:ffff::b", "2001:db8:a:2::a"),
            # `::` antes do quarto grupo, e o mesmo /64 com o zero por extenso.
            ("2001:db8:b::a", "2001:db8:b:0:1:2:3:4", "2001:db8:c::a"),
            ("2001:dba::a", "2001:dba:0:0:1::", "2001:dbb::a"),
        ):
            with self.subTest(first=first):
                edge = CLOUDFLARE_EDGE
                self.assertIn(429, self.burst("/api/me", 600, edge, student=first))
                self.assertIn(429, self.burst("/api/me", 20, edge, student=same))
                self.assertEqual(self.burst("/api/me", 20, edge, student=other), {401})

    def test_mapped_ipv4_is_the_ipv4_itself(self) -> None:
        self.assertEqual(self.resolved_origin("::ffff:203.0.113.100"), "203.0.113.100")
        self.assertIn(429, self.burst("/api/me", 600, client="::ffff:203.0.113.100"))
        self.assertIn(429, self.burst("/api/me", 20, client="203.0.113.100"))
        self.assertEqual(
            self.burst("/api/me", 20, client="::ffff:203.0.113.101"), {401}
        )

    def test_health_limit_follows_the_same_origin(self) -> None:
        for path, student, same, other in (
            ("/health", "2001:db8:d:1::a", "2001:db8:d:1:b::", "2001:db8:d:2::a"),
            ("/ready", "2001:db8:d:3::a", "2001:db8:d:3:b::", "2001:db8:d:4::a"),
        ):
            with self.subTest(path=path):
                edge = CLOUDFLARE_EDGE
                self.assertIn(503, self.burst(path, 60, edge, student=student))
                self.assertIn(503, self.burst(path, 8, edge, student=same))
                self.assertEqual(self.burst(path, 8, edge, student=other), {200})

    def test_stream_arrives_in_pieces(self) -> None:
        connection = HTTPConnection("proxy", 8080, timeout=5)
        try:
            connection.request(
                "GET", "/api/stream", headers={"X-Forwarded-For": "203.0.113.80"}
            )
            with connection.getresponse() as response:
                first = response.readline()
                first_at = time.monotonic()
                rest = response.read()
                last_at = time.monotonic()
        finally:
            connection.close()
        self.assertEqual(first, b"data: 0\n")
        self.assertEqual(rest, b"\ndata: 1\n\ndata: 2\n\n")
        # O upstream leva 600 ms entre o primeiro pedaço e o último.
        self.assertGreater(last_at - first_at, 0.4)


class StaticFilesTest(ProxyTestCase):
    def test_hashed_asset_is_immutable(self) -> None:
        status, headers, body = request("GET", "/assets/app-AbCd1234.js")
        self.assertEqual(status, 200)
        self.assertIn(b"synthetic-asset-line-000", body)
        self.assert_cache_policy(headers, "public, max-age=31536000, immutable")
        self.assert_security_headers(headers)

    def test_revalidated_files_keep_their_policy(self) -> None:
        for path, policy in (
            ("/assets/app-AbCd1234.js", "public, max-age=31536000, immutable"),
            ("/art/lantern.svg", "public, no-cache"),
        ):
            with self.subTest(path=path):
                _, headers, _ = request("GET", path)
                etag = headers.get("ETag")
                assert etag is not None
                status, headers, _ = request("GET", path, {"If-None-Match": etag})
                self.assertEqual(status, 304)
                self.assert_cache_policy(headers, policy)

    def test_missing_asset_is_404_without_the_shell(self) -> None:
        status, headers, body = request("GET", "/assets/nao-existe-AbCd1234.js")
        self.assertEqual(status, 404)
        self.assert_no_store(headers)
        self.assertNotIn(b"KairyaQuest synthetic public shell", body)

    def test_files_without_hash_are_stored_and_revalidated(self) -> None:
        for extra, expected in (({}, 200), ({"Range": "bytes=0-9"}, 206)):
            with self.subTest(expected=expected):
                status, headers, _ = request("GET", "/art/lantern.svg", extra)
                self.assertEqual(status, expected)
                self.assert_cache_policy(headers, "public, no-cache")
                self.assert_security_headers(headers)

    def test_shell_served_for_a_missing_art_file_is_not_stored(self) -> None:
        _, headers, _ = request("GET", "/art/nao-existe.webp")
        self.assert_no_store(headers)

    def test_static_javascript_is_compressed(self) -> None:
        path = "/assets/app-AbCd1234.js"
        _, _, plain = request("GET", path)
        status, headers, body = request("GET", path, {"Accept-Encoding": "gzip"})
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Encoding"), "gzip")
        self.assertEqual(headers.get("Vary"), "Accept-Encoding")
        self.assertEqual(gzip.decompress(body), plain)

    def test_api_is_never_compressed(self) -> None:
        for path in ("/api/me", "/api/large"):
            with self.subTest(path=path):
                _, headers, _ = request(
                    "GET",
                    path,
                    {"Cookie": f"{COOKIE}=account-a", "Accept-Encoding": "gzip"},
                )
                self.assertIsNone(headers.get("Content-Encoding"))


if __name__ == "__main__":
    unittest.main()
