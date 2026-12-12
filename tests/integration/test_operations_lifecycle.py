"""Do 500 ao resumo por e-mail, com o ciclo de vida, as threads e o banco reais.

Cada peca tem os proprios testes; este prova que `main.py` as liga: o contador ao
log, o worker de operacao ao contador e o despacho de avisos ao worker de e-mail.
"""

import logging
import threading
from collections.abc import Iterator
from datetime import timedelta
from functools import partial

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine

from integration.conta_completa import SEGREDO_DE_ABUSO
from integration.operacao import CONTATO, ORIGEM, Remetente, limpar_operacao
from kairyaquest import main
from kairyaquest.modules.operations import alerts
from kairyaquest.modules.operations import worker as operations_worker
from kairyaquest.modules.operations.domain import Signal
from kairyaquest.modules.users import email_worker
from kairyaquest.modules.users.auth_dependencies import get_authenticated_account
from kairyaquest.modules.users.email_delivery import EmailMessage

PRAZO = 15.0
THREADS = {"operations", "email-delivery"}


def _vivas() -> set[str]:
    return {t.name for t in threading.enumerate() if t.name in THREADS}


@pytest.fixture
def banco(banco_migrado: Engine) -> Iterator[Engine]:
    limpar_operacao(banco_migrado)
    yield banco_migrado
    limpar_operacao(banco_migrado)


def test_um_500_vira_resumo_e_a_parada_nao_deixa_thread(
    banco: Engine, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    for nome, valor in {
        "ALERTS_ENABLED": "true",
        "RETENTION_ENABLED": "false",
        "CONTACT_EMAIL": CONTATO,
        "AUTH_ABUSE_SECRET": SEGREDO_DE_ABUSO,
        "EMAIL_ENABLED": "true",
        "EMAIL_API_KEY": "re_fake_harness_only",
        "EMAIL_FROM": "noreply@example.org",
        "EMAIL_PUBLIC_BASE_URL": ORIGEM,
        "EMAIL_DAILY_LIMIT": "50",
        "EMAIL_MONTHLY_LIMIT": "1000",
    }.items():
        monkeypatch.setenv(f"KAIRYAQUEST_{nome}", valor)
    chegou = threading.Event()

    def ao_enviar(mensagem: EmailMessage) -> None:
        if mensagem.recipient == CONTATO:
            chegou.set()

    remetente = Remetente(ao_enviar=ao_enviar)
    # O `conftest` desliga os dois para o resto da suite.
    monkeypatch.setattr(
        main, "start_operations_worker", operations_worker.start_operations_worker
    )
    monkeypatch.setattr(main, "attach_alert_counter", alerts.attach_alert_counter)
    monkeypatch.setattr(main, "start_email_worker", email_worker.start_email_worker)
    monkeypatch.setattr(email_worker, "create_email_sender", lambda _: remetente)
    monkeypatch.setattr(email_worker, "get_engine", lambda: banco)
    monkeypatch.setattr(operations_worker, "get_engine", lambda: banco)
    # So o ritmo muda: as rodadas de um minuto e de 5 s viram milissegundos.
    monkeypatch.setattr(operations_worker, "ALERT_INTERVAL", timedelta(milliseconds=20))
    monkeypatch.setattr(
        email_worker,
        "EmailWorker",
        partial(email_worker.EmailWorker, poll_seconds=0.02),
    )

    def quebrar() -> None:
        raise RuntimeError("CANARIO texto do aluno")

    monkeypatch.setitem(
        main.app.dependency_overrides, get_authenticated_account, quebrar
    )

    with TestClient(main.app, raise_server_exceptions=False) as cliente:
        assert _vivas() == THREADS
        assert cliente.get("/api/ai/quota").status_code == 500
        assert chegou.wait(PRAZO), "o resumo nao saiu"

    assert _vivas() == set()
    assert alerts.attached_counter() is None
    avisos = [m for m in remetente.mensagens if m.recipient == CONTATO]
    assert len(avisos) == 1
    assert f"{Signal.HTTP_5XX.value}: 1, em " in avisos[0].body
    assert "CANARIO" not in avisos[0].subject + avisos[0].body
    assert "/api/" not in avisos[0].body
    assert not [
        r.getMessage()
        for r in caplog.records
        if r.name.startswith("kairyaquest") and r.levelno >= logging.WARNING
    ]
