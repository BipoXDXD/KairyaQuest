"""Horario, aparelhos e reserva do dia, em PostgreSQL real."""

from collections.abc import Iterator
from dataclasses import replace
from datetime import date, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, text, update
from sqlalchemy.orm import Session, sessionmaker

from aparelho_de_teste import AparelhoDeTeste
from integration.conta_completa import ContaDeTeste, conta_gravada, criar_conta_vazia
from integration.lembretes import (
    HOJE,
    MANHA,
    ajustes,
    as_,
    ativar,
    entrar,
    linhas,
    novo,
    renovar,
)
from integration.palco_da_exclusao import Operacao, Palco, comeca_com
from kairyaquest.core.clock import Clock
from kairyaquest.modules.reminders.domain import DEVICE_LIFETIME, MAX_DEVICES, BlockedBy
from kairyaquest.modules.reminders.errors import DeviceNotFoundError
from kairyaquest.modules.reminders.models import ReminderSettings
from kairyaquest.modules.reminders.schemas import (
    RemindersUpdate,
)
from kairyaquest.modules.reminders.service import (
    claim_next_student,
    drop_target,
    eligible_targets,
    is_still_eligible,
    read_reminders,
    remove_device,
    update_reminders,
)
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import AuthSession
from kairyaquest.modules.users.models import User
from kairyaquest.modules.users.preferences_service import atualizar_preferencias

CHAVE = "chave-publica"
INSTANTE = timedelta(microseconds=1)


def _conta(session: Session, nome: str) -> ContaDeTeste:
    return criar_conta_vazia(session, email=f"{nome}@example.org", agora=MANHA())


@pytest.fixture
def ana(session: Session) -> ContaDeTeste:
    return _conta(session, "ana")


@pytest.fixture
def bia(session: Session) -> ContaDeTeste:
    return _conta(session, "bia")


def mudar(
    session: Session, conta: ContaDeTeste, clock: Clock = MANHA, **campos: object
) -> None:
    update_reminders(
        session, conta.id, RemindersUpdate.model_validate(campos), clock=clock
    )


def revogar(session: Session, login: UUID) -> None:
    session.execute(
        update(AuthSession).where(AuthSession.id == login).values(revoked_at=MANHA())
    )


# --- Ativar -----------------------------------------------------------------


def test_ativar_grava_a_inscricao_e_encerra_a_oferta(
    session: Session, ana: ContaDeTeste
) -> None:
    aparelho, login = novo(), entrar(session, ana)
    id_ = ativar(session, ana, aparelho, login=login)
    linha = linhas(session, ana)[id_]
    assert (linha.endpoint, linha.p256dh, linha.auth_secret) == (
        aparelho.endpoint,
        aparelho.p256dh,
        aparelho.auth,
    )
    assert linha.session_id == login
    assert linha.created_at == linha.last_opened_at == MANHA()
    assert ajustes(session, ana).offer_dismissed_at == MANHA()
    assert ajustes(session, ana).reminder_hour == 19


def test_ativar_de_novo_mantem_o_id_e_troca_as_chaves(
    session: Session, ana: ContaDeTeste
) -> None:
    antes, login = novo(), entrar(session, ana)
    primeiro = ativar(session, ana, antes)
    depois = AparelhoDeTeste(endpoint=antes.endpoint)
    assert ativar(session, ana, depois, login=login, clock=as_(10)) == primeiro
    [linha] = linhas(session, ana).values()
    assert (linha.p256dh, linha.auth_secret) == (depois.p256dh, depois.auth)
    assert linha.session_id == login
    assert (linha.created_at, linha.last_opened_at) == (MANHA(), as_(10)())


def test_endereco_de_outra_conta_muda_de_dono_e_de_id(
    session: Session, ana: ContaDeTeste, bia: ContaDeTeste
) -> None:
    """E o mesmo navegador. O `id` novo faz um envio ja comecado para a conta
    anterior parar, e o registro local dela deixar de valer."""
    aparelho = novo()
    da_ana = ativar(session, ana, aparelho)
    [alvo] = eligible_targets(session, ana.id, clock=MANHA)
    da_bia = ativar(session, bia, aparelho, clock=as_(10))
    assert da_bia != da_ana
    assert linhas(session, ana) == {}
    assert linhas(session, bia)[da_bia].created_at == as_(10)()
    assert not is_still_eligible(session, alvo, clock=as_(10))


