"""A politica e a fila da guarda de IA, lidas da configuracao central."""

from functools import cache

from kairyaquest.core.config import ConfiguracaoDeIA
from kairyaquest.modules.ai_usage.domain import AIPolicy
from kairyaquest.modules.ai_usage.queue import AIQueue


def politica_ia_da_configuracao(config: ConfiguracaoDeIA) -> AIPolicy:
    """Converte os 9 campos `ai_*` de configuracao em `AIPolicy`."""
    return AIPolicy(
        user_daily_requests=config.ai_user_daily_requests,
        global_daily_requests=config.ai_global_daily_requests,
        user_daily_tokens=config.ai_user_daily_tokens,
        global_daily_tokens=config.ai_global_daily_tokens,
        global_requests_per_minute=config.ai_global_requests_per_minute,
        global_tokens_per_minute=config.ai_global_tokens_per_minute,
        user_concurrency=config.ai_user_concurrency,
        global_concurrency=config.ai_global_concurrency,
        reserved_ttl_seconds=config.ai_reserved_ttl_seconds,
    )


def get_quota_policy() -> AIPolicy:
    """A politica que a cota e a fila leem; os testes a substituem."""
    return politica_ia_da_configuracao(ConfiguracaoDeIA())


@cache
def get_ai_queue() -> AIQueue:
    """A fila do processo: uma so, porque a API roda com um unico worker."""
    config = ConfiguracaoDeIA()
    return AIQueue(
        max_waiting=config.ai_queue_max_waiting,
        wait_seconds=config.ai_queue_wait_seconds,
    )
