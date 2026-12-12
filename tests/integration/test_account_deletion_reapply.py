"""Reaplicar as exclusoes depois de restaurar um backup: uma conta por vez."""

import runpy
import sys
from collections.abc import Iterator
from datetime import datetime, timedelta
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy import Engine, delete, select, update
from sqlalchemy.orm import Session, sessionmaker

from integration.conta_completa import (
    SEGREDO_DE_ABUSO,
    ContaDeTeste,
    conta_gravada,
    contar_linhas,
)
from integration.operacao import config_de_operacao
from integration.palco_da_exclusao import AGORA, antes_de, comeca_com
from kairyaquest.core import database
from kairyaquest.core.config import Settings
from kairyaquest.core.configuracao_de_teste import ConfiguracaoDeTeste
from kairyaquest.modules.operations.domain import NotificationKind
from kairyaquest.modules.operations.models import NotificationEmail
from kairyaquest.modules.operations.notifications import retention_key
from kairyaquest.modules.operations.retention import (
    RetentionSummary,
    run_retention_round,
)
from kairyaquest.modules.privacy.deletion_service import DELETION_RECORD_RETENTION
from kairyaquest.modules.privacy.models import AccountDeletion
from kairyaquest.modules.privacy.reapply import (
    main,
    reapply_deletions,
    restart_retention,
)
from kairyaquest.modules.users.auth_domain import AccountState, EmailIntentionState
from kairyaquest.modules.users.auth_models import (
    AuthSession,
    AuthToken,
    EmailIntention,
    UserCredential,
)
from kairyaquest.modules.users.models import User

Fabrica = sessionmaker[Session]
MODULO = "kairyaquest.modules.privacy.reapply"


# As contas pedem `fabrica` so pela ordem da limpeza (ver `conta_gravada`).
@pytest.fixture
def ana(banco_migrado: Engine, fabrica: Fabrica) -> Iterator[ContaDeTeste]:
    with conta_gravada(banco_migrado, email="ana@example.org", agora=AGORA) as criada:
        yield criada


@pytest.fixture
def bia(banco_migrado: Engine, fabrica: Fabrica) -> Iterator[ContaDeTeste]:
    with conta_gravada(banco_migrado, email="bia@example.org", agora=AGORA) as criada:
        yield criada


@pytest.fixture(autouse=True)
def _sem_registros(banco_migrado: Engine) -> Iterator[None]:
    yield
    with banco_migrado.begin() as conexao:
        conexao.execute(delete(AccountDeletion))


def _registrar(fabrica: Fabrica, conta: UUID, quando: datetime = AGORA) -> None:
    """O registro de uma exclusao feita depois do backup restaurado."""
    with fabrica() as s:
        s.add(
            AccountDeletion(account_id=conta, token_hash=conta.hex, deleted_at=quando)
        )
        s.commit()


def _registros(engine: Engine) -> list[tuple[UUID, str, datetime]]:
    with Session(engine) as s:
        return [
            (r.account_id, r.token_hash, r.deleted_at)
            for r in s.scalars(select(AccountDeletion).order_by("deleted_at"))
        ]


def _reaplicar(fabrica: Fabrica) -> int:
    return reapply_deletions(
        fabrica, abuse_secret=SEGREDO_DE_ABUSO.encode(), clock=lambda: AGORA
    )


def test_apaga_so_a_conta_com_registro_e_repetir_nao_faz_nada(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste, bia: ContaDeTeste
) -> None:
    _registrar(fabrica, ana.account_id)
    antes_da_bia = contar_linhas(banco_migrado, bia)
    assert all(contar_linhas(banco_migrado, ana).values())

    assert _reaplicar(fabrica) == 1

    # Inclui os limites de tentativas, achados pelo e-mail e pelo `account_id`.
    assert set(contar_linhas(banco_migrado, ana).values()) == {0}
    assert contar_linhas(banco_migrado, bia) == antes_da_bia
    assert _reaplicar(fabrica) == 0
    assert contar_linhas(banco_migrado, bia) == antes_da_bia


