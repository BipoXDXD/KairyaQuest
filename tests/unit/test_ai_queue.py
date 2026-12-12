"""A fila de IA sozinha: ordem, vez, prazos e saida, sem banco nem rede.

O relogio e do teste: nenhum prazo daqui espera tempo de verdade.
"""

from collections.abc import AsyncGenerator, Awaitable, Callable, Iterator
from functools import partial
from typing import Any

import anyio
import pytest

from kairyaquest.modules.ai_usage import dependencies, queue
from kairyaquest.modules.ai_usage.queue import AIQueue, Capacity, QueueEvent

READY = QueueEvent("ready")
TIMEOUT = QueueEvent("timeout")
FULL = QueueEvent("full")
REFUSED = QueueEvent("refused")


def posicao(na_frente: int) -> QueueEvent:
    return QueueEvent("queued", na_frente)


class _Cenario:
    """Uma fila de 3 lugares, 60 s de espera e vez de 10 s."""

    def __init__(self) -> None:
        self.agora = 1000.0
        self.capacidade = Capacity.BUSY
        self.consultas: list[int] = []
        self.necessidades: list[int | None] = []
        self.fila = AIQueue(
            max_waiting=3,
            wait_seconds=60,
            poll_seconds=0.001,
            monotonic=lambda: self.agora,
        )

    def entrar(self, user_id: int) -> AsyncGenerator[QueueEvent]:
        async def consultar(tokens: int | None) -> Capacity:
            self.consultas.append(user_id)
            self.necessidades.append(tokens)
            return self.capacidade

        return self.fila.wait(user_id, consultar)


async def proximo(lugar: AsyncGenerator[QueueEvent]) -> QueueEvent:
    with anyio.fail_after(5):
        return await anext(lugar)


async def terminou(lugar: AsyncGenerator[QueueEvent]) -> bool:
    return await anext(lugar, None) is None


@pytest.fixture
def cena() -> _Cenario:
    return _Cenario()


def rodar(roteiro: Callable[[], Awaitable[Any]]) -> None:
    anyio.run(roteiro)


def test_ordem_de_chegada(cena: _Cenario) -> None:
    async def roteiro() -> None:
        ana, bia = cena.entrar(1), cena.entrar(2)
        assert await proximo(ana) == posicao(0)
        assert await proximo(bia) == posicao(1)
        cena.capacidade = Capacity.AVAILABLE
        assert await proximo(ana) == READY
        assert await terminou(ana)
        assert cena.fila.may_start(1) and not cena.fila.may_start(2)
        cena.fila.started(1)
        assert await proximo(bia) == posicao(0)
        assert not cena.fila.may_start(2)
        assert await proximo(bia) == READY
        assert cena.fila.may_start(2)

    rodar(roteiro)


def test_fila_vazia_deixa_qualquer_um_comecar(cena: _Cenario) -> None:
    async def roteiro() -> None:
        assert cena.fila.may_start(9)
        ana = cena.entrar(1)
        await proximo(ana)
        assert not cena.fila.may_start(9)
        await ana.aclose()
        assert cena.fila.may_start(9)

    rodar(roteiro)


def test_quem_comeca_sem_ter_entrado_nao_mexe_na_fila(cena: _Cenario) -> None:
    async def roteiro() -> None:
        ana, bia = cena.entrar(1), cena.entrar(2)
        await proximo(ana)
        cena.fila.started(9)
        assert await proximo(bia) == posicao(1)

    rodar(roteiro)


def test_o_quarto_recebe_so_full(cena: _Cenario) -> None:
    async def roteiro() -> None:
        lugares = [cena.entrar(aluno) for aluno in (1, 2, 3)]
        assert [await proximo(lugar) for lugar in lugares] == [
            posicao(0),
            posicao(1),
            posicao(2),
        ]
        quarto = cena.entrar(4)
        assert await proximo(quarto) == FULL
        assert await terminou(quarto)
        await lugares[1].aclose()
        assert await proximo(cena.entrar(4)) == posicao(2)

    rodar(roteiro)


