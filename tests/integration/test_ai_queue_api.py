"""A fila de IA por HTTP, com uvicorn e PostgreSQL de verdade.

O `TestClient` bufferiza o stream inteiro; so um servidor real mostra os eventos
saindo e a desconexao. O relogio da cota e do teste: o minuto e o dia viram sem
esperar.
"""

import json
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import anyio
import anyio.lowlevel
import httpx
import pytest
import uvicorn
from psycopg.errors import QueryCanceled, UndefinedTable
from sqlalchemy import Engine, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.exc import TimeoutError as PoolEsgotadoError

from integration.provedor_falso import ServidorGroqFalso
from integration.test_ai_consumers import ORIGIN, _Harness
from integration.test_ai_quota import POLITICA, _Provedor, missao_concluida
from kairyaquest.main import app
from kairyaquest.modules.ai_usage import queue, service
from kairyaquest.modules.ai_usage import router as ai_router
from kairyaquest.modules.ai_usage.dependencies import get_ai_queue, get_quota_policy
from kairyaquest.modules.ai_usage.domain import AIPolicy, AIRequestKind
from kairyaquest.modules.ai_usage.errors import AILimitExceededError
from kairyaquest.modules.ai_usage.queue import AIQueue, Capacity
from kairyaquest.modules.ai_usage.service import read_capacity, reserve_ai_request
from kairyaquest.modules.flashcards.dependencies import (
    get_ai_policy,
    get_flashcards_provider,
)
from kairyaquest.modules.users.auth_crypto import token_digest
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE, issue_csrf

RAIZ = Path(__file__).resolve().parents[2]
PRAZO = 15.0
AGORA = datetime(2026, 12, 12, 15, 0, 20, tzinfo=UTC)
UMA_POR_MINUTO = replace(POLITICA, global_requests_per_minute=1)
Evento = tuple[str, dict[str, Any]]


def _esperar(condicao: Callable[[], bool]) -> None:
    limite = time.monotonic() + PRAZO
    while not condicao():
        assert time.monotonic() < limite, "a condicao nao chegou no prazo"
        time.sleep(0.005)


def _eventos(resposta: httpx.Response) -> Iterator[Evento]:
    nome = ""
    for linha in resposta.iter_lines():
        if linha.startswith("event: "):
            nome = linha.removeprefix("event: ")
        elif linha.startswith("data: "):
            yield nome, json.loads(linha.removeprefix("data: "))


class _Cena:
    def __init__(self, harness: _Harness, politica: AIPolicy, url: str) -> None:
        self.harness = harness
        self.politica = politica
        self.url = url
        self.fila = AIQueue(max_waiting=3, wait_seconds=60, poll_seconds=0.02)
        self.abertos: list[httpx.Client] = []

    def aluno(self) -> tuple[int, httpx.Client]:
        user_id, email = self.harness.create_user("fila")
        with self.harness.client_for(email, tutoria=self.harness.tutoria()) as http:
            cookie = http.cookies[SESSION_COOKIE]
        cliente = httpx.Client(
            base_url=self.url,
            timeout=PRAZO,
            headers={
                "Origin": ORIGIN,
                "Cookie": f"{SESSION_COOKIE}={cookie}",
                "X-CSRF-Token": issue_csrf(
                    context="session:" + token_digest(cookie),
                    secret=b"c" * 32,
                    now=self.harness.clock_now,
                ),
            },
        )
        self.abertos.append(cliente)
        return user_id, cliente

    def ocupar(self, vezes: int = 1) -> None:
        """Reservas de outro aluno, commitadas e nunca despachadas."""
        user_id, _ = self.harness.create_user("ocupa")
        with self.harness.fabrica() as s:
            for _ in range(vezes):
                _reservar(s, user_id, self.politica, self.harness.clock_now)
            s.commit()


def _reservar(session: Any, user_id: int, politica: AIPolicy, agora: datetime) -> None:
    reserve_ai_request(
        session,
        user_id=user_id,
        kind=AIRequestKind.CHAT,
        operation_id=uuid4().hex,
        fingerprint="corpo",
        estimated_input_tokens=40,
        max_output_tokens=10,
        policy=politica,
        clock=lambda: agora,
    )


