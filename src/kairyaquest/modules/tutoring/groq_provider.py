"""Groq Free: destino/modelo fixos, sem retries, redirecionamento ou fallback.

A gratuidade depende da conta Groq permanecer Free. A API de completions nao
informa o plano de cobranca; este adaptador nunca altera plano nem compra cota.
"""

import json
import logging
import re
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from typing import Any, Literal

import httpx2
from pydantic import BaseModel, Field, StrictInt, ValidationError

from kairyaquest.modules.tutoring.domain import TipoDeAcao
from kairyaquest.modules.tutoring.leitura import (
    ESPERA_REAL,
    ROTULO_DA_AVALIACAO,
    Espera,
    ler_com_prazo,
)
from kairyaquest.modules.tutoring.provider import (
    Comecou,
    ConsumoDoProvedor,
    Delta,
    EventoDoProvedor,
    Ferramenta,
    Fim,
    Parada,
    Proposta,
    ProvedorIndisponivelError,
    SaidaEstruturada,
    TempoEsgotadoError,
    Turno,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    DESCRICAO_DA_AVALIACAO as DESCRICAO_DA_AVALIACAO,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    DESCRICAO_DA_DIVISAO as DESCRICAO_DA_DIVISAO,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    DESCRICAO_DA_FERRAMENTA as DESCRICAO_DA_FERRAMENTA,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    DESCRICAO_DO_ENVIO as DESCRICAO_DO_ENVIO,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    DESCRICAO_DO_PLANO as DESCRICAO_DO_PLANO,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    DESCRICAO_DO_REAGENDAMENTO as DESCRICAO_DO_REAGENDAMENTO,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    esquema_da_avaliacao as esquema_da_avaliacao,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    esquema_da_divisao as esquema_da_divisao,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    esquema_da_proposta as esquema_da_proposta,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    esquema_do_envio as esquema_do_envio,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    esquema_do_plano as esquema_do_plano,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    esquema_do_reagendamento as esquema_do_reagendamento,
)

MODELO_GROQ = "openai/gpt-oss-20b"
ENDPOINT_GROQ = "https://api.groq.com/openai/v1/chat/completions"

# Tentativas automaticas do cliente HTTP, alem da primeira chamada: NENHUMA.
# Qualquer retry multiplicaria o pior caso e violaria o orcamento do proxy.
TENTATIVAS = 0

# As fases da chamada que NAO sao a espera pelo modelo, cada uma com o seu
# relogio no `httpx2.Timeout`. `connect + write + pool` (6 s) somados ao
# `read` (54 s) ficam abaixo do `proxy_read_timeout` (90 s) menos a folga do
# orfao (30 s), conferido em `tests/unit/test_prazos_coerentes.py`.
CONEXAO_SEGUNDOS = 3.0
ESCRITA_SEGUNDOS = 2.0
FILA_DO_POOL_SEGUNDOS = 1.0

# Teto de saida da avaliacao: um `feedback` de ate 1500 caracteres mais o JSON
# da ferramenta e o `reasoning_effort="low"` precisam caber com folga.
MAX_TOKENS_DA_AVALIACAO = 2048

# O nome da chamada que o contexto responde. Nao existe em `tools`: se o modelo a
# chamar, e uma ferramenta desconhecida como qualquer outra.
_CHAMADA_DO_CONTEXTO = "study_context"

# Entrada mais saida do `MODELO_GROQ`, em tokens
# (https://console.groq.com/docs/model/openai/gpt-oss-20b). Acima disto o
# numero e defeito do provedor: gravado, travaria a cota de todos ate a
# meia-noite.
JANELA_DE_CONTEXTO = 131_072

_LOGGER = logging.getLogger(__name__)
# Cabecalhos de limite de taxa da API Groq; qualquer outro (`location`,
# `set-cookie`, `request-id`, `authorization`...) fica fora do log.
_CABECALHOS_DE_LIMITE = (
    "retry-after",
    "x-ratelimit-limit-requests",
    "x-ratelimit-limit-tokens",
    "x-ratelimit-remaining-requests",
    "x-ratelimit-remaining-tokens",
    "x-ratelimit-reset-requests",
    "x-ratelimit-reset-tokens",
)
_TAMANHO_MAXIMO_DO_VALOR = 64
# Espaco, "=", quebra de linha e controle forjariam campos ou linhas no log.
_FORA_DO_SEGURO = re.compile(r"[^A-Za-z0-9._:,+-]")

_PARADAS: dict[str | None, Parada] = {
    "length": Parada.CORTADA,
    "content_filter": Parada.RECUSADA,
}