def test_sessenta_segundos_sem_vez_dao_timeout_e_liberam(cena: _Cenario) -> None:
    async def roteiro() -> None:
        ana = cena.entrar(1)
        await proximo(ana)
        cena.agora += 59
        bia = cena.entrar(2)
        assert await proximo(bia) == posicao(1)
        cena.agora += 1
        assert await proximo(ana) == TIMEOUT
        assert await terminou(ana)
        assert await proximo(bia) == posicao(0)

    rodar(roteiro)


def test_vez_nao_usada_em_dez_segundos_passa_adiante(cena: _Cenario) -> None:
    async def roteiro() -> None:
        ana, bia = cena.entrar(1), cena.entrar(2)
        await proximo(ana)
        await proximo(bia)
        cena.capacidade = Capacity.AVAILABLE
        assert await proximo(ana) == READY
        cena.agora += 9.9
        assert cena.fila.may_start(1)
        cena.agora += 0.1
        assert not cena.fila.may_start(1)
        assert await proximo(bia) == posicao(0)

    rodar(roteiro)


@pytest.mark.parametrize("eventos_lidos", [0, 1])
def test_fechar_antes_da_vez_tira_da_fila(cena: _Cenario, eventos_lidos: int) -> None:
    async def roteiro() -> None:
        ana = cena.entrar(1)
        for _ in range(eventos_lidos):
            await proximo(ana)
        await ana.aclose()
        assert cena.fila.may_start(2)

    rodar(roteiro)


def test_fechar_depois_da_vez_mantem_a_vez(cena: _Cenario) -> None:
    async def roteiro() -> None:
        ana = cena.entrar(1)
        await proximo(ana)
        cena.capacidade = Capacity.AVAILABLE
        assert await proximo(ana) == READY
        await ana.aclose()
        assert cena.fila.may_start(1) and not cena.fila.may_start(2)

    rodar(roteiro)


@pytest.mark.parametrize("onde", ["dormindo", "consultando"])
def test_cancelar_a_espera_libera_o_lugar(cena: _Cenario, onde: str) -> None:
    """A desconexao chega como cancelamento, em qualquer `await`."""

    async def roteiro() -> None:
        consultando = anyio.Event()

        async def consultar(tokens: int | None) -> Capacity:
            consultando.set()
            if onde == "consultando":
                await anyio.sleep_forever()
            return Capacity.BUSY

        async def esperar() -> None:
            async for _ in cena.fila.wait(1, consultar):
                pass

        async with anyio.create_task_group() as tarefas:
            tarefas.start_soon(esperar)
            with anyio.fail_after(5):
                await consultando.wait()
            assert not cena.fila.may_start(2)
            tarefas.cancel_scope.cancel()
        assert cena.fila.may_start(2)

    rodar(roteiro)


def test_segunda_aba_assume_lugar_posicao_e_prazo(cena: _Cenario) -> None:
    async def roteiro() -> None:
        primeira, bia = cena.entrar(1), cena.entrar(2)
        await proximo(primeira)
        await proximo(bia)
        cena.agora += 30
        segunda = cena.entrar(1)
        assert await proximo(segunda) == posicao(0)
        assert await proximo(primeira) == TIMEOUT
        assert await terminou(primeira)
        assert not cena.fila.may_start(2)
        # O prazo e o da primeira: reabrir a aba nao prende a frente da fila.
        cena.agora += 30
        assert await proximo(segunda) == TIMEOUT
        assert await proximo(bia) == TIMEOUT

    rodar(roteiro)


def test_segunda_aba_nao_ocupa_outro_lugar(cena: _Cenario) -> None:
    async def roteiro() -> None:
        lugares = [cena.entrar(aluno) for aluno in (1, 2, 3)]
        for lugar in lugares:
            await proximo(lugar)
        assert await proximo(cena.entrar(2)) == posicao(1)
        assert await proximo(cena.entrar(4)) == FULL

    rodar(roteiro)


def test_voltar_a_fila_com_a_vez_mantem_a_frente_e_consulta_de_novo(
    cena: _Cenario,
) -> None:
    """A vez que deu `429` (a necessidade mudou) espera na frente, sem girar."""

    async def roteiro() -> None:
        ana = cena.entrar(1)
        await proximo(ana)
        cena.capacidade = Capacity.AVAILABLE
        assert await proximo(ana) == READY
        cena.capacidade = Capacity.BUSY
        cena.fila.remember_need(1, 7000)
        de_novo = cena.entrar(1)
        assert await proximo(de_novo) == posicao(0)
        assert not cena.fila.may_start(1)
        cena.capacidade = Capacity.AVAILABLE
        assert await proximo(de_novo) == READY
        assert cena.necessidades[-1] == 7000

    rodar(roteiro)


