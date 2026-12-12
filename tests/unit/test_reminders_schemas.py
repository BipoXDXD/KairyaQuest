"""O que a API aceita antes de qualquer gravacao."""

import pytest
from pydantic import ValidationError

from aparelho_de_teste import AparelhoDeTeste
from kairyaquest.modules.reminders.domain import (
    MAX_ENDPOINT_BYTES,
    Platform,
    encode_base64url,
)
from kairyaquest.modules.reminders.schemas import (
    DeviceActivate,
    DeviceRenew,
    RemindersUpdate,
)

BASE = "https://fcm.googleapis.com/"


def test_aparelho_valido_chega_com_as_chaves_em_bytes() -> None:
    aparelho = AparelhoDeTeste()
    lido = DeviceActivate.model_validate({**aparelho.corpo, "platform": "ios"})
    assert lido.endpoint == aparelho.endpoint
    assert (lido.p256dh, lido.auth) == (aparelho.p256dh, aparelho.auth)
    assert lido.platform is Platform.IOS


def test_endereco_no_limite_passa() -> None:
    endpoint = BASE + "a" * (MAX_ENDPOINT_BYTES - len(BASE))
    corpo = AparelhoDeTeste(endpoint=endpoint).corpo
    assert DeviceRenew.model_validate(corpo).endpoint == endpoint


@pytest.mark.parametrize(
    "troca",
    [
        {"endpoint": "https://127.0.0.1/CANARIO"},
        {"endpoint": BASE + "CANARIO-€"},
        {"endpoint": BASE + "a" * (MAX_ENDPOINT_BYTES - len(BASE) + 1)},
        {"p256dh": "CANARIO!"},
        {"p256dh": 7},
        {"p256dh": encode_base64url(b"\x04" * 64)},
        # 65 bytes, mas fora da curva P-256.
        {"p256dh": encode_base64url(b"\x04" * 65)},
        {"auth": encode_base64url(b"a" * 15)},
        {"auth": encode_base64url(b"a" * 16) + "=="},
        {"platform": "ios"},
    ],
)
def test_aparelho_invalido_e_recusado_sem_mostrar_o_valor(
    troca: dict[str, object],
) -> None:
    with pytest.raises(ValidationError) as erro:
        DeviceRenew.model_validate({**AparelhoDeTeste().corpo, **troca})
    assert erro.value.error_count() == 1
    assert "CANARIO" not in str(erro.value)


def test_ponto_da_curva_em_outra_escrita_e_recusado() -> None:
    """O formato hibrido (0x06/0x07) tem 65 bytes, mas a RFC 8291 nao o aceita."""
    aparelho = AparelhoDeTeste()
    hibrido = bytes([6 + aparelho.p256dh[-1] % 2]) + aparelho.p256dh[1:]
    with pytest.raises(ValidationError):
        DeviceRenew.model_validate(
            {**aparelho.corpo, "p256dh": encode_base64url(hibrido)}
        )


def test_repr_nao_mostra_endereco_nem_chaves() -> None:
    aparelho = AparelhoDeTeste()
    texto = repr(DeviceRenew.model_validate(aparelho.corpo))
    assert "CANARIO" not in texto
    assert repr(aparelho.p256dh) not in texto
    assert repr(aparelho.auth) not in texto


def test_mudanca_aceita_horario_oferta_ou_os_dois() -> None:
    assert RemindersUpdate.model_validate({"reminder_hour": 6}).reminder_hour == 6
    assert RemindersUpdate.model_validate({"offer_dismissed": True}).offer_dismissed
    ambos = RemindersUpdate.model_validate(
        {"reminder_hour": 22, "offer_dismissed": True}
    )
    assert (ambos.reminder_hour, ambos.offer_dismissed) == (22, True)


@pytest.mark.parametrize(
    "corpo",
    [
        {},
        {"reminder_hour": 5},
        {"reminder_hour": 23},
        {"reminder_hour": "19"},
        {"reminder_hour": True},
        {"reminder_hour": None},
        {"offer_dismissed": False},
        {"offer_dismissed": 1},
        {"offer_dismissed": None},
        {"reminder_hour": 19, "offer_dismissed": None},
        {"reminder_hour": 19, "last_run_on": None},
    ],
)
def test_mudanca_invalida_e_recusada(corpo: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        RemindersUpdate.model_validate(corpo)
