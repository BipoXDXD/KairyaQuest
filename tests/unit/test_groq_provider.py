"""Testes unitarios do adaptador Groq Free (`ProvedorGroq`) sem socket real."""

import json
import logging
import queue
import threading
from collections.abc import Generator, Iterator
from dataclasses import replace
from typing import Any

import httpx2
import pytest

from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.ai_usage.domain import AIObservedUsage
from kairyaquest.modules.tutoring import groq_provider, leitura
from kairyaquest.modules.tutoring.domain import TipoDeAcao
from kairyaquest.modules.tutoring.groq_provider import (
    CONEXAO_SEGUNDOS,
    ESCRITA_SEGUNDOS,
    FILA_DO_POOL_SEGUNDOS,
    MAX_TOKENS_DA_AVALIACAO,
    MODELO_GROQ,
    TENTATIVAS,
    ProvedorGroq,
)
from kairyaquest.modules.tutoring.leitura import Espera, LeitoresVivos
from kairyaquest.modules.tutoring.persona import persona_do_idioma
from kairyaquest.modules.tutoring.provider import (
    Comecou,
    ConsumoDoProvedor,
    Delta,
    Ferramenta,
    Fim,
    MensagemDoTurno,
    Parada,
    Proposta,
    ProvedorIndisponivelError,
    SaidaEstruturada,
    TempoEsgotadoError,
    Turno,
)

TURNO = Turno(
    sistema=persona_do_idioma(Idioma.PT_BR),
    contexto="CONTEXTO DO TURNO",
    mensagens=(
        MensagemDoTurno("user", "oi"),
        MensagemDoTurno("assistant", "ola"),
        MensagemDoTurno("user", "bora estudar"),
    ),
)

FERRAMENTA = Ferramenta(
    nome="record_evaluation",
    descricao="Registra a avaliacao.",
    esquema={
        "type": "object",
        "properties": {"verdict": {"type": "string"}},
        "required": ["verdict"],
        "additionalProperties": False,
    },
)


def _chunk(
    *,
    content: str | None = None,
    tool_calls: list[dict[str, Any]] | None = None,
    refusal: str | None = None,
    finish_reason: str | None = None,
    choices: list[dict[str, Any]] | None = None,
    x_groq: dict[str, Any] | None = None,
    usage: object = None,
) -> dict[str, Any]:
    if choices is None:
        delta: dict[str, Any] = {}
        if content is not None:
            delta["content"] = content
        if tool_calls is not None:
            delta["tool_calls"] = tool_calls
        if refusal is not None:
            delta["refusal"] = refusal
        choices = [{"index": 0, "delta": delta, "finish_reason": finish_reason}]
    payload: dict[str, Any] = {"model": MODELO_GROQ, "choices": choices}
    if x_groq is not None:
        payload["x_groq"] = x_groq
    if usage is not None:
        payload["usage"] = usage
    return payload


def _sse(*eventos: dict[str, Any] | str, done: bool = True) -> bytes:
    linhas: list[str] = []
    for evento in eventos:
        if isinstance(evento, str):
            linhas.append(evento)
        else:
            linhas.append(f"data: {json.dumps(evento)}")
    if done:
        linhas.append("data: [DONE]")
    return ("\n\n".join(linhas) + "\n\n").encode("utf-8")


def _transporte_fixo(
    conteudo: bytes,
    *,
    status: int = 200,
    captura: list[httpx2.Request] | None = None,
) -> httpx2.MockTransport:
    def responder(request: httpx2.Request) -> httpx2.Response:
        if captura is not None:
            captura.append(request)
        return httpx2.Response(
            status,
            content=conteudo,
            headers={"content-type": "text/event-stream"},
        )

    return httpx2.MockTransport(responder)


def test_constantes_e_propriedade_modelo() -> None:
    provedor = ProvedorGroq(chave="gsk-teste", max_tokens=1024, timeout_segundos=54.0)
    assert provedor.modelo == MODELO_GROQ == "openai/gpt-oss-20b"
    assert TENTATIVAS == 0
    assert CONEXAO_SEGUNDOS == 3.0
    assert ESCRITA_SEGUNDOS == 2.0
    assert FILA_DO_POOL_SEGUNDOS == 1.0
    assert MAX_TOKENS_DA_AVALIACAO == 2048
    assert provedor._timeout_cliente == httpx2.Timeout(
        connect=3.0, read=54.0, write=2.0, pool=1.0
    )


