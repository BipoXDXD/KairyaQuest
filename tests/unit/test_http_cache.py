"""Política de cache no transporte real, inclusive erros gerados fora das rotas."""

from collections.abc import AsyncIterator, Iterator

import pytest
from fastapi import Request
from fastapi.responses import Response, StreamingResponse
from fastapi.testclient import TestClient
from starlette.routing import Route

from kairyaquest.main import app


@pytest.fixture
def client() -> Iterator[TestClient]:
    async def probe(request: Request) -> Response:
        if request.query_params.get("fail"):
            raise RuntimeError("falha sintetica sem dados privados")
        response = Response(
            b"conteudo sintetico",
            status_code=int(request.query_params.get("status", "200")),
            headers={
                "Cache-Control": "public, max-age=3600",
                "X-Probe": "preservado",
            },
        )
        response.set_cookie("synthetic-a", "a", secure=True, httponly=True)
        response.set_cookie("synthetic-b", "b", secure=True, httponly=True)
        response.headers.append("Cache-Control", "max-age=7200")
        return response

    routes = app.router.routes[:]
    app.router.routes.extend(
        Route(path, probe)
        for path in ("/api", "/api/_cache_probe", "/_cache_probe", "/apiculture")
    )
    try:
        with TestClient(app, raise_server_exceptions=False) as transport:
            yield transport
    finally:
        app.router.routes[:] = routes


@pytest.mark.parametrize("path", ["/api", "/api/_cache_probe"])
@pytest.mark.parametrize(
    "status", [200, 201, 204, 307, 400, 401, 403, 404, 409, 415, 422, 429, 503]
)
def test_private_response_overrides_cache_without_changing_transport(
    client: TestClient, path: str, status: int
) -> None:
    response = client.get(path, params={"status": status}, follow_redirects=False)
    assert response.status_code == status
    assert response.headers.get_list("cache-control") == ["private, no-store"]
    assert response.headers["x-probe"] == "preservado"
    assert response.headers.get_list("set-cookie") == [
        "synthetic-a=a; HttpOnly; Path=/; SameSite=lax; Secure",
        "synthetic-b=b; HttpOnly; Path=/; SameSite=lax; Secure",
    ]
    assert response.content == b"conteudo sintetico"


def test_private_unhandled_error_has_no_store_and_preserves_rethrow(
    client: TestClient,
) -> None:
    response = client.get("/api/_cache_probe?fail=1")
    assert response.status_code == 500
    assert response.text == "Internal Server Error"
    assert response.headers["cache-control"] == "private, no-store"
    with (
        TestClient(app) as raising,
        pytest.raises(RuntimeError, match="falha sintetica sem dados privados"),
    ):
        raising.get("/api/_cache_probe?fail=1")


def test_non_api_cache_and_health_are_untouched(client: TestClient) -> None:
    public = client.get("/_cache_probe")
    assert public.status_code == 200
    assert public.headers.get_list("cache-control") == [
        "public, max-age=3600",
        "max-age=7200",
    ]
    assert public.content == b"conteudo sintetico"
    assert len(public.headers.get_list("set-cookie")) == 2
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok"}
    assert "cache-control" not in health.headers
    failure = client.get("/_cache_probe?fail=1")
    assert failure.status_code == 500
    assert "cache-control" not in failure.headers
    assert client.get("/apiculture").headers.get_list("cache-control") == [
        "public, max-age=3600",
        "max-age=7200",
    ]


def test_unknown_api_routes_and_method_errors_are_not_cacheable(
    client: TestClient,
) -> None:
    assert (
        client.get("/api/not-a-route").headers["cache-control"] == "private, no-store"
    )
    response = client.post("/api/_cache_probe", json={})
    assert response.status_code == 405
    assert response.headers["cache-control"] == "private, no-store"


@pytest.mark.anyio
async def test_stream_body_messages_are_forwarded_before_completion() -> None:
    """A política não bufferiza nem precisa esperar o gerador terminar."""
    from starlette.types import Message, Scope

    sent: list[Message] = []

    async def chunks() -> AsyncIterator[bytes]:
        yield b"event: delta\ndata: primeiro\n\n"
        assert sent[-1]["body"] == b"event: delta\ndata: primeiro\n\n"
        assert sent[-1]["more_body"] is True
        yield b"event: done\ndata: {}\n\n"

    async def stream(_request: Request) -> StreamingResponse:
        return StreamingResponse(chunks(), media_type="text/event-stream")

    async def send(message: Message) -> None:
        sent.append(message)

    async def receive() -> Message:
        pytest.fail("ASGI 2.4 não precisa de consumidor de disconnect para este stream")

    scope: Scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "https",
        "path": "/api/_stream_cache_probe",
        "raw_path": b"/api/_stream_cache_probe",
        "query_string": b"",
        "root_path": "",
        "headers": [],
        "server": ("testserver", 443),
        "client": ("127.0.0.1", 1234),
    }
    routes = app.router.routes[:]
    app.router.routes.append(Route(scope["path"], stream))
    try:
        await app(scope, receive, send)
    finally:
        app.router.routes[:] = routes
    assert sent[0]["status"] == 200
    assert dict(sent[0]["headers"])[b"cache-control"] == b"private, no-store"
    assert [message["body"] for message in sent[1:]] == [
        b"event: delta\ndata: primeiro\n\n",
        b"event: done\ndata: {}\n\n",
        b"",
    ]
