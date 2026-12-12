"""O que o servico de tutoria sabe de um provedor de IA -- e nada alem.

O servico depende deste `Protocol`, e nao do transporte HTTP do provedor: ele
grava e emite, e nao conhece detalhes de rede ou protocolo SSE. O adaptador e
a unica peca que fala com a API externa.
"""

import json
from collections.abc import Generator
from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Literal, Protocol

from kairyaquest.modules.ai_usage.domain import AIObservedUsage


@dataclass(frozen=True)
class Delta:
    """Um pedaco do texto da resposta."""

    texto: str


@dataclass(frozen=True)
class Proposta:
    """O modelo chamou uma ferramenta de proposta com esta entrada.

    `nome` diz QUAL ferramenta foi chamada (F18). A entrada ainda NAO foi
    validada: quem valida e o servico, pelo schema da ferramenta, antes de
    gravar qualquer acao.
    """

    nome: str
    entrada: dict[str, Any]


class Parada(StrEnum):
    """Por que a resposta parou, no vocabulario do dominio (pendencias 45 e 120).

    - `TERMINOU`: o modelo terminou (`stop`) ou chamou a ferramenta
      (`tool_calls`).
    - `CORTADA`: o limite de tamanho cortou a resposta (`length`).
      Nem o texto nem a proposta estao inteiros.
    - `RECUSADA`: a resposta foi recusada (`refusal` ou `content_filter`): os
      classificadores de seguranca do provedor ou o proprio modelo declinaram.
      Pode chegar depois de texto; esse texto parcial nao vale como resposta.
    """

    TERMINOU = "terminou"
    CORTADA = "cortada"
    RECUSADA = "recusada"


@dataclass(frozen=True)
class ConsumoDoProvedor:
    """Os tokens que o provedor disse ter gasto; `em_cache` e parte da `entrada`."""

    entrada: int
    em_cache: int
    saida: int

    def para_a_cota(self) -> AIObservedUsage:
        """O que conta no limite: a Groq nao cobra dele a entrada em cache."""
        return AIObservedUsage(
            input_tokens=self.entrada - self.em_cache, output_tokens=self.saida
        )


@dataclass(frozen=True)
class Fim:
    """A resposta terminou de verdade (`[DONE]`).

    Existe porque o fim da iteracao nao prova nada: um stream cortado no meio
    termina a iteracao em silencio. So quem recebeu `Fim` pode gravar a
    resposta como `completa`.

    `parada` separa os finais de stream: o do modelo que terminou, o da
    resposta cortada e o da recusada.

    `consumo` e `None` quando o provedor nao o informou, ou informou um valor
    invalido: a cota fica entao com a estimativa da reserva.
    """

    parada: Parada = Parada.TERMINOU
    # Mantido para compatibilidade com a coluna historica `fallback_model`;
    # sempre `None` no provedor Groq Free.
    substituto: str | None = None
    consumo: ConsumoDoProvedor | None = None


@dataclass(frozen=True)
class Comecou:
    """Chegou o primeiro pedaco de algo que ainda nao virou evento.

    Uma chamada de ferramenta so sai inteira, no fim, e a recusa nao sai como
    texto. Sem este aviso, a queda no meio delas pareceria uma falha sem conteudo
    nenhum, que devolve o pedido ao aluno.
    """


EventoDoProvedor = Delta | Proposta | Comecou | Fim


@dataclass(frozen=True)
class MensagemDoTurno:
    papel: Literal["user", "assistant"]
    texto: str


@dataclass(frozen=True)
class Turno:
    """Tudo o que o provedor recebe para responder uma pergunta.

    `sistema` e a parte ESTATICA das instrucoes (a persona, a rubrica): igual
    em todo turno, e o que o provedor pode guardar em cache. `contexto` e a
    parte que muda a cada pergunta (o agora, as missoes, o progresso) e vem
    depois dela; vazio quando o chamador nao tem contexto.
    """

    sistema: str
    mensagens: tuple[MensagemDoTurno, ...]
    contexto: str = ""