@contextmanager
def na_fila(cliente: httpx.Client) -> Iterator[Iterator[Evento]]:
    with cliente.stream("POST", "/api/ai/queue", json={}) as resposta:
        assert resposta.status_code == 200
        yield _eventos(resposta)


def conversar(cliente: httpx.Client, mensagem: str | None = None) -> httpx.Response:
    return cliente.post(
        "/api/tutoring/messages",
        json={"client_message_id": mensagem or uuid4().hex, "content": "Oi"},
    )


@pytest.fixture
def harness(banco_migrado: Engine, falso: ServidorGroqFalso) -> Iterator[_Harness]:
    item = _Harness(banco_migrado, falso)
    item.clock_now = AGORA
    try:
        yield item
    finally:
        item.cleanup()


@pytest.fixture
def abrir(
    harness: _Harness, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Callable[..., Any]]:
    @contextmanager
    def abrir_cena(politica: AIPolicy = UMA_POR_MINUTO) -> Iterator[_Cena]:
        _, email = harness.create_user("dono")
        provedor = _Provedor()
        servidor = uvicorn.Server(
            uvicorn.Config(
                app, host="127.0.0.1", port=0, log_level="warning", lifespan="off"
            )
        )
        thread = threading.Thread(target=servidor.run, daemon=True)
        # O cliente do harness fica aberto so pelas dependencias que ele troca.
        with harness.client_for(
            email, tutoria=harness.tutoria(politica, provedor=provedor)
        ):
            thread.start()
            _esperar(lambda: servidor.started)
            porta = servidor.servers[0].sockets[0].getsockname()[1]
            cena = _Cena(harness, politica, f"http://127.0.0.1:{porta}")
            app.dependency_overrides[get_quota_policy] = lambda: politica
            app.dependency_overrides[get_ai_policy] = lambda: politica
            app.dependency_overrides[get_flashcards_provider] = lambda: provedor
            app.dependency_overrides[get_ai_queue] = lambda: cena.fila
            monkeypatch.setattr(service, "get_ai_queue", lambda: cena.fila)
            try:
                yield cena
            finally:
                for cliente in cena.abertos:
                    cliente.close()
                servidor.should_exit = True
                thread.join(timeout=PRAZO)
                assert not thread.is_alive()

    yield abrir_cena


Abrir = Callable[..., Any]


def test_minuto_cheio_espera_a_virada_e_a_mesma_pergunta_responde(
    abrir: Abrir, harness: _Harness
) -> None:
    with abrir() as cena:
        _, ana = cena.aluno()
        cena.ocupar()
        recusada = conversar(ana, "a-mesma")
        assert recusada.status_code == 429
        assert recusada.json()["code"] == "ai_limit_exceeded"
        with na_fila(ana) as eventos:
            assert next(eventos) == ("queued", {"ahead": 0})
            harness.clock_now += timedelta(seconds=40)
            assert list(eventos) == [("ready", {})]
        assert "event: done" in conversar(ana, "a-mesma").text


def test_a_vez_e_de_quem_esperou_mesmo_com_capacidade(
    abrir: Abrir, harness: _Harness
) -> None:
    with abrir(POLITICA) as cena:
        (_, ana), (_, bia) = cena.aluno(), cena.aluno()
        with na_fila(ana) as eventos:
            assert list(eventos) == [("queued", {"ahead": 0}), ("ready", {})]
        fura = conversar(bia)
        assert fura.status_code == 429
        assert fura.json()["code"] == "ai_limit_exceeded"
        assert fura.headers["Retry-After"] == "40"
        with na_fila(bia) as eventos:
            assert next(eventos) == ("queued", {"ahead": 1})
            assert "event: done" in conversar(ana).text
            assert list(eventos) == [("queued", {"ahead": 0}), ("ready", {})]
        assert "event: done" in conversar(bia).text