def test_sexto_aparelho_tira_o_que_esta_ha_mais_tempo_sem_abrir(
    session: Session, ana: ContaDeTeste
) -> None:
    aparelhos = [novo() for _ in range(MAX_DEVICES)]
    ids = [
        ativar(session, ana, aparelho, clock=as_(9, minuto))
        for minuto, aparelho in enumerate(aparelhos)
    ]
    # O mais antigo abriu o app agora ha pouco: a vez passa ao segundo.
    renovar(session, ana, ids[0], aparelhos[0], clock=as_(10))
    sexto = ativar(session, ana, clock=as_(11))
    assert set(linhas(session, ana)) == {ids[0], *ids[2:], sexto}


def test_sexto_aparelho_nunca_tira_a_si_mesmo(
    session: Session, ana: ContaDeTeste
) -> None:
    for _ in range(MAX_DEVICES):
        ativar(session, ana, clock=as_(10))
    sexto = ativar(session, ana, clock=as_(9))
    assert sexto in linhas(session, ana)
    assert len(linhas(session, ana)) == MAX_DEVICES


@pytest.mark.parametrize(
    ("clock", "encerrado"),
    [(as_(18, 59), None), (as_(19), HOJE), (as_(19, 10), HOJE)],
)
def test_primeiro_aparelho_com_a_hora_passada_comeca_amanha(
    session: Session, ana: ContaDeTeste, clock: Clock, encerrado: date | None
) -> None:
    ativar(session, ana, clock=clock)
    assert ajustes(session, ana).last_run_on == encerrado


def test_com_outro_aparelho_recebendo_ativar_nao_mexe_no_dia(
    session: Session, ana: ContaDeTeste
) -> None:
    ativar(session, ana)
    ativar(session, ana, clock=as_(19, 10))
    assert ajustes(session, ana).last_run_on is None


def test_repetir_a_ativacao_do_unico_aparelho_nao_mexe_no_dia(
    session: Session, ana: ContaDeTeste
) -> None:
    aparelho = novo()
    ativar(session, ana, aparelho)
    ativar(session, ana, aparelho, clock=as_(19, 10))
    assert ajustes(session, ana).last_run_on is None


def test_aparelho_que_nao_recebe_mais_nao_conta_como_outro(
    session: Session, ana: ContaDeTeste
) -> None:
    login = entrar(session, ana)
    ativar(session, ana, login=login)
    revogar(session, login)
    ativar(session, ana, clock=as_(19, 10))
    assert ajustes(session, ana).last_run_on == HOJE


# --- Renovar e desligar -----------------------------------------------------


def test_renovar_troca_sessao_prazo_e_inscricao(
    session: Session, ana: ContaDeTeste
) -> None:
    id_ = ativar(session, ana)
    depois, login = novo(), entrar(session, ana)
    renovar(session, ana, id_, depois, login=login, clock=as_(12))
    [linha] = linhas(session, ana).values()
    assert (linha.id, linha.session_id) == (id_, login)
    assert (linha.endpoint, linha.p256dh, linha.auth_secret) == (
        depois.endpoint,
        depois.p256dh,
        depois.auth,
    )
    assert (linha.created_at, linha.last_opened_at) == (MANHA(), as_(12)())


def test_renovar_aparelho_desligado_nao_o_recria(
    session: Session, ana: ContaDeTeste
) -> None:
    aparelho = novo()
    id_ = ativar(session, ana, aparelho)
    remove_device(session, user_id=ana.id, device_id=id_)
    with pytest.raises(DeviceNotFoundError):
        renovar(session, ana, id_, aparelho)
    assert linhas(session, ana) == {}


def test_renovar_para_endereco_de_outra_linha_fica_com_ele(
    session: Session, ana: ContaDeTeste, bia: ContaDeTeste
) -> None:
    da_ana, da_bia = novo(), novo()
    id_ = ativar(session, ana)
    ativar(session, ana, da_ana)
    ativar(session, bia, da_bia)
    renovar(session, ana, id_, da_ana)
    assert [a.endpoint for a in linhas(session, ana).values()] == [da_ana.endpoint]
    renovar(session, ana, id_, da_bia)
    assert [a.endpoint for a in linhas(session, ana).values()] == [da_bia.endpoint]
    assert linhas(session, bia) == {}


