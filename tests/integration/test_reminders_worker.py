"""A rodada do lembrete em PostgreSQL real, com servico de push e relogio falsos."""

import json
import logging
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta

import pytest
from sqlalchemy import Engine, select, text, update
from sqlalchemy.orm import Session, sessionmaker

from aparelho_de_teste import AparelhoDeTeste, ServicoDePushFalso
from integration.conta_completa import ContaDeTeste, conta_gravada
from integration.lembretes import (
    HOJE,
    MANHA,
    ajustes,
    as_,
    ativar,
    linhas,
    novo,
    renovar,
)
from integration.palco_da_exclusao import confirmar
from kairyaquest.core.clock import Clock
from kairyaquest.modules.missions.service import criar_missao
from kairyaquest.modules.privacy.models import AccountDeletion
from kairyaquest.modules.reminders import worker as worker_module
from kairyaquest.modules.reminders.service import eligible_targets
from kairyaquest.modules.reminders.worker import run_due_reminders
from kairyaquest.modules.tutoring.checkin_service import dispensar_checkin_de_hoje
from kairyaquest.modules.users.auth_domain import AuthTokenPurpose
from kairyaquest.modules.users.auth_models import AuthSession
from kairyaquest.modules.users.auth_service import issue_token
from kairyaquest.modules.users.preferences_service import atualizar_preferencias

Fabrica = sessionmaker[Session]
PRONTO = "1 missão vence nas próximas 24 horas."


class Relogio:
    """Anda so quando o worker espera."""

    def __init__(self, inicio: Clock) -> None:
        self.agora = inicio()
        self.esperas: list[float] = []

    def __call__(self) -> datetime:
        return self.agora

    def esperar(self, segundos: float) -> bool:
        if segundos:
            self.esperas.append(segundos)
            self.passar(segundos)
        return False

    def passar(self, segundos: float) -> None:
        self.agora += timedelta(seconds=segundos)

    def monotonico(self) -> float:
        return self.agora.timestamp()


@pytest.fixture
def relogio() -> Relogio:
    return Relogio(as_(19))


@pytest.fixture
def servico() -> ServicoDePushFalso:
    return ServicoDePushFalso()


@pytest.fixture
def rodar(
    fabrica: Fabrica, servico: ServicoDePushFalso, relogio: Relogio
) -> Callable[[], None]:
    """Uma rodada; a seguinte do mesmo dia nunca avisa de novo."""

    def uma_rodada() -> None:
        run_due_reminders(
            fabrica,
            servico.sender(relogio),
            clock=relogio,
            wait=relogio.esperar,
            monotonic=relogio.monotonico,
        )

    return uma_rodada


def _com_missao(
    engine: Engine, fabrica: Fabrica, nome: str
) -> Iterator[tuple[ContaDeTeste, AparelhoDeTeste]]:
    """Uma conta com um aparelho ligado de manha e uma missao para esta noite."""
    with conta_gravada(
        engine, email=f"{nome}@example.org", agora=MANHA(), completa=False
    ) as conta:
        aparelho = novo()
        with fabrica() as s:
            ativar(s, conta, aparelho)
            criar_missao(
                s,
                user_id=conta.id,
                instructions="CANARIO-MISSAO",
                completion_criterion="Feita",
                difficulty=1,
                estimated_minutes=10,
                deadline=as_(23)(),
            )
            s.commit()
        yield conta, aparelho


@pytest.fixture
def com_ana(
    banco_migrado: Engine, fabrica: Fabrica
) -> Iterator[tuple[ContaDeTeste, AparelhoDeTeste]]:
    yield from _com_missao(banco_migrado, fabrica, "ana")


@pytest.fixture
def com_bia(
    banco_migrado: Engine,
    fabrica: Fabrica,
    com_ana: tuple[ContaDeTeste, AparelhoDeTeste],
) -> Iterator[tuple[ContaDeTeste, AparelhoDeTeste]]:
    """Depois da Ana: a rodada segue a ordem de `user_id`."""
    yield from _com_missao(banco_migrado, fabrica, "bia")