# `json.dumps(..., ensure_ascii=False)` deixa estes tres crus, e
# `str.splitlines()` (e varios renderizadores) os tratam como quebra de linha.
# Fora de uma string JSON eles nao aparecem, entao a troca so toca strings.
_SEPARADORES_QUE_O_JSON_NAO_ESCAPA = {
    "\u2028": "\\u2028",
    "\u2029": "\\u2029",
    "\x85": "\\u0085",
}


def como_dado(valor: object) -> str:
    """`valor` como JSON numa linha so, com todo texto livre dentro de strings.

    E o jeito de por texto livre num `Turno` como dado, e nao como instrucao:
    a tutoria o usa no contexto e no historico (`context.py`), a avaliacao na
    mensagem da entrega (`evaluation/rubric.py`). `ensure_ascii=False` so poupa
    tokens: o modelo le os acentos. Alem do que o `json.dumps` escapa, U+2028,
    U+2029 e U+0085 viram `\\uXXXX`: o `json.dumps` os deixa crus e eles
    quebram linha.
    """
    texto = json.dumps(valor, ensure_ascii=False)
    for cru, escapado in _SEPARADORES_QUE_O_JSON_NAO_ESCAPA.items():
        texto = texto.replace(cru, escapado)
    return texto


@dataclass(frozen=True)
class Ferramenta:
    """Uma ferramenta que o chamador define e o provedor oferece ao modelo.

    O provedor a oferece em modo estrito (`strict`): a entrada da chamada
    obedece ao esquema. Chamar ou nao e decisao do modelo (`tool_choice` auto).

    E parametro, e nao constante do adaptador, para `tutoring` nao importar
    `evaluation`: quem conhece a rubrica e `evaluation`.
    """

    nome: str
    descricao: str
    esquema: dict[str, Any]


@dataclass(frozen=True)
class SaidaEstruturada:
    """O que sobrou de uma chamada estrita que chegou ao `Fim`.

    `entrada` e `None` sem chamada valida da ferramenta; o `consumo` vem mesmo
    assim, porque o corte e a recusa tambem gastam a cota. A entrada ainda NAO
    foi validada.
    """

    entrada: dict[str, object] | None
    consumo: ConsumoDoProvedor | None


class ProvedorIndisponivelError(Exception):
    """O provedor recusou ou falhou, depois das tentativas.

    `recebeu`: numa chamada estruturada, se algum conteudo chegou antes.
    `culpa_do_provedor`: a falha nao veio do pedido (429, 5xx ou conexao). So ela
    devolve o pedido ao aluno; na duvida, nao devolve.
    """

    recebeu: bool = False

    def __init__(self, mensagem: str, *, culpa_do_provedor: bool = False) -> None:
        super().__init__(mensagem)
        self.culpa_do_provedor = culpa_do_provedor

    @property
    def devolve_o_pedido(self) -> bool:
        return self.culpa_do_provedor and not self.recebeu


class TempoEsgotadoError(Exception):
    """A resposta demorou mais que o limite configurado.

    `recebeu`: como em `ProvedorIndisponivelError`.
    """

    recebeu: bool = False

    @property
    def devolve_o_pedido(self) -> bool:
        return not self.recebeu


class Provedor(Protocol):
    def responder(self, turno: Turno) -> Generator[EventoDoProvedor]:
        """Os eventos da resposta, em ordem.

        Um GERADOR, e nao um iteravel qualquer: o servico o fecha (`close()`)
        quando o cliente desconecta, e o fechamento precisa chegar ao stream
        HTTP do provedor.
        """
        ...

    def avaliar(self, turno: Turno, ferramenta: Ferramenta) -> SaidaEstruturada:
        """A chamada de `ferramenta` e o consumo. A `entrada` e `None` se o modelo
        terminou sem chama-la ou se a resposta parou por outro motivo que
        `tool_calls` (por exemplo, `length`).

        Levanta `ProvedorIndisponivelError` (inclusive no stream cortado, sem
        `[DONE]`) e `TempoEsgotadoError`.
        """
        ...


class ProvedorEstruturado(Protocol):
    def generate_structured(
        self,
        turno: Turno,
        ferramenta: Ferramenta,
        *,
        max_tokens: int,
        label: str,
    ) -> SaidaEstruturada:
        """A chamada estrita de `ferramenta` e o consumo dela."""
        ...
