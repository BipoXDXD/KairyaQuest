"""Upstream sintético exclusivo do Nginx: não substitui testes de autenticação."""

import json
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

COOKIE = "__Host-kairyaquest-session"


class ProbeHandler(BaseHTTPRequestHandler):
    def respond(self, status: int, body: dict[str, object]) -> None:
        encoded = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        # Conflito intencional: o ingresso deve substituir esta política.
        self.send_header("Cache-Control", "public, max-age=3600")
        self.send_header("Content-Length", str(len(encoded)))
        if self.path == "/api/probe":
            self.send_header(
                "Set-Cookie", "synthetic-one=a; Secure; HttpOnly; SameSite=Lax; Path=/"
            )
            self.send_header(
                "Set-Cookie", "synthetic-two=b; Secure; HttpOnly; SameSite=Lax; Path=/"
            )
        self.end_headers()
        self.wfile.write(encoded)

    def do_GET(self) -> None:
        if self.path in ("/health", "/ready"):
            self.respond(200, {"status": "ok"})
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
    with ThreadingHTTPServer(("0.0.0.0", 8000), ProbeHandler) as server:
        server.serve_forever()
