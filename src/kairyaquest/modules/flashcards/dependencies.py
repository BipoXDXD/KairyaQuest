"""Dependencias de politica de IA e provedor estruturado para flashcards."""

from kairyaquest.core.config import ConfiguracaoDeIA, Settings
from kairyaquest.modules.ai_usage.domain import AIPolicy
from kairyaquest.modules.tutoring.dependencies import politica_ia_da_configuracao
from kairyaquest.modules.tutoring.groq_provider import ProvedorGroq
from kairyaquest.modules.tutoring.provider import ProvedorEstruturado

MAX_TOKENS_SUGGESTIONS = 4096


def get_ai_policy() -> AIPolicy:
    """Politica da guarda compartilhada de IA lida da configuracao central."""
    return politica_ia_da_configuracao(ConfiguracaoDeIA())


def get_flashcards_provider() -> ProvedorEstruturado | None:
    """Provedor Groq estruturado quando ha chave configurada, ou `None`."""
    settings = Settings()
    chave = settings.groq_api_key
    if chave is None or not chave.get_secret_value().strip():
        return None
    return ProvedorGroq(
        chave=chave.get_secret_value(),
        max_tokens=MAX_TOKENS_SUGGESTIONS,
        timeout_segundos=settings.tutor_timeout_seconds,
    )