@pytest.mark.parametrize("uso", ["avaliacao", "sugestao"])
def test_avaliacao_e_sugestao_respeitam_a_mesma_fila(
    abrir: Abrir, harness: _Harness, uso: str
) -> None:
    with abrir(POLITICA) as cena:
        (_, ana), (_, bia) = cena.aluno(), cena.aluno()
        caminho, corpo = "/api/flashcards/suggestions", _sugestao()
        if uso == "avaliacao":
            missao = missao_concluida(bia, harness)
            caminho, corpo = f"/api/missions/{missao}/evaluation", {}
        with na_fila(ana) as eventos:
            assert list(eventos)[-1] == ("ready", {})
        assert bia.post(caminho, json=corpo).status_code == 429
        conversar(ana)
        assert bia.post(caminho, json=corpo).status_code == 200


def test_pedido_que_nunca_cabe_sai_da_fila_e_nao_volta(abrir: Abrir) -> None:
    """Tres contas com um texto assim seguravam a fila de todos, sem gastar cota."""
    with abrir(replace(POLITICA, global_tokens_per_minute=8_000)) as cena:
        ataques = [cena.aluno()[1] for _ in range(3)]
        _, ana = cena.aluno()
        enorme = _sugestao("\x01" * 4_000)
        for ataque in ataques:
            with na_fila(ataque) as eventos:
                assert list(eventos)[-1] == ("ready", {})
            recusa = ataque.post("/api/flashcards/suggestions", json=enorme)
            assert recusa.status_code == 422
            assert cena.fila.may_start(0)
        for ataque in ataques:
            with na_fila(ataque) as eventos:
                assert list(eventos) == [("full", {})]
        assert "event: done" in conversar(ana).text


def _sugestao(fonte: str = "BFS usa fila.") -> dict[str, Any]:
    return {
        "operation_id": str(uuid4()),
        "subject": "Grafos",
        "source_text": fonte,
        "count": 1,
    }


def test_resposta_pronta_volta_com_a_fila_cheia(abrir: Abrir) -> None:
    with abrir() as cena:
        _, ana = cena.aluno()
        assert "event: done" in conversar(ana, "pronta").text
        with (
            na_fila(cena.aluno()[1]) as um,
            na_fila(cena.aluno()[1]) as dois,
            na_fila(cena.aluno()[1]) as tres,
        ):
            assert [next(e) for e in (um, dois, tres)] == [
                ("queued", {"ahead": n}) for n in range(3)
            ]
            assert "event: done" in conversar(ana, "pronta").text
            with na_fila(ana) as eventos:
                assert list(eventos) == [("full", {})]


@pytest.mark.parametrize("despachadas", [False, True])
def test_vagas_vencidas_contam_como_livres(
    abrir: Abrir, harness: _Harness, despachadas: bool
) -> None:
    politica = replace(POLITICA, user_concurrency=2, global_concurrency=2)
    with abrir(politica) as cena:
        cena.ocupar(2)
        if despachadas:
            with harness.fabrica() as s:
                s.execute(text("UPDATE ai_reservations SET state = 'dispatching'"))
                s.commit()
        _, ana = cena.aluno()
        with na_fila(ana) as eventos:
            assert next(eventos) == ("queued", {"ahead": 0})
            assert not cena.fila.may_start(0)
            harness.clock_now += timedelta(seconds=120)
            assert list(eventos) == [("ready", {})]
        assert "event: done" in conversar(ana).text


def test_cota_do_dia_esgotada_recusa(abrir: Abrir) -> None:
    with abrir(replace(POLITICA, user_daily_requests=1)) as cena:
        _, ana = cena.aluno()
        conversar(ana)
        with na_fila(ana) as eventos:
            assert list(eventos) == [("queued", {"ahead": 0}), ("refused", {})]


def test_meia_noite_na_fila_entra_pela_cota_nova(
    abrir: Abrir, harness: _Harness
) -> None:
    harness.clock_now = datetime(2026, 12, 13, 2, 59, 30, tzinfo=UTC)
    with abrir() as cena:
        _, ana = cena.aluno()
        conversar(ana)
        assert ana.get("/api/ai/quota").json()["used"] == 1
        assert conversar(ana, "virada").status_code == 429
        with na_fila(ana) as eventos:
            next(eventos)
            harness.clock_now += timedelta(seconds=30)
            assert list(eventos) == [("ready", {})]
        assert ana.get("/api/ai/quota").json()["used"] == 0
        assert "event: done" in conversar(ana, "virada").text
        assert ana.get("/api/ai/quota").json()["used"] == 1


