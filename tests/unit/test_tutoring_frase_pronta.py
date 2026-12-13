"""Frase pronta quando a Kairya propoe uma acao sem texto livre."""

import pytest

from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.tutoring.domain import TipoDeAcao
from kairyaquest.modules.tutoring.service import _frase_da_proposta

ESPERADAS = {
    (TipoDeAcao.CRIAR_MISSAO, Idioma.PT_BR): (
        "Deixei uma proposta de missão para você revisar."
    ),
    (TipoDeAcao.CRIAR_MISSAO, Idioma.EN): (
        "I've left a mission proposal for you to review."
    ),
    (TipoDeAcao.REAGENDAR_MISSAO, Idioma.PT_BR): (
        "Deixei uma proposta de novo prazo para você revisar."
    ),
    (TipoDeAcao.REAGENDAR_MISSAO, Idioma.EN): (
        "I've left a new deadline proposal for you to review."
    ),
    (TipoDeAcao.PROPOR_PLANO, Idioma.PT_BR): (
        "Deixei uma proposta de plano semanal para você revisar."
    ),
    (TipoDeAcao.PROPOR_PLANO, Idioma.EN): (
        "I've left a weekly plan proposal for you to review."
    ),
    (TipoDeAcao.DIVIDIR_MISSAO, Idioma.PT_BR): (
        "Deixei uma proposta para dividir esta missão em partes menores."
    ),
    (TipoDeAcao.DIVIDIR_MISSAO, Idioma.EN): (
        "I've left a proposal to split this mission into smaller parts."
    ),
    (TipoDeAcao.ENVIAR_ATIVIDADE, Idioma.PT_BR): (
        "Deixei uma proposta de envio de atividade para você revisar."
    ),
    (TipoDeAcao.ENVIAR_ATIVIDADE, Idioma.EN): (
        "I've left an activity submission proposal for you to review."
    ),
    (TipoDeAcao.PEDIR_AVALIACAO, Idioma.PT_BR): (
        "Deixei uma proposta para avaliar sua evidência e liberar o bônus."
    ),
    (TipoDeAcao.PEDIR_AVALIACAO, Idioma.EN): (
        "I've left a proposal to evaluate your evidence and unlock the bonus."
    ),
}


@pytest.mark.parametrize("tipo", list(TipoDeAcao))
@pytest.mark.parametrize("idioma", list(Idioma))
def test_cada_tipo_e_idioma_tem_frase_pronta_identica_ao_catalogo(
    tipo: TipoDeAcao, idioma: Idioma
) -> None:
    assert _frase_da_proposta(tipo, idioma) == ESPERADAS[(tipo, idioma)]
