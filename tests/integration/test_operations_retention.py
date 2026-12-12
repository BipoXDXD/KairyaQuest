"""Conta abandonada: dois avisos aceitos, prazo minimo e nova conferencia ao apagar."""

import logging
from collections.abc import Callable, Iterator
from contextlib import ExitStack
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, delete, func, select, update
from sqlalchemy.orm import Session, sessionmaker

from integration.authenticated_client import PASSWORD
from integration.conta_completa import (
    SEGREDO_DE_ABUSO,
    ContaDeTeste,
    conta_gravada,
    contar_linhas,
)
from integration.operacao import Remetente, config_de_operacao, em, limpar_operacao
from integration.palco_da_exclusao import Palco, comeca_com, confirmar
from kairyaquest.core.config import ConfiguracaoDeOperacao
from kairyaquest.modules.operations import retention
from kairyaquest.modules.operations.domain import NotificationKind
from kairyaquest.modules.operations.models import NotificationEmail
from kairyaquest.modules.operations.notifications import (
    dispatch_next_notification,
    last_access,
    retention_key,
)
from kairyaquest.modules.operations.retention import (
    MAX_FIRST_NOTICES_PER_ROUND,
    RetentionSummary,
    erase_if_still_inactive,
    erase_if_still_unconfirmed,
    run_retention_round,
)
from kairyaquest.modules.privacy import deletion_service
from kairyaquest.modules.privacy.models import AccountDeletion
from kairyaquest.modules.users.auth_crypto import token_digest
from kairyaquest.modules.users.auth_domain import (
    AccountState,
    AuthTokenPurpose,
    EmailIntentionState,
)
from kairyaquest.modules.users.auth_errors import (
    AuthenticationRequiredError,
    InvalidAuthTokenError,
)
from kairyaquest.modules.users.auth_models import (
    AuthSession,
    EmailIntention,
    UserCredential,
)
from kairyaquest.modules.users.auth_service import (
    confirm_email,
    issue_token,
    reset_password,
)
from kairyaquest.modules.users.auth_sessions import authenticate_session, create_session
from kairyaquest.modules.users.email_delivery import DeliveryState, DispatchResult
from kairyaquest.modules.users.models import User

Fabrica = sessionmaker[Session]
PRIMEIRO = NotificationKind.RETENTION_FIRST
SEGUNDO = NotificationKind.RETENTION_SECOND
ACESSO = em("2026-01-01T12:00:00Z")
CHAVE = SEGREDO_DE_ABUSO.encode()


def _um_acesso(user_id: int, quando: datetime) -> AuthSession:
    return AuthSession(
        user_id=user_id,
        auth_secret_hash=uuid4().hex,
        revocation_secret_hash=uuid4().hex,
        credential_generation=1,
        created_at=quando,
        last_seen_at=quando,
        idle_expires_at=quando + timedelta(days=7),
        expires_at=quando + timedelta(days=30),
    )