def test_limite_do_dia_recusa_e_libera(cena: _Cenario) -> None:
    async def roteiro() -> None:
        cena.capacidade = Capacity.DAILY_LIMIT
        ana = cena.entrar(1)
        assert await proximo(ana) == posicao(0)
        assert await proximo(ana) == REFUSED
        assert cena.fila.may_start(2)
        assert await terminou(ana)

    rodar(roteiro)


def test_erro_na_consulta_encerra_com_timeout_e_libera(
    cena: _Cenario, caplog: pytest.LogCaptureFixture
) -> None:
    async def roteiro() -> None:
        async def quebrar(tokens: int | None) -> Capacity:
            raise RuntimeError("segredo do banco")

        ana = cena.fila.wait(1, quebrar)
        assert await proximo(ana) == posicao(0)
        assert await proximo(ana) == TIMEOUT
        assert await terminou(ana)
        assert cena.fila.may_start(2)

    rodar(roteiro)
    assert "RuntimeError" in caplog.text
    assert "segredo" not in caplog.text


async def _pegar_a_vez(cena: _Cenario, user_id: int) -> None:
    lugar = cena.entrar(user_id)
    while await proximo(lugar) != READY:
        pass
    assert await terminou(lugar)


def test_reentrar_sem_usar_a_vez_nao_a_renova(cena: _Cenario) -> None:
    """Ana volta aos 9 s, sem tentar a reserva: a vez dela acaba e passa a Bia.

    Ate la a vez continua valendo, para a outra aba de Ana poder usa-la.
    """

    async def roteiro() -> None:
        cena.capacidade = Capacity.AVAILABLE
        await _pegar_a_vez(cena, 1)
        cena.agora += 1
        bia = cena.entrar(2)
        assert await proximo(bia) == posicao(1)
        cena.agora += 8
        assert await proximo(cena.entrar(1)) == FULL
        assert cena.fila.may_start(1)
        cena.agora += 1
        assert await proximo(bia) == posicao(0)
        assert await proximo(bia) == READY
        assert cena.fila.may_start(2) and not cena.fila.may_start(1)

    rodar(roteiro)


def test_recusada_de_verdade_duas_vezes_vai_para_o_fim(cena: _Cenario) -> None:
    async def roteiro() -> None:
        cena.capacidade = Capacity.AVAILABLE
        await _pegar_a_vez(cena, 1)
        bia = cena.entrar(2)
        assert await proximo(bia) == posicao(1)
        cena.fila.remember_need(1, 7000)
        segunda = cena.entrar(1)
        assert await proximo(segunda) == posicao(0)
        assert await proximo(segunda) == READY
        cena.fila.remember_need(1, 7000)
        assert await proximo(cena.entrar(1)) == posicao(1)
        assert await proximo(bia) == posicao(0)
        assert await proximo(bia) == READY

    rodar(roteiro)


def test_recusa_anterior_a_vez_nao_guarda_a_frente(cena: _Cenario) -> None:
    async def roteiro() -> None:
        cena.fila.remember_need(1, 7000)
        cena.capacidade = Capacity.AVAILABLE
        await _pegar_a_vez(cena, 1)
        assert await proximo(cena.entrar(1)) == FULL

    rodar(roteiro)


def test_tres_contas_em_conluio_nao_bloqueiam_a_quarta(cena: _Cenario) -> None:
    """Cada uma espera a vez, nao a usa e volta antes dos 10 s."""

    async def roteiro() -> None:
        cena.capacidade = Capacity.AVAILABLE
        lugares = {aluno: cena.entrar(aluno) for aluno in (1, 2, 3)}
        for lugar in lugares.values():
            await proximo(lugar)
        assert await proximo(cena.entrar(4)) == FULL
        for aluno, lugar in lugares.items():
            while await proximo(lugar) != READY:
                pass
            assert await terminou(lugar)
            cena.agora += 9
            assert await proximo(cena.entrar(aluno)) == FULL
            cena.agora += 1
            # O lugar ficou livre: a conta que o desperdicou nao volta a ele.
            assert await proximo(cena.entrar(aluno)) == FULL
            if aluno == 1:
                vitima = cena.entrar(4)
                assert await proximo(vitima) == posicao(2)
        while await proximo(vitima) != READY:
            pass
        assert cena.fila.may_start(4)

    rodar(roteiro)