def resultado_de_study_context(contexto: str) -> list[dict[str, Any]]:
    """O contexto como resultado de uma chamada ja feita, e nao como fala.

    No formato harmony do gpt-oss, quem perde em conflito e o papel `tool`. Como
    `user`, uma ordem escrita num feedback era obedecida na Groq real.
    """
    return [
        {
            "role": "assistant",
            "tool_calls": [
                {
                    "id": _CHAMADA_DO_CONTEXTO,
                    "type": "function",
                    "function": {"name": _CHAMADA_DO_CONTEXTO, "arguments": "{}"},
                }
            ],
        },
        {
            "role": "tool",
            "tool_call_id": _CHAMADA_DO_CONTEXTO,
            "name": _CHAMADA_DO_CONTEXTO,
            "content": contexto,
        },
    ]


def _valor_seguro(valor: str) -> str:
    return _FORA_DO_SEGURO.sub("?", valor[:_TAMANHO_MAXIMO_DO_VALOR])


def _descrever_limites(cabecalhos: httpx2.Headers) -> str:
    return "".join(
        f" {nome}={_valor_seguro(cabecalhos[nome])}"
        for nome in _CABECALHOS_DE_LIMITE
        if nome in cabecalhos
    )


@contextmanager
def _traduzir_erros() -> Iterator[None]:
    """Traduz excecoes do transporte HTTP e do payload para os erros do provedor.

    Um ponto so, para `responder` e `avaliar`. Um `GeneratorExit` (consumidor
    interrompeu o stream) e excecoes nao relacionadas atravessam sem captura.
    """
    try:
        yield
    except httpx2.TimeoutException as erro:
        raise TempoEsgotadoError("o provedor demorou alem do limite") from erro
    except (httpx2.HTTPError, ValidationError, ValueError) as erro:
        # Um corpo invalido nao prova nada: so a conexao, o 429 e o 5xx provam.
        culpa_do_provedor = isinstance(erro, httpx2.HTTPError)
        if isinstance(erro, httpx2.HTTPStatusError):
            status = erro.response.status_code
            culpa_do_provedor = status == 429 or status >= 500
            _LOGGER.warning(
                "Falha HTTP do provedor: status=%d tipo=%s%s",
                status,
                type(erro).__name__,
                _descrever_limites(erro.response.headers),
            )
        raise ProvedorIndisponivelError(
            f"o provedor falhou: {type(erro).__name__}",
            culpa_do_provedor=culpa_do_provedor,
        ) from erro


class _Funcao(BaseModel):
    name: str | None = None
    arguments: str | None = None


class _Chamada(BaseModel):
    index: int = Field(ge=0)
    function: _Funcao | None = None


class _Delta(BaseModel):
    content: str | None = None
    tool_calls: list[_Chamada] | None = None
    refusal: str | None = None


class _Escolha(BaseModel):
    index: Literal[0]
    delta: _Delta
    finish_reason: Literal["stop", "tool_calls", "length", "content_filter"] | None = (
        None
    )


class _Metadados(BaseModel):
    error: str | None = None
    # `Any`: um consumo malformado nao pode reprovar o quadro (`_ler_consumo`).
    usage: Any = None


class _Fragmento(BaseModel):
    model: Literal["openai/gpt-oss-20b"]
    choices: list[_Escolha] = Field(max_length=1)
    x_groq: _Metadados | None = None
    usage: Any = None


class _DetalhesDaEntrada(BaseModel):
    cached_tokens: StrictInt | None = Field(default=None, ge=0)


class _Uso(BaseModel):
    prompt_tokens: StrictInt = Field(ge=0)
    completion_tokens: StrictInt = Field(ge=0)
    prompt_tokens_details: _DetalhesDaEntrada | None = None


def _validar_uso(uso: object) -> ConsumoDoProvedor | None:
    try:
        lido = _Uso.model_validate(uso)
    except ValidationError:
        return None
    detalhes = lido.prompt_tokens_details
    em_cache = (detalhes.cached_tokens or 0) if detalhes is not None else 0
    if (
        em_cache > lido.prompt_tokens
        or lido.prompt_tokens + lido.completion_tokens > JANELA_DE_CONTEXTO
    ):
        return None
    return ConsumoDoProvedor(
        entrada=lido.prompt_tokens, em_cache=em_cache, saida=lido.completion_tokens
    )