def test_aparelho_de_outra_conta_e_como_se_nao_existisse(
    session: Session, ana: ContaDeTeste, bia: ContaDeTeste
) -> None:
    aparelho = novo()
    id_ = ativar(session, ana, aparelho)
    # Sem e com linha propria de ajustes.
    for _ in range(2):
        with pytest.raises(DeviceNotFoundError):
            renovar(session, bia, id_, novo())
        with pytest.raises(DeviceNotFoundError):
            remove_device(session, user_id=bia.id, device_id=id_)
        ativar(session, bia)
    assert linhas(session, ana)[id_].endpoint == aparelho.endpoint


# --- Horario e leitura ------------------------------------------------------


def test_trocar_para_hora_passada_encerra_hoje(
    session: Session, ana: ContaDeTeste
) -> None:
    mudar(session, ana, as_(12, 30), reminder_hour=12)
    assert ajustes(session, ana).reminder_hour == 12
    assert ajustes(session, ana).last_run_on == HOJE


def test_trocar_para_hora_futura_vale_hoje(session: Session, ana: ContaDeTeste) -> None:
    mudar(session, ana, as_(12, 30), reminder_hour=13)
    assert ajustes(session, ana).last_run_on is None
    assert claim_next_student(session, clock=as_(13)) == ana.id


def test_trocar_para_hora_futura_nao_reabre_o_dia(
    session: Session, ana: ContaDeTeste
) -> None:
    mudar(session, ana, as_(12, 30), reminder_hour=12)
    mudar(session, ana, as_(12, 31), reminder_hour=20)
    assert ajustes(session, ana).last_run_on == HOJE
    assert claim_next_student(session, clock=as_(20)) is None


def test_salvar_a_mesma_hora_nao_encerra_o_dia(
    session: Session, ana: ContaDeTeste
) -> None:
    ativar(session, ana)
    mudar(session, ana, as_(19), reminder_hour=19)
    assert ajustes(session, ana).last_run_on is None


def test_dispensar_a_oferta_nao_mexe_no_horario(
    session: Session, ana: ContaDeTeste
) -> None:
    mudar(session, ana, as_(20), offer_dismissed=True)
    mudar(session, ana, as_(21), offer_dismissed=True)
    linha = ajustes(session, ana)
    assert linha.offer_dismissed_at == as_(20)()
    assert (linha.reminder_hour, linha.last_run_on) == (19, None)
    lido = read_reminders(session, ana.id, public_key=CHAVE, clock=MANHA)
    assert lido.show_offer is False


def test_quem_nunca_usou_le_os_padroes_sem_gravar(
    session: Session, ana: ContaDeTeste
) -> None:
    lido = read_reminders(session, ana.id, public_key=CHAVE, clock=MANHA)
    assert lido.model_dump() == {
        "available": True,
        "public_key": CHAVE,
        "reminder_hour": 19,
        "blocked_by": None,
        "show_offer": True,
        "devices": [],
    }
    assert session.get(ReminderSettings, ana.id) is None


def test_servidor_sem_chaves_nao_oferece(session: Session, ana: ContaDeTeste) -> None:
    lido = read_reminders(session, ana.id, public_key=None, clock=MANHA)
    assert (lido.available, lido.public_key, lido.show_offer) == (False, None, False)


def test_leitura_mostra_so_quem_recebe_do_mais_recente_ao_mais_antigo(
    session: Session, ana: ContaDeTeste
) -> None:
    login = entrar(session, ana)
    ativar(session, ana, login=login)
    revogar(session, login)
    antigo = ativar(session, ana, clock=as_(10))
    recente = ativar(session, ana, clock=as_(11))
    mudar(session, ana, as_(12), reminder_hour=21)
    atualizar_preferencias(
        session,
        ana.id,
        update_quiet_hours=True,
        quiet_start_hour=20,
        quiet_end_hour=7,
        now=MANHA(),
    )
    lido = read_reminders(session, ana.id, public_key=CHAVE, clock=as_(12))
    assert [a.id for a in lido.devices] == [recente, antigo]
    assert lido.reminder_hour == 21
    assert lido.blocked_by is BlockedBy.QUIET_HOURS
    assert lido.show_offer is False


