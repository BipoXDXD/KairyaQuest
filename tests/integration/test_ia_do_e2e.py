"""O controle da cota e do minuto da Kairya no E2E, com a guarda de IA real."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from integration.conftest import POLITICA_DE_TESTE, limpar_guarda_ia
from integration.conta_completa import ContaDeTeste, conta_gravada
from integration.ia_do_e2e import (
    ROTA_DA_COTA,
    ROTA_DO_MINUTO,
    IADoE2E,
    roteador_da_ia_do_e2e,
)
from integration.relogio_do_e2e import RelogioDoE2E
from kairyaquest.modules.ai_usage.dependencies import get_ai_queue
from kairyaquest.modules.ai_usage.domain import AIRequestKind
from kairyaquest.modules.ai_usage.errors import AILimitExceededError
from kairyaquest.modules.ai_usage.models import AIUsageBucket
from kairyaquest.modules.ai_usage.queue import Capacity
from kairyaquest.modules.ai_usage.service import read_capacity, reserve_ai_request

AGORA = datetime(2026, 12, 12, 15, 0, 50, tzinfo=UTC)


class Cena:
    def __init__(self, engine: Engine, conta: ContaDeTeste) -> None:
        self.engine = engine
        self.conta = conta
        self.relogio = RelogioDoE2E()
        self.relogio.fixar(AGORA)
        self.ia = IADoE2E(self.relogio, POLITICA_DE_TESTE, engine=lambda: engine)
        app = FastAPI()
        app.include_router(roteador_da_ia_do_e2e(self.ia))
        self.http = TestClient(app)

    def minuto(self, cheio: bool) -> None:
        resposta = self.http.put(ROTA_DO_MINUTO, json={"full": cheio})
        assert (resposta.status_code, resposta.json()) == (200, {"full": cheio})

    def reservar(self) -> None:
        with Session(self.engine) as s:
            reserve_ai_request(
                s,
                user_id=self.conta.id,
                kind=AIRequestKind.CHAT,
                operation_id=uuid4().hex,
                fingerprint="corpo",
                estimated_input_tokens=40,
                max_output_tokens=10,
                policy=self.ia.politica(),
                clock=self.relogio,
            )
            s.commit()

    def capacidade(self) -> Capacity:
        with Session(self.engine) as s:
            return read_capacity(
                s,
                user_id=self.conta.id,
                tokens=None,
                policy=self.ia.politica(),
                clock=self.relogio,
            )

    def tokens_por_minuto(self) -> list[int]:
        with Session(self.engine) as s:
            return list(
                s.scalars(
                    select(AIUsageBucket.tokens)
                    .where(AIUsageBucket.key.startswith("global:minute:"))
                    .order_by(AIUsageBucket.key)
                )
            )


@pytest.fixture
def cena(banco_migrado: Engine) -> Iterator[Cena]:
    limpar_guarda_ia(banco_migrado)
    get_ai_queue.cache_clear()
    with conta_gravada(
        banco_migrado, email="ia-e2e@example.org", agora=AGORA, completa=False
    ) as conta:
        yield Cena(banco_migrado, conta)
    get_ai_queue.cache_clear()
    limpar_guarda_ia(banco_migrado)


def test_minuto_cheio_recusa_e_esvaziado_aceita(cena: Cena) -> None:
    cena.reservar()
    cena.minuto(True)
    with pytest.raises(AILimitExceededError) as recusa:
        cena.reservar()
    assert recusa.value.limit == "global_tokens_per_minute"
    assert cena.capacidade() is Capacity.BUSY

    cena.minuto(False)

    cena.reservar()
    assert cena.tokens_por_minuto()[0] == 100


def test_o_minuto_continua_cheio_depois_da_virada(cena: Cena) -> None:
    cena.minuto(True)
    cena.relogio.fixar(AGORA + timedelta(minutes=2))
    assert cena.capacidade() is Capacity.BUSY


def test_repetir_nao_soma_nem_subtrai_de_novo(cena: Cena) -> None:
    cena.minuto(True)
    cheio = cena.tokens_por_minuto()
    cena.minuto(True)
    assert cena.tokens_por_minuto() == cheio
    cena.minuto(False)
    cena.minuto(False)
    assert set(cena.tokens_por_minuto()) == {0}


def test_a_cota_vale_para_quem_le_a_politica_e_o_reset_desfaz_tudo(cena: Cena) -> None:
    resposta = cena.http.put(ROTA_DA_COTA, json={"user_daily_requests": 6})
    assert resposta.status_code == 200
    assert cena.ia.politica().user_daily_requests == 6
    cena.minuto(True)
    fila = get_ai_queue()

    cena.ia.resetar()

    assert cena.ia.politica() == POLITICA_DE_TESTE
    assert cena.capacidade() is Capacity.AVAILABLE
    # Uma fila nova: a vez que ninguem usou seguraria o cenario seguinte por 10 s.
    assert get_ai_queue() is not fila


@pytest.mark.parametrize(
    ("rota", "corpo"),
    [
        (ROTA_DO_MINUTO, {}),
        (ROTA_DO_MINUTO, {"full": True, "outro": 1}),
        (ROTA_DA_COTA, {"user_daily_requests": 0}),
    ],
)
def test_corpo_invalido_e_recusado(
    cena: Cena, rota: str, corpo: dict[str, object]
) -> None:
    assert cena.http.put(rota, json=corpo).status_code == 422
