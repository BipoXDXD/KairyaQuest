"""A dependencia da tutoria: o provedor Groq Free, ou `None` sem a chave."""

from datetime import timedelta

from kairyaquest.core.config import Settings
from kairyaquest.modules.tutoring.groq_provider import MODELO_GROQ, ProvedorGroq
from kairyaquest.modules.tutoring.service import Tutoria

_tutoria: Tutoria | None = None


def get_tutoria() -> Tutoria | None:
    """A tutoria de producao, montada na primeira chamada com chave.

    `None` e "sem chave", e nao e guardado: configurar a chave e reiniciar
    basta. Os testes substituem esta dependencia pelo servidor falso -- e
    `test_get_tutoria_*` a exercita direto, porque dependencia trocada em
    todo teste e dependencia que nenhum teste executa (licao do 1a).
    """
    global _tutoria
    if _tutoria is None:
        settings = Settings()
        chave = settings.groq_api_key
        if chave is None or not chave.get_secret_value().strip():
            return None
        _tutoria = Tutoria(
            provedor=ProvedorGroq(
                chave=chave.get_secret_value(),
                max_tokens=settings.tutor_max_tokens,
                timeout_segundos=settings.tutor_timeout_seconds,
            ),
            historico=settings.tutor_history_messages,
            turnos_por_dia=settings.tutor_daily_turn_limit,
            limite=timedelta(seconds=settings.tutor_timeout_seconds),
            modelo=MODELO_GROQ,
        )
    return _tutoria