# --- Reserva do dia ---------------------------------------------------------


@pytest.mark.parametrize(
    ("hora", "clock", "reserva"),
    [
        (19, as_(18, 59), False),
        (19, as_(19), True),
        (19, as_(20), True),
        (19, as_(21, 59), True),
        (19, as_(22), False),
        (22, as_(23), True),
        (22, as_(0, 5, dia=HOJE + timedelta(days=1)), False),
    ],
)
def test_reserva_so_da_hora_escolhida_ate_tres_horas_depois(
    session: Session, ana: ContaDeTeste, hora: int, clock: Clock, reserva: bool
) -> None:
    mudar(session, ana, as_(1), reminder_hour=hora)
    assert claim_next_student(session, clock=clock) == (ana.id if reserva else None)
    assert ajustes(session, ana).last_run_on == (HOJE if reserva else None)


def test_reserva_uma_vez_por_dia_e_volta_no_seguinte(
    session: Session, ana: ContaDeTeste, bia: ContaDeTeste
) -> None:
    """Mesmo sem aparelho que receba: quem entra de novo as 20h espera amanha."""
    for conta in (ana, bia):
        mudar(session, conta, offer_dismissed=True)
    amanha = as_(19, dia=HOJE + timedelta(days=1))
    for clock in (as_(19), amanha):
        reservados = [claim_next_student(session, clock=clock) for _ in range(3)]
        assert reservados == [ana.id, bia.id, None]


@pytest.fixture
def gravada(
    banco_migrado: Engine, fabrica: sessionmaker[Session]
) -> Iterator[ContaDeTeste]:
    with conta_gravada(
        banco_migrado, email="ana@example.org", agora=MANHA(), completa=False
    ) as conta:
        with fabrica() as s:
            mudar(s, conta, offer_dismissed=True)
            s.commit()
        yield conta


def test_dois_workers_reservam_um_aluno_uma_vez(
    banco_migrado: Engine, gravada: ContaDeTeste
) -> None:
    """O segundo chega com a linha presa pelo primeiro e nao espera por ela."""
    with Palco(banco_migrado) as palco:
        primeiro = palco.entrar(
            lambda s: _reservar_devagar(s), parar_em=comeca_com("SELECT 'reservou'")
        )
        segundo = palco.entrar(lambda s: claim_next_student(s, clock=as_(19)))
        assert segundo.resultado() is None
        primeiro.seguir.set()
        assert primeiro.resultado() == gravada.id
    with Session(banco_migrado) as s:
        assert claim_next_student(s, clock=as_(19)) is None
        assert ajustes(s, gravada).last_run_on == HOJE


def _reservar_devagar(s: Session) -> int | None:
    """A reserva de producao, parada entre o UPDATE e o commit dela."""
    commit = s.commit

    def commit_devagar() -> None:
        s.execute(text("SELECT 'reservou'"))
        commit()

    with pytest.MonkeyPatch.context() as troca:
        troca.setattr(s, "commit", commit_devagar)
        return claim_next_student(s, clock=as_(19))


def test_reserva_ja_esta_gravada_quando_volta(
    banco_migrado: Engine, gravada: ContaDeTeste
) -> None:
    with Session(banco_migrado) as worker, Session(banco_migrado) as outra:
        assert claim_next_student(worker, clock=as_(19)) == gravada.id
        assert not worker.in_transaction()
        assert ajustes(outra, gravada).last_run_on == HOJE


# --- Quem recebe ------------------------------------------------------------


def test_alvos_do_mais_recente_ao_mais_antigo(
    session: Session, ana: ContaDeTeste, bia: ContaDeTeste
) -> None:
    antigo, recente = novo(), novo()
    ids = [
        ativar(session, ana, antigo),
        ativar(session, ana, recente, clock=as_(10)),
    ]
    ativar(session, bia)
    alvos = eligible_targets(session, ana.id, clock=as_(11))
    assert alvos == (
        replace(recente.alvo, id=ids[1]),
        replace(antigo.alvo, id=ids[0]),
    )
    assert all(is_still_eligible(session, alvo, clock=as_(11)) for alvo in alvos)


