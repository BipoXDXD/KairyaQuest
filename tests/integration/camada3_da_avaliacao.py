"""Camada 3 da AVALIACAO (pendencia 91): a sequencia de TIPOS de evento que a
API real manda para o `ProvedorGroq.avaliar` de producao.
"""

import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx2
from pydantic import ValidationError

from integration.camada3 import sequencia_de_tipos
from integration.espiao import Espiao, provedor_espionado
from kairyaquest.core.config import Settings
from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.evaluation.rubric import (
    FERRAMENTA_DA_AVALIACAO,
    montar_turno_da_avaliacao,
)
from kairyaquest.modules.evaluation.schemas import EvaluationOutput
from kairyaquest.modules.missions.evaluation_records import Tentativa
from kairyaquest.modules.tutoring import groq_provider
from kairyaquest.modules.tutoring.groq_provider import MODELO_GROQ, ProvedorGroq
from kairyaquest.modules.tutoring.provider import (
    ProvedorIndisponivelError,
    TempoEsgotadoError,
)

REFERENCIA = Path(__file__).with_name("referencia_da_avaliacao_real.json")

_API_REAL = "api.groq.com"

TENTATIVA = Tentativa(
    mission_id=1,
    attempt=1,
    instructions="Resolver 3 exercícios de recursão do capítulo 4.",
    completion_criterion=(
        "Os 3 exercícios resolvidos, com a saída de cada um conferida."
    ),
    evidence_text=(
        "Resolvi os 3: fatorial(5) deu 120, fibonacci(10) deu 55 e a soma dos "
        "dígitos de 1234 deu 10. Conferi cada saída rodando o código."
    ),
    evidence_link=None,
)


def capturar(
    provedor: ProvedorGroq, espiao: Espiao
) -> tuple[list[str], dict[str, Any] | None]:
    """A sequencia de tipos e o que `avaliar` devolveu."""
    entrada = provedor.avaliar(
        montar_turno_da_avaliacao(TENTATIVA, Idioma.PT_BR), FERRAMENTA_DA_AVALIACAO
    )
    return sequencia_de_tipos(espiao.linhas()), entrada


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
    provedor, espiao = provedor_espionado(
        chave=settings.groq_api_key.get_secret_value(),
        endpoint=endpoint,
        max_tokens=settings.tutor_max_tokens,
        timeout_segundos=settings.tutor_timeout_seconds,
    )
    try:
        tipos, entrada = capturar(provedor, espiao)
    except (ProvedorIndisponivelError, TempoEsgotadoError) as erro:
        causa = erro.__cause__
        raise SystemExit(
            f"{type(erro).__name__} ({type(causa).__name__}); nada foi gravado"
        ) from None
    if entrada is None:
        json.dump(tipos, sys.stdout)
        raise SystemExit(
            "\navaliar devolveu None (sem ferramenta ou parada diferente de "
            "tool_calls); nada foi gravado"
        )
    try:
        veredito = EvaluationOutput.model_validate(entrada).verdict.value
    except ValidationError as erro:
        campos = [".".join(map(str, e["loc"])) for e in erro.errors()]
        raise SystemExit(
            f"a entrada nao passou no EvaluationOutput (campos: {campos}); "
            "nada foi gravado"
        ) from None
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
    json.dump({"eventos": tipos, "veredito": veredito}, sys.stdout)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