def _ler_consumo(*informados: object) -> ConsumoDoProvedor | None:
    """O primeiro consumo valido, na ordem recebida, ou `None` sem nenhum.

    Nunca levanta: a resposta ja chegou inteira, e sem este numero vale a
    estimativa da reserva. O aviso nao leva o valor recebido, e so sai quando
    houve consumo informado e nenhum serviu.
    """
    presentes = [uso for uso in informados if uso is not None]
    for uso in presentes:
        consumo = _validar_uso(uso)
        if consumo is not None:
            return consumo
    if presentes:
        _LOGGER.warning("consumo informado pelo provedor e invalido; vale a estimativa")
    return None


class ProvedorGroq:
    """Implementa o protocolo `Provedor` com Chat Completions em SSE da Groq.

    Quando `endpoint is None`, resolve `ENDPOINT_GROQ` no momento da chamada,
    permitindo que a guarda de sessao de `tests/conftest.py` bloqueie rede
    mesmo para instancias ja criadas. Em producao, `Settings` nao expoe campo
    para alterar o endpoint; `endpoint` existe apenas para o harness de E2E.
    """

    def __init__(
        self,
        *,
        chave: str,
        max_tokens: int,
        timeout_segundos: float,
        endpoint: str | None = None,
        transporte: httpx2.BaseTransport | None = None,
        espera: Espera = ESPERA_REAL,
    ) -> None:
        self._chave = chave
        self._max_tokens = max_tokens
        self._timeout = timeout_segundos
        self._endpoint = endpoint
        self._transporte = transporte
        self._espera = espera
        self._teto_da_avaliacao = timeout_segundos
        self._timeout_cliente = httpx2.Timeout(
            connect=CONEXAO_SEGUNDOS,
            read=timeout_segundos,
            write=ESCRITA_SEGUNDOS,
            pool=FILA_DO_POOL_SEGUNDOS,
        )

    @property
    def modelo(self) -> str:
        """O modelo fixo que este adaptador chama."""
        return MODELO_GROQ

    def responder(self, turno: Turno) -> Generator[EventoDoProvedor]:
        """Os eventos da conversa em SSE, com `tool_choice="auto"`."""
        ferramentas = [
            Ferramenta(
                TipoDeAcao.CRIAR_MISSAO.value,
                DESCRICAO_DA_FERRAMENTA,
                esquema_da_proposta(),
            ),
            Ferramenta(
                TipoDeAcao.REAGENDAR_MISSAO.value,
                DESCRICAO_DO_REAGENDAMENTO,
                esquema_do_reagendamento(),
            ),
            Ferramenta(
                TipoDeAcao.PROPOR_PLANO.value,
                DESCRICAO_DO_PLANO,
                esquema_do_plano(),
            ),
            Ferramenta(
                TipoDeAcao.DIVIDIR_MISSAO.value,
                DESCRICAO_DA_DIVISAO,
                esquema_da_divisao(),
            ),
            Ferramenta(
                TipoDeAcao.ENVIAR_ATIVIDADE.value,
                DESCRICAO_DO_ENVIO,
                esquema_do_envio(),
            ),
            Ferramenta(
                TipoDeAcao.PEDIR_AVALIACAO.value,
                DESCRICAO_DA_AVALIACAO,
                esquema_da_avaliacao(),
            ),
        ]
        yield from self._eventos(turno, ferramentas, self._max_tokens, strict=False)

    def generate_structured(
        self,
        turno: Turno,
        ferramenta: Ferramenta,
        *,
        max_tokens: int,
        label: str,
    ) -> SaidaEstruturada:
        """A chamada de `ferramenta` em modo `strict` e o consumo dela, sob teto
        total de parede (`ler_com_prazo`). A entrada e `None` quando o modelo se
        abstem (`stop`), corta (`length`), recusa ou chama a ferramenta mais de
        uma vez.
        """
        entradas: list[dict[str, Any]] = []
        parada = Parada.TERMINOU
        consumo: ConsumoDoProvedor | None = None
        eventos = ler_com_prazo(
            self._eventos(turno, [ferramenta], max_tokens, strict=True),
            teto_segundos=self._teto_da_avaliacao,
            espera=self._espera,
            rotulo=label,
        )
        recebeu = False
        try:
            for evento in eventos:
                recebeu = True
                if isinstance(evento, Proposta) and evento.nome == ferramenta.nome:
                    entradas.append(evento.entrada)
                elif isinstance(evento, Fim):
                    parada = evento.parada
                    consumo = evento.consumo
        except (ProvedorIndisponivelError, TempoEsgotadoError) as erro:
            erro.recebeu = recebeu
            raise
        finally:
            eventos.close()
        valida = parada is Parada.TERMINOU and len(entradas) == 1
        return SaidaEstruturada(entradas[0] if valida else None, consumo)

    def avaliar(self, turno: Turno, ferramenta: Ferramenta) -> SaidaEstruturada:
        """A chamada de `ferramenta` em modo `strict` para avaliacao."""
        return self.generate_structured(
            turno,
            ferramenta,
            max_tokens=MAX_TOKENS_DA_AVALIACAO,
            label=ROTULO_DA_AVALIACAO,
        )

    def _eventos(
        self,
        turno: Turno,
        ferramentas: list[Ferramenta],
        max_tokens: int,
        *,
        strict: bool,
    ) -> Generator[EventoDoProvedor]:
        url = ENDPOINT_GROQ if self._endpoint is None else self._endpoint
        # A ordem e o que o cache da Groq aproveita: persona e ferramentas, iguais
        # em todo turno, antes de tudo o que muda.
        corpo = {
            "model": MODELO_GROQ,
            "messages": [
                {"role": "system", "content": turno.sistema},
                *(resultado_de_study_context(turno.contexto) if turno.contexto else ()),
                *({"role": m.papel, "content": m.texto} for m in turno.mensagens),
            ],
            "max_completion_tokens": max_tokens,
            "reasoning_effort": "low",
            "stream": True,
            "stream_options": {"include_usage": True},
            "parallel_tool_calls": False,
            "tool_choice": "auto",
            "tools": [
                {
                    "type": "function",
                    "function": {
                        "name": f.nome,
                        "description": f.descricao,
                        "parameters": f.esquema,
                        **({"strict": True} if strict else {}),
                    },
                }
                for f in ferramentas
            ],
        }
        with (
            _traduzir_erros(),
            httpx2.Client(
                timeout=self._timeout_cliente,
                transport=self._transporte,
                trust_env=False,
                follow_redirects=False,
            ) as cliente,
            cliente.stream(
                "POST",
                url,
                json=corpo,
                headers={"Authorization": f"Bearer {self._chave}"},
            ) as resposta,
        ):
            resposta.raise_for_status()
            chamadas: dict[int, tuple[str | None, str]] = {}
            motivo: str | None = None
            recusou = False
            comecou = False
            uso_do_topo: object = None
            uso_do_x_groq: object = None
            for linha in resposta.iter_lines():
                if not linha.startswith("data:"):
                    continue
                dados = linha[5:].lstrip(" ")
                if dados == "[DONE]":
                    if motivo is None:
                        raise ValueError("fim sem motivo")
                    if motivo == "tool_calls" and not recusou:
                        if not chamadas:
                            raise ValueError("ferramenta ausente")
                        for indice in sorted(chamadas):
                            nome, argumentos = chamadas[indice]
                            entrada = json.loads(argumentos)
                            if not nome or not isinstance(entrada, dict):
                                raise ValueError("ferramenta incompleta")
                            yield Proposta(nome, entrada)
                    yield Fim(
                        Parada.RECUSADA
                        if recusou
                        else _PARADAS.get(motivo, Parada.TERMINOU),
                        consumo=_ler_consumo(uso_do_x_groq, uso_do_topo),
                    )
                    return
                fragmento = _Fragmento.model_validate_json(dados)
                if fragmento.x_groq is not None:
                    if fragmento.x_groq.error:
                        raise ValueError("erro no stream do provedor")
                    if fragmento.x_groq.usage is not None:
                        uso_do_x_groq = fragmento.x_groq.usage
                if fragmento.usage is not None:
                    uso_do_topo = fragmento.usage
                if not fragmento.choices:
                    continue
                if motivo is not None:
                    raise ValueError("saida depois do fim")
                escolha = fragmento.choices[0]
                recusou = recusou or bool(escolha.delta.refusal)
                if escolha.delta.content:
                    comecou = True
                    yield Delta(escolha.delta.content)
                elif not comecou and (
                    escolha.delta.tool_calls or escolha.delta.refusal
                ):
                    comecou = True
                    yield Comecou()
                for chamada in escolha.delta.tool_calls or []:
                    if chamada.function is not None:
                        atual_nome, atual_args = chamadas.get(chamada.index, (None, ""))
                        chamadas[chamada.index] = (
                            chamada.function.name or atual_nome,
                            atual_args + (chamada.function.arguments or ""),
                        )
                motivo = escolha.finish_reason
            raise httpx2.RemoteProtocolError("stream sem DONE")