def test_responder_monta_corpo_e_cabecalhos_esperados(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        groq_provider, "ENDPOINT_GROQ", "https://groq.teste/openai/v1/chat/completions"
    )
    pedidos: list[httpx2.Request] = []
    corpo_sse = _sse(
        _chunk(content="Oi!"),
        _chunk(finish_reason="stop"),
    )
    provedor = ProvedorGroq(
        chave="gsk-segredo",
        max_tokens=512,
        timeout_segundos=12.0,
        transporte=_transporte_fixo(corpo_sse, captura=pedidos),
    )

    eventos = list(provedor.responder(TURNO))

    assert eventos == [Delta("Oi!"), Fim(Parada.TERMINOU, substituto=None)]
    (req,) = pedidos
    assert str(req.url) == "https://groq.teste/openai/v1/chat/completions"
    assert req.headers["authorization"] == "Bearer gsk-segredo"
    corpo = json.loads(req.content)
    assert corpo["model"] == "openai/gpt-oss-20b"
    assert corpo["max_completion_tokens"] == 512
    assert corpo["reasoning_effort"] == "low"
    assert corpo["stream"] is True
    assert corpo["stream_options"] == {"include_usage": True}
    assert corpo["parallel_tool_calls"] is False
    assert corpo["tool_choice"] == "auto"
    assert corpo["messages"] == [
        {"role": "system", "content": TURNO.sistema},
        *_resultado_de_study_context(TURNO.contexto),
        {"role": "user", "content": "oi"},
        {"role": "assistant", "content": "ola"},
        {"role": "user", "content": "bora estudar"},
    ]
    assert [t["function"]["name"] for t in corpo["tools"]] == [
        TipoDeAcao.CRIAR_MISSAO.value,
        TipoDeAcao.REAGENDAR_MISSAO.value,
        TipoDeAcao.PROPOR_PLANO.value,
        TipoDeAcao.DIVIDIR_MISSAO.value,
        TipoDeAcao.ENVIAR_ATIVIDADE.value,
        TipoDeAcao.PEDIR_AVALIACAO.value,
    ]
    assert all("strict" not in t["function"] for t in corpo["tools"])


def _resultado_de_study_context(contexto: str) -> list[dict[str, Any]]:
    """O contexto como o resultado de uma ferramenta que a Kairya teria chamado:
    no gpt-oss, o papel de menor autoridade."""
    return [
        {
            "role": "assistant",
            "tool_calls": [
                {
                    "id": "study_context",
                    "type": "function",
                    "function": {"name": "study_context", "arguments": "{}"},
                }
            ],
        },
        {
            "role": "tool",
            "tool_call_id": "study_context",
            "name": "study_context",
            "content": contexto,
        },
    ]


def test_responder_sem_contexto_e_com_endpoint_explicito() -> None:
    pedidos: list[httpx2.Request] = []
    provedor = ProvedorGroq(
        chave="gsk-segredo",
        max_tokens=256,
        timeout_segundos=5.0,
        endpoint="http://127.0.0.1:8170/openai/v1/chat/completions",
        transporte=_transporte_fixo(
            _sse(
                ": ping",
                _chunk(content=""),
                _chunk(choices=[]),
                _chunk(finish_reason="stop"),
            ),
            captura=pedidos,
        ),
    )
    turno_sem_contexto = Turno(
        sistema="Sistema fixo.",
        mensagens=(MensagemDoTurno("user", "oi"),),
    )

    eventos = list(provedor.responder(turno_sem_contexto))

    assert eventos == [Fim(Parada.TERMINOU, substituto=None)]
    (req,) = pedidos
    assert str(req.url) == "http://127.0.0.1:8170/openai/v1/chat/completions"
    corpo = json.loads(req.content)
    assert corpo["messages"] == [
        {"role": "system", "content": "Sistema fixo."},
        {"role": "user", "content": "oi"},
    ]


