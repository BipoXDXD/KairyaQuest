"""A dependencia da tutoria: o provedor Groq Free, ou `None` sem a chave."""

from datetime import timedelta
from typing import Protocol

from sqlalchemy.orm import Session, sessionmaker

from kairyaquest.core.clock import Clock
from kairyaquest.core.config import Settings
from kairyaquest.modules.ai_usage.dependencies import politica_ia_da_configuracao
from kairyaquest.modules.missions.models import MissionEvaluation
from kairyaquest.modules.progression.service import Recompensa
from kairyaquest.modules.tutoring.groq_provider import MODELO_GROQ, ProvedorGroq
from kairyaquest.modules.tutoring.service import Tutoria

_tutoria: Tutoria | None = None
_avaliador_de_entrega: AvaliadorDeEntrega | None = None


class ResultadoAvaliacaoProtocol(Protocol):
    """Contrato estrutural do retorno de `avaliar_missao` sem acoplamento."""

    @property
    def avaliacao(self) -> MissionEvaluation: ...

    @property
    def recompensa(self) -> Recompensa | None: ...


class AvaliadorDeEntrega(Protocol):
    """Porta do avaliador de entregas injetada na composicao da aplicacao."""

    def __call__(
        self,
        fabrica: sessionmaker[Session],
        tutoria: Tutoria,
        *,
        user_id: int,
        mission_id: int,
        clock: Clock,
    ) -> ResultadoAvaliacaoProtocol: ...


def configurar_avaliador_de_entrega(avaliador: AvaliadorDeEntrega | None) -> None:
    """Registra o avaliador real de entregas sem criar ciclo de imports."""
    global _avaliador_de_entrega
    _avaliador_de_entrega = avaliador


def get_avaliador_de_entrega() -> AvaliadorDeEntrega | None:
    """Devolve o avaliador de entrega configurado, ou `None`."""
    return _avaliador_de_entrega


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
            politica_ia=politica_ia_da_configuracao(settings),
            max_tokens=settings.tutor_max_tokens,
        )
    return _tutoria