def test_vez_desperdicada_fecha_a_fila_por_sessenta_segundos(cena: _Cenario) -> None:
    async def roteiro() -> None:
        cena.capacidade = Capacity.AVAILABLE
        await _pegar_a_vez(cena, 1)
        cena.agora += 10 + 59.9
        assert await proximo(cena.entrar(1)) == FULL
        # So a fila se fecha: com ela vazia, a chamada direta gasta cota e vale.
        assert cena.fila.may_start(1)
        cena.agora += 0.1
        assert await proximo(cena.entrar(1)) == posicao(0)

    rodar(roteiro)


def test_quem_consegue_comecar_volta_a_poder_esperar(cena: _Cenario) -> None:
    async def roteiro() -> None:
        cena.capacidade = Capacity.AVAILABLE
        await _pegar_a_vez(cena, 1)
        cena.agora += 11
        assert await proximo(cena.entrar(1)) == FULL
        cena.fila.started(1)
        assert await proximo(cena.entrar(1)) == posicao(0)

    rodar(roteiro)


@pytest.mark.parametrize("caso", ["fechou", "prazo", "recusada", "ready-perdido"])
def test_quem_nao_desperdicou_a_vez_volta_a_fila(cena: _Cenario, caso: str) -> None:
    async def roteiro() -> None:
        ana = cena.entrar(1)
        await proximo(ana)
        if caso == "fechou":
            await ana.aclose()
        elif caso == "prazo":
            cena.agora += 60
            assert await proximo(ana) == TIMEOUT
        else:
            cena.capacidade = Capacity.AVAILABLE
            assert await proximo(ana) == READY
            if caso == "recusada":
                assert await terminou(ana)
                cena.fila.remember_need(1, 7000)
            else:
                # A conexao caiu no envio: o `ready` nao chegou a sair.
                await ana.aclose()
                assert await proximo(cena.entrar(1)) == posicao(0)
            cena.agora += 11
        assert await proximo(cena.entrar(1)) == posicao(0)

    rodar(roteiro)


def test_recusada_que_espera_ate_o_prazo_nao_desperdicou(cena: _Cenario) -> None:
    async def roteiro() -> None:
        cena.capacidade = Capacity.AVAILABLE
        await _pegar_a_vez(cena, 1)
        cena.fila.remember_need(1, 7000)
        cena.capacidade = Capacity.BUSY
        de_novo = cena.entrar(1)
        assert await proximo(de_novo) == posicao(0)
        cena.agora += 60
        assert await proximo(de_novo) == TIMEOUT
        assert await proximo(cena.entrar(1)) == posicao(0)

    rodar(roteiro)