@pytest.fixture
def ana(com_ana: tuple[ContaDeTeste, AparelhoDeTeste]) -> ContaDeTeste:
    return com_ana[0]


@pytest.fixture
def bia(com_bia: tuple[ContaDeTeste, AparelhoDeTeste]) -> ContaDeTeste:
    return com_bia[0]


def _destinos(servico: ServicoDePushFalso) -> list[str]:
    return [str(pedido.url) for pedido in servico.pedidos]


def _pausar(s: Session, conta: ContaDeTeste) -> None:
    atualizar_preferencias(s, conta.id, reminders_paused=True, now=MANHA())


def _silenciar(s: Session, conta: ContaDeTeste, inicio: int) -> None:
    atualizar_preferencias(
        s,
        conta.id,
        update_quiet_hours=True,
        quiet_start_hour=inicio,
        quiet_end_hour=7,
        now=MANHA(),
    )


def _gravar(fabrica: Fabrica, operar: Callable[[Session], object]) -> None:
    with fabrica() as s:
        s.execute(text("SET LOCAL lock_timeout = '5s'"))
        operar(s)
        s.commit()


def _sair(fabrica: Fabrica, conta: ContaDeTeste) -> None:
    _gravar(
        fabrica,
        lambda s: s.execute(
            update(AuthSession)
            .where(AuthSession.user_id == conta.id)
            .values(revoked_at=MANHA())
        ),
    )


def _enderecos(fabrica: Fabrica, conta: ContaDeTeste) -> set[str]:
    with fabrica() as s:
        return {linha.endpoint for linha in linhas(s, conta).values()}


def test_avisa_uma_vez_com_o_texto_do_checkin(
    rodar: Callable[[], None],
    com_ana: tuple[ContaDeTeste, AparelhoDeTeste],
    servico: ServicoDePushFalso,
) -> None:
    _, aparelho = com_ana
    rodar()
    rodar()
    [pedido] = servico.pedidos
    assert str(pedido.url) == aparelho.endpoint
    assert json.loads(aparelho.abrir(pedido.content)) == {
        "body": PRONTO,
        "target": "headquarters",
        "kind": "reminder",
    }
    assert pedido.headers["topic"] == "kairya-reminder"
    assert pedido.headers["ttl"] == "10800"


@pytest.mark.parametrize(
    "impedir",
    [
        pytest.param(_pausar, id="pausa"),
        pytest.param(lambda s, c: _silenciar(s, c, 18), id="silencio"),
        pytest.param(
            lambda s, c: dispensar_checkin_de_hoje(s, c.id, clock=MANHA),
            id="dispensado",
        ),
        pytest.param(
            lambda s, c: s.execute(
                text("DELETE FROM missions WHERE user_id = :u"), {"u": c.id}
            ),
            id="nada-pendente",
        ),
        pytest.param(
            lambda s, c: s.execute(
                text("DELETE FROM push_subscriptions WHERE user_id = :u"), {"u": c.id}
            ),
            id="sem-aparelho",
        ),
    ],
)
def test_sem_o_que_avisar_encerra_o_dia_sem_enviar(
    rodar: Callable[[], None],
    fabrica: Fabrica,
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
    impedir: Callable[[Session, ContaDeTeste], object],
) -> None:
    _gravar(fabrica, lambda s: impedir(s, ana))
    rodar()
    assert servico.pedidos == []
    with fabrica() as s:
        assert ajustes(s, ana).last_run_on == HOJE


def test_cada_aparelho_recebe_um_e_o_erro_de_um_nao_impede_o_outro(
    rodar: Callable[[], None],
    fabrica: Fabrica,
    com_ana: tuple[ContaDeTeste, AparelhoDeTeste],
    servico: ServicoDePushFalso,
) -> None:
    conta, antigo = com_ana
    recente = novo()
    _gravar(fabrica, lambda s: ativar(s, conta, recente, clock=as_(10)))
    servico.quebra(RuntimeError("CANARIO"))
    rodar()
    assert _destinos(servico) == [recente.endpoint, antigo.endpoint]


