"""O servidor falso do Groq como PROCESSO, para o E2E.

O Playwright sobe este modulo como `webServer` (`frontend/playwright.config.ts`)
numa porta fixa. E o MESMO `ServidorGroqFalso` do pytest, acrescido de um
controle HTTP sob `/_control/`, porque o cenario e TypeScript e nao consegue
trocar o `roteiro` do objeto Python como a fixture `falso` faz.

Nao existe "modo falso" em `src/`: a API do E2E (`tests/integration/e2e_app.py`)
injeta `ProvedorGroq(..., endpoint=...)` apontando para ca via
`KAIRYAQUEST_E2E_GROQ_URL`, e `scripts/e2e-env.sh` recusa subi-la fora do loopback.
"""

import argparse
import json
import threading
from math import inf
from typing import Any, cast, get_args
from urllib.parse import urlsplit

from integration.provedor_falso import (
    ChamadaDeFerramenta,
    MotivoDeParada,
    Roteiro,
    ServidorGroqFalso,
    Texto,
    TratadorDoFalso,
    falso_do_tratador,
)

_OPCOES = frozenset(
    {
        "blocks",
        "http_status",
        "retry_after",
        "cut_after_events",
        "hold_after_events",
        "overload_after_first_text",
        "stop_reason",
        "refusal",
        "usage",
    }
)

# Teto das contagens de eventos: nenhuma resposta do falso chega perto, e um
# numero maior so pode ser erro de digitacao no cenario.
_MAX_EVENTOS = 1000


def _inteiro(
    dados: dict[str, object], chave: str, minimo: int, maximo: int
) -> int | None:
    """A opcao inteira `chave`, entre `minimo` e `maximo`, ou `None` se
    ausente. `bool` nao conta como inteiro (em Python, `True` e um `int`)."""
    if chave not in dados:
        return None
    valor = dados[chave]
    if (
        not isinstance(valor, int)
        or isinstance(valor, bool)
        or not minimo <= valor <= maximo
    ):
        raise ValueError(f"{chave} precisa ser inteiro entre {minimo} e {maximo}")
    return valor


def _motivo(dados: dict[str, object]) -> MotivoDeParada | None:
    """O `stop_reason` escolhido pelo cenario, ou `None` se ausente."""
    if "stop_reason" not in dados:
        return None
    valor = dados["stop_reason"]
    validos = get_args(MotivoDeParada)
    if valor not in validos:
        raise ValueError(f"stop_reason precisa ser um de: {', '.join(validos)}")
    return cast(MotivoDeParada, valor)


def _retry_after(dados: dict[str, object], status: int | None) -> float | None:
    if "retry_after" not in dados:
        return None
    if status is None or status < 400:
        raise ValueError("retry_after exige um http_status de erro")
    valor = dados["retry_after"]
    if (
        not isinstance(valor, (int, float))
        or isinstance(valor, bool)
        or not 0 <= valor < inf
    ):
        raise ValueError("retry_after precisa ser um numero finito e nao negativo")
    return valor


def _bloco(dados: object) -> Texto | ChamadaDeFerramenta:
    if isinstance(dados, dict) and set(dados) == {"text"}:
        pedacos = dados["text"]
        if not isinstance(pedacos, list) or not all(
            isinstance(p, str) for p in pedacos
        ):
            raise ValueError("text precisa ser uma lista de textos")
        return Texto(tuple(pedacos))
    if isinstance(dados, dict) and set(dados) in (
        {"tool_input"},
        {"tool_input", "tool_name"},
    ):
        entrada = dados["tool_input"]
        if not isinstance(entrada, dict):
            raise ValueError("tool_input precisa ser um objeto")
        if "tool_name" not in dados:
            return ChamadaDeFerramenta(entrada)
        nome = dados["tool_name"]
        if not isinstance(nome, str) or not nome:
            raise ValueError("tool_name precisa ser um texto nao vazio")
        return ChamadaDeFerramenta(entrada, nome=nome)
    raise ValueError(f"bloco desconhecido: {dados!r}")