def test_desconectar_libera_o_lugar_na_hora(abrir: Abrir) -> None:
    with abrir() as cena:
        # Um intervalo maior que o prazo do teste: so a desconexao libera.
        cena.fila = AIQueue(max_waiting=3, wait_seconds=60, poll_seconds=60)
        cena.ocupar()
        _, ana = cena.aluno()
        with na_fila(ana) as eventos:
            assert next(eventos) == ("queued", {"ahead": 0})
            assert not cena.fila.may_start(0)
        _esperar(lambda: cena.fila.may_start(0))


def test_esperar_nao_prende_conexao_nem_thread(
    abrir: Abrir, banco_migrado: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    consultas = 0
    consultou = threading.Event()
    ler = read_capacity

    def contar(*args: Any, **kwargs: Any) -> Capacity:
        nonlocal consultas
        consultas += 1
        consultou.set()
        return ler(*args, **kwargs)

    monkeypatch.setattr(ai_router, "read_capacity", contar)
    with abrir() as cena:
        cena.fila = AIQueue(max_waiting=3, wait_seconds=60, poll_seconds=60)
        cena.ocupar()
        alunos = [cena.aluno()[1] for _ in range(3)]
        with na_fila(alunos[0]) as um:
            next(um)
            assert consultou.wait(PRAZO)
            _esperar(lambda: _pool(banco_migrado) == 0)
            threads = threading.active_count()
            with na_fila(alunos[1]) as dois, na_fila(alunos[2]) as tres:
                assert next(dois) == ("queued", {"ahead": 1})
                assert next(tres) == ("queued", {"ahead": 2})
                assert _pool(banco_migrado) == 0
                assert threading.active_count() <= threads
                assert consultas == 1


def _pool(engine: Engine) -> int:
    em_uso: int = engine.pool.checkedout()  # type: ignore[attr-defined]
    return em_uso


def test_consultas_repetidas_devolvem_a_conexao(
    abrir: Abrir, banco_migrado: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Cada consulta comeca com o pool livre: a anterior fechou a dela."""
    em_uso: list[int] = []
    ler = read_capacity

    def medir(*args: Any, **kwargs: Any) -> Capacity:
        em_uso.append(_pool(banco_migrado))
        return ler(*args, **kwargs)

    monkeypatch.setattr(ai_router, "read_capacity", medir)
    with abrir() as cena:
        cena.ocupar()
        with na_fila(cena.aluno()[1]) as eventos:
            next(eventos)
            _esperar(lambda: len(em_uso) >= 5)
    assert set(em_uso) == {0}


def test_sem_recusa_anterior_o_dia_so_precisa_caber_uma_pergunta(abrir: Abrir) -> None:
    """Sobram 7.000 tokens no dia: menos que um minuto, mais que uma pergunta."""
    with (
        abrir(replace(POLITICA, global_daily_tokens=7_000)) as cena,
        na_fila(cena.aluno()[1]) as eventos,
    ):
        assert list(eventos) == [("queued", {"ahead": 0}), ("ready", {})]


def test_o_proprio_pedido_em_andamento_nao_segura_quem_vem_atras(
    abrir: Abrir, harness: _Harness
) -> None:
    politica = replace(POLITICA, user_concurrency=1)
    with abrir(politica) as cena:
        (ana_id, ana), (_, bia) = cena.aluno(), cena.aluno()
        with harness.fabrica() as s:
            _reservar(s, ana_id, politica, harness.clock_now)
            s.commit()
        with na_fila(ana) as da_ana:
            assert next(da_ana) == ("queued", {"ahead": 0})
            with na_fila(bia) as da_bia:
                assert list(da_bia)[-1] == ("ready", {})
            assert "event: done" in conversar(bia).text
            assert cena.fila.may_start(0)


@pytest.mark.parametrize(
    "falha",
    [PoolEsgotadoError("cheio"), DBAPIError("SELECT segredo", None, QueryCanceled())],
)
def test_banco_ocupado_tenta_de_novo_na_proxima_volta(
    abrir: Abrir,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    falha: Exception,
) -> None:
    falhas = [falha]
    ler = read_capacity

    def falhar_uma_vez(*args: Any, **kwargs: Any) -> Capacity:
        if falhas:
            raise falhas.pop()
        return ler(*args, **kwargs)

    monkeypatch.setattr(ai_router, "read_capacity", falhar_uma_vez)
    with abrir(POLITICA) as cena, na_fila(cena.aluno()[1]) as eventos:
        assert list(eventos) == [("queued", {"ahead": 0}), ("ready", {})]
    assert "banco ocupado" in caplog.text
    assert "segredo" not in caplog.text


def test_banco_ocupado_ate_o_prazo_da_timeout(
    abrir: Abrir, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Uma consulta por segundo, sem martelar o banco, no relogio do teste."""
    agora = 0.0
    consultas: list[float] = []

    async def dormir(segundos: float) -> None:
        nonlocal agora
        agora += segundos
        await anyio.lowlevel.checkpoint()

    def falhar(*args: Any, **kwargs: Any) -> Capacity:
        consultas.append(agora)
        raise PoolEsgotadoError("cheio")

    # So o `anyio` da fila: o do servidor segue o de verdade.
    monkeypatch.setattr(queue, "anyio", SimpleNamespace(sleep=dormir))
    monkeypatch.setattr(ai_router, "read_capacity", falhar)
    with abrir(POLITICA) as cena:
        cena.fila = AIQueue(max_waiting=3, wait_seconds=60, monotonic=lambda: agora)
        with na_fila(cena.aluno()[1]) as eventos:
            assert list(eventos) == [("queued", {"ahead": 0}), ("timeout", {})]
        assert cena.fila.may_start(0)
    assert consultas == [float(segundo) for segundo in range(60)]


def test_banco_quebrado_encerra_com_o_evento_final(
    abrir: Abrir, monkeypatch: pytest.MonkeyPatch
) -> None:
    def quebrar(*args: Any, **kwargs: Any) -> Capacity:
        raise DBAPIError("SELECT 1", None, UndefinedTable())

    monkeypatch.setattr(ai_router, "read_capacity", quebrar)
    with abrir(POLITICA) as cena:
        with na_fila(cena.aluno()[1]) as eventos:
            assert list(eventos) == [("queued", {"ahead": 0}), ("timeout", {})]
        assert cena.fila.may_start(0)


def test_batimento_enquanto_espera(
    abrir: Abrir, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert ai_router.PING_SECONDS == 5
    monkeypatch.setattr(ai_router, "PING_SECONDS", 0.01)
    with abrir() as cena:
        cena.ocupar()
        _, ana = cena.aluno()
        with ana.stream("POST", "/api/ai/queue", json={}) as resposta:
            assert ": ping" in resposta.iter_lines()


def test_cabecalhos_do_stream(abrir: Abrir) -> None:
    with abrir(POLITICA) as cena:
        resposta = cena.aluno()[1].post("/api/ai/queue", json={})
    assert resposta.status_code == 200
    assert resposta.headers["content-type"].startswith("text/event-stream")
    assert resposta.headers["cache-control"] == "private, no-store"


def test_fila_exige_sessao_csrf_e_corpo_vazio(abrir: Abrir) -> None:
    with abrir(POLITICA) as cena:
        _, ana = cena.aluno()
        rota = "/api/ai/queue"
        assert ana.post(rota, json={"user_id": 2}).status_code == 422
        assert ana.post(rota, json={}, headers={"X-CSRF-Token": "x"}).status_code == 403
        # O mesmo codigo das outras rotas com a mesma guarda.
        for mutacao in (rota, "/api/missions", "/api/flashcards/suggestions"):
            sem_sessao = ana.post(mutacao, json={}, headers={"Cookie": ""})
            assert sem_sessao.status_code == 401
            assert sem_sessao.json()["code"] == "authentication_required"
        assert ana.get("/api/ai/quota", headers={"Cookie": ""}).status_code == 401
        assert cena.fila.may_start(0)


def test_os_eventos_sao_os_da_fixture_do_front() -> None:
    fixture = json.loads(
        (RAIZ / "frontend/src/shared/ai/queue.fixture.json").read_text()
    )
    assert {item["event"]: item["data"].keys() for item in fixture} == {
        "queued": {"ahead": 1}.keys(),
        **{nome: {}.keys() for nome in ("ready", "timeout", "full", "refused")},
    }


# --- A leitura da capacidade e a porta da reserva, sem HTTP --------------------


@pytest.fixture
def fila_da_reserva(monkeypatch: pytest.MonkeyPatch) -> AIQueue:
    fila = AIQueue(max_waiting=3, wait_seconds=60, poll_seconds=0.001)
    monkeypatch.setattr(service, "get_ai_queue", lambda: fila)
    return fila


def _ler(
    harness: _Harness, user_id: int, politica: AIPolicy, tokens: int | None
) -> Capacity:
    with harness.fabrica() as s:
        s.execute(text("SET LOCAL statement_timeout = '2s'"))
        return read_capacity(
            s, user_id=user_id, tokens=tokens, policy=politica, clock=harness.clock
        )


@pytest.mark.parametrize(
    ("troca", "tokens", "esperada"),
    [
        ({}, 50, Capacity.AVAILABLE),
        ({"user_daily_requests": 1}, 50, Capacity.DAILY_LIMIT),
        ({"global_daily_requests": 1}, 50, Capacity.DAILY_LIMIT),
        ({"user_daily_tokens": 99}, 50, Capacity.DAILY_LIMIT),
        ({"global_daily_tokens": 99}, 50, Capacity.DAILY_LIMIT),
        ({"global_requests_per_minute": 1}, 50, Capacity.BUSY),
        ({"global_tokens_per_minute": 99}, 50, Capacity.BUSY),
        ({"global_tokens_per_minute": 99}, 49, Capacity.AVAILABLE),
        ({"user_concurrency": 1}, 50, Capacity.OWN_REQUEST),
        (
            {"user_concurrency": 1, "global_requests_per_minute": 1},
            50,
            Capacity.OWN_REQUEST,
        ),
        ({"user_concurrency": 1, "user_daily_requests": 1}, 50, Capacity.DAILY_LIMIT),
        # Sem necessidade lembrada: o dia pede 6.150 e o minuto, 8.000.
        ({"user_daily_tokens": 50 + 6_150}, None, Capacity.AVAILABLE),
        ({"user_daily_tokens": 49 + 6_150}, None, Capacity.DAILY_LIMIT),
        ({"global_tokens_per_minute": 50 + 8_000}, None, Capacity.AVAILABLE),
        ({"global_tokens_per_minute": 49 + 8_000}, None, Capacity.BUSY),
        ({"global_concurrency": 1}, 50, Capacity.BUSY),
        # IA desligada nao e espera: ninguem chegaria a vez.
        ({"reserved_ttl_seconds": 0}, 50, Capacity.DAILY_LIMIT),
    ],
)
@pytest.mark.usefixtures("fila_da_reserva")
def test_capacidade_usa_os_mesmos_limites_sem_travar_nem_registrar(
    harness: _Harness,
    caplog: pytest.LogCaptureFixture,
    troca: dict[str, int],
    tokens: int | None,
    esperada: Capacity,
) -> None:
    user_id, _ = harness.create_user("capacidade")
    with harness.fabrica() as s:
        _reservar(s, user_id, POLITICA, harness.clock_now)
        s.commit()
    caplog.clear()
    with harness.fabrica() as dona:
        # Com as linhas travadas por uma reserva em andamento, a leitura segue.
        dona.execute(text("SELECT * FROM ai_usage_buckets FOR UPDATE"))
        dona.execute(
            text("SELECT * FROM users WHERE id = :u FOR UPDATE"), {"u": user_id}
        )
        assert _ler(harness, user_id, replace(POLITICA, **troca), tokens) is esperada
    assert not [r for r in caplog.records if r.name.startswith("kairyaquest")]


async def _necessidade(fila: AIQueue, user_id: int) -> int | None:
    vistas: list[int | None] = []

    async def consultar(tokens: int | None) -> Capacity:
        vistas.append(tokens)
        return Capacity.DAILY_LIMIT

    async for _ in fila.wait(user_id, consultar):
        pass
    return vistas[0]


@pytest.mark.parametrize(
    ("troca", "lembrada"),
    [
        ({"global_requests_per_minute": 1}, 50),
        ({"user_concurrency": 1}, 50),
        ({"user_daily_requests": 1}, None),
    ],
)
def test_so_a_recusa_curta_lembra_a_necessidade(
    harness: _Harness, fila_da_reserva: AIQueue, troca: dict[str, int], lembrada: Any
) -> None:
    user_id, _ = harness.create_user("necessidade")
    politica = replace(POLITICA, **troca)
    with harness.fabrica() as s:
        _reservar(s, user_id, politica, harness.clock_now)
        with pytest.raises(AILimitExceededError):
            _reservar(s, user_id, politica, harness.clock_now)
    assert anyio.run(_necessidade, fila_da_reserva, user_id) == lembrada


def test_sem_a_vez_a_reserva_recusa_ate_o_fim_do_minuto_e_lembra(
    harness: _Harness, fila_da_reserva: AIQueue
) -> None:
    user_id, _ = harness.create_user("sem-vez")

    async def roteiro() -> int | None:
        async def cheia(tokens: int | None) -> Capacity:
            return Capacity.BUSY

        outra = fila_da_reserva.wait(0, cheia)
        await anext(outra)
        with (
            harness.fabrica() as s,
            pytest.raises(AILimitExceededError) as recusa,
        ):
            _reservar(s, user_id, POLITICA, harness.clock_now)
        assert (recusa.value.limit, recusa.value.retry_after) == ("queue", 40)
        await outra.aclose()
        return await _necessidade(fila_da_reserva, user_id)

    assert anyio.run(roteiro) == 50
    with harness.fabrica() as s:
        assert s.scalar(text("SELECT count(*) FROM ai_reservations")) == 0


async def _dar_a_vez(fila: AIQueue, user_id: int) -> None:
    async def livre(tokens: int | None) -> Capacity:
        return Capacity.AVAILABLE

    assert [e.kind async for e in fila.wait(user_id, livre)][-1] == "ready"


def test_recusa_do_dia_com_a_vez_nao_e_desperdicio(
    harness: _Harness, fila_da_reserva: AIQueue
) -> None:
    user_id, _ = harness.create_user("dia")
    politica = replace(POLITICA, user_daily_requests=1)
    with harness.fabrica() as s:
        _reservar(s, user_id, politica, harness.clock_now)
        anyio.run(_dar_a_vez, fila_da_reserva, user_id)
        with pytest.raises(AILimitExceededError):
            _reservar(s, user_id, politica, harness.clock_now)

    async def primeiro_evento() -> str:
        async def sem_dia(tokens: int | None) -> Capacity:
            return Capacity.DAILY_LIMIT

        return (await anext(fila_da_reserva.wait(user_id, sem_dia))).kind

    assert anyio.run(primeiro_evento) == "queued"


def test_retry_after_de_quem_desperdicou_cobre_o_tempo_fora_da_fila(
    harness: _Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O minuto vira em 40 s, mas a fila so o aceita em 55."""
    agora = 0.0
    fila = AIQueue(max_waiting=3, wait_seconds=60, monotonic=lambda: agora)
    monkeypatch.setattr(service, "get_ai_queue", lambda: fila)
    user_id, _ = harness.create_user("desperdicou")
    anyio.run(_dar_a_vez, fila, user_id)
    agora = 15.0
    anyio.run(_dar_a_vez, fila, 0)
    with harness.fabrica() as s, pytest.raises(AILimitExceededError) as recusa:
        _reservar(s, user_id, POLITICA, harness.clock_now)
    assert (recusa.value.limit, recusa.value.retry_after) == ("queue", 55)
