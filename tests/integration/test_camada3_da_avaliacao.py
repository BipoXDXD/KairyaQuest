"""Camada 3 da AVALIACAO (pendencia 91): o falso emite a sequencia de tipos de
quadro SSE que o `ProvedorGroq.avaliar` de producao espera."""

import json
import re
from pathlib import Path

import pytest

from integration import camada3, camada3_da_avaliacao
from integration.conftest import TIMEOUT_FOLGADO
from integration.espiao import provedor_espionado
from integration.provedor_falso import (
    ChamadaDeFerramenta,
    Roteiro,
    ServidorGroqFalso,
)
from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.evaluation.rubric import (
    FERRAMENTA_DA_AVALIACAO,
    NOME_DA_FERRAMENTA,
    rubrica_do_idioma,
)
from kairyaquest.modules.tutoring.groq_provider import MODELO_GROQ

SAIDA_VALIDA = {"verdict": "atende", "feedback": "A evidencia mostra o criterio."}


def test_a_referencia_da_avaliacao_nao_tem_conteudo() -> None:
    referencia = json.loads(camada3_da_avaliacao.REFERENCIA.read_text())
    assert set(referencia) == {"capturada_em", "sdk", "modelo", "eventos"}
    assert referencia["modelo"] == MODELO_GROQ
    for tipo in referencia["eventos"]:
        assert re.fullmatch(r"[a-z_]+(:[a-z_]+)*", tipo), tipo
    assert "chunk:tool_calls" in referencia["eventos"]
    assert "feedback" not in camada3_da_avaliacao.REFERENCIA.read_text()


def test_o_falso_emite_a_sequencia_da_avaliacao_real(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(
        blocos=(ChamadaDeFerramenta(SAIDA_VALIDA, nome=NOME_DA_FERRAMENTA),)
    )
    provedor, espiao = provedor_espionado(
        chave="gsk-teste",
        endpoint=falso.endpoint,
        max_tokens=256,
        timeout_segundos=TIMEOUT_FOLGADO,
    )
    tipos, entrada = camada3_da_avaliacao.capturar(provedor, espiao)
    referencia = json.loads(camada3_da_avaliacao.REFERENCIA.read_text())["eventos"]

    assert entrada == SAIDA_VALIDA
    assert camada3.comparavel(tipos) == camada3.comparavel(referencia)


def test_a_captura_pede_a_ferramenta_real_da_avaliacao(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(
        blocos=(ChamadaDeFerramenta(SAIDA_VALIDA, nome=NOME_DA_FERRAMENTA),)
    )
    provedor, espiao = provedor_espionado(
        chave="gsk-teste",
        endpoint=falso.endpoint,
        max_tokens=256,
        timeout_segundos=TIMEOUT_FOLGADO,
    )
    camada3_da_avaliacao.capturar(provedor, espiao)
    corpo = falso.recebidas[-1].corpo
    assert [t["function"]["name"] for t in corpo["tools"]] == [NOME_DA_FERRAMENTA]
    assert corpo["tools"][0]["function"]["strict"] is True
    assert (
        corpo["tools"][0]["function"]["parameters"] == FERRAMENTA_DA_AVALIACAO.esquema
    )
    assert corpo["tool_choice"] == "auto"
    assert corpo["parallel_tool_calls"] is False
    assert corpo["messages"][0] == {
        "role": "system",
        "content": rubrica_do_idioma(Idioma.PT_BR),
    }
    dados = json.loads(corpo["messages"][1]["content"])
    assert dados["mission"]["completion_criterion"] == (
        camada3_da_avaliacao.TENTATIVA.completion_criterion
    )
    assert dados["evidence"]["text"] == camada3_da_avaliacao.TENTATIVA.evidence_text
    assert len(falso.recebidas) == 1


def test_a_captura_da_avaliacao_recusa_gravar_o_que_nao_e_a_api_real(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    destino = tmp_path / "referencia.json"
    monkeypatch.setattr(camada3_da_avaliacao, "REFERENCIA", destino)
    with pytest.raises(SystemExit, match="so grava a API real"):
        camada3_da_avaliacao.main()
    assert not destino.exists()
