"""Auxiliares dos testes de lembretes: relogio de Sao Paulo, sessao e aparelho."""

from datetime import UTC, date, datetime, timedelta
from itertools import count
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from aparelho_de_teste import AparelhoDeTeste
from integration.conta_completa import ContaDeTeste
from kairyaquest.core.clock import Clock
from kairyaquest.modules.reminders.models import PushSubscription, ReminderSettings
from kairyaquest.modules.reminders.schemas import DeviceActivate, DeviceRenew
from kairyaquest.modules.reminders.service import activate_device, renew_device
from kairyaquest.modules.users.auth_models import AuthSession
from kairyaquest.modules.users.preferences_domain import FUSO_PREFERENCIAS

HOJE = date(2026, 12, 11)
_numeros = count()


def as_(hora: int, minuto: int = 0, *, dia: date = HOJE) -> Clock:
    """Relogio parado numa hora de Sao Paulo."""
    local = datetime(
        dia.year, dia.month, dia.day, hora, minuto, tzinfo=FUSO_PREFERENCIAS
    )
    return lambda: local.astimezone(UTC)


MANHA = as_(9)


def entrar(session: Session, conta: ContaDeTeste) -> UUID:
    """Um login novo da conta."""
    rotulo = uuid4().hex
    login = AuthSession(
        user_id=conta.id,
        auth_secret_hash=f"a-{rotulo}",
        revocation_secret_hash=f"r-{rotulo}",
        credential_generation=1,
        created_at=MANHA(),
        last_seen_at=MANHA(),
        idle_expires_at=MANHA() + timedelta(days=7),
        expires_at=MANHA() + timedelta(days=30),
    )
    session.add(login)
    session.flush()
    return login.id


def novo() -> AparelhoDeTeste:
    return AparelhoDeTeste(endpoint=f"https://fcm.googleapis.com/{next(_numeros)}")


def ativar(
    session: Session,
    conta: ContaDeTeste,
    aparelho: AparelhoDeTeste | None = None,
    *,
    login: UUID | None = None,
    clock: Clock = MANHA,
) -> UUID:
    return activate_device(
        session,
        user_id=conta.id,
        session_id=login or entrar(session, conta),
        device=DeviceActivate.model_validate(
            {**(aparelho or novo()).corpo, "platform": "ios"}
        ),
        clock=clock,
    )


def renovar(
    session: Session,
    conta: ContaDeTeste,
    id_: UUID,
    aparelho: AparelhoDeTeste,
    *,
    login: UUID | None = None,
    clock: Clock = MANHA,
) -> None:
    renew_device(
        session,
        user_id=conta.id,
        session_id=login or entrar(session, conta),
        device_id=id_,
        device=DeviceRenew.model_validate(aparelho.corpo),
        clock=clock,
    )


def linhas(session: Session, conta: ContaDeTeste) -> dict[UUID, PushSubscription]:
    return {
        linha.id: linha
        for linha in session.scalars(
            select(PushSubscription)
            .where(PushSubscription.user_id == conta.id)
            .execution_options(populate_existing=True)
        )
    }


def ajustes(session: Session, conta: ContaDeTeste) -> ReminderSettings:
    return session.get_one(ReminderSettings, conta.id, populate_existing=True)