def test_falha_inesperada_no_envio_de_um_aluno_nao_impede_o_seguinte(
    rodar: Callable[[], None],
    com_ana: tuple[ContaDeTeste, AparelhoDeTeste],
    com_bia: tuple[ContaDeTeste, AparelhoDeTeste],
    servico: ServicoDePushFalso,
) -> None:
    servico.quebra(RuntimeError("CANARIO"))
    rodar()
    assert _destinos(servico) == [com_ana[1].endpoint, com_bia[1].endpoint]


def test_falha_depois_da_reserva_custa_so_o_aviso_de_hoje(
    rodar: Callable[[], None],
    monkeypatch: pytest.MonkeyPatch,
    com_ana: tuple[ContaDeTeste, AparelhoDeTeste],
    com_bia: tuple[ContaDeTeste, AparelhoDeTeste],
    servico: ServicoDePushFalso,
    relogio: Relogio,
) -> None:
    conta, aparelho = com_ana

    def falhar(session: Session, user_id: int, *, clock: Clock) -> object:
        if user_id == conta.id:
            raise RuntimeError("CANARIO")
        return eligible_targets(session, user_id, clock=clock)

    with monkeypatch.context() as troca:
        troca.setattr(worker_module, "eligible_targets", falhar)
        rodar()
    rodar()
    assert _destinos(servico) == [com_bia[1].endpoint]
    relogio.agora += timedelta(days=1)
    rodar()
    assert aparelho.endpoint in _destinos(servico)[1:]


def test_falha_passageira_tem_duas_novas_tentativas(
    rodar: Callable[[], None],
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
    relogio: Relogio,
) -> None:
    """A validade acompanha o relogio, e nada mais sai no mesmo dia."""
    for status in (503, 503, 201):
        servico.responde(status)
    relogio.agora = as_(21, 30)()
    rodar()
    rodar()
    assert relogio.esperas == [2, 8]
    assert [p.headers["ttl"] for p in servico.pedidos] == ["9000", "8998", "8990"]


def test_depois_da_terceira_falha_desiste(
    rodar: Callable[[], None],
    fabrica: Fabrica,
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
) -> None:
    for _ in range(4):
        servico.responde(503)
    rodar()
    assert len(servico.pedidos) == 3
    assert len(_enderecos(fabrica, ana)) == 1


@pytest.mark.parametrize(("retry_after", "chamadas"), [(2, 2), (3, 1)])
def test_espera_pedida_maior_que_a_nossa_faz_desistir(
    rodar: Callable[[], None],
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
    retry_after: int,
    chamadas: int,
) -> None:
    servico.responde(429, retry_after=retry_after)
    rodar()
    assert len(servico.pedidos) == chamadas


def test_recusa_definitiva_nao_repete_e_mantem_o_aparelho(
    rodar: Callable[[], None],
    fabrica: Fabrica,
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
) -> None:
    servico.responde(400)
    rodar()
    assert len(servico.pedidos) == 1
    assert len(_enderecos(fabrica, ana)) == 1


@pytest.mark.parametrize(
    ("segundo", "ttl"),
    [
        pytest.param(59.0, "1", id="silencio-ja-comecou"),
        # 19:59:59,5: o silencio nao comecou, mas nao sobra um segundo de validade.
        pytest.param(57.5, "2", id="validade-zerada"),
    ],
)
def test_tentativa_que_cairia_no_silencio_nao_sai(
    rodar: Callable[[], None],
    fabrica: Fabrica,
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
    relogio: Relogio,
    segundo: float,
    ttl: str,
) -> None:
    _gravar(fabrica, lambda s: _silenciar(s, ana, 20))
    relogio.agora = as_(19, 59)() + timedelta(seconds=segundo)
    servico.responde(503)
    rodar()
    assert [p.headers["ttl"] for p in servico.pedidos] == [ttl]


def test_dia_que_vira_entre_tentativas_nao_gasta_o_aviso_de_amanha(
    rodar: Callable[[], None],
    fabrica: Fabrica,
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
    relogio: Relogio,
) -> None:
    _gravar(
        fabrica,
        lambda s: s.execute(
            text("UPDATE reminder_settings SET reminder_hour = 22 WHERE user_id = :u"),
            {"u": ana.id},
        ),
    )
    # A missao das 23h ja esta atrasada: ha o que avisar dos dois lados da virada.
    relogio.agora = as_(23, 59)() + timedelta(seconds=59)
    servico.responde(503)
    rodar()
    assert len(servico.pedidos) == 1


