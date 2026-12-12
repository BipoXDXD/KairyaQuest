"""Servidor falso da API Groq Chat Completions SSE, roteirizavel por teste.

Mora em `tests/`, e nao em `src/`: nao existe "modo falso" na aplicacao que
alguem pudesse ligar por engano. Os testes apontam `ProvedorGroq(...,
endpoint=...)` para ca e exercitam o adaptador de producao inteiro, inclusive
o cliente `httpx2` e a leitura do stream SSE.
"""

import json
import logging
import sys
import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import TracebackType
from typing import Any, Literal
from urllib.parse import urlsplit

from kairyaquest.modules.tutoring.context import (
    CABECALHO_DO_CONTEXTO,
    RODAPE_DO_CONTEXTO,
)

_LOG = logging.getLogger(__name__)

MODELO_DO_FALSO = "openai/gpt-oss-20b"

# O indice do quadro logo DEPOIS do primeiro fragmento `delta.content`, com o
# roteiro comecando por um `Texto`: o quadro 0 (`delta.content`) ja saiu e foi
# descarregado no socket. E o ponto que os testes de corte, demora e espera
# usam para ter "a resposta comprovadamente no meio". O E2E (TypeScript) nao
# importa Python e escreve o mesmo numero literal, 1 (`frontend/tests/e2e/falso.ts`).
APOS_O_PRIMEIRO_PEDACO = 1

# Os motivos de parada que um roteiro pode escolher no formato Chat Completions.
MotivoDeParada = Literal["stop", "tool_calls", "length", "content_filter"]


@dataclass(frozen=True)
class Texto:
    """Um bloco de texto, entregue em pedacos (um chunk `delta.content` por pedaco)."""

    pedacos: tuple[str, ...]


@dataclass(frozen=True)
class ChamadaDeFerramenta:
    """Uma chamada de ferramenta, entregue com os argumentos serializados."""

    entrada: dict[str, Any]
    nome: str = "create_mission"


@dataclass(frozen=True)
class Roteiro:
    """O que o falso responde na proxima chamada.

    - `status_http` diferente de 200: responde um erro JSON, sem stream.
    - `cortar_apos_eventos`: fecha a conexao depois de N quadros SSE, sem `[DONE]`.
    - `sobrecarregar_apos_primeiro_texto`: num stream HTTP 200, emite um quadro
      SSE com `x_groq.error` depois do primeiro fragmento de texto e encerra.
    - `atrasar_evento`: `(indice, segundos)`, uma demora antes do quadro.
    - `atrasar_cabecalhos`: uma demora antes de responder qualquer coisa.
    - `retry_after`: o cabecalho `Retry-After` (segundos) do erro HTTP.
    - `segurar_apos_eventos`: depois de N quadros, espera `liberar` antes de
      continuar. Se a espera expirar, registra a falha e encerra o stream com
      um quadro `x_groq.error`.
    - `stop_reason`: o `finish_reason` do quadro final. `None` (padrao) deriva
      do roteiro: `"tool_calls"` com ferramenta, `"stop"` sem ela.
    - `usage`: o consumo informado, num quadro final sem escolhas, depois da
      parada (`x_groq.usage`). `None` (padrao) nao emite o quadro.
    - `refusal`: quando `True`, emite um fragmento `delta.refusal` antes do fim.
    """

    blocos: tuple[Texto | ChamadaDeFerramenta, ...] = ()
    status_http: int = 200
    cortar_apos_eventos: int | None = None
    atrasar_evento: tuple[int, float] | None = None
    atrasar_cabecalhos: float = 0.0
    retry_after: float | None = None
    segurar_apos_eventos: int | None = None
    stop_reason: MotivoDeParada | None = None
    refusal: bool = False
    usage: dict[str, Any] | None = None
    sobrecarregar_apos_primeiro_texto: bool = False


