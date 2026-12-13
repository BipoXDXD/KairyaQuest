"""O aluno 1 usando as rotas do simulado, com relogio na mao do teste."""

from collections.abc import Iterator
from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy.orm import Session

from integration.authenticated_client import authenticated_client
from integration.dados_de_estudo import SEXTA
from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_session
from kairyaquest.main import app


@pytest.fixture
def relogio() -> list[datetime]:
    """O "agora" das rotas; o teste troca o unico item."""
    return [SEXTA]


@pytest.fixture
def client(
    legacy_account: None, session: Session, relogio: list[datetime]
) -> Iterator[TestClient]:
    anteriores = app.dependency_overrides.copy()
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: lambda: relogio[0]
    try:
        with authenticated_client(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)


def criar(
    client: TestClient,
    materia: int,
    *,
    question_count: int = 10,
    timed: bool = False,
    operation_id: UUID | None = None,
) -> Response:
    return client.post(
        "/api/quizzes",
        json={
            "operation_id": str(operation_id or uuid4()),
            "subject_id": materia,
            "question_count": question_count,
            "timed": timed,
        },
    )


def ler(client: TestClient, quiz_id: int) -> dict[str, Any]:
    resposta = client.get(f"/api/quizzes/{quiz_id}")
    assert resposta.status_code == 200, resposta.text
    corpo: dict[str, Any] = resposta.json()
    return corpo


def agir(client: TestClient, quiz_id: int, acao: str) -> Response:
    """`close`, `requeue` ou `discard`: as acoes sem parametros."""
    return client.post(f"/api/quizzes/{quiz_id}/{acao}", json={})


def responder(
    client: TestClient, quiz_id: int, posicao: int, texto: str | None
) -> Response:
    return client.put(
        f"/api/quizzes/{quiz_id}/responses/{posicao}", json={"response": texto}
    )


def marcar(client: TestClient, quiz_id: int, marcas: dict[int, str]) -> Response:
    return client.put(
        f"/api/quizzes/{quiz_id}/marks",
        json={"marks": [{"position": p, "mark": m} for p, m in marcas.items()]},
    )


def recusa(resposta: Response) -> tuple[int, str]:
    return resposta.status_code, resposta.json()["code"]
