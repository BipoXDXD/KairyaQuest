"""A dependencia de producao da tutoria: Groq Free com a chave, `None` sem ela."""

import json
import os
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx2
import pytest

import kairyaquest.modules.tutoring.dependencies as dependencias
from kairyaquest.core.config import Settings
from kairyaquest.modules.tutoring.groq_provider import MODELO_GROQ, ProvedorGroq
from kairyaquest.modules.tutoring.provider import MensagemDoTurno, Turno


@pytest.fixture
def ambiente_limpo(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    """Sem o .env do repositorio e sem `KAIRYAQUEST_*` do shell: so o que o
    teste define. O cache do modulo comeca vazio e volta vazio."""
    monkeypatch.setattr(dependencias, "_tutoria", None)
    for chave in list(os.environ):
        if chave.startswith("KAIRYAQUEST_"):
            monkeypatch.delenv(chave)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("KAIRYAQUEST_DATABASE_URL", "postgresql+psycopg://u:p@h:1/d")
    monkeypatch.setenv(
        "KAIRYAQUEST_TEST_DATABASE_URL", "postgresql+psycopg://u:p@h:1/t"
    )
    yield


@pytest.mark.usefixtures("ambiente_limpo")
@pytest.mark.parametrize("chave", [None, "", "   "])
def test_get_tutoria_sem_chave_devolve_none(
    monkeypatch: pytest.MonkeyPatch, chave: str | None
) -> None:
    if chave is not None:
        monkeypatch.setenv("KAIRYAQUEST_GROQ_API_KEY", chave)
    assert dependencias.get_tutoria() is None


@pytest.mark.usefixtures("ambiente_limpo")
def test_get_tutoria_com_chave_usa_provedor_groq(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_GROQ_API_KEY", "gsk-ficticia")
    tutoria = dependencias.get_tutoria()
    assert tutoria is not None
    assert isinstance(tutoria.provedor, ProvedorGroq)
    assert tutoria.provedor.modelo == MODELO_GROQ
    # O modelo gravado como quem interpretou e o mesmo que o adaptador chama.
    assert tutoria.modelo == MODELO_GROQ
    assert dependencias.get_tutoria() is tutoria


@pytest.mark.usefixtures("ambiente_limpo")
def test_get_tutoria_leva_a_configuracao_do_ambiente(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_GROQ_API_KEY", "gsk-ficticia")
    monkeypatch.setenv("KAIRYAQUEST_TUTOR_MAX_TOKENS", "512")
    monkeypatch.setenv("KAIRYAQUEST_TUTOR_HISTORY_MESSAGES", "7")
    monkeypatch.setenv("KAIRYAQUEST_TUTOR_TIMEOUT_SECONDS", "12")
    monkeypatch.setenv("KAIRYAQUEST_TUTOR_DAILY_TURN_LIMIT", "5")
    tutoria = dependencias.get_tutoria()
    assert tutoria is not None
    assert isinstance(tutoria.provedor, ProvedorGroq)
    assert tutoria.provedor.modelo == MODELO_GROQ
    assert tutoria.modelo == MODELO_GROQ
    assert (tutoria.historico, tutoria.limite) == (7, timedelta(seconds=12))
    assert tutoria.turnos_por_dia == 5

    pedidos: list[dict[str, Any]] = []

    def responder(request: httpx2.Request) -> httpx2.Response:
        pedidos.append(json.loads(request.content))
        corpo = (
            b'data: {"model":"openai/gpt-oss-20b",'
            b'"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'
            b"data: [DONE]\n\n"
        )
        return httpx2.Response(
            200,
            content=corpo,
            headers={"content-type": "text/event-stream"},
        )

    tutoria.provedor._transporte = httpx2.MockTransport(responder)
    list(tutoria.provedor.responder(Turno("Sistema", (MensagemDoTurno("user", "oi"),))))
    assert pedidos[0]["max_completion_tokens"] == 512


@pytest.mark.usefixtures("ambiente_limpo")
def test_o_teto_de_parede_do_stream_vem_de_tutor_timeout_seconds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`Tutoria.limite` e o teto total do stream (`tutoring/leitura.py`): o elo
    entre ele e `Settings.tutor_timeout_seconds` (54 s de padrao, o que o
    `test_prazos_coerentes` confere contra o proxy) nao pode ser uma constante
    solta na fiacao."""
    monkeypatch.setenv("KAIRYAQUEST_GROQ_API_KEY", "gsk-ficticia")
    padrao = dependencias.get_tutoria()
    assert padrao is not None
    assert padrao.limite == timedelta(seconds=Settings().tutor_timeout_seconds)
    assert padrao.limite == timedelta(seconds=54)

    monkeypatch.setattr(dependencias, "_tutoria", None)
    monkeypatch.setenv("KAIRYAQUEST_TUTOR_TIMEOUT_SECONDS", "31.5")
    outra = dependencias.get_tutoria()
    assert outra is not None
    assert outra.limite == timedelta(seconds=31.5)
