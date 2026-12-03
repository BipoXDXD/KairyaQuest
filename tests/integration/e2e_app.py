"""Entrada EXCLUSIVA do navegador de testes, ausente do pacote de producao.

Liga a tutoria ao servidor falso do Groq em loopback, com os roteiros
deterministas. Nao e uma opcao da dependencia de producao: nao recebe chave
real nem aceita host externo. O script e2e-env valida tambem o banco.

E troca o relogio pelo controlavel de `relogio_do_e2e` (pendencia 116): real
ate o cenario fixar um instante por `PUT /_e2e/clock`. A rota mora num app
externo que monta o de producao, e nao no de producao.
"""

import os
from datetime import timedelta
from functools import cache
from urllib.parse import urlsplit

from integration.relogio_do_e2e import RelogioDoE2E, montar_app_do_e2e
from kairyaquest.core.config import Settings
from kairyaquest.main import app as app_de_producao
from kairyaquest.modules.tutoring.dependencies import get_tutoria
from kairyaquest.modules.tutoring.groq_provider import MODELO_GROQ, ProvedorGroq
from kairyaquest.modules.tutoring.service import Tutoria


def _url_do_falso() -> str:
    """O endereco do provedor, que so pode ser o falso em loopback."""
    url = os.environ.get("KAIRYAQUEST_E2E_GROQ_URL", "")
    if urlsplit(url).hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise RuntimeError("o E2E so aceita o provedor falso em loopback")
    return url


@cache
def tutoria_falsa() -> Tutoria:
    settings = Settings()
    base_url = _url_do_falso()
    return Tutoria(
        provedor=ProvedorGroq(
            chave="e2e-chave-ficticia",
            max_tokens=settings.tutor_max_tokens,
            timeout_segundos=settings.tutor_timeout_seconds,
            endpoint=f"{base_url.rstrip('/')}/openai/v1/chat/completions",
        ),
        historico=settings.tutor_history_messages,
        turnos_por_dia=settings.tutor_daily_turn_limit,
        limite=timedelta(seconds=settings.tutor_timeout_seconds),
        modelo=MODELO_GROQ,
    )


app_de_producao.dependency_overrides[get_tutoria] = tutoria_falsa
app = montar_app_do_e2e(app_de_producao, RelogioDoE2E(), falso_url=_url_do_falso())