def test_o_prefixo_do_pedido_nao_muda_com_o_contexto() -> None:
    """O cache da Groq vale para o comeco identico do pedido: a persona e as
    ferramentas nao podem levar nada do turno."""
    pedidos: list[httpx2.Request] = []
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(
            _sse(_chunk(finish_reason="stop")), captura=pedidos
        ),
    )
    contextos = ("contexto de segunda", "contexto de terca")

    for contexto in contextos:
        list(provedor.responder(replace(TURNO, contexto=contexto)))

    corpos = [json.loads(pedido.content) for pedido in pedidos]
    for corpo, contexto in zip(corpos, contextos, strict=True):
        assert corpo["messages"][0] == {"role": "system", "content": TURNO.sistema}
        assert corpo["messages"][1:3] == _resultado_de_study_context(contexto)
    assert json.dumps(corpos[0]["tools"]) == json.dumps(corpos[1]["tools"])


def test_responder_configura_client_sem_trust_env_nem_redirects(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    capturados: list[dict[str, Any]] = []
    client_real = httpx2.Client

    def criar_client(*args: Any, **kwargs: Any) -> httpx2.Client:
        capturados.append(kwargs)
        return client_real(*args, **kwargs)

    monkeypatch.setattr(httpx2, "Client", criar_client)
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=128,
        timeout_segundos=10.0,
        transporte=_transporte_fixo(_sse(_chunk(finish_reason="stop"))),
    )

    list(provedor.responder(TURNO))

    assert len(capturados) == 1
    assert capturados[0]["trust_env"] is False
    assert capturados[0]["follow_redirects"] is False
    assert capturados[0]["timeout"] == provedor._timeout_cliente


def test_responder_reconstroi_tool_call_fragmentada_e_emite_so_no_done() -> None:
    sse = _sse(
        _chunk(content="Vou propor."),
        _chunk(
            tool_calls=[
                {
                    "index": 0,
                    "function": {"name": "create_mission", "arguments": '{"ins'},
                }
            ]
        ),
        _chunk(tool_calls=[{"index": 0}]),
        _chunk(
            tool_calls=[
                {"index": 0, "function": {"arguments": 'tructions": "Ler cap 1"}'}}
            ]
        ),
        _chunk(finish_reason="tool_calls"),
    )
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(sse),
    )

    eventos = list(provedor.responder(TURNO))

    assert eventos == [
        Delta("Vou propor."),
        Proposta("create_mission", {"instructions": "Ler cap 1"}),
        Fim(Parada.TERMINOU, substituto=None),
    ]


@pytest.mark.parametrize(
    "sse",
    [
        pytest.param(
            _sse(
                _chunk(
                    tool_calls=[
                        {
                            "index": 0,
                            "function": {
                                "name": "create_mission",
                                "arguments": "{ruim",
                            },
                        }
                    ],
                    finish_reason="tool_calls",
                )
            ),
            id="json-invalido",
        ),
        pytest.param(
            _sse(
                _chunk(
                    tool_calls=[
                        {
                            "index": 0,
                            "function": {
                                "name": "create_mission",
                                "arguments": "[1, 2]",
                            },
                        }
                    ],
                    finish_reason="tool_calls",
                )
            ),
            id="json-nao-objeto",
        ),
        pytest.param(
            _sse(
                _chunk(
                    tool_calls=[
                        {"index": 0, "function": {"name": "", "arguments": "{}"}}
                    ],
                    finish_reason="tool_calls",
                )
            ),
            id="nome-vazio",
        ),
        pytest.param(
            _sse(_chunk(finish_reason="tool_calls")),
            id="tool-calls-sem-chamada",
        ),
    ],
)
def test_responder_rejeita_tool_call_incompleta_ou_invalida(sse: bytes) -> None:
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(sse),
    )

    with pytest.raises(ProvedorIndisponivelError):
        list(provedor.responder(TURNO))


@pytest.mark.parametrize(
    ("sse", "esperado"),
    [
        pytest.param(
            _sse(
                _chunk(content="parcial"),
                _chunk(
                    tool_calls=[
                        {
                            "index": 0,
                            "function": {"name": "create_mission", "arguments": "{}"},
                        }
                    ],
                    refusal="nao posso",
                    finish_reason="tool_calls",
                ),
            ),
            [Delta("parcial"), Fim(Parada.RECUSADA, substituto=None)],
            id="refusal-descarta-proposta",
        ),
        pytest.param(
            _sse(
                _chunk(content="parcial"),
                _chunk(finish_reason="content_filter"),
            ),
            [Delta("parcial"), Fim(Parada.RECUSADA, substituto=None)],
            id="content-filter",
        ),
        pytest.param(
            _sse(
                _chunk(content="parcial"),
                _chunk(finish_reason="length"),
            ),
            [Delta("parcial"), Fim(Parada.CORTADA, substituto=None)],
            id="length",
        ),
    ],
)
def test_responder_mapeia_recusa_e_corte(sse: bytes, esperado: list[Any]) -> None:
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(sse),
    )

    assert list(provedor.responder(TURNO)) == esperado


