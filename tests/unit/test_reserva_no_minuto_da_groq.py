"""A avaliacao e a sugestao de cartoes cabem no minuto da Groq gratuita.

Uma reserva acima do limite por minuto e recusada para sempre, por mais que a
pessoa espere. A da conversa esta em `test_tutoring_context.py`.
"""

from uuid import UUID

import pytest

from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.evaluation.rubric import montar_turno_da_avaliacao
from kairyaquest.modules.flashcards.dependencies import MAX_TOKENS_SUGGESTIONS
from kairyaquest.modules.flashcards.schemas import SuggestionCreate
from kairyaquest.modules.flashcards.suggestions import (
    _build_turn,
    _estimate_input_tokens,
)
from kairyaquest.modules.missions.cycle_schemas import TAMANHO_MAXIMO_DO_TEXTO_DO_PLANO
from kairyaquest.modules.missions.evaluation_records import Tentativa
from kairyaquest.modules.missions.schemas import (
    TAMANHO_MAXIMO_DA_EVIDENCIA,
    TAMANHO_MAXIMO_DO_LINK,
)
from kairyaquest.modules.tutoring.groq_provider import MAX_TOKENS_DA_AVALIACAO
from kairyaquest.modules.tutoring.service import estimar_tokens_do_turno

# O limite da conta gratuita, para todos os alunos (docs/GROQ.md).
TOKENS_POR_MINUTO_DA_GROQ = 8_000


# O pior texto comum: aspas e quebras de linha dobram de tamanho no JSON.
COM_ESCAPES = '"\n'


@pytest.mark.parametrize("texto", ["t", COM_ESCAPES])
@pytest.mark.parametrize("idioma", list(Idioma))
def test_a_avaliacao_da_maior_resposta_cabe(idioma: Idioma, texto: str) -> None:
    turno = montar_turno_da_avaliacao(
        Tentativa(
            mission_id=7,
            attempt=1,
            instructions=(texto * 500)[:TAMANHO_MAXIMO_DO_TEXTO_DO_PLANO],
            completion_criterion=(texto * 500)[:TAMANHO_MAXIMO_DO_TEXTO_DO_PLANO],
            evidence_text=(texto * 4_000)[:TAMANHO_MAXIMO_DA_EVIDENCIA],
            evidence_link="l" * TAMANHO_MAXIMO_DO_LINK,
        ),
        idioma,
    )

    reserva = estimar_tokens_do_turno(turno) + MAX_TOKENS_DA_AVALIACAO
    assert reserva <= TOKENS_POR_MINUTO_DA_GROQ


@pytest.mark.parametrize("texto", ["t", COM_ESCAPES])
@pytest.mark.parametrize("idioma", list(Idioma))
def test_a_sugestao_do_maior_texto_cabe(idioma: Idioma, texto: str) -> None:
    pedido = SuggestionCreate(
        operation_id=UUID(int=1),
        subject="s" * 120,
        source_text=(texto * 4_000)[:4_000],
        count=10,
    )

    entrada = _estimate_input_tokens(_build_turn(pedido, idioma))
    assert entrada + MAX_TOKENS_SUGGESTIONS <= TOKENS_POR_MINUTO_DA_GROQ