class Cena:
    """Uma conta, um relogio que o teste move e um servico de e-mail falso."""

    def __init__(self, engine: Engine, fabrica: Fabrica, conta: ContaDeTeste) -> None:
        self._engine = engine
        self._fabrica = fabrica
        self.conta = conta
        self.agora = ACESSO
        self.remetente = Remetente()

    def ultimo_acesso(self, quando: str) -> None:
        with self._fabrica() as s:
            s.execute(delete(AuthSession).where(AuthSession.user_id == self.conta.id))
            s.add(_um_acesso(self.conta.id, em(quando)))
            s.commit()

    def entrar(self) -> None:
        with self._fabrica() as s:
            create_session(
                s,
                email=self.conta.email,
                password=PASSWORD,
                config=config_de_operacao(),
                clock=lambda: self.agora,
            )
            s.commit()

    def rodar(
        self,
        *,
        config: ConfiguracaoDeOperacao | None = None,
        can_email: bool = True,
        can_erase: bool = True,
    ) -> RetentionSummary:
        return run_retention_round(
            self._fabrica,
            config=config or config_de_operacao(),
            can_email=can_email,
            can_erase=can_erase,
            clock=lambda: self.agora,
        )

    def rodar_em(self, quando: str) -> RetentionSummary:
        self.agora = em(quando)
        return self.rodar()

    def despachar(self) -> DispatchResult:
        return dispatch_next_notification(
            self._fabrica,
            self.remetente,
            config=config_de_operacao(),
            clock=lambda: self.agora,
        )

    def aceitar(self) -> None:
        assert self.despachar() is DispatchResult.SENT

    def avancar_dia_a_dia(self, dias: int) -> None:
        """Como em producao: uma rodada por dia, e o envio logo depois."""
        for _ in range(dias):
            self.agora += timedelta(days=1)
            self.rodar()
            self.despachar()

    def com_os_dois_avisos_aceitos(self) -> None:
        self.rodar_em("2026-12-02T12:00:00Z")
        self.aceitar()
        self.rodar_em("2026-12-25T12:00:00Z")
        self.aceitar()

    def avisos(self) -> list[tuple[NotificationKind, EmailIntentionState]]:
        with self._fabrica() as s:
            return [
                (kind, state)
                for kind, state in s.execute(
                    select(NotificationEmail.kind, NotificationEmail.state)
                    .where(NotificationEmail.user_id == self.conta.id)
                    .order_by(NotificationEmail.created_at)
                )
            ]

    def avisos_do_periodo_atual(self) -> list[NotificationKind]:
        with self._fabrica() as s:
            acesso = last_access(s, self.conta.id)
            assert acesso is not None
            return [
                kind
                for kind in (PRIMEIRO, SEGUNDO)
                if s.scalar(
                    select(NotificationEmail.id).where(
                        NotificationEmail.dedupe_key
                        == retention_key(kind, self.conta.account_id, acesso)
                    )
                )
            ]

    def existe(self) -> bool:
        linhas = contar_linhas(self._engine, self.conta)
        if linhas["users"] == 0:
            assert set(linhas.values()) == {0}, linhas
        return linhas["users"] == 1

    def registro_de_exclusao(self) -> str | None:
        with self._fabrica() as s:
            return s.scalar(
                select(AccountDeletion.token_hash).where(
                    AccountDeletion.account_id == self.conta.account_id
                )
            )


@pytest.fixture(autouse=True)
def _limpa(banco_migrado: Engine) -> Iterator[None]:
    limpar_operacao(banco_migrado)
    yield
    limpar_operacao(banco_migrado)


Contas = Callable[..., ContaDeTeste]


@pytest.fixture
def contas(banco_migrado: Engine, fabrica: Fabrica) -> Iterator[Contas]:
    with ExitStack() as pilha:

        def criar(nome: str, quando: datetime, **opcoes: Any) -> ContaDeTeste:
            return pilha.enter_context(
                conta_gravada(
                    banco_migrado,
                    email=f"{nome}@example.org",
                    agora=quando,
                    **{"completa": False, **opcoes},
                )
            )

        yield criar


@pytest.fixture
def cena(banco_migrado: Engine, fabrica: Fabrica, contas: Contas) -> Cena:
    """A conta tem uma linha em cada tabela do aluno, menos avisos e opinioes: a
    fila do teste comeca vazia."""
    conta = contas("ana", ACESSO, completa=True)
    with fabrica() as s:
        s.execute(delete(NotificationEmail))
        s.commit()
    return Cena(banco_migrado, fabrica, conta)