@pytest.mark.parametrize(
    "sse",
    [
        pytest.param(
            _sse(_chunk(x_groq={"error": "rate_limit"})),
            id="x-groq-error",
        ),
        pytest.param(
            _sse(_chunk(finish_reason="stop"), _chunk(content="depois")),
            id="evento-apos-finish-reason",
        ),
        pytest.param(
            _sse(_chunk(content="oi")),
            id="done-sem-finish-reason",
        ),
        pytest.param(
            _sse(_chunk(content="oi"), _chunk(finish_reason="stop"), done=False),
            id="stream-sem-done",
        ),
        pytest.param(
            _sse("data: {nao-json"),
            id="json-invalido-no-chunk",
        ),
    ],
)
def test_responder_falha_em_stream_invalido(sse: bytes) -> None:
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(sse),
    )

    with pytest.raises(ProvedorIndisponivelError):
        list(provedor.responder(TURNO))


@pytest.mark.parametrize(
    ("erro", "esperado"),
    [
        (httpx2.ReadTimeout("demorou"), TempoEsgotadoError),
        (httpx2.ConnectError("recusou"), ProvedorIndisponivelError),
    ],
)
def test_responder_traduz_erros_de_transporte(
    erro: Exception, esperado: type[Exception]
) -> None:
    def falhar(_: httpx2.Request) -> httpx2.Response:
        raise erro

    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=httpx2.MockTransport(falhar),
    )

    with pytest.raises(esperado):
        list(provedor.responder(TURNO))


@pytest.mark.parametrize(
    ("transporte", "culpado"),
    [
        (_transporte_fixo(b"", status=429), True),
        (_transporte_fixo(b"", status=500), True),
        (_transporte_fixo(b"", status=503), True),
        (_transporte_fixo(b"", status=400), False),
        (_transporte_fixo(b"", status=413), False),
        # A conexao fechada antes do `[DONE]`.
        (_transporte_fixo(b""), True),
        (_transporte_fixo(b"data: {nao-json"), False),
    ],
)
def test_so_culpa_o_provedor_pela_falha_que_e_dele(
    transporte: httpx2.MockTransport, culpado: bool
) -> None:
    provedor = ProvedorGroq(
        chave="gsk-teste", max_tokens=256, timeout_segundos=5.0, transporte=transporte
    )
    with pytest.raises(ProvedorIndisponivelError) as falha:
        list(provedor.responder(TURNO))
    assert falha.value.culpa_do_provedor is culpado


def test_conexao_recusada_e_culpa_do_provedor() -> None:
    def falhar(_: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectError("recusou")

    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=httpx2.MockTransport(falhar),
    )
    with pytest.raises(ProvedorIndisponivelError) as falha:
        list(provedor.responder(TURNO))
    assert falha.value.culpa_do_provedor is True


def test_responder_fecha_cliente_em_close_antecipado() -> None:
    fechado = threading.Event()

    class _StreamComFechamento(httpx2.SyncByteStream):
        def __iter__(self) -> Iterator[bytes]:
            yield _sse(_chunk(content="um"), done=False)
            yield _sse(_chunk(content="dois"), _chunk(finish_reason="stop"))

        def close(self) -> None:
            fechado.set()

    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=httpx2.MockTransport(
            lambda _: httpx2.Response(
                200,
                stream=_StreamComFechamento(),
                headers={"content-type": "text/event-stream"},
            )
        ),
    )

    gen = provedor.responder(TURNO)
    assert next(gen) == Delta("um")
    gen.close()
    assert fechado.is_set()


