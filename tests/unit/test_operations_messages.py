"""Os textos dos avisos: exatos, sem cabecalho injetado e sem controles."""

from datetime import UTC, date, datetime
from uuid import UUID

import pytest

from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.operations.domain import Screen, Signal
from kairyaquest.modules.operations.messages import (
    digest_message,
    feedback_message,
    retention_message,
)

CONTA = UUID("8919239c-e994-438c-923f-a7ad43c37426")
QUANDO = datetime(2026, 12, 12, 2, 30, tzinfo=UTC)


def test_aviso_de_inatividade_em_portugues() -> None:
    assunto, corpo = retention_message(
        name="Ana",
        deletion_day=date(2027, 1, 1),
        language=Idioma.PT_BR,
        origin="https://study.example.org",
    )
    assert assunto == "Sua conta no KairyaQuest será apagada em 1 de janeiro de 2027"
    assert corpo == (
        "Olá, Ana. Faz quase um ano que você não entra no KairyaQuest. Se você não "
        "entrar até 1 de janeiro de 2027, apagaremos a conta e tudo o que está nela. "
        "Para manter, basta entrar: https://study.example.org. Se não quer mais a "
        "conta, não precisa fazer nada."
    )


def test_aviso_de_inatividade_em_ingles() -> None:
    assunto, corpo = retention_message(
        name="Ana",
        deletion_day=date(2027, 3, 21),
        language=Idioma.EN,
        origin="https://study.example.org",
    )
    assert assunto == "Your KairyaQuest account will be deleted on March 21, 2027"
    assert corpo == (
        "Hi Ana. You haven’t signed in to KairyaQuest for almost a year. If you "
        "don’t sign in by March 21, 2027, we’ll delete the account and everything in "
        "it. To keep it, just sign in: https://study.example.org. If you no longer "
        "want the account, there’s nothing to do."
    )


def test_nome_com_quebra_de_linha_ou_chaves_nao_muda_a_mensagem() -> None:
    _, corpo = retention_message(
        name="Ana\r\n‮{origin}",
        deletion_day=date(2027, 1, 1),
        language=Idioma.PT_BR,
        origin="https://study.example.org",
    )
    assert corpo.startswith("Olá, Ana {origin}. Faz")
    assert "\n" not in corpo


@pytest.mark.parametrize("tela", list(Screen))
def test_assunto_da_opiniao_vem_so_da_lista_de_telas(tela: Screen) -> None:
    assunto, _ = feedback_message(
        account_id=CONTA,
        screen=tela,
        body="a\r\nBcc: alvo@example.org\x00",
        created_at=QUANDO,
    )
    assert assunto.startswith("[KairyaQuest] Opinião: ")
    assert not set(assunto) & set("\r\n\x00")
    assert "Bcc" not in assunto


def test_opiniao_leva_conta_tela_data_de_sao_paulo_e_texto() -> None:
    assunto, corpo = feedback_message(
        account_id=CONTA,
        screen=Screen.FLASHCARDS,
        body="Gostei <script>alert(1)</script>\nMuito 😀",
        created_at=QUANDO,
    )
    assert assunto == "[KairyaQuest] Opinião: Flashcards"
    assert corpo == (
        f"Conta: {CONTA}\nTela: Flashcards\nData: 11/12/2026 23:30 (Brasília)\n\n"
        "Gostei <script>alert(1)</script>\nMuito 😀"
    )


def test_controles_e_inversao_de_direcao_saem_do_corpo() -> None:
    proibidos = [
        *(chr(c) for c in range(0x20) if chr(c) != "\n"),
        *(chr(c) for c in range(0x7F, 0xA0)),
        *(chr(c) for c in range(0x202A, 0x202F)),
        *(chr(c) for c in range(0x2066, 0x206A)),
    ]
    _, corpo = feedback_message(
        account_id=CONTA,
        screen=Screen.JOURNAL,
        body="x" + "".join(proibidos) + "y\nz",
        created_at=QUANDO,
    )
    assert corpo.endswith("\n\nxy\nz")
    assert not set(corpo) & set(proibidos)


def test_resumo_soma_por_sinal_e_diz_o_intervalo() -> None:
    assunto, corpo = digest_message(
        [
            (Signal.WORKER_FAILED, datetime(2026, 12, 12, 15, tzinfo=UTC), 2),
            (Signal.HTTP_5XX, datetime(2026, 12, 12, 14, tzinfo=UTC), 400),
            (Signal.HTTP_5XX, datetime(2026, 12, 12, 13, tzinfo=UTC), 600),
        ]
    )
    assert assunto == "[KairyaQuest] Resumo de alertas"
    assert corpo == (
        "Falhas desde o último resumo (horário de Brasília):\n\n"
        "http_5xx: 1000, de 12/12/2026 10h a 12/12/2026 11h\n"
        "worker_failed: 2, em 12/12/2026 12h"
    )
