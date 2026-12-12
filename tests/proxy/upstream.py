"""Upstream sintético exclusivo do Nginx: não substitui testes de autenticação."""

import json
import time
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

COOKIE = "__Host-kairyaquest-session"
STREAM_CHUNKS = 3
STREAM_INTERVAL_SECONDS = 0.3
SLOW_SECONDS = 2


class ProbeServer(ThreadingHTTPServer):
    # A fila padrão (5) descartaria conexões nos testes de rajada, e a recusa
    # pareceria vir do ingresso.
    request_queue_size = 512


class ProbeHandler(BaseHTTPRequestHandler):
    def respond(self, status: int, body: dict[str, object]) -> None:
        encoded = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        # Conflito intencional: o ingresso deve substituir esta política.
        self.send_header("Cache-Control", "public, max-age=3600")
        self.send_header("Content-Length", str(len(encoded)))
        if self.path == "/api/limited":
            self.send_header("Retry-After", "37")
        if self.path == "/api/probe":
            self.send_header(
                "Set-Cookie", "synthetic-one=a; Secure; HttpOnly; SameSite=Lax; Path=/"
            )
            self.send_header(
                "Set-Cookie", "synthetic-two=b; Secure; HttpOnly; SameSite=Lax; Path=/"
            )
        self.end_headers()
        self.wfile.write(encoded)

    def stream(self) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for index in range(STREAM_CHUNKS):
            if index:
                time.sleep(STREAM_INTERVAL_SECONDS)
            self.wfile.write(f"data: {index}\n\n".encode())
            self.wfile.flush()

    def do_GET(self) -> None:
        if self.path in ("/health", "/ready"):
            self.respond(200, {"status": "ok"})
            return
        if self.path == "/api/echo-ip":
            self.respond(
                200,
                {
                    "forwarded_for": self.headers.get_all("X-Forwarded-For"),
                    "other_origins": [
                        name
                        for name in ("CF-Connecting-IP", "X-Real-IP")
                        if name in self.headers
                    ],
                },
            )
            return
        if self.path == "/api/stream":
            self.stream()
            return
        if self.path == "/api/slow":
            time.sleep(SLOW_SECONDS)
            self.respond(200, {"status": "slow"})
            return
        if self.path == "/api/limited":
            self.respond(429, {"code": "ai_limit_exceeded"})
            return
        if self.path == "/api/large":
            self.respond(200, {"padding": "x" * 4096})
            return
        cookies = SimpleCookie(self.headers.get("Cookie", ""))
        cookie = cookies.get(COOKIE)
        account = cookie.value if cookie is not None else None
        if account not in ("account-a", "account-b"):
            self.respond(401, {"code": "authentication_required"})
        elif self.path == "/api/me":
            self.respond(200, {"account": account})
        elif self.path == "/api/only-a" and account != "account-a":
            self.respond(404, {"code": "not_found"})
        elif self.path.startswith("/api/status/"):
            code = int(self.path.rsplit("/", 1)[1])
            self.respond(code, {"status": code})
        else:
            size = int(self.headers.get("Content-Length", "0"))
            self.respond(
                200,
                {
                    "authorization_present": "Authorization" in self.headers,
                    "cookie_matches": account == "account-a",
                    "csrf_matches": self.headers.get("X-CSRF-Token")
                    == "synthetic-csrf",
                    "session_matches": self.headers.get("X-Session-ID")
                    == "synthetic-session",
                    "origin_matches": self.headers.get("Origin")
                    == "https://study.example.org",
                    "json_body_matches": self.rfile.read(size)
                    == b'{"synthetic":"body"}',
                },
            )

    do_POST = do_GET

    def do_OPTIONS(self) -> None:
        self.respond(405, {"code": "method_not_allowed"})


if __name__ == "__main__":
    with ProbeServer(("0.0.0.0", 8000), ProbeHandler) as server:
        server.serve_forever()