def test_avaliar_envia_strict_true_tool_choice_auto_e_devolve_entrada() -> None:
    pedidos: list[httpx2.Request] = []
    sse = _sse(
        _chunk(content="Analisando..."),
        _chunk(
            tool_calls=[
                {
                    "index": 0,
                    "function": {
                        "name": "record_evaluation",
                        "arguments": '{"verdict":"atende"}',
                    },
                }
            ],
            finish_reason="tool_calls",
        ),
    )
    provedor = ProvedorGroq(
        chave="gsk-segredo",
        max_tokens=256,
        timeout_segundos=10.0,
        transporte=_transporte_fixo(sse, captura=pedidos),
    )

    resultado = provedor.avaliar(TURNO, FERRAMENTA)

    assert resultado == SaidaEstruturada({"verdict": "atende"}, None)
    (req,) = pedidos
    corpo = json.loads(req.content)
    assert corpo["max_completion_tokens"] == MAX_TOKENS_DA_AVALIACAO == 2048
    assert corpo["tool_choice"] == "auto"
    assert corpo["parallel_tool_calls"] is False
    assert corpo["tools"] == [
        {
            "type": "function",
            "function": {
                "name": FERRAMENTA.nome,
                "description": FERRAMENTA.descricao,
                "parameters": FERRAMENTA.esquema,
                "strict": True,
            },
        }
    ]


@pytest.mark.parametrize(
    "sse",
    [
        pytest.param(
            _sse(_chunk(content="Nao vou avaliar."), _chunk(finish_reason="stop")),
            id="abstencao-stop",
        ),
        pytest.param(
            _sse(
                _chunk(
                    tool_calls=[
                        {
                            "index": 0,
                            "function": {
                                "name": "record_evaluation",
                                "arguments": '{"verdict":"atende"}',
                            },
                        }
                    ],
                    finish_reason="length",
                )
            ),
            id="cortada-length",
        ),
        pytest.param(
            _sse(
                _chunk(
                    tool_calls=[
                        {
                            "index": 0,
                            "function": {
                                "name": "create_mission",
                                "arguments": '{"instructions":"x"}',
                            },
                        }
                    ],
                    finish_reason="tool_calls",
                )
            ),
            id="outra-ferramenta",
        ),
        pytest.param(
            _sse(
                _chunk(
                    tool_calls=[
                        {
                            "index": 0,
                            "function": {
                                "name": "record_evaluation",
                                "arguments": '{"verdict":"nao_atende"}',
                            },
                        },
                        {
                            "index": 1,
                            "function": {
                                "name": "record_evaluation",
                                "arguments": '{"verdict":"atende"}',
                            },
                        },
                    ],
                    finish_reason="tool_calls",
                )
            ),
            id="multiplas-chamadas-da-ferramenta",
        ),
    ],
)
def test_avaliar_nao_tem_entrada_em_abstencao_corte_ou_ambiguidade(sse: bytes) -> None:
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(sse),
    )

    assert provedor.avaliar(TURNO, FERRAMENTA) == SaidaEstruturada(None, None)


def test_avaliar_com_outra_ferramenta_e_a_esperada_devolve_a_esperada() -> None:
    sse = _sse(
        _chunk(
            tool_calls=[
                {
                    "index": 0,
                    "function": {
                        "name": "create_mission",
                        "arguments": '{"instructions":"x"}',
                    },
                },
                {
                    "index": 1,
                    "function": {
                        "name": "record_evaluation",
                        "arguments": '{"verdict":"atende"}',
                    },
                },
            ],
            finish_reason="tool_calls",
        )
    )
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(sse),
    )

    assert provedor.avaliar(TURNO, FERRAMENTA) == SaidaEstruturada(
        {"verdict": "atende"}, None
    )


class _EsperaFalsa:
    def __init__(self, atrasos: tuple[float, ...]) -> None:
        self.agora = 1000.0
        self.inicio = self.agora
        self._atrasos: Iterator[float] = iter(atrasos)

    def monotonic(self) -> float:
        return self.agora

    def esperar(self, fila: queue.Queue[object], segundos: float) -> object:
        atraso = next(self._atrasos, float("inf"))
        if atraso > segundos:
            self.agora += segundos
            raise queue.Empty
        item = fila.get(timeout=5.0)
        self.agora += atraso
        return item

    @property
    def injetavel(self) -> Espera:
        return Espera(monotonic=self.monotonic, esperar=self.esperar)

    @property
    def decorrido(self) -> float:
        return self.agora - self.inicio


