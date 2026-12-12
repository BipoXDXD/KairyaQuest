"""Camada 3 do servidor falso: a sequencia de TIPOS de evento da API real.

Uso, uma vez, com a chave no ambiente so para este processo:

    KAIRYAQUEST_GROQ_API_KEY=... PYTHONPATH=tests uv run python -m integration.camada3

Grava `referencia_da_api_real.json`, ao lado deste arquivo, com os tipos dos
quadros SSE (`chunk:text`, `chunk:tool_calls`, `chunk:finish:*`, `done`) --
nunca o texto, a entrada da ferramenta, os ids ou a chave.
"""

import json
import sys
from collections.abc import Iterable, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx2

from kairyaquest.core.config import Settings
from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.progression.domain import CATALOGO, FaixaDoNivel
from kairyaquest.modules.progression.service import ConquistaNoPainel, Progresso
from kairyaquest.modules.tutoring import groq_provider
from kairyaquest.modules.tutoring.context import montar_turno
from kairyaquest.modules.tutoring.domain import TipoDeAcao
from kairyaquest.modules.tutoring.groq_provider import (
    DESCRICAO_DA_FERRAMENTA,
    MODELO_GROQ,
    esquema_da_proposta,
    resultado_de_study_context,
)
from kairyaquest.modules.tutoring.persona import persona_do_idioma

_SEM_PROGRESSO = Progresso(
    xp_total=0,
    faixa=FaixaDoNivel(1, 0, 100),
    rank="rank_seed",
    conquistas=tuple(ConquistaNoPainel(c, None) for c in CATALOGO),
)

REFERENCIA = Path(__file__).with_name("referencia_da_api_real.json")

_API_REAL = "api.groq.com"

_PEDIDO = (
    "Me propõe uma missão de 30 minutos para revisar recursão, "
    "com prazo amanhã às 18h, horário de Brasília."
)


def sequencia_de_tipos(linhas: Iterable[str]) -> list[str]:
    """Os tipos de quadro SSE do Groq, na ordem, sem conteudo nenhum.

    Repeticoes seguidas viram UMA: o numero de fragmentos depende do texto, e
    nao do formato do stream.
    """
    tipos: list[str] = []
    for linha in linhas:
        if not linha.startswith("data:"):
            continue
        dados = linha[5:].lstrip(" ")
        if dados == "[DONE]":
            tipo = "done"
        else:
            fragmento = json.loads(dados)
            choices = fragmento.get("choices") or []
            if not choices:
                continue
            escolha = choices[0]
            delta = escolha.get("delta") or {}
            finish = escolha.get("finish_reason")
            if delta.get("tool_calls"):
                tipo = "chunk:tool_calls"
            elif delta.get("content"):
                tipo = "chunk:text"
            elif finish:
                tipo = f"chunk:finish:{finish}"
            else:
                continue
        if not tipos or tipos[-1] != tipo:
            tipos.append(tipo)
    return tipos


def comparavel(tipos: Sequence[str]) -> list[str]:
    return list(tipos)


def _mensagens(agora: datetime) -> list[dict[str, Any]]:
    """Persona, contexto e pedido, na mesma ordem do `ProvedorGroq`."""
    turno = montar_turno(
        persona=persona_do_idioma(Idioma.PT_BR),
        agora=agora,
        pendentes=[],
        progresso=_SEM_PROGRESSO,
        historico=[],
    )
    return [
        {"role": "system", "content": turno.sistema},
        *resultado_de_study_context(turno.contexto),
        {"role": "user", "content": _PEDIDO},
    ]


def capturar(
    *,
    chave: str,
    endpoint: str,
    max_tokens: int,
    agora: datetime,
) -> list[str]:
    corpo = {
        "model": MODELO_GROQ,
        "messages": _mensagens(agora),
        "max_completion_tokens": max_tokens,
        "reasoning_effort": "low",
        "stream": True,
        "parallel_tool_calls": False,
        "tool_choice": "auto",
        "tools": [
            {
                "type": "function",
                "function": {
                    "name": TipoDeAcao.CRIAR_MISSAO.value,
                    "description": DESCRICAO_DA_FERRAMENTA,
                    "parameters": esquema_da_proposta(),
                },
            }
        ],
    }
    with (
        httpx2.Client(trust_env=False, follow_redirects=False) as cliente,
        cliente.stream(
            "POST",
            endpoint,
            json=corpo,
            headers={"Authorization": f"Bearer {chave}"},
        ) as resposta,
    ):
        resposta.raise_for_status()
        return sequencia_de_tipos(resposta.iter_lines())


def main() -> None:
    endpoint = groq_provider.ENDPOINT_GROQ
    if urlsplit(endpoint).hostname != _API_REAL:
        raise SystemExit(
            "a camada 3 so grava a API real; o endpoint aponta para "
            f"'{urlsplit(endpoint).hostname}'"
        )
    settings = Settings()
    if settings.groq_api_key is None:
        raise SystemExit("sem KAIRYAQUEST_GROQ_API_KEY no ambiente; nada foi gravado")
    try:
        tipos = capturar(
            chave=settings.groq_api_key.get_secret_value(),
            endpoint=endpoint,
            max_tokens=settings.tutor_max_tokens,
            agora=datetime.now(UTC),
        )
    except httpx2.HTTPStatusError as erro:
        raise SystemExit(
            f"a API respondeu {erro.response.status_code}; nada foi gravado"
        ) from None
    except httpx2.HTTPError as erro:
        raise SystemExit(f"falha ao falar com a API: {type(erro).__name__}") from None
    if "chunk:text" not in tipos or "chunk:tool_calls" not in tipos:
        raise SystemExit(
            "a resposta nao teve texto E proposta; rode de novo (nada foi gravado)"
        )
    REFERENCIA.write_text(
        json.dumps(
            {
                "capturada_em": datetime.now(UTC).date().isoformat(),
                "sdk": f"httpx2=={httpx2.__version__}",
                "modelo": MODELO_GROQ,
                "eventos": tipos,
            },
            indent=2,
        )
        + "\n"
    )
    json.dump(tipos, sys.stdout)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
