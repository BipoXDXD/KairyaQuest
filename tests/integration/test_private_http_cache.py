"""Cache HTTP em rotas privadas com cookie, sessão e CSRF reais do harness A5."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from integration.authenticated_client import authenticated_client
from kairyaquest.core.database import get_session
from kairyaquest.main import app


@pytest.fixture
def client(legacy_account: None, session: Session) -> Iterator[TestClient]:
    previous = app.dependency_overrides.copy()
    app.dependency_overrides[get_session] = lambda: session
    try:
        with authenticated_client(app) as transport:
            yield transport
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)


@pytest.mark.parametrize(
    "path",
    [
        "/api/me",
        "/api/me/reminders",
        "/api/auth/csrf",
        "/api/auth/sessions",
        "/api/missions",
        "/api/plans/current",
        "/api/cycle",
        "/api/progress",
        "/api/progress/summary",
        "/api/progress/weekly",
        "/api/tutoring/messages",
    ],
)
def test_real_authenticated_read_has_no_store(client: TestClient, path: str) -> None:
    response = client.get(path)
    assert response.status_code == 200
    assert response.headers.get_list("cache-control") == ["private, no-store"]
    assert response.headers.get("access-control-allow-origin") is None


def test_real_cookie_and_csrf_errors_have_no_store(client: TestClient) -> None:
    with TestClient(app, base_url="https://testserver") as anonymous:
        response = anonymous.get("/api/me")
        assert response.status_code == 401
        assert response.json()["code"] == "authentication_required"
        assert response.headers["cache-control"] == "private, no-store"

    response = client.get(
        "/api/me", headers={"X-Session-ID": "00000000-0000-4000-8000-000000000099"}
    )
    assert response.status_code == 409
    assert response.json()["code"] == "session_changed"
    assert response.headers["cache-control"] == "private, no-store"

    for path, body, expected in (
        ("/api/missions/999999/start", {"operation_id": "cache-test-missing"}, 404),
        ("/api/missions", {}, 422),
    ):
        response = client.post(path, json=body)
        assert response.status_code == expected
        assert response.headers["cache-control"] == "private, no-store"

    response = client.post(
        "/api/missions", content=b"plain", headers={"Content-Type": "text/plain"}
    )
    assert response.status_code == 415
    assert response.headers["cache-control"] == "private, no-store"

    # O helper normalmente acrescenta CSRF válido. Um TestClient comum herda
    # apenas o cookie sintético da sessão real e deve ser recusado sem prova.
    with TestClient(app, base_url="https://testserver") as without_csrf:
        without_csrf.cookies.update(client.cookies)
        response = without_csrf.post(
            "/api/auth/logout", json={}, headers={"Origin": "https://testserver"}
        )
        assert response.status_code == 403
        assert response.json()["code"] == "csrf_rejected"
        assert response.headers["cache-control"] == "private, no-store"