def test_os_registros_nao_mudam_nem_sao_expurgados(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    vencido = AGORA - DELETION_RECORD_RETENTION - timedelta(days=30)
    _registrar(fabrica, ana.account_id)
    _registrar(fabrica, UUID(int=1), vencido)
    antes = _registros(banco_migrado)
    assert len(antes) == 2

    assert _reaplicar(fabrica) == 1

    assert _registros(banco_migrado) == antes


def test_conta_sem_credencial_tambem_e_apagada(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    with fabrica() as s:
        s.execute(delete(UserCredential).where(UserCredential.user_id == ana.id))
        s.commit()
    _registrar(fabrica, ana.account_id)

    assert _reaplicar(fabrica) == 1

    assert contar_linhas(banco_migrado, ana)["users"] == 0


def test_falha_na_segunda_conta_preserva_a_primeira(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste, bia: ContaDeTeste
) -> None:
    _registrar(fabrica, ana.account_id, AGORA - timedelta(days=2))
    _registrar(fabrica, bia.account_id, AGORA - timedelta(days=1))
    antes_da_bia = contar_linhas(banco_migrado, bia)
    sessoes: list[Session] = []

    def falhar() -> None:
        raise RuntimeError("falha injetada")

    def falha_na_segunda() -> Session:
        sessao = fabrica()
        sessoes.append(sessao)
        if len(sessoes) == 2:
            antes_de(sessao, comeca_com("DELETE FROM users"), falhar)
        return sessao

    with pytest.raises(RuntimeError, match="falha injetada"):
        reapply_deletions(
            falha_na_segunda,
            abuse_secret=SEGREDO_DE_ABUSO.encode(),
            clock=lambda: AGORA,
        )

    assert set(contar_linhas(banco_migrado, ana).values()) == {0}
    assert contar_linhas(banco_migrado, bia) == antes_da_bia
    # Rodar de novo retoma de onde parou.
    assert _reaplicar(fabrica) == 1
    assert set(contar_linhas(banco_migrado, bia).values()) == {0}


def _restaurada(fabrica: Fabrica, conta: ContaDeTeste, *, pendente: bool) -> None:
    """Como um dump antigo devolve a conta: dois avisos aceitos, ou cadastro velho."""
    velho = AGORA - timedelta(days=400)
    with fabrica() as s:
        s.execute(
            update(User)
            .where(User.id == conta.id)
            .values(
                created_at=velho,
                state=(
                    AccountState.PENDING_VERIFICATION
                    if pendente
                    else AccountState.ACTIVE
                ),
            )
        )
        s.execute(
            update(UserCredential)
            .where(UserCredential.user_id == conta.id)
            .values(created_at=velho, updated_at=velho)
        )
        s.execute(delete(AuthSession).where(AuthSession.user_id == conta.id))
        s.execute(delete(AuthToken).where(AuthToken.user_id == conta.id))
        s.execute(delete(EmailIntention).where(EmailIntention.user_id == conta.id))
        if not pendente:
            for kind, dias in (
                (NotificationKind.RETENTION_FIRST, 60),
                (NotificationKind.RETENTION_SECOND, 30),
            ):
                s.add(
                    NotificationEmail(
                        kind=kind,
                        dedupe_key=retention_key(kind, conta.account_id, velho),
                        user_id=conta.id,
                        state=EmailIntentionState.SENT,
                        attempts=1,
                        created_at=AGORA - timedelta(days=dias),
                        available_at=AGORA - timedelta(days=dias),
                        sent_at=AGORA - timedelta(days=dias),
                    )
                )
        s.commit()


def _reter(fabrica: Fabrica, quando: datetime) -> RetentionSummary:
    return run_retention_round(
        fabrica,
        config=config_de_operacao(),
        can_email=True,
        can_erase=True,
        clock=lambda: quando,
    )


def test_depois_de_restaurar_os_avisos_recomecam(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    """Quem voltou a usar o app depois do dump reaparece como abandonado."""
    _restaurada(fabrica, ana, pendente=False)
    restart_retention(fabrica, clock=lambda: AGORA)
    with fabrica() as s:
        # O aviso da opiniao da fixture nao e de inatividade, e fica.
        assert s.scalars(
            select(NotificationEmail.kind).where(NotificationEmail.user_id == ana.id)
        ).all() == [NotificationKind.FEEDBACK]
    assert _reter(fabrica, AGORA) == RetentionSummary(first_notices=1)


def test_depois_de_restaurar_o_cadastro_pendente_ganha_sete_dias(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    """Quem confirmou depois do dump volta como pendente antigo."""
    _restaurada(fabrica, ana, pendente=True)
    restart_retention(fabrica, clock=lambda: AGORA)
    limite = AGORA + timedelta(days=7)
    assert _reter(fabrica, limite - timedelta(seconds=1)) == RetentionSummary()
    assert _reter(fabrica, limite) == RetentionSummary(unconfirmed_erased=1)


def test_conta_confirmada_mantem_a_data_de_criacao(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    _restaurada(fabrica, ana, pendente=False)
    restart_retention(fabrica, clock=lambda: AGORA)
    with fabrica() as s:
        assert s.get_one(User, ana.id).created_at == AGORA - timedelta(days=400)


@pytest.fixture
def ambiente_de_producao(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    configuracao_de_teste: ConfiguracaoDeTeste,
) -> None:
    """O comando do runbook le so o ambiente; aqui, apontado para o banco de teste."""
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv(
        "KAIRYAQUEST_DATABASE_URL", configuracao_de_teste.test_database_url
    )
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", SEGREDO_DE_ABUSO)
    # A engine do processo volta a ser a de antes no fim do teste.
    monkeypatch.setattr(database, "_engine", None)


@pytest.mark.usefixtures("ambiente_de_producao")
def test_o_comando_imprime_so_a_quantidade(
    fabrica: Fabrica,
    banco_migrado: Engine,
    ana: ContaDeTeste,
    bia: ContaDeTeste,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    _registrar(fabrica, ana.account_id)
    _restaurada(fabrica, bia, pendente=False)
    caplog.set_level("DEBUG", logger="kairyaquest")
    # `python -m` parte de um processo em que o modulo ainda nao foi importado.
    monkeypatch.delitem(sys.modules, MODULO)

    with pytest.raises(SystemExit) as fim:
        runpy.run_module(MODULO, run_name="__main__")

    assert fim.value.code == 0
    saida = capsys.readouterr()
    assert saida.out == "1\n"
    assert saida.err == ""
    assert ana.email not in caplog.text
    assert set(contar_linhas(banco_migrado, ana).values()) == {0}
    with fabrica() as s:
        assert s.scalars(select(NotificationEmail.kind)).all() == [
            NotificationKind.FEEDBACK
        ]
    assert database._engine is None


@pytest.mark.usefixtures("ambiente_de_producao")
def test_sem_o_segredo_o_comando_recusa_e_nao_apaga(
    fabrica: Fabrica,
    banco_migrado: Engine,
    ana: ContaDeTeste,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Sem ele, os limites do aluno nao seriam achados e sobrariam em silencio."""
    _registrar(fabrica, ana.account_id)
    antes = contar_linhas(banco_migrado, ana)
    monkeypatch.delenv("KAIRYAQUEST_AUTH_ABUSE_SECRET")
    assert Settings().auth_abuse_secret is None

    assert main() == 1

    saida = capsys.readouterr()
    assert saida.out == ""
    assert "KAIRYAQUEST_AUTH_ABUSE_SECRET" in saida.err
    assert contar_linhas(banco_migrado, ana) == antes


@pytest.mark.usefixtures("ambiente_de_producao")
def test_falha_no_comando_sai_com_erro_sem_quantidade_e_sem_segredo(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """Quem opera nao pode confundir uma falha com "nada a reaplicar"."""

    def quebrar(*_args: object, **_kwargs: object) -> int:
        database.get_engine()
        raise RuntimeError("banco fora")

    monkeypatch.setattr(sys.modules[MODULO], "reapply_deletions", quebrar)
    with pytest.raises(RuntimeError, match="banco fora"):
        main()

    saida = capsys.readouterr()
    assert saida.out == ""
    assert SEGREDO_DE_ABUSO not in saida.err
    assert database._engine is None
