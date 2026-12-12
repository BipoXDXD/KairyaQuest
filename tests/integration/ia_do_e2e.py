"""A cota diaria e o minuto global da Kairya no E2E, ausentes da producao.

O cenario do navegador precisa ver a fila andar e a cota acabar. Encher o minuto
com conversas de verdade dependeria do relogio e de dezenas de turnos. Aqui ele
enche os MESMOS contadores que a guarda le (`ai_usage_buckets`), e a recusa, a fila
e a vez continuam sendo as de producao.
"""

import threading
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, timedelta
from typing import Annotated

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from sqlalchemy import Engine, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.ai_usage.dependencies import get_ai_queue
from kairyaquest.modules.ai_usage.domain import AIPolicy
from kairyaquest.modules.ai_usage.models import AIUsageBucket

ROTA_DO_MINUTO = "/_e2e/ai-minute"
ROTA_DA_COTA = "/_e2e/ai-quota"

# O minuto vira durante o cenario; enchidos os proximos, so o esvaziar libera.
MINUTOS_CHEIOS = 10
_VAGAS = "global:concurrency"


class IADoE2E:
    """A politica que todas as rotas de IA leem, e o minuto que o cenario enche."""

    def __init__(
        self, relogio: Clock, politica: AIPolicy, *, engine: Callable[[], Engine]
    ) -> None:
        self._trava = threading.Lock()
        self._relogio = relogio
        self._padrao = politica
        self._politica = politica
        self._engine = engine
        self._cheios: list[str] = []

    def politica(self) -> AIPolicy:
        return self._politica

    def definir_cota(self, pedidos_por_dia: int) -> None:
        self._politica = replace(self._padrao, user_daily_requests=pedidos_por_dia)

    def encher(self) -> None:
        with self._trava:
            if self._cheios:
                return
            minuto = self._relogio().astimezone(UTC).replace(second=0, microsecond=0)
            minutos = [minuto + timedelta(minutes=n) for n in range(MINUTOS_CHEIOS)]
            chaves = [
                f"global:minute:{m.isoformat(timespec='minutes')}" for m in minutos
            ]
            self._somar(chaves, self._padrao.global_tokens_per_minute)
            self._cheios = chaves

    def esvaziar(self) -> None:
        with self._trava:
            if self._cheios:
                self._somar(self._cheios, -self._padrao.global_tokens_per_minute)
                self._cheios = []

    def resetar(self) -> None:
        """Volta ao estado da partida, com a fila vazia."""
        self._politica = self._padrao
        self.esvaziar()
        get_ai_queue.cache_clear()

    def _somar(self, chaves: list[str], tokens: int) -> None:
        """Soma, e nao apaga: uma conversa em andamento ainda acerta o custo dela.

        Atras da trava global da guarda, que le e regrava os contadores.
        """
        with Session(self._engine()) as sessao, sessao.begin():
            sessao.execute(
                insert(AIUsageBucket)
                .values(
                    [
                        {"key": chave, "requests": 0, "tokens": 0, "active": 0}
                        for chave in (_VAGAS, *chaves)
                    ]
                )
                .on_conflict_do_nothing(index_elements=[AIUsageBucket.key])
            )
            sessao.execute(
                select(AIUsageBucket.key)
                .where(AIUsageBucket.key == _VAGAS)
                .with_for_update()
            )
            sessao.execute(
                update(AIUsageBucket)
                .where(AIUsageBucket.key.in_(chaves))
                .values(tokens=AIUsageBucket.tokens + tokens)
            )


class MinutoDaIA(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full: StrictBool


class CotaDaIA(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_daily_requests: Annotated[int, Field(ge=1)]


def roteador_da_ia_do_e2e(ia: IADoE2E) -> APIRouter:
    router = APIRouter()

    @router.put(ROTA_DO_MINUTO)
    def minuto(dados: MinutoDaIA) -> MinutoDaIA:
        if dados.full:
            ia.encher()
        else:
            ia.esvaziar()
        return dados

    @router.put(ROTA_DA_COTA)
    def cota(dados: CotaDaIA) -> CotaDaIA:
        ia.definir_cota(dados.user_daily_requests)
        return dados

    return router