# --- Teto de tempo por aluno ------------------------------------------------


def _ligar_mais(fabrica: Fabrica, conta: ContaDeTeste, quantos: int) -> list[str]:
    """Outros aparelhos da conta; os enderecos, na ordem de envio."""
    aparelhos = [novo() for _ in range(quantos)]
    with fabrica() as s:
        for minuto, aparelho in enumerate(aparelhos):
            ativar(s, conta, aparelho, clock=as_(10, minuto))
        s.commit()
    return [aparelho.endpoint for aparelho in reversed(aparelhos)]


def test_aparelho_lento_so_tenta_de_novo_depois_da_primeira_vez_dos_outros(
    rodar: Callable[[], None],
    fabrica: Fabrica,
    com_ana: tuple[ContaDeTeste, AparelhoDeTeste],
    servico: ServicoDePushFalso,
    relogio: Relogio,
) -> None:
    conta, antigo = com_ana
    lento, outro = _ligar_mais(fabrica, conta, 2)
    servico.responde(503, depois=lambda: relogio.passar(10))
    rodar()
    assert _destinos(servico) == [lento, outro, antigo.endpoint, lento]


def test_aluno_com_aparelhos_mudos_nao_passa_do_teto_e_a_rodada_segue(
    rodar: Callable[[], None],
    caplog: pytest.LogCaptureFixture,
    fabrica: Fabrica,
    com_ana: tuple[ContaDeTeste, AparelhoDeTeste],
    com_bia: tuple[ContaDeTeste, AparelhoDeTeste],
    servico: ServicoDePushFalso,
    relogio: Relogio,
) -> None:
    """Cinco enderecos que consomem o prazo inteiro de conexao."""
    caplog.set_level(logging.INFO, logger="kairyaquest")
    mudos = _ligar_mais(fabrica, com_ana[0], 4)
    inicio = relogio.agora
    quando: list[float] = []

    def demorar() -> None:
        quando.append((relogio.agora - inicio).total_seconds())
        relogio.passar(10)

    for _ in range(15):
        servico.responde(503, depois=demorar)
    rodar()
    assert _destinos(servico)[:4] == [*mudos[:3], com_bia[1].endpoint]
    # O teto e 30 s: nenhuma tentativa da Ana comeca depois dele.
    assert quando[:4] == [0, 10, 20, 30]
    abandonos = [
        r for r in caplog.records if vars(r).get("event") == "reminder_abandoned"
    ]
    assert "5 aparelho(s)" in abandonos[0].getMessage()
    for endereco in (*mudos, com_ana[1].endpoint):
        assert endereco not in repr([vars(r) for r in abandonos])


def test_nova_tentativa_que_passaria_do_teto_nem_espera(
    rodar: Callable[[], None],
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
    relogio: Relogio,
) -> None:
    servico.responde(503, depois=lambda: relogio.passar(10))
    servico.responde(503, depois=lambda: relogio.passar(10))
    rodar()
    assert len(servico.pedidos) == 2
    assert relogio.esperas == [2]


# --- O que muda durante a chamada de rede -----------------------------------


def test_logout_entre_tentativas_interrompe(
    rodar: Callable[[], None],
    fabrica: Fabrica,
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
) -> None:
    servico.responde(503, depois=lambda: _sair(fabrica, ana))
    rodar()
    assert len(servico.pedidos) == 1


def test_pausa_entre_tentativas_interrompe(
    rodar: Callable[[], None],
    fabrica: Fabrica,
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
) -> None:
    servico.responde(503, depois=lambda: _gravar(fabrica, lambda s: _pausar(s, ana)))
    rodar()
    assert len(servico.pedidos) == 1


def test_aparelho_morto_e_apagado(
    rodar: Callable[[], None],
    fabrica: Fabrica,
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
) -> None:
    servico.responde(410)
    rodar()
    assert len(servico.pedidos) == 1
    assert _enderecos(fabrica, ana) == set()