def _esperar_leitores() -> None:
    for thread in threading.enumerate():
        if thread.name == "tutoria-leitor":
            thread.join(timeout=5.0)
    assert [t for t in threading.enumerate() if t.name == "tutoria-leitor"] == []


def test_avaliar_corta_stream_lento_no_teto_de_parede_via_ler_com_prazo() -> None:
    travou = threading.Event()
    liberar = threading.Event()
    fechado = threading.Event()

    class _StreamLento(httpx2.SyncByteStream):
        def __iter__(self) -> Iterator[bytes]:
            yield _sse(_chunk(content="gota"), done=False)
            travou.set()
            assert liberar.wait(5.0), "o teste nao liberou"
            yield _sse(_chunk(finish_reason="stop"))

        def close(self) -> None:
            fechado.set()

    espera = _EsperaFalsa(atrasos=(50.0,))
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=54.0,
        transporte=httpx2.MockTransport(
            lambda _: httpx2.Response(
                200,
                stream=_StreamLento(),
                headers={"content-type": "text/event-stream"},
            )
        ),
        espera=espera.injetavel,
    )

    with pytest.raises(TempoEsgotadoError) as falha:
        provedor.avaliar(TURNO, FERRAMENTA)

    assert falha.value.recebeu is True
    assert espera.decorrido == 54.0
    assert travou.wait(5.0)
    liberar.set()
    _esperar_leitores()
    assert fechado.is_set()


def test_avaliar_fecha_leitor_em_excecao_inesperada_do_laco(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    geradores: list[Generator[Any]] = []
    real = leitura.ler_com_prazo

    def retendo(*args: Any, **kwargs: Any) -> Generator[Any]:
        gerador = real(*args, **kwargs)
        geradores.append(gerador)
        return gerador

    monkeypatch.setattr(groq_provider, "ler_com_prazo", retendo)
    gauge = LeitoresVivos(teto=1)
    monkeypatch.setattr(leitura, "LEITORES_VIVOS", gauge)

    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(_sse(_chunk(content="oi")), status=500),
    )

    with pytest.raises(ProvedorIndisponivelError):
        provedor.avaliar(TURNO, FERRAMENTA)

    _esperar_leitores()
    assert len(geradores) == 1
    assert gauge.vivos == 0


def test_generate_structured_respeita_max_tokens_e_label() -> None:
    pedidos: list[httpx2.Request] = []
    sse = _sse(
        _chunk(
            tool_calls=[
                {
                    "index": 0,
                    "function": {
                        "name": "record_evaluation",
                        "arguments": '{"verdict":"atende"}',
                    },
                }
            ],
            finish_reason="tool_calls",
        )
    )
    provedor = ProvedorGroq(
        chave="gsk-segredo",
        max_tokens=256,
        timeout_segundos=10.0,
        transporte=_transporte_fixo(sse, captura=pedidos),
    )

    resultado = provedor.generate_structured(
        TURNO, FERRAMENTA, max_tokens=4096, label="stream das sugestoes"
    )

    assert resultado == SaidaEstruturada({"verdict": "atende"}, None)
    corpo = json.loads(pedidos[0].content)
    assert corpo["max_completion_tokens"] == 4096
    assert corpo["tools"][0]["function"]["strict"] is True


# --- O consumo informado ---------------------------------------------------

USO = {
    "prompt_tokens": 3000,
    "completion_tokens": 150,
    "prompt_tokens_details": {"cached_tokens": 2048},
}
CONSUMO = ConsumoDoProvedor(entrada=3000, em_cache=2048, saida=150)


def _quadro_do_uso(onde: str, uso: object) -> dict[str, Any]:
    """O quadro final, sem escolhas, com o consumo no lugar pedido."""
    if onde == "topo":
        return _chunk(choices=[], usage=uso)
    return _chunk(choices=[], x_groq={"id": "req_teste", "usage": uso})


def _responder(*quadros: dict[str, Any]) -> list[Any]:
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(_sse(*quadros)),
    )
    return list(provedor.responder(TURNO))


def _consumo_do_fim(*quadros: dict[str, Any]) -> ConsumoDoProvedor | None:
    """O consumo do `Fim`, com o texto conferido: ele chega inteiro sempre."""
    texto, fim = _responder(_chunk(content="Oi!"), *quadros)
    assert texto == Delta("Oi!")
    assert isinstance(fim, Fim)
    return fim.consumo