def test_a_memoria_de_quem_desperdicou_tem_limite(
    cena: _Cenario, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No limite, sai quem esperou mais."""
    monkeypatch.setattr(queue, "_MAX_BENCHED", 2)

    async def roteiro() -> None:
        cena.capacidade = Capacity.AVAILABLE
        for aluno in (1, 2, 3):
            await _pegar_a_vez(cena, aluno)
            cena.agora += 10
        assert await proximo(cena.entrar(1)) == posicao(0)
        assert await proximo(cena.entrar(2)) == FULL
        assert await proximo(cena.entrar(3)) == FULL

    rodar(roteiro)


def test_recusada_com_o_prazo_vencido_recomeca_no_fim(cena: _Cenario) -> None:
    """Na frente, so receberia `timeout` na hora."""

    async def roteiro() -> None:
        ana = cena.entrar(1)
        await proximo(ana)
        cena.agora += 55
        bia = cena.entrar(2)
        await proximo(bia)
        cena.capacidade = Capacity.AVAILABLE
        assert await proximo(ana) == READY
        cena.agora += 6
        cena.fila.remember_need(1, 7000)
        assert await proximo(cena.entrar(1)) == posicao(1)

    rodar(roteiro)


class _Alunos:
    """Consultas com uma capacidade por aluno."""

    def __init__(self, cena: _Cenario, **capacidades: Capacity) -> None:
        self.cena = cena
        self.de = capacidades

    def entrar(self, nome: str, user_id: int) -> AsyncGenerator[QueueEvent]:
        async def consultar(tokens: int | None) -> Capacity:
            return self.de[nome]

        return self.cena.fila.wait(user_id, consultar)


def test_quem_espera_so_por_si_mesmo_nao_segura_os_outros(cena: _Cenario) -> None:
    async def roteiro() -> None:
        alunos = _Alunos(cena, ana=Capacity.OWN_REQUEST, bia=Capacity.AVAILABLE)
        recebidos: list[QueueEvent] = []

        async def esperar_ana() -> None:
            async for evento in alunos.entrar("ana", 1):
                recebidos.append(evento)

        async with anyio.create_task_group() as tarefas:
            tarefas.start_soon(esperar_ana)
            with anyio.fail_after(5):
                # Quem chega direto tambem passa, sem precisar entrar na fila.
                while not recebidos or not cena.fila.may_start(9):
                    await anyio.sleep(0.001)
                bia = alunos.entrar("bia", 2)
                assert await proximo(bia) == posicao(1)
                assert await proximo(bia) == READY
                assert cena.fila.may_start(2)
                assert not cena.fila.may_start(1) and not cena.fila.may_start(9)
                # Ana se solta: continua na frente, mas espera a vez de Bia acabar.
                alunos.de["ana"] = Capacity.AVAILABLE
                await anyio.sleep(0.02)
                assert recebidos == [posicao(0)]
                cena.fila.started(2)
                while READY not in recebidos:
                    await anyio.sleep(0.001)
        assert recebidos == [posicao(0), READY]
        assert cena.fila.may_start(1)

    rodar(roteiro)


def test_quem_se_solta_volta_a_valer_como_primeiro(cena: _Cenario) -> None:
    async def roteiro() -> None:
        alunos = _Alunos(cena, ana=Capacity.OWN_REQUEST)

        entrou = anyio.Event()

        async def esperar_ana() -> None:
            async for _ in alunos.entrar("ana", 1):
                entrou.set()

        async with anyio.create_task_group() as tarefas:
            tarefas.start_soon(esperar_ana)
            with anyio.fail_after(5):
                await entrou.wait()
                while not cena.fila.may_start(9):
                    await anyio.sleep(0.001)
                alunos.de["ana"] = Capacity.BUSY
                while cena.fila.may_start(9):
                    await anyio.sleep(0.001)
            tarefas.cancel_scope.cancel()

    rodar(roteiro)

    rodar(roteiro)


def test_capacidade_que_chega_depois_do_prazo_nao_da_a_vez(cena: _Cenario) -> None:
    async def roteiro() -> None:
        async def demorar(tokens: int | None) -> Capacity:
            cena.agora += 60
            return Capacity.AVAILABLE

        ana = cena.fila.wait(1, demorar)
        assert await proximo(ana) == posicao(0)
        assert await proximo(ana) == TIMEOUT
        assert cena.fila.may_start(2)

    rodar(roteiro)


def test_so_o_primeiro_consulta(cena: _Cenario) -> None:
    async def roteiro() -> None:
        ana, bia = cena.entrar(1), cena.entrar(2)
        await proximo(ana)
        await proximo(bia)
        async with anyio.create_task_group() as tarefas:
            tarefas.start_soon(anext, ana)
            tarefas.start_soon(anext, bia)
            with anyio.fail_after(5):
                while len(cena.consultas) < 5:
                    await anyio.sleep(0.001)
            tarefas.cancel_scope.cancel()
        assert set(cena.consultas) == {1}

    rodar(roteiro)


def test_a_necessidade_lembrada_vai_a_consulta_ate_o_aluno_comecar(
    cena: _Cenario,
) -> None:
    async def roteiro() -> None:
        cena.capacidade = Capacity.AVAILABLE
        cena.fila.remember_need(1, 6150)
        ana = cena.entrar(1)
        await proximo(ana)
        assert await proximo(ana) == READY
        cena.fila.started(1)
        outra = cena.entrar(1)
        await proximo(outra)
        assert await proximo(outra) == READY
        assert cena.necessidades == [6150, None]

    rodar(roteiro)


class _Relogio:
    agora = 0.0


@pytest.fixture
def relogio_da_fila(monkeypatch: pytest.MonkeyPatch) -> Iterator[_Relogio]:
    monkeypatch.setenv("KAIRYAQUEST_AI_QUEUE_WAIT_SECONDS", "30")
    monkeypatch.setenv("KAIRYAQUEST_AI_QUEUE_MAX_WAITING", "1")
    relogio = _Relogio()
    monkeypatch.setattr(
        dependencies,
        "AIQueue",
        partial(AIQueue, poll_seconds=0.001, monotonic=lambda: relogio.agora),
    )
    dependencies.get_ai_queue.cache_clear()
    yield relogio
    dependencies.get_ai_queue.cache_clear()


def test_o_processo_tem_uma_fila_so_com_os_numeros_da_configuracao(
    relogio_da_fila: _Relogio,
) -> None:
    async def consultar(tokens: int | None) -> Capacity:
        return Capacity.BUSY

    async def roteiro() -> None:
        fila = dependencies.get_ai_queue()
        assert dependencies.get_ai_queue() is fila
        ana = fila.wait(1, consultar)
        assert await proximo(ana) == posicao(0)
        assert await proximo(fila.wait(2, consultar)) == FULL
        relogio_da_fila.agora = 29.9
        assert not fila.may_start(2)
        relogio_da_fila.agora = 30
        assert await proximo(ana) == TIMEOUT

    rodar(roteiro)


def test_quem_virou_o_primeiro_espera_um_intervalo_antes_de_consultar(
    cena: _Cenario, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A reserva de quem saiu pode ainda nao estar commitada."""
    passos: list[str] = []

    async def dormir(segundos: float) -> None:
        passos.append("dormiu")

    async def consultar(tokens: int | None) -> Capacity:
        passos.append("consultou")
        return Capacity.AVAILABLE

    async def roteiro() -> None:
        ana, bia = cena.entrar(1), cena.fila.wait(2, consultar)
        await proximo(ana)
        await proximo(bia)
        await ana.aclose()
        monkeypatch.setattr(anyio, "sleep", dormir)
        assert await proximo(bia) == posicao(0)
        passos.clear()
        assert await proximo(bia) == READY
        assert passos == ["dormiu", "consultou"]

    rodar(roteiro)


def test_pedido_que_nunca_cabe_perde_o_lugar_e_a_necessidade(cena: _Cenario) -> None:
    async def roteiro() -> None:
        cena.fila.remember_need(1, 900)
        ana, bia = cena.entrar(1), cena.entrar(2)
        assert await proximo(ana) == posicao(0)
        assert await proximo(bia) == posicao(1)
        cena.fila.never_fits(1)
        assert await proximo(ana) == TIMEOUT
        assert await proximo(bia) == posicao(0)
        # Sem ter tido a vez, pode voltar com um texto menor.
        ana = cena.entrar(1)
        assert await proximo(ana) == posicao(1)
        cena.fila.started(2)
        cena.capacidade = Capacity.AVAILABLE
        assert await proximo(ana) == posicao(0)
        assert await proximo(ana) == READY
        assert cena.necessidades[-1] is None

    rodar(roteiro)


def test_pedido_que_nunca_cabe_com_a_vez_fecha_a_fila_por_sessenta_segundos(
    cena: _Cenario,
) -> None:
    async def roteiro() -> None:
        cena.capacidade = Capacity.AVAILABLE
        await _pegar_a_vez(cena, 1)
        cena.fila.never_fits(1)
        assert cena.fila.may_start(2)
        assert cena.fila.benched_for(1) == 60
        assert await proximo(cena.entrar(1)) == FULL
        cena.agora += 60
        assert await proximo(cena.entrar(1)) == posicao(0)

    rodar(roteiro)


def test_tres_contas_saindo_sem_usar_nao_monopolizam_a_fila(cena: _Cenario) -> None:
    """P-fase11-5: entrar e sair sem comecar tem teto de reentrada na janela."""

    async def roteiro() -> None:
        # 2 saidas sem uso (1 por fechamento, 1 por timeout) bloqueiam a 3a reentrada.
        for aluno in (1, 2, 3):
            a = cena.entrar(aluno)
            await proximo(a)
            await a.aclose()
            b = cena.entrar(aluno)
            await proximo(b)
            cena.agora += 60
            assert await proximo(b) == TIMEOUT
            assert await terminou(b)
            # 3a entrada na mesma janela e recusada com `full`.
            assert await proximo(cena.entrar(aluno)) == FULL

        # A quarta conta entra normalmente e pega a vez.
        cena.capacidade = Capacity.AVAILABLE
        vitima = cena.entrar(4)
        assert await proximo(vitima) == posicao(0)
        assert await proximo(vitima) == READY

        # Depois que a janela de 120 s expira, as contas voltam a poder esperar.
        cena.agora += 120
        assert await proximo(cena.entrar(1)) == posicao(0)

    rodar(roteiro)


def test_quem_comeca_zera_reentradas_e_segunda_aba_ou_recusa_nao_contam(
    cena: _Cenario,
) -> None:
    async def roteiro() -> None:
        # 1a saida por fechamento, depois segunda aba substitui a primeira (nao soma),
        # e segunda aba sai por cancelamento (2a saida) -> atingiu o limite.
        a1 = cena.entrar(1)
        await proximo(a1)
        await a1.aclose()

        aba1 = cena.entrar(1)
        await proximo(aba1)
        aba2 = cena.entrar(1)
        await proximo(aba2)
        assert await proximo(aba1) == TIMEOUT
        assert await terminou(aba1)
        # Aba 2 ainda pode continuar; se ela tambem sair, ai sim fecha a janela.
        await aba2.aclose()
        assert await proximo(cena.entrar(1)) == FULL

        # Se `started` rodou antes da janela expirar, limpa o historico de reentradas.
        cena.fila.started(1)
        lugar1 = cena.entrar(1)
        assert await proximo(lugar1) == posicao(0)
        cena.fila.started(1)

        # Recusa por limite diario (`DAILY_LIMIT`) nao conta como reentrada abusiva.
        cena.capacidade = Capacity.DAILY_LIMIT
        for _ in range(3):
            tentativa = cena.entrar(2)
            assert await proximo(tentativa) == posicao(0)
            assert await proximo(tentativa) == REFUSED
            assert await terminou(tentativa)
        cena.capacidade = Capacity.BUSY
        assert await proximo(cena.entrar(2)) == posicao(0)

    rodar(roteiro)


def test_erro_na_consulta_e_started_com_espera_ativa_nao_somam_reentrada(
    cena: _Cenario,
) -> None:
    async def roteiro() -> None:
        async def quebrar(tokens: int | None) -> Capacity:
            raise RuntimeError("falha interna")

        # Erro interno de `check` nao penaliza o aluno com reentrada.
        for _ in range(3):
            tentativa = cena.fila.wait(1, quebrar)
            assert await proximo(tentativa) == posicao(0)
            assert await proximo(tentativa) == TIMEOUT
            assert await terminou(tentativa)
        assert await proximo(cena.entrar(1)) == posicao(0)

        # Se `started` ocorre enquanto `wait` ainda dormia, o `_leave` subsequente
        # nao registra reentrada espúria.
        espera = cena.entrar(2)
        await proximo(espera)
        cena.fila.started(2)
        assert await proximo(espera) == TIMEOUT
        assert await terminou(espera)
        for _ in range(2):
            outra = cena.entrar(2)
            await proximo(outra)
            await outra.aclose()
        assert await proximo(cena.entrar(2)) == FULL

    rodar(roteiro)


def test_memoria_de_reentradas_tem_limite(
    cena: _Cenario, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(queue, "_MAX_REENTRY_TRACKED", 2)

    async def roteiro() -> None:
        for aluno in (1, 2, 3):
            for _ in range(2):
                lugar = cena.entrar(aluno)
                await proximo(lugar)
                await lugar.aclose()
            cena.agora += 1
        # Aluno 1 (mais antigo) foi descartado do rastreio; 2 e 3 seguem bloqueados.
        assert await proximo(cena.entrar(1)) == posicao(0)
        assert await proximo(cena.entrar(2)) == FULL
        assert await proximo(cena.entrar(3)) == FULL

    rodar(roteiro)
