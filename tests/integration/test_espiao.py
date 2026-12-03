"""O espiao de transporte: copia o corpo CRU que o adaptador le, sem mudar a leitura."""

import gzip

import httpx2
import pytest

from integration.conftest import TIMEOUT_FOLGADO
from integration.espiao import Espiao, provedor_espionado
from integration.provedor_falso import Roteiro, ServidorGroqFalso
from kairyaquest.modules.tutoring.provider import ProvedorIndisponivelError, Turno


def _responder_com(corpo: bytes, cabecalhos: dict[str, str]) -> httpx2.MockTransport:
    def tratar(pedido: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(200, headers=cabecalhos, content=corpo)

    return httpx2.MockTransport(tratar)


def test_o_espiao_entrega_o_corpo_inalterado_e_guarda_as_linhas() -> None:
    corpo = b'data: {"choices":[]}\n\ndata: [DONE]\n\n'
    espiao = Espiao(_responder_com(corpo, {"content-type": "text/event-stream"}))
    with httpx2.Client(transport=espiao) as cliente:
        lido = cliente.get(
            "https://exemplo.invalido/openai/v1/chat/completions"
        ).content
    assert lido == corpo
    assert list(espiao.linhas()) == [
        'data: {"choices":[]}',
        "",
        "data: [DONE]",
        "",
    ]


def test_o_espiao_decodifica_o_corpo_comprimido() -> None:
    corpo = b"data: [DONE]\n\n"
    espiao = Espiao(
        _responder_com(
            gzip.compress(corpo),
            {"content-type": "text/event-stream", "content-encoding": "gzip"},
        )
    )
    with httpx2.Client(transport=espiao) as cliente:
        assert cliente.get("https://exemplo.invalido/").content == corpo
    assert list(espiao.linhas()) == ["data: [DONE]", ""]


def test_sem_resposta_o_espiao_nao_tem_linhas() -> None:
    espiao = Espiao(_responder_com(b"", {}))
    assert list(espiao.linhas()) == []


def test_o_provedor_espionado_nao_tenta_de_novo(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(status_http=500)
    provedor, _ = provedor_espionado(
        chave="gsk-teste",
        endpoint=falso.endpoint,
        max_tokens=16,
        timeout_segundos=TIMEOUT_FOLGADO,
    )
    with pytest.raises(ProvedorIndisponivelError):
        list(provedor.responder(Turno(sistema="s", mensagens=())))
    assert len(falso.recebidas) == 1


def test_o_espiao_guarda_do_pedido_so_o_corpo() -> None:
    """O espiao nunca guarda o cabecalho `Authorization` com a chave."""
    espiao = Espiao(_responder_com(b"", {}))
    with httpx2.Client(transport=espiao) as cliente:
        cliente.post(
            "https://exemplo.invalido/openai/v1/chat/completions",
            json={"stream": True},
            headers={"Authorization": "Bearer gsk-segredo"},
        )
    assert espiao.corpo_do_pedido() == {"stream": True}
    assert "gsk-segredo" not in repr(vars(espiao))


def test_sem_pedido_o_espiao_nao_tem_corpo() -> None:
    espiao = Espiao(_responder_com(b"", {}))
    assert espiao.corpo_do_pedido() is None