@pytest.mark.parametrize("onde", ["x_groq", "topo"])
def test_fim_traz_o_consumo_informado(onde: str) -> None:
    consumo = _consumo_do_fim(_chunk(finish_reason="stop"), _quadro_do_uso(onde, USO))

    assert consumo == CONSUMO
    assert consumo.para_a_cota() == AIObservedUsage(input_tokens=952, output_tokens=150)


def test_o_consumo_no_mesmo_quadro_da_parada_tambem_vale() -> None:
    assert _consumo_do_fim(_chunk(finish_reason="stop", usage=USO)) == CONSUMO


@pytest.mark.parametrize("ordem", [("x_groq", "topo"), ("topo", "x_groq")])
def test_o_consumo_do_x_groq_vence_o_do_topo(ordem: tuple[str, str]) -> None:
    usos = {"x_groq": USO, "topo": USO | {"completion_tokens": 9}}

    consumo = _consumo_do_fim(
        _chunk(finish_reason="stop"), *(_quadro_do_uso(o, usos[o]) for o in ordem)
    )

    assert consumo == CONSUMO


@pytest.mark.parametrize(
    "detalhes",
    [
        {},
        {"prompt_tokens_details": None},
        {"prompt_tokens_details": {}},
        {"prompt_tokens_details": {"cached_tokens": None}},
    ],
    ids=["sem-detalhes", "detalhes-nulos", "detalhes-vazios", "cache-nulo"],
)
def test_sem_cache_informado_a_entrada_inteira_conta(detalhes: dict[str, Any]) -> None:
    uso = {"prompt_tokens": 10, "completion_tokens": 5, **detalhes}

    assert _consumo_do_fim(
        _chunk(finish_reason="stop"), _quadro_do_uso("x_groq", uso)
    ) == ConsumoDoProvedor(entrada=10, em_cache=0, saida=5)


@pytest.mark.parametrize("invalido", [{}, "CANARIO", USO | {"prompt_tokens": -1}])
def test_x_groq_invalido_cede_ao_consumo_valido_do_topo(
    invalido: object, caplog: pytest.LogCaptureFixture
) -> None:
    consumo = _consumo_do_fim(
        _chunk(finish_reason="stop"),
        _quadro_do_uso("x_groq", invalido),
        _quadro_do_uso("topo", USO),
    )

    assert consumo == CONSUMO
    assert caplog.records == []


def test_consumo_do_tamanho_exato_da_janela_do_modelo_vale() -> None:
    uso = {"prompt_tokens": 131_072 - 1, "completion_tokens": 1}

    assert _consumo_do_fim(
        _chunk(finish_reason="stop"), _quadro_do_uso("x_groq", uso)
    ) == ConsumoDoProvedor(entrada=131_072 - 1, em_cache=0, saida=1)


def test_os_dois_consumos_invalidos_avisam_uma_vez_so(
    caplog: pytest.LogCaptureFixture,
) -> None:
    quadros = (_quadro_do_uso("x_groq", {}), _quadro_do_uso("topo", "CANARIO"))

    assert _consumo_do_fim(_chunk(finish_reason="stop"), *quadros) is None
    assert len(caplog.records) == 1


def test_cache_igual_a_entrada_zera_so_a_entrada() -> None:
    uso = USO | {"prompt_tokens": 2048}

    consumo = _consumo_do_fim(
        _chunk(finish_reason="stop"), _quadro_do_uso("x_groq", uso)
    )

    assert consumo is not None
    assert consumo.para_a_cota() == AIObservedUsage(input_tokens=0, output_tokens=150)


def test_sem_consumo_informado_nao_ha_aviso(caplog: pytest.LogCaptureFixture) -> None:
    quadro = _chunk(choices=[], x_groq={"id": "req_teste", "usage": None})

    assert _consumo_do_fim(_chunk(finish_reason="stop"), quadro) is None
    assert caplog.records == []


