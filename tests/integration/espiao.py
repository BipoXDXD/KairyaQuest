"""O espiao de transporte: copia o corpo CRU que o adaptador le, sem mudar a leitura.

Existe para a camada 3 chamar o adaptador de PRODUCAO (`ProvedorGroq`) e ainda
ver os quadros SSE que a API mandou. Fica do lado do CLIENTE, em `tests/`: nao
e um modo de captura em `src/`.
"""

import json
from collections.abc import Iterator
from typing import Any

import httpx2

from kairyaquest.modules.tutoring.groq_provider import ProvedorGroq


class _Copia(httpx2.SyncByteStream):
    """Entrega cada pedaco ao cliente e guarda uma copia dele."""

    def __init__(self, origem: httpx2.SyncByteStream, destino: bytearray) -> None:
        self._origem = origem
        self._destino = destino

    def __iter__(self) -> Iterator[bytes]:
        for pedaco in self._origem:
            self._destino.extend(pedaco)
            yield pedaco

    def close(self) -> None:
        self._origem.close()


class Espiao(httpx2.BaseTransport):
    """Guarda o corpo CRU e os cabecalhos da ultima resposta, e do ultimo
    pedido so o corpo -- nunca os cabecalhos, que levam `Authorization`."""

    def __init__(self, interno: httpx2.BaseTransport) -> None:
        self._interno = interno
        self._bruto = bytearray()
        self._cabecalhos: httpx2.Headers | None = None
        self._corpo_do_pedido: bytes | None = None

    def handle_request(self, request: httpx2.Request) -> httpx2.Response:
        self._corpo_do_pedido = request.read()
        resposta = self._interno.handle_request(request)
        assert isinstance(resposta.stream, httpx2.SyncByteStream)
        self._bruto = bytearray()
        self._cabecalhos = resposta.headers
        return httpx2.Response(
            status_code=resposta.status_code,
            headers=resposta.headers,
            stream=_Copia(resposta.stream, self._bruto),
            extensions=resposta.extensions,
        )

    def close(self) -> None:
        self._interno.close()

    def corpo_do_pedido(self) -> dict[str, Any] | None:
        """O JSON do ultimo pedido, ou `None` antes do primeiro."""
        if self._corpo_do_pedido is None:
            return None
        corpo: dict[str, Any] = json.loads(self._corpo_do_pedido)
        return corpo

    def linhas(self) -> Iterator[str]:
        """As linhas do corpo DECODIFICADO: a copia e do transporte, antes do
        `content-encoding`, e so uma resposta nova a decodifica."""
        if self._cabecalhos is None:
            return iter(())
        return httpx2.Response(
            200, headers=self._cabecalhos, content=bytes(self._bruto)
        ).iter_lines()


def provedor_espionado(
    *,
    chave: str,
    endpoint: str,
    max_tokens: int,
    timeout_segundos: float,
) -> tuple[ProvedorGroq, Espiao]:
    """O `ProvedorGroq` de producao, com o `Espiao` no transporte."""
    espiao = Espiao(httpx2.HTTPTransport())
    provedor = ProvedorGroq(
        chave=chave,
        max_tokens=max_tokens,
        timeout_segundos=timeout_segundos,
        endpoint=endpoint,
        transporte=espiao,
    )
    return provedor, espiao