def test_410_da_inscricao_antiga_nao_apaga_a_nova(
    rodar: Callable[[], None],
    fabrica: Fabrica,
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
) -> None:
    nova = novo()
    with fabrica() as s:
        [id_] = linhas(s, ana)
    servico.responde(
        410, depois=lambda: _gravar(fabrica, lambda s: renovar(s, ana, id_, nova))
    )
    rodar()
    assert _enderecos(fabrica, ana) == {nova.endpoint}


def test_exclusao_da_conta_nao_espera_a_rede(
    rodar: Callable[[], None],
    fabrica: Fabrica,
    ana: ContaDeTeste,
    servico: ServicoDePushFalso,
) -> None:
    with fabrica() as s:
        token = issue_token(
            s,
            user_id=ana.id,
            purpose=AuthTokenPurpose.ACCOUNT_DELETION,
            credential_generation=1,
            clock=as_(19),
        )
        s.commit()
    assert token is not None
    servico.responde(
        503,
        depois=lambda: _gravar(fabrica, lambda s: confirmar(s, token, clock=as_(19))),
    )
    try:
        rodar()
        assert len(servico.pedidos) == 1
        with fabrica() as s:
            excluidas = s.scalars(select(AccountDeletion.account_id)).all()
        assert excluidas == [ana.account_id]
    finally:
        _gravar(fabrica, lambda s: s.execute(text("DELETE FROM account_deletions")))


def test_dois_workers_juntos_avisam_uma_vez(
    rodar: Callable[[], None], ana: ContaDeTeste, servico: ServicoDePushFalso
) -> None:
    """O segundo faz uma rodada inteira com o envio do primeiro em andamento."""
    servico.responde(201, depois=rodar)
    rodar()
    assert len(servico.pedidos) == 1


def test_parada_pedida_nao_reserva_nem_tenta_de_novo(
    fabrica: Fabrica,
    ana: ContaDeTeste,
    bia: ContaDeTeste,
    servico: ServicoDePushFalso,
) -> None:
    parar = False

    def pedir_parada() -> None:
        nonlocal parar
        parar = True

    servico.responde(503, depois=pedir_parada)
    run_due_reminders(
        fabrica, servico.sender(as_(19)), clock=as_(19), wait=lambda _s: parar
    )
    assert len(servico.pedidos) == 1
    with fabrica() as s:
        assert ajustes(s, bia).last_run_on is None


def test_parada_pedida_no_meio_nao_envia_ao_aparelho_seguinte(
    fabrica: Fabrica, ana: ContaDeTeste, servico: ServicoDePushFalso
) -> None:
    _ligar_mais(fabrica, ana, 1)
    parar: list[bool] = []
    servico.responde(201, depois=lambda: parar.append(True))
    run_due_reminders(
        fabrica, servico.sender(as_(19)), clock=as_(19), wait=lambda _s: bool(parar)
    )
    assert len(servico.pedidos) == 1


def test_log_leva_contagem_desfecho_e_status_sem_dado_do_aluno(
    rodar: Callable[[], None],
    caplog: pytest.LogCaptureFixture,
    com_ana: tuple[ContaDeTeste, AparelhoDeTeste],
    servico: ServicoDePushFalso,
) -> None:
    caplog.set_level(logging.DEBUG, logger="kairyaquest")
    _, aparelho = com_ana
    servico.responde(503)
    servico.quebra(RuntimeError(f"CANARIO {aparelho.endpoint}"))
    rodar()
    eventos = [
        {**vars(r), "texto": r.getMessage()}
        for r in caplog.records
        if r.name == worker_module.__name__
    ]
    assert [(e["event"], e["outcome"]) for e in eventos] == [
        ("reminder_student", "claimed"),
        ("reminder_sent", "retry"),
        ("reminder_failed", "error"),
    ]
    assert "1 aparelho(s)" in eventos[0]["texto"]
    assert eventos[1]["status"] == 503
    assert eventos[2]["error_type"] == "RuntimeError"
    for segredo in ("CANARIO", aparelho.endpoint, "missão", repr(aparelho.auth)):
        assert segredo not in repr(eventos) + caplog.text