@dataclass(frozen=True)
class Recebida:
    caminho: str
    corpo: dict[str, Any]
    cabecalhos: dict[str, str]

    @property
    def cabecalho_autorizacao(self) -> str:
        """O valor do cabecalho `Authorization` enviado na requisicao."""
        return self.cabecalhos.get("authorization", "")

    @property
    def sistema(self) -> str:
        """O conteudo da mensagem `system` (`messages[0]["content"]`)."""
        mensagens: list[dict[str, Any]] = self.corpo.get("messages", [])
        if not mensagens or mensagens[0].get("role") != "system":
            return ""
        conteudo = mensagens[0].get("content")
        return conteudo if isinstance(conteudo, str) else ""

    @property
    def contexto_do_turno(self) -> str:
        """O contexto do turno (`messages[2]["content"]`, o resultado de
        `study_context`), ou vazio sem ele."""
        mensagens: list[dict[str, Any]] = self.corpo.get("messages", [])
        if len(mensagens) < 3 or mensagens[2].get("role") != "tool":
            return ""
        conteudo = mensagens[2].get("content")
        if not isinstance(conteudo, str):
            return ""
        return conteudo if conteudo.startswith(CABECALHO_DO_CONTEXTO) else ""

    @property
    def persona_do_sistema(self) -> str:
        """A persona, sozinha na mensagem `system` (`messages[0]["content"]`)."""
        return self.sistema

    @property
    def dados_do_contexto(self) -> dict[str, Any]:
        """O JSON do contexto do turno, lido de `messages[2]`."""
        return dados_do_contexto(self.contexto_do_turno)


def dados_do_contexto(contexto: str) -> dict[str, Any]:
    """O JSON de um contexto do turno: o cabecalho fixo, UMA linha JSON
    (pendencia 184) e o rodape fixo, e nada alem disso."""
    cabecalho, separador, resto = contexto.partition("\n" + "{")
    assert cabecalho == CABECALHO_DO_CONTEXTO
    assert separador
    linha, _, rodape = resto.partition("\n")
    assert rodape == RODAPE_DO_CONTEXTO
    dados: dict[str, Any] = json.loads("{" + linha)
    return dados


def _quadro(
    *,
    delta: dict[str, Any],
    finish_reason: MotivoDeParada | None = None,
) -> dict[str, Any]:
    return {
        "model": MODELO_DO_FALSO,
        "choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}],
    }


def eventos_do_roteiro(roteiro: Roteiro) -> list[dict[str, Any]]:
    """A sequencia de fragmentos SSE (antes de `[DONE]`) no formato Chat Completions."""
    eventos: list[dict[str, Any]] = []
    indice_ferramenta = 0
    tem_ferramenta = False
    for bloco in roteiro.blocos:
        if isinstance(bloco, Texto):
            for pedaco in bloco.pedacos:
                eventos.append(_quadro(delta={"content": pedaco}))
        else:
            tem_ferramenta = True
            eventos.append(
                _quadro(
                    delta={
                        "tool_calls": [
                            {
                                "index": indice_ferramenta,
                                "id": f"call_{indice_ferramenta}",
                                "type": "function",
                                "function": {
                                    "name": bloco.nome,
                                    "arguments": json.dumps(bloco.entrada),
                                },
                            }
                        ]
                    }
                )
            )
            indice_ferramenta += 1
    if roteiro.refusal:
        eventos.append(_quadro(delta={"refusal": "recusado pelo falso"}))
    motivo = roteiro.stop_reason or ("tool_calls" if tem_ferramenta else "stop")
    eventos.append(_quadro(delta={}, finish_reason=motivo))
    if roteiro.usage is not None:
        eventos.append(
            {
                "model": MODELO_DO_FALSO,
                "choices": [],
                "x_groq": {"usage": roteiro.usage},
            }
        )
    return eventos