def test_caminho_inteiro(cena: Cena, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    cena.ultimo_acesso("2026-01-01T12:00:00Z")
    cena.rodar_em("2026-12-01")
    assert cena.avisos() == []
    cena.rodar_em("2026-12-02T12:00:00Z")
    cena.aceitar()
    cena.rodar_em("2026-12-25T11:59:59Z")
    assert cena.avisos_do_periodo_atual() == [PRIMEIRO]
    cena.rodar_em("2026-12-25T12:00:00Z")
    cena.aceitar()
    # O e-mail diz "ate 1 de janeiro": 23:59 desse dia, em Sao Paulo, ainda vale.
    cena.rodar_em("2027-01-02T02:59:59Z")
    assert cena.existe()
    resumo = cena.rodar_em("2027-01-02T03:00:00Z")
    assert resumo == RetentionSummary(erased=1)
    assert not cena.existe()
    assert cena.registro_de_exclusao() == f"inactive:{cena.conta.account_id}"
    assert [m.subject.rpartition(" em ")[2] for m in cena.remetente.mensagens] == [
        "1 de janeiro de 2027"
    ] * 2
    apagadas = [
        r.__dict__["account_id"]
        for r in caplog.records
        if r.__dict__.get("event") == "account_deleted"
    ]
    assert apagadas == [cena.conta.account_id]
    assert cena.conta.email not in caplog.text


def test_rodada_repetida_nao_duplica_avisos(cena: Cena) -> None:
    for _ in range(3):
        cena.rodar_em("2026-12-02T12:00:00Z")
    assert cena.avisos() == [(PRIMEIRO, EmailIntentionState.PENDING)]
    cena.aceitar()
    for _ in range(3):
        cena.rodar_em("2026-12-25T12:00:00Z")
    assert cena.avisos() == [
        (PRIMEIRO, EmailIntentionState.SENT),
        (SEGUNDO, EmailIntentionState.PENDING),
    ]


def test_voltar_entre_os_avisos_recomeca(cena: Cena) -> None:
    cena.com_os_dois_avisos_aceitos()
    cena.entrar()
    cena.avancar_dia_a_dia(40)
    assert cena.existe() and cena.avisos_do_periodo_atual() == []
    # Um novo abandono exige avisos novos.
    cena.avancar_dia_a_dia(335 - 40)
    assert cena.avisos_do_periodo_atual() == [PRIMEIRO]
    assert cena.existe()


def test_segundo_aviso_ainda_na_fila_nao_apaga(cena: Cena) -> None:
    cena.rodar_em("2026-12-02T12:00:00Z")
    cena.aceitar()
    cena.rodar_em("2026-12-25T12:00:00Z")
    for _ in range(60):
        cena.agora += timedelta(days=1)
        assert cena.rodar() == RetentionSummary()
    assert cena.existe()


def test_primeiro_aviso_recusado_segura_tudo_e_so_volta_em_sete_dias(
    cena: Cena,
) -> None:
    cena.remetente = Remetente(DeliveryState.PERMANENT_FAILURE)
    cena.rodar_em("2026-12-02T12:00:00Z")
    assert cena.despachar() is DispatchResult.FAILED
    falhou = [(PRIMEIRO, EmailIntentionState.FAILED)]
    assert cena.rodar_em("2026-12-09T11:59:59Z") == RetentionSummary()
    assert cena.avisos() == falhou
    assert cena.rodar_em("2026-12-09T12:00:00Z") == RetentionSummary(retried=1)
    assert cena.avisos() == [(PRIMEIRO, EmailIntentionState.PENDING)]
    assert cena.despachar() is DispatchResult.FAILED

    cena.avancar_dia_a_dia(63)
    assert cena.avisos() == falhou
    assert len(cena.remetente.mensagens) == 2 + 9
    assert cena.existe()
    # Quando o servico enfim aceita, o prazo comeca do zero.
    cena.remetente = Remetente()
    cena.avancar_dia_a_dia(7)
    assert len(cena.remetente.mensagens) == 1
    cena.avancar_dia_a_dia(30)
    assert cena.existe()
    cena.avancar_dia_a_dia(1)
    assert not cena.existe()


def test_segundo_aviso_que_falha_tambem_segura(cena: Cena) -> None:
    cena.rodar_em("2026-12-02T12:00:00Z")
    cena.aceitar()
    cena.remetente = Remetente(DeliveryState.PERMANENT_FAILURE)
    cena.rodar_em("2026-12-25T12:00:00Z")
    cena.despachar()
    cena.avancar_dia_a_dia(30)
    assert cena.existe()
    assert cena.avisos()[1] == (SEGUNDO, EmailIntentionState.FAILED)


def test_sem_permissao_de_apagar_os_avisos_saem_e_ninguem_some(
    cena: Cena, contas: Contas, fabrica: Fabrica
) -> None:
    cena.com_os_dois_avisos_aceitos()
    contas("bia", ACESSO)
    pendente = _pendente(contas, fabrica)
    cena.agora = em("2027-02-01T12:00:00Z")
    assert cena.rodar(can_erase=False) == RetentionSummary(first_notices=1)
    assert cena.existe()
    assert _estado(fabrica, pendente) is AccountState.PENDING_VERIFICATION
    assert cena.rodar() == RetentionSummary(erased=1, unconfirmed_erased=1)


def test_redefinir_a_senha_conta_como_atividade(cena: Cena, fabrica: Fabrica) -> None:
    """Quem redefiniu e ainda nao entrou esta tentando voltar."""
    cena.com_os_dois_avisos_aceitos()
    cena.agora = em("2027-01-01T12:00:00Z")
    with fabrica() as s:
        token = issue_token(
            s,
            user_id=cena.conta.id,
            purpose=AuthTokenPurpose.PASSWORD_RESET,
            credential_generation=1,
            clock=lambda: cena.agora,
        )
        assert token is not None
        reset_password(
            s, token=token, password="OutraSenhaForte!2", clock=lambda: cena.agora
        )
        s.commit()
    cena.avancar_dia_a_dia(40)
    assert cena.existe() and cena.avisos_do_periodo_atual() == []


def test_aviso_aceito_com_atraso_atrasa_a_exclusao(cena: Cena) -> None:
    cena.rodar_em("2026-12-02T12:00:00Z")
    cena.agora = em("2026-12-07T12:00:00Z")
    cena.aceitar()
    assert cena.remetente.mensagens[0].subject.endswith("6 de janeiro de 2027")
    cena.rodar_em("2026-12-29T12:00:00Z")
    assert cena.avisos_do_periodo_atual() == [PRIMEIRO]
    cena.rodar_em("2026-12-30T12:00:00Z")
    cena.agora = em("2027-01-04T12:00:00Z")
    cena.aceitar()
    assert cena.remetente.mensagens[1].subject.endswith("11 de janeiro de 2027")
    cena.rodar_em("2027-01-12T02:59:59Z")
    assert cena.existe()
    cena.rodar_em("2027-01-12T03:00:00Z")
    assert not cena.existe()


def test_estreia_avisa_antes_e_so_apaga_trinta_dias_depois(cena: Cena) -> None:
    cena.agora = ACESSO + timedelta(days=400)
    assert cena.rodar() == RetentionSummary(first_notices=1)
    cena.aceitar()
    cena.avancar_dia_a_dia(30)
    assert cena.existe()
    cena.avancar_dia_a_dia(1)
    assert not cena.existe()


def test_conta_so_com_google_recebe_os_dois_avisos(
    cena: Cena, fabrica: Fabrica
) -> None:
    with fabrica() as s:
        s.execute(
            update(UserCredential)
            .where(UserCredential.user_id == cena.conta.id)
            .values(password_hash=None)
        )
        s.commit()
    cena.com_os_dois_avisos_aceitos()
    assert [m.recipient for m in cena.remetente.mensagens] == [cena.conta.email] * 2
    cena.rodar_em("2027-01-02T12:00:00Z")
    assert not cena.existe()


def test_sem_sessao_vale_a_criacao_da_conta(
    banco_migrado: Engine, fabrica: Fabrica, contas: Contas
) -> None:
    cena = Cena(banco_migrado, fabrica, contas("bia", em("2026-02-01T12:00:00Z")))
    cena.agora = em("2026-02-01T12:00:00Z") + timedelta(days=335, seconds=-1)
    assert cena.rodar() == RetentionSummary()
    cena.agora += timedelta(seconds=1)
    assert cena.rodar() == RetentionSummary(first_notices=1)


@pytest.mark.parametrize("estado", [AccountState.LEGACY, AccountState.DISABLED])
def test_legada_e_desativada_ficam_fora(
    cena: Cena, fabrica: Fabrica, estado: AccountState
) -> None:
    cena.com_os_dois_avisos_aceitos()
    with fabrica() as s:
        s.execute(update(User).where(User.id == cena.conta.id).values(state=estado))
        s.commit()
    cena.agora = ACESSO + timedelta(days=800)
    assert cena.rodar() == RetentionSummary()
    with fabrica() as s:
        assert (
            erase_if_still_inactive(
                s, cena.conta.id, abuse_secret=CHAVE, clock=lambda: cena.agora
            )
            is None
        )
    assert cena.existe()


def test_aviso_cancelado_com_a_conta_desativada_volta_quando_ela_reativa(
    cena: Cena, fabrica: Fabrica
) -> None:
    def mudar(estado: AccountState) -> None:
        with fabrica() as s:
            s.execute(update(User).where(User.id == cena.conta.id).values(state=estado))
            s.commit()

    cena.rodar_em("2026-12-02T12:00:00Z")
    mudar(AccountState.DISABLED)
    assert cena.despachar() is DispatchResult.EXPIRED
    mudar(AccountState.ACTIVE)
    cena.rodar_em("2026-12-09T12:00:00Z")
    assert cena.avisos() == [(PRIMEIRO, EmailIntentionState.PENDING)]


@pytest.mark.parametrize(
    ("troca", "can_email"),
    [
        ({}, False),
        ({"retention_enabled": False}, True),
        ({"auth_abuse_secret": None}, True),
    ],
    ids=["sem-email", "retencao-desligada", "sem-segredo"],
)
def test_desligado_nao_avisa_nem_apaga(
    cena: Cena, contas: Contas, fabrica: Fabrica, troca: dict[str, Any], can_email: bool
) -> None:
    cena.com_os_dois_avisos_aceitos()
    contas("bia", ACESSO)
    pendente = _pendente(contas, fabrica)
    antes = cena.avisos()
    cena.agora = ACESSO + timedelta(days=800)
    config = config_de_operacao(**troca)
    assert cena.rodar(config=config, can_email=can_email) == RetentionSummary()
    assert cena.existe() and cena.avisos() == antes
    assert _estado(fabrica, pendente) is AccountState.PENDING_VERIFICATION


def test_vinte_primeiros_avisos_por_rodada_dos_mais_antigos(
    contas: Contas, fabrica: Fabrica
) -> None:
    criadas = [contas(f"aluno{n}", ACESSO - timedelta(days=n)) for n in range(25)]
    agora = ACESSO + timedelta(days=335)

    def rodar() -> RetentionSummary:
        return run_retention_round(
            fabrica,
            config=config_de_operacao(),
            can_email=True,
            can_erase=True,
            clock=lambda: agora,
        )

    assert rodar() == RetentionSummary(first_notices=MAX_FIRST_NOTICES_PER_ROUND)
    with fabrica() as s:
        avisadas = set(s.scalars(select(NotificationEmail.user_id)))
    assert avisadas == {c.id for c in criadas[5:]}
    assert rodar() == RetentionSummary(first_notices=5)


def test_falha_em_uma_conta_nao_impede_a_proxima(
    cena: Cena,
    contas: Contas,
    fabrica: Fabrica,
    banco_migrado: Engine,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    bia = contas("bia", ACESSO + timedelta(hours=1))
    cena.rodar_em("2026-12-03T12:00:00Z")
    cena.aceitar()
    cena.aceitar()
    cena.rodar_em("2026-12-26T12:00:00Z")
    cena.aceitar()
    cena.aceitar()
    de_verdade = deletion_service.erase_account

    def quebrar_na_ana(session: Session, *, user_id: int, **resto: Any) -> None:
        de_verdade(session, user_id=user_id, **resto)
        if user_id == cena.conta.id:
            raise RuntimeError(f"CANARIO {cena.conta.email}")

    monkeypatch.setattr(retention, "erase_account", quebrar_na_ana)
    assert cena.rodar_em("2027-01-03T12:00:00Z") == RetentionSummary(erased=1)
    assert cena.existe() and cena.registro_de_exclusao() is None
    assert contar_linhas(banco_migrado, bia)["users"] == 0
    (falha,) = [
        r for r in caplog.records if r.__dict__.get("event") == "retention_failed"
    ]
    assert falha.__dict__["error_type"] == "RuntimeError"
    assert "CANARIO" not in caplog.text and cena.conta.email not in caplog.text


def test_quem_entra_entre_a_lista_e_a_vez_dela_nao_e_avisada(
    cena: Cena, fabrica: Fabrica
) -> None:
    cena.agora = em("2026-12-02T12:00:00Z")
    abertas = 0

    def abrir() -> Session:
        nonlocal abertas
        abertas += 1
        if abertas == 2:
            cena.entrar()
        return fabrica()

    resumo = run_retention_round(
        abrir,
        config=config_de_operacao(),
        can_email=True,
        can_erase=True,
        clock=lambda: cena.agora,
    )
    assert abertas == 2
    assert resumo == RetentionSummary()
    assert cena.avisos() == []


def test_entrada_que_chega_primeiro_mantem_a_conta(
    cena: Cena, banco_migrado: Engine
) -> None:
    cena.com_os_dois_avisos_aceitos()
    agora = em("2027-01-02T12:00:00Z")
    with Palco(banco_migrado) as palco:
        entrada = palco.entrar(
            lambda s: _entrar(s, cena, agora),
            parar_em=comeca_com("INSERT INTO auth_sessions"),
        )
        exclusao = palco.entrar(lambda s: _apagar(s, cena, agora))
        palco.esperar_bloqueio(exclusao, entrada.pid)
        entrada.seguir.set()
        entrada.resultado()
        assert exclusao.resultado() is None
    assert cena.existe() and cena.registro_de_exclusao() is None


def test_entrada_que_chega_depois_recebe_401_e_a_conta_some_inteira(
    cena: Cena, banco_migrado: Engine
) -> None:
    cena.com_os_dois_avisos_aceitos()
    agora = em("2027-01-02T12:00:00Z")
    with Palco(banco_migrado) as palco:
        exclusao = palco.entrar(
            lambda s: _apagar(s, cena, agora),
            parar_em=comeca_com("DELETE FROM flashcard_suggestions"),
        )
        entrada = palco.entrar(lambda s: _entrar(s, cena, agora))
        palco.esperar_bloqueio(entrada, exclusao.pid)
        exclusao.seguir.set()
        assert exclusao.resultado() == cena.conta.account_id
        with pytest.raises(AuthenticationRequiredError):
            entrada.resultado()
    assert not cena.existe()


def _usar(s: Session, raw: str, agora: datetime) -> None:
    authenticate_session(
        s,
        raw=raw,
        expected_session_id=None,
        config=config_de_operacao(),
        clock=lambda: agora,
    )


def _com_sessao_aberta(cena: Cena, fabrica: Fabrica) -> str:
    """Uma sessao que o servidor ainda aceita, com o ultimo uso ha um ano.

    Os prazos reais venceriam antes; so a trava pode decidir a corrida."""
    raw = "segredo-da-sessao"
    with fabrica() as s:
        s.execute(
            update(AuthSession)
            .where(AuthSession.user_id == cena.conta.id)
            .values(
                auth_secret_hash=token_digest(raw),
                revoked_at=None,
                idle_expires_at=em("2028-01-01"),
                expires_at=em("2028-01-01"),
            )
        )
        s.commit()
    return raw


def test_uso_da_sessao_que_chega_primeiro_mantem_a_conta(
    cena: Cena, banco_migrado: Engine, fabrica: Fabrica
) -> None:
    cena.ultimo_acesso("2026-01-01T12:00:00Z")
    raw = _com_sessao_aberta(cena, fabrica)
    cena.com_os_dois_avisos_aceitos()
    agora = em("2027-01-02T12:00:00Z")
    with Palco(banco_migrado) as palco:
        uso = palco.entrar(
            lambda s: _usar(s, raw, agora),
            parar_em=comeca_com("UPDATE auth_sessions"),
        )
        exclusao = palco.entrar(lambda s: _apagar(s, cena, agora))
        palco.esperar_bloqueio(exclusao, uso.pid)
        uso.seguir.set()
        uso.resultado()
        assert exclusao.resultado() is None
    assert cena.existe()


def test_uso_da_sessao_que_chega_depois_recebe_401(
    cena: Cena, banco_migrado: Engine, fabrica: Fabrica
) -> None:
    cena.ultimo_acesso("2026-01-01T12:00:00Z")
    raw = _com_sessao_aberta(cena, fabrica)
    cena.com_os_dois_avisos_aceitos()
    agora = em("2027-01-02T12:00:00Z")
    with Palco(banco_migrado) as palco:
        exclusao = palco.entrar(
            lambda s: _apagar(s, cena, agora),
            parar_em=comeca_com("DELETE FROM flashcard_suggestions"),
        )
        uso = palco.entrar(lambda s: _usar(s, raw, agora))
        palco.esperar_bloqueio(uso, exclusao.pid)
        exclusao.seguir.set()
        assert exclusao.resultado() == cena.conta.account_id
        with pytest.raises(AuthenticationRequiredError):
            uso.resultado()
    assert not cena.existe()


@pytest.mark.parametrize("primeiro", ["manual", "retencao"])
def test_exclusao_pedida_pelo_aluno_junto_com_a_retencao(
    cena: Cena, banco_migrado: Engine, fabrica: Fabrica, primeiro: str
) -> None:
    """Uma apaga e a outra nao acha a conta: um registro so, sem deadlock."""
    cena.com_os_dois_avisos_aceitos()
    agora = em("2027-01-02T12:00:00Z")
    with fabrica() as s:
        token = issue_token(
            s,
            user_id=cena.conta.id,
            purpose=AuthTokenPurpose.ACCOUNT_DELETION,
            credential_generation=1,
            clock=lambda: agora,
        )
        s.commit()
    assert token is not None

    def manual(s: Session) -> UUID:
        return confirmar(s, token, clock=lambda: agora)

    def retencao(s: Session) -> UUID | None:
        return _apagar(s, cena, agora)

    na_frente, atras = (
        (manual, retencao) if primeiro == "manual" else (retencao, manual)
    )
    with Palco(banco_migrado) as palco:
        dono = palco.entrar(
            na_frente, parar_em=comeca_com("DELETE FROM flashcard_suggestions")
        )
        outro = palco.entrar(atras)
        palco.esperar_bloqueio(outro, dono.pid)
        dono.seguir.set()
        assert dono.resultado() == cena.conta.account_id
        if primeiro == "manual":
            assert outro.resultado() is None
        else:
            with pytest.raises(InvalidAuthTokenError):
                outro.resultado()
    assert not cena.existe()
    registro = cena.registro_de_exclusao()
    assert registro is not None
    assert registro.startswith("inactive:") is (primeiro == "retencao")


def _entrar(s: Session, cena: Cena, agora: datetime) -> None:
    create_session(
        s,
        email=cena.conta.email,
        password=PASSWORD,
        config=config_de_operacao(),
        clock=lambda: agora,
    )


def _apagar(s: Session, cena: Cena, agora: datetime) -> UUID | None:
    return erase_if_still_inactive(
        s, cena.conta.id, abuse_secret=CHAVE, clock=lambda: agora
    )


def test_conta_que_ja_sumiu_nao_e_apagada_de_novo(fabrica: Fabrica) -> None:
    with fabrica() as s:
        for apagar in (erase_if_still_inactive, erase_if_still_unconfirmed):
            assert (
                apagar(s, 2**31 - 1, abuse_secret=CHAVE, clock=lambda: ACESSO) is None
            )


def _pendente(contas: Contas, fabrica: Fabrica) -> ContaDeTeste:
    """Cadastro feito em `ACESSO` e nunca confirmado."""
    conta = contas("pendente", ACESSO)
    with fabrica() as s:
        s.execute(
            update(User)
            .where(User.id == conta.id)
            .values(state=AccountState.PENDING_VERIFICATION)
        )
        s.execute(
            update(UserCredential)
            .where(UserCredential.user_id == conta.id)
            .values(email_verified_at=None)
        )
        s.commit()
    return conta


def _estado(fabrica: Fabrica, conta: ContaDeTeste) -> AccountState | None:
    with fabrica() as s:
        return s.scalar(select(User.state).where(User.id == conta.id))


def _rodar(fabrica: Fabrica, agora: datetime) -> RetentionSummary:
    return run_retention_round(
        fabrica,
        config=config_de_operacao(),
        can_email=True,
        can_erase=True,
        clock=lambda: agora,
    )


def test_cadastro_nao_confirmado_sai_em_sete_dias_sem_aviso(
    contas: Contas, fabrica: Fabrica, banco_migrado: Engine
) -> None:
    conta = _pendente(contas, fabrica)
    limite = ACESSO + timedelta(days=7)
    assert _rodar(fabrica, limite - timedelta(seconds=1)) == RetentionSummary()
    assert _rodar(fabrica, limite) == RetentionSummary(unconfirmed_erased=1)
    assert set(contar_linhas(banco_migrado, conta).values()) == {0}
    with fabrica() as s:
        assert s.scalars(select(AccountDeletion.token_hash)).all() == [
            f"unconfirmed:{conta.account_id}"
        ]
        assert s.scalar(select(func.count()).select_from(NotificationEmail)) == 0


def _link(s: Session, conta: ContaDeTeste, agora: datetime) -> str:
    token = issue_token(
        s,
        user_id=conta.id,
        purpose=AuthTokenPurpose.EMAIL_VERIFICATION,
        credential_generation=1,
        clock=lambda: agora,
    )
    assert token is not None
    return token


def _confirmacao_na_fila(s: Session, conta: ContaDeTeste, agora: datetime) -> None:
    s.add(
        EmailIntention(
            user_id=conta.id,
            purpose=AuthTokenPurpose.EMAIL_VERIFICATION,
            credential_generation=1,
            state=EmailIntentionState.PENDING,
            created_at=agora,
            expires_at=agora + timedelta(hours=24),
            available_at=agora,
            attempts=0,
        )
    )


@pytest.mark.parametrize("pedir", [_link, _confirmacao_na_fila])
def test_confirmacao_ainda_valida_segura_o_cadastro(
    contas: Contas,
    fabrica: Fabrica,
    pedir: Callable[[Session, ContaDeTeste, datetime], object],
) -> None:
    conta = _pendente(contas, fabrica)
    pedido = ACESSO + timedelta(days=6, hours=12)
    with fabrica() as s:
        pedir(s, conta, pedido)
        s.commit()
    assert _rodar(fabrica, ACESSO + timedelta(days=7)) == RetentionSummary()
    assert _estado(fabrica, conta) is AccountState.PENDING_VERIFICATION
    vencido = pedido + timedelta(hours=24)
    assert _rodar(fabrica, vencido) == RetentionSummary(unconfirmed_erased=1)


def test_cadastro_confirmado_no_meio_da_rodada_fica(
    contas: Contas, fabrica: Fabrica, banco_migrado: Engine
) -> None:
    conta = _pendente(contas, fabrica)
    agora = ACESSO + timedelta(days=8)
    with fabrica() as s:
        link = _link(s, conta, agora)
        s.commit()
    with Palco(banco_migrado) as palco:
        confirmacao = palco.entrar(
            lambda s: confirm_email(s, token=link, clock=lambda: agora),
            parar_em=comeca_com("UPDATE user"),
        )
        exclusao = palco.entrar(
            lambda s: erase_if_still_unconfirmed(
                s,
                conta.id,
                abuse_secret=CHAVE,
                # O link ja teria vencido: so a confirmacao segura a conta.
                clock=lambda: agora + timedelta(days=2),
            )
        )
        palco.esperar_bloqueio(exclusao, confirmacao.pid)
        confirmacao.seguir.set()
        confirmacao.resultado()
        assert exclusao.resultado() is None
    assert _estado(fabrica, conta) is AccountState.ACTIVE


def test_os_prazos_sao_os_do_design() -> None:
    assert timedelta(days=335) == retention.FIRST_NOTICE_AFTER
    assert timedelta(days=365) == retention.INACTIVE_AFTER
    assert timedelta(days=7) == retention.UNCONFIRMED_AFTER
