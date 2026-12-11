"""Configuracao de logging do app (pendencia 13 e observabilidade B2.1).

Minima de proposito: um handler no stderr, formato texto ou JSON estrito por
allowlist, e um nivel que vale SO para os loggers do app (`kairyaquest.*`).
Tres decisoes, com motivo:

1. **O handler vai na raiz, e so se a raiz nao tiver nenhum.** E o que o
   `logging.basicConfig` faz: se quem roda o app ja configurou a raiz (um
   `--log-config` do uvicorn, os handlers de captura do pytest), nada e
   empilhado por cima; e chamar de novo nao duplica nada.
2. **O nivel vai no logger `kairyaquest`, nao na raiz.** A raiz fica em WARNING
   (o padrao do Python). Pedir DEBUG para depurar o app nao liga o DEBUG do
   `httpx` nem do `httpx2`, nem o INFO do `sqlalchemy.engine`.
3. **JSON estrito por allowlist.** Quando `KAIRYAQUEST_LOG_FORMAT=json`,
   apenas campos padrao, `request_id`/`entry_point` do contexto e chaves
   seguras declaradas em `SAFE_LOG_FIELDS` sao serializados, prevenindo
   vazamento de PII, tokens, cookies ou cabecalhos.
"""

import json
import logging
import math
from datetime import UTC, datetime
from typing import TextIO
from uuid import UUID

from kairyaquest.core.config import FormatoDeLog
from kairyaquest.core.request_context import get_entry_point, get_request_id

FORMATO = "%(asctime)s %(levelname)s %(name)s: %(message)s"

SAFE_LOG_FIELDS: tuple[str, ...] = (
    "event",
    "account_id",
    "method",
    "path",
    "route",
    "status",
    "duration_ms",
    "outcome",
    "kind",
    "state",
    "replay",
    "limit",
    "retry_after",
    "estimated_tokens",
    "accounted_tokens",
    "input_tokens",
    "output_tokens",
    "reservation_id",
    "error_type",
    "error_code",
    "sqlstate",
)


def _valor_seguro_json(valor: object) -> str | int | float | bool | None:
    if isinstance(valor, bool | int | str):
        return valor
    if isinstance(valor, float):
        return valor if math.isfinite(valor) else None
    if isinstance(valor, UUID):
        return str(valor)
    return None


class JsonLogFormatter(logging.Formatter):
    """Formatador JSON estruturado em linha unica com allowlist estrita."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, str | int | float | bool] = {
            "timestamp": datetime.fromtimestamp(record.created, tz=UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        request_id = get_request_id()
        if request_id is not None:
            payload["request_id"] = request_id
        entry_point = get_entry_point()
        if entry_point is not None:
            payload["entry_point"] = entry_point
        for chave in SAFE_LOG_FIELDS:
            valor = _valor_seguro_json(record.__dict__.get(chave))
            if valor is not None:
                payload[chave] = valor
        return json.dumps(payload, ensure_ascii=True, separators=(",", ":"))


class _HandlerDoApp(logging.StreamHandler[TextIO]):
    """Marca o handler instalado pelo app para atualizar o formatador sem duplicar."""


def _criar_formatador(formato: FormatoDeLog) -> logging.Formatter:
    if formato == "json":
        return JsonLogFormatter()
    return logging.Formatter(FORMATO)


def configurar_logging(nivel: str, formato: FormatoDeLog = "text") -> None:
    """Instala o handler do app (se a raiz nao tiver um) e aplica `nivel` aos
    loggers `kairyaquest.*`. Idempotente."""
    raiz = logging.getLogger()
    if not raiz.handlers:
        handler = _HandlerDoApp()
        handler.setFormatter(_criar_formatador(formato))
        raiz.addHandler(handler)
    elif isinstance(raiz.handlers[0], _HandlerDoApp):
        raiz.handlers[0].setFormatter(_criar_formatador(formato))
    logging.getLogger("kairyaquest").setLevel(nivel)