def _pode_receber(session: Session, conta: ContaDeTeste, clock: Clock) -> bool:
    """As duas consultas do worker tem de concordar."""
    [linha] = linhas(session, conta).values()
    alvo = replace(novo().alvo, id=linha.id, endpoint=linha.endpoint)
    recebe = is_still_eligible(session, alvo, clock=clock)
    assert bool(eligible_targets(session, conta.id, clock=clock)) is recebe
    return recebe


def test_sessao_vencida_por_falta_de_uso_continua_recebendo(
    session: Session, ana: ContaDeTeste
) -> None:
    ativar(session, ana)
    assert _pode_receber(session, ana, as_(19, dia=HOJE + timedelta(days=20)))


def test_sessao_revogada_para_na_hora_e_renovar_volta(
    session: Session, ana: ContaDeTeste
) -> None:
    aparelho, login = novo(), entrar(session, ana)
    id_ = ativar(session, ana, aparelho, login=login)
    revogar(session, login)
    assert not _pode_receber(session, ana, MANHA)
    renovar(session, ana, id_, aparelho)
    assert _pode_receber(session, ana, MANHA)


def test_trinta_dias_exatos_sem_abrir_ja_venceram(
    session: Session, ana: ContaDeTeste
) -> None:
    ativar(session, ana)
    prazo = MANHA() + DEVICE_LIFETIME
    assert _pode_receber(session, ana, lambda: prazo - INSTANTE)
    assert not _pode_receber(session, ana, lambda: prazo)


def test_conta_que_nao_esta_ativa_nao_recebe(
    session: Session, ana: ContaDeTeste
) -> None:
    ativar(session, ana)
    session.execute(
        update(User).where(User.id == ana.id).values(state=AccountState.DISABLED)
    )
    assert not _pode_receber(session, ana, MANHA)


def test_apagar_o_alvo_morto_poupa_a_inscricao_que_o_substituiu(
    session: Session, ana: ContaDeTeste
) -> None:
    depois = novo()
    id_ = ativar(session, ana)
    [velho] = eligible_targets(session, ana.id, clock=MANHA)
    renovar(session, ana, id_, depois)
    assert not is_still_eligible(session, velho, clock=MANHA)
    drop_target(session, velho)
    [atual] = eligible_targets(session, ana.id, clock=MANHA)
    assert atual.endpoint == depois.endpoint
    drop_target(session, atual)
    assert linhas(session, ana) == {}
    drop_target(session, atual)


# --- Duas transacoes ao mesmo tempo -----------------------------------------


@pytest.fixture
def duas_contas(banco_migrado: Engine) -> Iterator[tuple[ContaDeTeste, ContaDeTeste]]:
    with (
        conta_gravada(
            banco_migrado, email="ana@example.org", agora=MANHA(), completa=False
        ) as ana,
        conta_gravada(
            banco_migrado, email="bia@example.org", agora=MANHA(), completa=False
        ) as bia,
    ):
        yield ana, bia


def _enderecos(session: Session, conta: ContaDeTeste) -> set[str]:
    return {linha.endpoint for linha in linhas(session, conta).values()}


@pytest.mark.parametrize("ordem", [(0, 1), (1, 0)], ids=["ana-antes", "bia-antes"])
def test_contas_com_lotacao_cheia_trocando_enderecos_nao_se_travam(
    banco_migrado: Engine,
    duas_contas: tuple[ContaDeTeste, ContaDeTeste],
    ordem: tuple[int, int],
) -> None:
    """Cada uma toma a linha da outra e, por passar de cinco, apaga a propria mais
    antiga: justo a que a outra quer."""
    primeira, segunda = (duas_contas[i] for i in ordem)
    antigos = {conta.id: novo() for conta in duas_contas}
    with Session(banco_migrado) as s:
        logins = {conta.id: entrar(s, conta) for conta in duas_contas}
        for conta in duas_contas:
            ativar(s, conta, antigos[conta.id], login=logins[conta.id], clock=as_(8))
            for _ in range(MAX_DEVICES - 1):
                ativar(s, conta, login=logins[conta.id])
        s.commit()

    def tomar(conta: ContaDeTeste, outra: ContaDeTeste) -> Operacao:
        return lambda s: ativar(
            s, conta, antigos[outra.id], login=logins[conta.id], clock=as_(10)
        )

    with Palco(banco_migrado) as palco:
        antes = palco.entrar(
            tomar(primeira, segunda), parar_em=comeca_com("DELETE FROM push_subsc")
        )
        depois = palco.entrar(tomar(segunda, primeira))
        palco.esperar_bloqueio(depois, antes.pid)
        antes.seguir.set()
        antes.resultado()
        depois.resultado()
    with Session(banco_migrado) as s:
        for conta, outra in ((primeira, segunda), (segunda, primeira)):
            assert antigos[outra.id].endpoint in _enderecos(s, conta)
            assert antigos[conta.id].endpoint not in _enderecos(s, conta)
            assert len(_enderecos(s, conta)) == MAX_DEVICES


