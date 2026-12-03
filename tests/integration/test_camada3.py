"""Camada 3 do servidor falso: ele emite a sequencia de TIPOS de quadro SSE."""

import json
import re
from datetime import UTC, datetime
from pathlib import Path

import pytest

from integration import camada3
from integration.provedor_falso import (
    ChamadaDeFerramenta,
    Roteiro,
    ServidorGroqFalso,
    Texto,
)
from kairyaquest.modules.tutoring.groq_provider import MODELO_GROQ

PROPOSTA = {
    "instructions": "Ler o capitulo 3",
    "completion_criterion": "Resumo entregue",
    "difficulty": 2,
    "estimated_minutes": 30,
    "deadline": "2027-01-10T13:00:00Z",
}


def test_sequencia_de_tipos_guarda_so_nomes_e_colapsa_repeticoes() -> None:
    linhas = [
        'data: {"model":"openai/gpt-oss-20b","choices":[]}',
        "",
        'data: {"model":"openai/gpt-oss-20b",'
        '"choices":[{"index":0,"delta":{"role":"assistant"}}]}',
        "",
        'data: {"model":"openai/gpt-oss-20b",'
        '"choices":[{"index":0,"delta":{"content":"SEGREDO"}}]}',
        "",
        'data: {"model":"openai/gpt-oss-20b",'
        '"choices":[{"index":0,"delta":{"content":"MAIS"}}]}',
        "",
        'data: {"model":"openai/gpt-oss-20b",'
        '"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
        "",
        "data: [DONE]",
    ]
    tipos = camada3.sequencia_de_tipos(linhas)
    assert tipos == [
        "chunk:text",
        "chunk:finish:stop",
        "done",
    ]
    assert "SEGREDO" not in json.dumps(tipos)


def test_a_referencia_gravada_nao_tem_conteudo() -> None:
    referencia = json.loads(camada3.REFERENCIA.read_text())
    assert set(referencia) == {"capturada_em", "sdk", "modelo", "eventos"}
    assert referencia["modelo"] == MODELO_GROQ
    assert isinstance(referencia["sdk"], str)
    for tipo in referencia["eventos"]:
        assert re.fullmatch(r"[a-z_]+(:[a-z_]+)*", tipo), tipo
    assert "chunk:text" in referencia["eventos"]
    assert "chunk:tool_calls" in referencia["eventos"]


def test_o_falso_emite_a_sequencia_da_api_real(falso: ServidorGroqFalso) -> None:
    """A camada 3. Mesma funcao de captura da chamada real, contra o falso."""
    falso.roteiro = Roteiro(
        blocos=(Texto(("Bora, ", "vamos estudar!")), ChamadaDeFerramenta(PROPOSTA))
    )
    do_falso = camada3.capturar(
        chave="gsk-teste",
        endpoint=falso.endpoint,
        max_tokens=100,
        agora=datetime(2026, 9, 22, tzinfo=UTC),
    )
    referencia = json.loads(camada3.REFERENCIA.read_text())["eventos"]

    assert camada3.comparavel(do_falso) == camada3.comparavel(referencia)


def test_a_captura_recusa_gravar_o_que_nao_e_a_api_real(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Na suite, `tests/conftest.py` aponta `ENDPOINT_GROQ` para 127.0.0.1:9."""
    destino = tmp_path / "referencia.json"
    monkeypatch.setattr(camada3, "REFERENCIA", destino)
    with pytest.raises(SystemExit, match="so grava a API real"):
        camada3.main()
    assert not destino.exists()
