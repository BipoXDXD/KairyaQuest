"""Testes unitarios do adaptador Groq Free (`ProvedorGroq`) sem socket real."""

import json
import queue
import threading
from collections.abc import Generator, Iterator
from typing import Any

import httpx2
import pytest

from kairyaquest.core.idioma import Idioma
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
    Delta,
    Ferramenta,
    Fim,
    MensagemDoTurno,
    Parada,
    Proposta,
    ProvedorIndisponivelError,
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
    assert corpo["parallel_tool_calls"] is False
    assert corpo["tool_choice"] == "auto"
    assert corpo["messages"] == [
        {"role": "system", "content": f"{TURNO.sistema}\n\n{TURNO.contexto}"},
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
    assert corpo["messages"][0] == {"role": "system", "content": "Sistema fixo."}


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

    assert resultado == {"verdict": "atende"}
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
def test_avaliar_devolve_none_em_abstencao_corte_ou_ambiguidade(sse: bytes) -> None:
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=256,
        timeout_segundos=5.0,
        transporte=_transporte_fixo(sse),
    )

    assert provedor.avaliar(TURNO, FERRAMENTA) is None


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

    assert provedor.avaliar(TURNO, FERRAMENTA) == {"verdict": "atende"}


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

    with pytest.raises(TempoEsgotadoError):
        provedor.avaliar(TURNO, FERRAMENTA)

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

    assert resultado == {"verdict": "atende"}
    corpo = json.loads(pedidos[0].content)
    assert corpo["max_completion_tokens"] == 4096
    assert corpo["tools"][0]["function"]["strict"] is True