class TratadorDoFalso(BaseHTTPRequestHandler):
    """O tratador do falso: `POST /openai/v1/chat/completions` responde o roteiro.
    O do E2E (`falso_do_e2e.TratadorComControle`) o estende com o controle HTTP."""

    protocol_version = "HTTP/1.1"

    def do_POST(self) -> None:
        falso = self._receber_mensagem()
        if falso is None:
            return
        # `liberar` e `roteiro` sao capturados JUNTOS, aqui, na ordem exata:
        # `liberar` ANTES de `roteiro` (ver `falso_do_e2e.TratadorComControle`).
        liberar = falso.liberar
        roteiro = falso.roteiro
        if roteiro.atrasar_cabecalhos:
            time.sleep(roteiro.atrasar_cabecalhos)
        if roteiro.status_http != 200:
            tipo_erro = {429: "rate_limit_error", 529: "overloaded_error"}.get(
                roteiro.status_http, "api_error"
            )
            erro = json.dumps(
                {"error": {"type": tipo_erro, "message": "falso"}}
            ).encode()
            self.send_response(roteiro.status_http)
            self.send_header("content-type", "application/json")
            if roteiro.retry_after is not None:
                self.send_header("retry-after", str(roteiro.retry_after))
            self.send_header("content-length", str(len(erro)))
            self.end_headers()
            self.wfile.write(erro)
            return
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("connection", "close")
        self.end_headers()
        quadros: list[dict[str, Any] | str] = [
            *eventos_do_roteiro(roteiro),
            "[DONE]",
        ]
        for indice, quadro in enumerate(quadros):
            if roteiro.cortar_apos_eventos == indice:
                self.close_connection = True
                return
            if roteiro.segurar_apos_eventos == indice and not liberar.wait(timeout=30):
                mensagem = "O falso expirou aguardando liberar o stream."
                _LOG.error(mensagem)
                self._encerrar_com_erro(mensagem)
                return
            if roteiro.atrasar_evento and roteiro.atrasar_evento[0] == indice:
                time.sleep(roteiro.atrasar_evento[1])
            dados = quadro if isinstance(quadro, str) else json.dumps(quadro)
            self.wfile.write(f"data: {dados}\n\n".encode())
            self.wfile.flush()
            if (
                roteiro.sobrecarregar_apos_primeiro_texto
                and isinstance(quadro, dict)
                and quadro["choices"]
                and quadro["choices"][0]["delta"].get("content")
            ):
                self._encerrar_com_erro("overloaded_error")
                return

    def _receber_mensagem(self) -> ServidorGroqFalso | None:
        caminho = urlsplit(self.path).path
        if caminho != "/openai/v1/chat/completions":
            self.send_error(404)
            return None
        falso = falso_do_tratador(self)
        tamanho = int(self.headers["content-length"])
        corpo = json.loads(self.rfile.read(tamanho))
        falso.recebidas.append(
            Recebida(
                caminho=caminho,
                corpo=corpo,
                cabecalhos={k.lower(): v for k, v in self.headers.items()},
            )
        )
        return falso

    def _encerrar_com_erro(self, erro: str) -> None:
        quadro_erro = json.dumps(
            {
                "model": MODELO_DO_FALSO,
                "choices": [],
                "x_groq": {"error": erro},
            }
        )
        self.close_connection = True
        self.wfile.write(f"data: {quadro_erro}\n\n".encode())
        self.wfile.flush()

    def log_message(self, format: str, *args: Any) -> None:
        """Silencio: o log de acesso do http.server so poluiria a saida do pytest."""


class _Servidor(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(
        self,
        falso: ServidorGroqFalso,
        porta: int,
        tratador: type[TratadorDoFalso],
    ) -> None:
        super().__init__(("127.0.0.1", porta), tratador)
        self.falso = falso

    def handle_error(self, request: Any, client_address: Any) -> None:
        """O cliente que some no meio e cenario de teste, nao defeito do falso.
        Qualquer outro erro continua indo para a saida."""
        if isinstance(sys.exc_info()[1], ConnectionError):
            return
        super().handle_error(request, client_address)


def falso_do_tratador(tratador: BaseHTTPRequestHandler) -> ServidorGroqFalso:
    """O falso dono do servidor que chamou o tratador."""
    servidor = tratador.server
    assert isinstance(servidor, _Servidor)
    return servidor.falso


@dataclass
class ServidorGroqFalso:
    roteiro: Roteiro = field(default_factory=Roteiro)
    recebidas: list[Recebida] = field(default_factory=list)
    liberar: threading.Event = field(default_factory=threading.Event)
    # Porta 0: o sistema escolhe uma livre (o pytest). O E2E passa a 8150 mais
    # o deslocamento do worktree (`frontend/tests/e2e/servers.ts`).
    porta: int = 0
    tratador: type[TratadorDoFalso] = TratadorDoFalso

    def __post_init__(self) -> None:
        self._servidor = _Servidor(self, self.porta, self.tratador)
        self._thread = threading.Thread(
            target=self._servidor.serve_forever, daemon=True
        )

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self._servidor.server_port}"

    @property
    def endpoint(self) -> str:
        return f"{self.url}/openai/v1/chat/completions"

    def __enter__(self) -> ServidorGroqFalso:
        self._thread.start()
        return self

    def __exit__(
        self,
        tipo: type[BaseException] | None,
        erro: BaseException | None,
        rastro: TracebackType | None,
    ) -> None:
        self.liberar.set()
        self._servidor.shutdown()
        self._servidor.server_close()
        self._thread.join(timeout=10)


def iniciar() -> Iterator[ServidorGroqFalso]:
    """O ciclo de vida que a fixture usa."""
    with ServidorGroqFalso() as falso:
        yield falso
