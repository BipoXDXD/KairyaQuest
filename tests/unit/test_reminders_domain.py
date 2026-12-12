"""Hora, validade, texto e bloqueio do lembrete, sem banco."""

import json
from datetime import UTC, datetime

import pytest

from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.reminders.domain import (
    BlockedBy,
    Target,
    blocked_by,
    decode_base64url,
    encode_base64url,
    hour_has_passed,
    message_for,
    seconds_to_live,
    trial_message,
)
from kairyaquest.modules.tutoring.checkin_domain import (
    CheckInSnapshot,
    avaliar_checkin,
)
from kairyaquest.modules.users.preferences_domain import (
    FUSO_PREFERENCIAS,
    CoachingIntensity,
    CoachingPreferences,
)


def _as(hora: int, minuto: int = 0, segundo: int = 0) -> datetime:
    """Um instante em Sao Paulo, escrito em UTC, como o relogio do app entrega."""
    local = datetime(2026, 12, 11, hora, minuto, segundo, tzinfo=FUSO_PREFERENCIAS)
    return local.astimezone(UTC)


def _preferencias(
    *, pausado: bool = False, silencio: tuple[int, int] | None = None
) -> CoachingPreferences:
    inicio, fim = silencio or (None, None)
    return CoachingPreferences(
        intensity=CoachingIntensity.BALANCED,
        reminders_paused=pausado,
        quiet_start_hour=inicio,
        quiet_end_hour=fim,
        updated_at=None,
    )


def _checkin(
    *,
    atrasadas: int = 0,
    diaria: bool = False,
    proximas: int = 0,
    cartoes: int = 0,
    dispensado: bool = False,
) -> CheckInSnapshot:
    return avaliar_checkin(
        preferencias=_preferencias(),
        dismissed_today=dispensado,
        pending_daily=diaria,
        overdue_missions_count=atrasadas,
        upcoming_missions_count=proximas,
        due_flashcards_count=cartoes,
        next_mission_id=None,
        agora=_as(19),
    )


@pytest.mark.parametrize(
    ("checkin", "pt", "en", "destino"),
    [
        (
            _checkin(atrasadas=1),
            "1 missão atrasada esperando por você.",
            "1 overdue mission is waiting for you.",
            Target.HEADQUARTERS,
        ),
        (
            _checkin(atrasadas=3),
            "3 missões atrasadas esperando por você.",
            "3 overdue missions are waiting for you.",
            Target.HEADQUARTERS,
        ),
        (
            _checkin(diaria=True),
            "A missão diária de hoje ainda está aberta.",
            "Today's daily mission is still open.",
            Target.HEADQUARTERS,
        ),
        (
            _checkin(proximas=1),
            "1 missão vence nas próximas 24 horas.",
            "1 mission is due in the next 24 hours.",
            Target.HEADQUARTERS,
        ),
        (
            _checkin(proximas=3),
            "3 missões vencem nas próximas 24 horas.",
            "3 missions are due in the next 24 hours.",
            Target.HEADQUARTERS,
        ),
        (
            _checkin(cartoes=1),
            "1 cartão para revisar hoje.",
            "1 card to review today.",
            Target.FLASHCARDS,
        ),
        (
            _checkin(cartoes=3),
            "3 cartões para revisar hoje.",
            "3 cards to review today.",
            Target.FLASHCARDS,
        ),
    ],
)
def test_texto_de_cada_motivo(
    checkin: CheckInSnapshot, pt: str, en: str, destino: Target
) -> None:
    for idioma, texto in ((Idioma.PT_BR, pt), (Idioma.EN, en)):
        mensagem = message_for(checkin, idioma)
        assert mensagem is not None
        assert (mensagem.body, mensagem.target) == (texto, destino)


def test_com_varios_motivos_so_o_primeiro_aparece() -> None:
    mensagem = message_for(
        _checkin(atrasadas=2, diaria=True, proximas=1, cartoes=9), Idioma.PT_BR
    )
    assert mensagem is not None
    assert mensagem.body == "2 missões atrasadas esperando por você."
    assert mensagem.target is Target.HEADQUARTERS


@pytest.mark.parametrize("checkin", [_checkin(), _checkin(cartoes=3, dispensado=True)])
def test_sem_checkin_ativo_nao_ha_mensagem(checkin: CheckInSnapshot) -> None:
    assert message_for(checkin, Idioma.PT_BR) is None


def test_mensagem_segue_o_contrato_do_service_worker() -> None:
    mensagem = message_for(_checkin(cartoes=3), Idioma.PT_BR)
    assert mensagem is not None
    assert json.loads(mensagem.payload()) == {
        "body": "3 cartões para revisar hoje.",
        "target": "flashcards",
        "kind": "reminder",
    }


def test_o_aviso_de_teste_se_identifica_para_nao_substituir_o_lembrete() -> None:
    conteudo = json.loads(trial_message(Idioma.PT_BR).payload())
    assert conteudo["kind"] == "test"


def test_mensagem_de_teste_nos_dois_idiomas() -> None:
    pt, en = trial_message(Idioma.PT_BR), trial_message(Idioma.EN)
    assert pt.body == "Teste: é assim que eu aviso quando houver algo pendente."
    assert en.body == "Test: this is how I will let you know when something is pending."
    assert pt.target is en.target is Target.HEADQUARTERS


@pytest.mark.parametrize(
    ("agora", "silencio", "segundos"),
    [
        (_as(19), None, 10800),
        (_as(19), 20, 3600),
        (_as(19), 23, 10800),
        (_as(19), 8, 10800),
        (_as(22, 30), None, 5400),
        (_as(22, 30), 23, 1800),
        (_as(19, 59, 59), 20, 1),
        (_as(20, 0, 5), 20, 0),
    ],
)
def test_validade_do_aviso(
    agora: datetime, silencio: int | None, segundos: int
) -> None:
    assert seconds_to_live(agora, quiet_start_hour=silencio) == segundos


def test_hora_cheia_conta_como_passada_desde_o_minuto_zero() -> None:
    assert not hour_has_passed(19, _as(18, 59, 59))
    assert hour_has_passed(19, _as(19))
    assert hour_has_passed(19, _as(23, 59))
    assert not hour_has_passed(6, _as(0, 5))


@pytest.mark.parametrize(
    ("preferencias", "hora", "motivo"),
    [
        (_preferencias(), 19, None),
        (_preferencias(pausado=True), 19, BlockedBy.PAUSED),
        (_preferencias(silencio=(18, 20)), 19, BlockedBy.QUIET_HOURS),
        (_preferencias(silencio=(18, 20)), 20, None),
        (_preferencias(silencio=(22, 7)), 22, BlockedBy.QUIET_HOURS),
        (_preferencias(silencio=(22, 7)), 6, BlockedBy.QUIET_HOURS),
        (_preferencias(silencio=(22, 7)), 7, None),
        (_preferencias(pausado=True, silencio=(18, 20)), 19, BlockedBy.PAUSED),
    ],
)
def test_o_que_impede_o_aviso_naquela_hora(
    preferencias: CoachingPreferences, hora: int, motivo: BlockedBy | None
) -> None:
    assert blocked_by(preferencias, hora) is motivo


def test_base64url_so_aceita_a_escrita_exata() -> None:
    assert decode_base64url(encode_base64url(b"\xff\xfe\x00")) == b"\xff\xfe\x00"
    for ruim in ("__4A=", "//4A", "__4 A", "_", "_x", "é"):
        with pytest.raises(ValueError):
            decode_base64url(ruim)