@pytest.mark.parametrize(
    "uso",
    [
        pytest.param({}, id="vazio"),
        pytest.param("CANARIO", id="nao-objeto"),
        pytest.param(USO | {"prompt_tokens": "CANARIO"}, id="entrada-texto"),
        pytest.param(USO | {"prompt_tokens": "3000"}, id="entrada-texto-numerico"),
        pytest.param(USO | {"prompt_tokens": 3000.0}, id="entrada-fracionaria"),
        pytest.param(USO | {"prompt_tokens": -1}, id="entrada-negativa"),
        pytest.param(USO | {"completion_tokens": -1}, id="saida-negativa"),
        pytest.param(USO | {"completion_tokens": True}, id="saida-booleana"),
        pytest.param(USO | {"completion_tokens": 2**63}, id="saida-fora-da-coluna"),
        pytest.param(
            {"prompt_tokens": 131_072, "completion_tokens": 1},
            id="soma-acima-da-janela-do-modelo",
        ),
        pytest.param(
            USO | {"prompt_tokens_details": {"cached_tokens": -1}}, id="cache-negativo"
        ),
        pytest.param(
            {
                "prompt_tokens": 10,
                "completion_tokens": 5,
                "prompt_tokens_details": {"cached_tokens": 11},
            },
            id="cache-maior-que-a-entrada",
        ),
    ],
)
def test_usage_invalido_nao_derruba_a_resposta(
    uso: object, caplog: pytest.LogCaptureFixture
) -> None:
    consumo = _consumo_do_fim(
        _chunk(finish_reason="stop"), _quadro_do_uso("x_groq", uso)
    )

    assert consumo is None
    (aviso,) = caplog.records
    assert aviso.levelno == logging.WARNING
    assert aviso.exc_info is None
    assert "CANARIO" not in caplog.text


@pytest.mark.parametrize("parada", ["length", "content_filter"])
def test_generate_structured_sem_entrada_ainda_devolve_o_consumo(parada: str) -> None:
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(
            _sse(_chunk(finish_reason=parada), _quadro_do_uso("x_groq", USO))
        ),
    )

    saida = provedor.generate_structured(
        TURNO, FERRAMENTA, max_tokens=4096, label="stream das sugestoes"
    )

    assert saida == SaidaEstruturada(None, CONSUMO)


def _fragmento_de_ferramenta(argumentos: str) -> dict[str, Any]:
    funcao = {"name": FERRAMENTA.nome, "arguments": argumentos}
    return _chunk(tool_calls=[{"index": 0, "function": funcao}])


@pytest.mark.parametrize(
    ("sse", "recebeu"),
    [
        pytest.param(_sse(done=False), False, id="nada"),
        pytest.param(_sse(_chunk(content=""), done=False), False, id="so-o-papel"),
        pytest.param(
            _sse(_chunk(x_groq={"error": "overloaded"}), done=False), False, id="erro"
        ),
        pytest.param(_sse(_chunk(content="Oi"), done=False), True, id="texto"),
        pytest.param(_sse(_chunk(refusal="nao"), done=False), True, id="recusa"),
        pytest.param(
            _sse(_fragmento_de_ferramenta('{"ver'), done=False), True, id="ferramenta"
        ),
        pytest.param(
            _sse(_fragmento_de_ferramenta('{"ver'), "data: {quebrado", done=False),
            True,
            id="quadro-invalido-no-meio",
        ),
        pytest.param(
            _sse(_fragmento_de_ferramenta('{"ver'), _chunk(finish_reason="tool_calls")),
            True,
            id="json-incompleto",
        ),
    ],
)
def test_o_erro_da_chamada_estruturada_diz_se_algo_chegou(
    sse: bytes, recebeu: bool
) -> None:
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(sse),
    )
    with pytest.raises(ProvedorIndisponivelError) as falha:
        provedor.avaliar(TURNO, FERRAMENTA)
    assert falha.value.recebeu is recebeu
    _esperar_leitores()


def test_o_primeiro_fragmento_de_ferramenta_avisa_uma_vez() -> None:
    sse = _sse(
        _fragmento_de_ferramenta('{"a"'),
        _chunk(tool_calls=[{"index": 0, "function": {"arguments": ": 1}"}}]),
        _chunk(finish_reason="tool_calls"),
    )
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(sse),
    )
    assert list(provedor.responder(TURNO)) == [
        Comecou(),
        Proposta(FERRAMENTA.nome, {"a": 1}),
        Fim(Parada.TERMINOU),
    ]
