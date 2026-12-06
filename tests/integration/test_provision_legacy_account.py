"""Provisionamento operacional associa somente o dono explícito ao legado."""

import importlib.util
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import ModuleType

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.missions.service import concluir_missao, criar_missao
from kairyaquest.modules.progression.models import XpEntry
from kairyaquest.modules.users.auth_crypto import verify_password
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import (
    AuthSession,
    EmailIntention,
    UserCredential,
)
from kairyaquest.modules.users.auth_service import register_account
from kairyaquest.modules.users.models import User

NOW = datetime(2026, 12, 5, 12, tzinfo=UTC)
PASSWORD = "senha longa exclusiva do dono legado"


@pytest.fixture
def provision() -> ModuleType:
    path = Path(__file__).resolve().parents[2] / "scripts/provision_legacy_account.py"
    spec = importlib.util.spec_from_file_location("provision_legacy_account", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_associa_credencial_verificada_sem_mover_historico(
    session: Session, provision: ModuleType
) -> None:
    user = session.get(User, 1)
    assert user is not None
    original = (
        user.id,
        user.account_id,
        user.display_name,
        user.locale,
        user.created_at,
    )
    mission = criar_missao(
        session,
        user_id=1,
        instructions="Histórico legado",
        completion_criterion="Resumo",
        difficulty=2,
        estimated_minutes=30,
        deadline=NOW + timedelta(days=1),
    )
    concluir_missao(session, 1, mission.id, "legacy-complete", clock=lambda: NOW)
    xp = list(session.execute(select(XpEntry.id, XpEntry.user_id, XpEntry.amount)))
    provision.provision_legacy_account(
        session,
        user_id=1,
        email="Dono@EXAMPLE.ORG",
        password=PASSWORD,
        clock=lambda: NOW,
    )
    session.flush()
    credential = session.get(UserCredential, 1)
    assert credential is not None
    assert credential.canonical_email == "dono@example.org"
    assert credential.delivery_email == "Dono@example.org"
    assert verify_password(PASSWORD, credential.password_hash)
    assert credential.email_verified_at == NOW
    assert user.state == AccountState.ACTIVE
    assert (
        user.id,
        user.account_id,
        user.display_name,
        user.locale,
        user.created_at,
    ) == original
    assert session.scalar(select(Mission.user_id).where(Mission.id == mission.id)) == 1
    assert (
        list(session.execute(select(XpEntry.id, XpEntry.user_id, XpEntry.amount))) == xp
    )
    assert session.scalar(select(func.count()).select_from(EmailIntention)) == 0
    assert session.scalar(select(func.count()).select_from(AuthSession)) == 0
    assert session.scalar(select(func.count()).select_from(User)) == 1


@pytest.mark.parametrize("target", ["missing", "public", "associated", "email_taken"])
def test_recusa_associacao_invalida_sem_efeito(
    session: Session, provision: ModuleType, target: str
) -> None:
    user_id, email = 1, "dono@example.org"
    if target == "missing":
        user_id = 999999
    elif target == "associated":
        provision.provision_legacy_account(
            session, user_id=1, email=email, password=PASSWORD, clock=lambda: NOW
        )
    else:
        register_account(
            session,
            email="public@example.org",
            password=PASSWORD,
            display_name="Outro",
            clock=lambda: NOW,
        )
        credential = session.scalars(select(UserCredential)).one()
        if target == "public":
            user_id = credential.user_id
        else:
            email = "PUBLIC@example.org"
    before = list(session.execute(select(User.id, User.account_id, User.state)))
    credentials = session.scalar(select(func.count()).select_from(UserCredential))
    intentions = session.scalar(select(func.count()).select_from(EmailIntention))
    with pytest.raises(ValueError):
        provision.provision_legacy_account(
            session, user_id=user_id, email=email, password=PASSWORD, clock=lambda: NOW
        )
    assert list(session.execute(select(User.id, User.account_id, User.state))) == before
    assert (
        session.scalar(select(func.count()).select_from(UserCredential)) == credentials
    )
    assert (
        session.scalar(select(func.count()).select_from(EmailIntention)) == intentions
    )


@pytest.mark.parametrize(
    "argv",
    [
        [],
        ["--email", "owner@example.org"],
        ["--user-id", "1"],
        ["--user-id", "0", "--email", "owner@example.org"],
    ],
)
def test_cli_exige_dono_e_email_explicitos(
    provision: ModuleType, argv: list[str]
) -> None:
    with pytest.raises(SystemExit) as error:
        provision.main(argv)
    assert error.value.code == 2


def test_cli_nunca_expoe_senha_ou_email(
    provision: ModuleType,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    entries = iter((PASSWORD, "outra frase diferente"))
    monkeypatch.setattr(provision.getpass, "getpass", lambda prompt: next(entries))

    def forbidden() -> None:
        pytest.fail("senha divergente abriu banco")

    monkeypatch.setattr(provision, "get_engine", forbidden)
    assert provision.main(["--user-id", "1", "--email", "private@example.org"]) == 1
    output = capsys.readouterr()
    assert PASSWORD not in output.err and "private@example.org" not in output.err


def test_cli_commita_no_banco_alvo_de_teste(
    session: Session,
    provision: ModuleType,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(provision.getpass, "getpass", lambda prompt: PASSWORD)
    monkeypatch.setattr(provision, "get_engine", lambda: session.get_bind())
    monkeypatch.setattr(provision, "get_clock", lambda: lambda: NOW)
    assert provision.main(["--user-id", "1", "--email", "owner@example.org"]) == 0
    assert session.get(UserCredential, 1) is not None
    output = capsys.readouterr()
    assert PASSWORD not in output.out and "owner@example.org" not in output.out
    assert provision.main(["--user-id", "1", "--email", "different@example.org"]) == 1
