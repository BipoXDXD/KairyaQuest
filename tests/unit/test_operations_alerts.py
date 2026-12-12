"""O contador de sinais: o que conta, e o que ele nunca faz com um registro."""

import logging
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest

from kairyaquest.modules.operations import alerts
from kairyaquest.modules.operations.alerts import (
    AlertCounter,
    attach_alert_counter,
    signal_of,
)
from kairyaquest.modules.operations.domain import Signal

HORA = datetime(2026, 12, 12, 15, tzinfo=UTC)


def _registro(
    campos: dict[str, object], *, quando: datetime = HORA
) -> logging.LogRecord:
    registro = logging.LogRecord("teste", logging.INFO, "", 0, "x", None, None)
    registro.created = quando.timestamp()
    registro.__dict__.update(campos)
    return registro


@pytest.mark.parametrize(
    ("campos", "sinal"),
    [
        ({"event": "http_request_completed", "status": 500}, Signal.HTTP_5XX),
        ({"event": "http_request_completed", "status": 599}, Signal.HTTP_5XX),
        ({"event": "http_request_completed", "status": 404}, None),
        ({"event": "http_request_completed", "status": "500"}, None),
        ({"event": "http_request_completed"}, None),
        (
            {"event": "ai_limit_exceeded", "limit": "global_daily_tokens"},
            Signal.AI_EXHAUSTED,
        ),
        (
            {"event": "ai_limit_exceeded", "limit": "global_daily_requests"},
            Signal.AI_EXHAUSTED,
        ),
        ({"event": "ai_limit_exceeded", "limit": "user_daily_requests"}, None),
        ({"event": "ai_service_exhausted"}, Signal.AI_EXHAUSTED),
        ({"event": "ai_limit_exceeded", "limit": "global_tokens_per_minute"}, None),
        ({"event": "ai_limit_exceeded"}, None),
        ({"event": "email_budget_exhausted", "limit": "daily"}, Signal.EMAIL_BUDGET),
        (
            {"event": "email_budget_exhausted", "limit": "verification_daily"},
            Signal.EMAIL_BUDGET,
        ),
        ({"event": "email_budget_exhausted", "limit": "notices_daily"}, None),
        ({"event": "email_budget_exhausted", "limit": "feedback_monthly"}, None),
        ({"event": "email_dispatch_failed"}, Signal.EMAIL_FAILED),
        ({"event": "privacy_cleanup_failed"}, Signal.WORKER_FAILED),
        ({"event": "reminder_failed"}, Signal.WORKER_FAILED),
        ({"event": "retention_failed"}, Signal.WORKER_FAILED),
        ({"event": "untrusted_proxy"}, Signal.UNTRUSTED_PROXY),
        # O alerta nao fala de si mesmo: cada falha dele geraria outro resumo.
        ({"event": "notification_dispatch_failed"}, None),
        ({"event": "alert_digest_failed"}, None),
        ({"event": "alert_round_failed"}, None),
        ({"event": ["nao", "hashavel"]}, None),
        ({}, None),
    ],
)
def test_sinal(campos: dict[str, object], sinal: Signal | None) -> None:
    assert signal_of(_registro(campos)) is sinal


def test_conta_por_sinal_e_hora_e_esvazia_ao_drenar() -> None:
    contador = AlertCounter()
    erro: dict[str, object] = {"event": "http_request_completed", "status": 500}
    for minuto in (0, 59):
        contador.handle(_registro(erro, quando=HORA.replace(minute=minuto)))
    contador.handle(_registro(erro, quando=HORA.replace(hour=16)))
    contador.handle(_registro({"event": "reminder_failed"}))
    contador.handle(_registro({"event": "email_dispatch_completed"}))
    assert contador.drain() == {
        (Signal.HTTP_5XX, HORA): 2,
        (Signal.HTTP_5XX, HORA.replace(hour=16)): 1,
        (Signal.WORKER_FAILED, HORA): 1,
    }
    assert contador.drain() == {}


def test_devolver_soma_com_o_que_chegou_no_meio() -> None:
    contador = AlertCounter()
    falha: dict[str, object] = {"event": "reminder_failed"}
    contador.handle(_registro(falha))
    drenadas = contador.drain()
    contador.handle(_registro(falha))
    contador.restore(drenadas)
    assert contador.drain() == {(Signal.WORKER_FAILED, HORA): 2}


def test_o_registro_quebrado_nao_derruba_quem_registrou() -> None:
    contador = AlertCounter()
    quebrado = _registro({"event": "reminder_failed"})
    quebrado.created = float("nan")
    contador.handle(quebrado)
    assert contador.drain() == {}


@pytest.fixture
def _raiz_intacta() -> Iterator[None]:
    raiz = logging.getLogger()
    antes = raiz.handlers[:]
    yield
    raiz.handlers[:] = antes


@pytest.mark.usefixtures("_raiz_intacta")
def test_liga_na_raiz_e_desliga(monkeypatch: pytest.MonkeyPatch) -> None:
    ligar_alertas(monkeypatch)
    raiz = logging.getLogger()
    antes = raiz.handlers[:]
    soltar = attach_alert_counter()
    contador = alerts.attached_counter()
    assert contador is not None
    logging.getLogger("kairyaquest.teste").error(
        "x", extra={"event": "untrusted_proxy"}
    )
    assert list(contador.drain().values()) == [1]
    soltar()
    assert raiz.handlers == antes
    assert alerts.attached_counter() is None


def ligar_alertas(monkeypatch: pytest.MonkeyPatch) -> None:
    valores: dict[str, Any] = {
        "ALERTS_ENABLED": "true",
        "CONTACT_EMAIL": "avisos@example.org",
    }
    for nome, valor in valores.items():
        monkeypatch.setenv(f"KAIRYAQUEST_{nome}", valor)


def test_desligado_nao_liga_nada() -> None:
    raiz = logging.getLogger()
    antes = raiz.handlers[:]
    soltar = attach_alert_counter()
    assert raiz.handlers == antes
    soltar()
    assert raiz.handlers == antes