@pytest.mark.parametrize("ordem", [(0, 1), (1, 0)], ids=["ana-antes", "bia-antes"])
def test_contas_renovando_para_o_endereco_da_outra_nao_se_travam(
    banco_migrado: Engine,
    duas_contas: tuple[ContaDeTeste, ContaDeTeste],
    ordem: tuple[int, int],
) -> None:
    """A segunda descobre que o aparelho dela ja foi tomado."""
    primeira, segunda = (duas_contas[i] for i in ordem)
    aparelhos = {conta.id: novo() for conta in duas_contas}
    with Session(banco_migrado) as s:
        logins = {conta.id: entrar(s, conta) for conta in duas_contas}
        ids = {
            conta.id: ativar(s, conta, aparelhos[conta.id], login=logins[conta.id])
            for conta in duas_contas
        }
        s.commit()

    def tomar(conta: ContaDeTeste, outra: ContaDeTeste) -> Operacao:
        return lambda s: renovar(
            s, conta, ids[conta.id], aparelhos[outra.id], login=logins[conta.id]
        )

    with Palco(banco_migrado) as palco:
        antes = palco.entrar(
            tomar(primeira, segunda), parar_em=comeca_com("DELETE FROM push_subsc")
        )
        depois = palco.entrar(tomar(segunda, primeira))
        palco.esperar_bloqueio(depois, antes.pid)
        antes.seguir.set()
        antes.resultado()
        with pytest.raises(DeviceNotFoundError):
            depois.resultado()
    with Session(banco_migrado) as s:
        assert _enderecos(s, primeira) == {aparelhos[segunda.id].endpoint}
        assert _enderecos(s, segunda) == set()


def test_renovar_o_que_nao_e_da_conta_nao_disputa_a_trava_dos_enderecos(
    banco_migrado: Engine, duas_contas: tuple[ContaDeTeste, ContaDeTeste]
) -> None:
    """Com a trava presa por outra transacao, a recusa sai na hora."""
    ana, bia = duas_contas
    with Session(banco_migrado) as s:
        login = entrar(s, bia)
        da_ana = ativar(s, ana)
        s.commit()
    with Session(banco_migrado) as dona, Session(banco_migrado) as s:
        ativar(dona, ana)
        for id_ in (uuid4(), da_ana):
            s.execute(text("SET LOCAL lock_timeout = '500ms'"))
            with pytest.raises(DeviceNotFoundError):
                renovar(s, bia, id_, novo(), login=login)
            s.rollback()


def test_dois_toques_simultaneos_dao_o_mesmo_aparelho(
    banco_migrado: Engine, duas_contas: tuple[ContaDeTeste, ContaDeTeste]
) -> None:
    ana, _ = duas_contas
    aparelho = novo()
    with Session(banco_migrado) as s:
        login = entrar(s, ana)
        s.commit()

    def tocar(s: Session) -> UUID:
        return ativar(s, ana, aparelho, login=login)

    with Palco(banco_migrado) as palco:
        antes = palco.entrar(tocar, parar_em=comeca_com("DELETE FROM push_subsc"))
        depois = palco.entrar(tocar)
        palco.esperar_bloqueio(depois, antes.pid)
        antes.seguir.set()
        assert antes.resultado() == depois.resultado()
    with Session(banco_migrado) as s:
        assert len(linhas(s, ana)) == 1