def roteiro_do_json(dados: object) -> Roteiro:
    """O `Roteiro` que o cenario descreveu em JSON, ou `ValueError` com o motivo."""
    if not isinstance(dados, dict):
        raise ValueError("o roteiro precisa ser um objeto")
    desconhecidas = set(dados) - _OPCOES
    if desconhecidas:
        raise ValueError(f"chave desconhecida: {', '.join(sorted(desconhecidas))}")
    blocos = dados.get("blocks", [])
    if not isinstance(blocos, list):
        raise ValueError("blocks precisa ser uma lista")
    status = _inteiro(dados, "http_status", 100, 599)
    sobrecarregar = dados.get("overload_after_first_text", False)
    if not isinstance(sobrecarregar, bool):
        raise ValueError("overload_after_first_text precisa ser booleano")
    recusar = dados.get("refusal", False)
    if not isinstance(recusar, bool):
        raise ValueError("refusal precisa ser booleano")
    uso = dados.get("usage")
    if uso is not None and not isinstance(uso, dict):
        raise ValueError("usage precisa ser um objeto")
    return Roteiro(
        blocos=tuple(_bloco(b) for b in blocos),
        status_http=200 if status is None else status,
        retry_after=_retry_after(dados, status),
        cortar_apos_eventos=_inteiro(dados, "cut_after_events", 0, _MAX_EVENTOS),
        segurar_apos_eventos=_inteiro(dados, "hold_after_events", 0, _MAX_EVENTOS),
        stop_reason=_motivo(dados),
        refusal=recusar,
        usage=uso,
        sobrecarregar_apos_primeiro_texto=sobrecarregar,
    )


class TratadorComControle(TratadorDoFalso):
    """O tratador do falso mais as rotas de `/_control/`."""

    def _falso(self) -> ServidorGroqFalso:
        return falso_do_tratador(self)

    def _responder(self, status: int, corpo: dict[str, Any] | None = None) -> None:
        dados = b"" if corpo is None else json.dumps(corpo).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(dados)))
        self.end_headers()
        self.wfile.write(dados)

    def _tamanho(self) -> int:
        cabecalho = self.headers["content-length"]
        if cabecalho is None:
            raise ValueError("content-length obrigatorio")
        return int(cabecalho)

    def do_PUT(self) -> None:
        if self.path != "/_control/script":
            self._responder(404)
            return
        try:
            roteiro = roteiro_do_json(json.loads(self.rfile.read(self._tamanho())))
        except ValueError as erro:
            self.close_connection = True
            self._responder(400, {"error": str(erro)})
            return
        self._falso().roteiro = roteiro
        self._responder(204)

    def do_GET(self) -> None:
        if self.path != "/_control/requests":
            self._responder(404)
            return
        recebidas = [
            {
                "api_key": r.cabecalhos.get("authorization", "").removeprefix(
                    "Bearer "
                ),
                "body": r.corpo,
            }
            for r in self._falso().recebidas
        ]
        self._responder(200, {"requests": recebidas})

    def do_POST(self) -> None:
        falso = self._falso()
        if urlsplit(self.path).path == "/openai/v1/chat/completions":
            super().do_POST()
        elif self.path == "/_control/release":
            falso.liberar.set()
            self._responder(204)
        elif self.path == "/_control/reset":
            falso.roteiro = Roteiro()
            falso.liberar.set()
            falso.liberar = threading.Event()
            falso.recebidas.clear()
            self._responder(204)
        else:
            self._responder(404)


LINHA_DE_PRONTO = "falso do E2E escutando em"


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--porta", type=int, required=True)
    argumentos = parser.parse_args(argv)
    with ServidorGroqFalso(
        porta=argumentos.porta, tratador=TratadorComControle
    ) as falso:
        print(f"{LINHA_DE_PRONTO} {falso.url}", flush=True)
        threading.Event().wait()


if __name__ == "__main__":
    main()
