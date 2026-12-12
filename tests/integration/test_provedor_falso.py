"""O servidor falso fala o formato Chat Completions SSE que `ProvedorGroq` le."""

import json

import httpx
import pytest

from integration.provedor_falso import (
    APOS_O_PRIMEIRO_PEDACO,
    MODELO_DO_FALSO,
    ChamadaDeFerramenta,
    MotivoDeParada,
    Roteiro,
    ServidorGroqFalso,
    Texto,
    eventos_do_roteiro,
)
from kairyaquest.modules.tutoring.groq_provider import MODELO_GROQ, ProvedorGroq
from kairyaquest.modules.tutoring.provider import (
    Comecou,
    ConsumoDoProvedor,
    Delta,
    Fim,
    MensagemDoTurno,
    Parada,
    Proposta,
    ProvedorIndisponivelError,
    Turno,
)

ENTRADA = {"instructions": "Ler o capitulo 3", "difficulty": 2}
TURNO = Turno(
    sistema="Sistema",
    mensagens=(MensagemDoTurno("user", "oi"),),
)


def _provedor(falso: ServidorGroqFalso) -> ProvedorGroq:
    return ProvedorGroq(
        chave="gsk-teste",
        max_tokens=100,
        timeout_segundos=5.0,
        endpoint=falso.endpoint,
    )


def test_o_provedor_monta_texto_e_tool_calls_do_stream_do_falso(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(
        blocos=(Texto(("Bora, ", "vamos estudar!")), ChamadaDeFerramenta(ENTRADA))
    )

    eventos = list(_provedor(falso).responder(TURNO))

    assert eventos == [
        Delta("Bora, "),
        Delta("vamos estudar!"),
        Proposta("create_mission", ENTRADA),
        Fim(Parada.TERMINOU, substituto=None),
    ]


def test_sem_ferramenta_a_resposta_termina_em_stop(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("So conversa.",)),))

    eventos = list(_provedor(falso).responder(TURNO))

    assert eventos == [Delta("So conversa."), Fim(Parada.TERMINOU, substituto=None)]
    quadros = eventos_do_roteiro(falso.roteiro)
    assert quadros[-1]["choices"][0]["finish_reason"] == "stop"


@pytest.mark.parametrize(
    ("stop_reason", "parada"),
    [
        ("length", Parada.CORTADA),
        ("content_filter", Parada.RECUSADA),
    ],
)
def test_o_roteiro_escolhe_o_motivo_de_parada(
    falso: ServidorGroqFalso, stop_reason: MotivoDeParada, parada: Parada
) -> None:
    falso.roteiro = Roteiro(
        blocos=(ChamadaDeFerramenta(ENTRADA),), stop_reason=stop_reason
    )

    eventos = list(_provedor(falso).responder(TURNO))

    assert eventos == [Comecou(), Fim(parada, substituto=None)]


def test_o_roteiro_com_refusal_emite_delta_refusal_e_para_como_recusada(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(
        blocos=(Texto(("parcial",)),),
        refusal=True,
        stop_reason="stop",
    )

    eventos = list(_provedor(falso).responder(TURNO))

    assert eventos == [Delta("parcial"), Fim(Parada.RECUSADA, substituto=None)]


def test_o_roteiro_com_usage_informa_o_consumo_depois_da_parada(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(
        blocos=(Texto(("ok",)),),
        usage={"prompt_tokens": 10, "completion_tokens": 5},
    )

    eventos = list(_provedor(falso).responder(TURNO))

    assert eventos == [
        Delta("ok"),
        Fim(consumo=ConsumoDoProvedor(entrada=10, em_cache=0, saida=5)),
    ]


def test_o_falso_registra_caminho_corpo_e_cabecalhos(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("ok",)),))

    list(_provedor(falso).responder(TURNO))

    assert len(falso.recebidas) == 1
    assert falso.recebidas[0].caminho == "/openai/v1/chat/completions"
    assert falso.recebidas[0].corpo["model"] == MODELO_DO_FALSO == MODELO_GROQ
    assert falso.recebidas[0].corpo["max_completion_tokens"] == 100
    assert falso.recebidas[0].cabecalho_autorizacao == "Bearer gsk-teste"


def test_o_falso_recusa_outra_rota_sem_registrar_requisicao(
    falso: ServidorGroqFalso,
) -> None:
    resposta = httpx.post(f"{falso.url}/v1/outra", json={})

    assert resposta.status_code == 404
    assert falso.recebidas == []


@pytest.fixture
def falso_com_espera_expirada(
    falso: ServidorGroqFalso, monkeypatch: pytest.MonkeyPatch
) -> ServidorGroqFalso:
    def expirar(timeout: float) -> bool:
        assert timeout == 30
        return False

    monkeypatch.setattr(falso.liberar, "wait", expirar)
    falso.roteiro = Roteiro(
        blocos=(Texto(("parcial", "trecho retido")),),
        segurar_apos_eventos=APOS_O_PRIMEIRO_PEDACO,
    )
    return falso


def test_espera_expirada_registra_erro_e_corta_o_stream(
    falso_com_espera_expirada: ServidorGroqFalso, caplog: pytest.LogCaptureFixture
) -> None:
    resposta = httpx.post(f"{falso_com_espera_expirada.endpoint}", json={})

    assert resposta.status_code == 200
    assert resposta.headers["content-type"] == "text/event-stream"
    assert "parcial" in resposta.text
    assert "trecho retido" not in resposta.text
    assert "data: [DONE]" not in resposta.text
    ultimo = resposta.text.strip().split("\n\n")[-1]
    assert ultimo.startswith("data: ")
    erro = json.loads(ultimo.removeprefix("data: "))
    assert erro == {
        "model": MODELO_DO_FALSO,
        "choices": [],
        "x_groq": {"error": "O falso expirou aguardando liberar o stream."},
    }
    assert "O falso expirou aguardando liberar o stream." in caplog.messages


def test_o_provedor_recebe_o_erro_da_espera_expirada(
    falso_com_espera_expirada: ServidorGroqFalso,
) -> None:
    gen = _provedor(falso_com_espera_expirada).responder(TURNO)
    assert next(gen) == Delta("parcial")
    with pytest.raises(ProvedorIndisponivelError):
        next(gen)


def test_status_de_erro_vira_erro_do_provedor(falso: ServidorGroqFalso) -> None:
    falso.roteiro = Roteiro(status_http=500)
    with pytest.raises(ProvedorIndisponivelError):
        list(_provedor(falso).responder(TURNO))
