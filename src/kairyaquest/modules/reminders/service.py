"""Leitura e gravacao dos lembretes: horario, aparelhos e reserva do dia.

Ordem das travas, a mesma em toda gravacao de aparelho:

1. a linha de `reminder_settings` do aluno;
2. `_lock_endpoints`, so para quem grava um `endpoint`;
3. as linhas de `push_subscriptions`;
4. `users` e a sessao, que as chaves estrangeiras pedem.

A exclusao da conta segue 1, 3 e 4. O passo 2 existe porque gravar um `endpoint`
pode mexer em linha de outra conta: sem ele, duas contas trocando enderecos entre
si esperariam uma pela outra.

So `claim_next_student` commita. A hora e lida depois das travas.
"""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import Select, case, delete, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.missions.cycle_domain import dia_de
from kairyaquest.modules.reminders.domain import (
    DEFAULT_HOUR,
    DEVICE_LIFETIME,
    MAX_DEVICES,
    WINDOW_HOURS,
    blocked_by,
    hour_has_passed,
)
from kairyaquest.modules.reminders.errors import DeviceNotFoundError
from kairyaquest.modules.reminders.models import PushSubscription, ReminderSettings
from kairyaquest.modules.reminders.push_sender import PushTarget
from kairyaquest.modules.reminders.schemas import (
    DeviceActivate,
    DeviceRead,
    DeviceRenew,
    RemindersRead,
    RemindersUpdate,
)
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import AuthSession
from kairyaquest.modules.users.models import User
from kairyaquest.modules.users.preferences_domain import FUSO_PREFERENCIAS
from kairyaquest.modules.users.preferences_service import ler_preferencias

# Chave da trava consultiva de `_lock_endpoints`; nenhuma outra existe no app.
_ENDPOINTS_LOCK = 9_001


def read_reminders(
    session: Session, user_id: int, *, public_key: str | None, clock: Clock
) -> RemindersRead:
    """O que a tela mostra. Nao grava: quem nunca usou ve os padroes."""
    settings = session.get(ReminderSettings, user_id)
    hour = DEFAULT_HOUR if settings is None else settings.reminder_hour
    dismissed = settings is not None and settings.offer_dismissed_at is not None
    devices = session.scalars(_receiving(user_id, clock())).all()
    available = public_key is not None
    return RemindersRead(
        available=available,
        public_key=public_key,
        reminder_hour=hour,
        blocked_by=blocked_by(ler_preferencias(session, user_id), hour),
        show_offer=available and not dismissed and not devices,
        devices=[
            DeviceRead(
                id=device.id,
                platform=device.platform,
                created_at=device.created_at,
                last_opened_at=device.last_opened_at,
            )
            for device in devices
        ],
    )


def update_reminders(
    session: Session, user_id: int, change: RemindersUpdate, *, clock: Clock
) -> None:
    """Muda o horario, dispensa a oferta, ou os dois."""
    settings = _open_settings(session, user_id, clock)
    now = clock()
    if change.reminder_hour not in (None, settings.reminder_hour):
        settings.reminder_hour = change.reminder_hour
        _start_tomorrow_if_passed(settings, now)
    if change.offer_dismissed:
        _dismiss_offer(settings, now)
    settings.updated_at = now
    session.flush()


def activate_device(
    session: Session,
    *,
    user_id: int,
    session_id: UUID,
    device: DeviceActivate,
    clock: Clock,
) -> UUID:
    """Liga este navegador a conta e devolve o `id` do aparelho.

    Repetir mantem o `id`. Vindo de outra conta, o `id` muda: um envio ja comecado
    para ela deixa de achar o aparelho.
    """
    settings = _open_settings(session, user_id, clock)
    _lock_endpoints(session)
    now = clock()
    if session.scalars(_receiving(user_id, now).limit(1)).first() is None:
        _start_tomorrow_if_passed(settings, now)
    _dismiss_offer(settings, now)
    settings.updated_at = now
    session.flush()

    new = insert(PushSubscription).values(
        id=uuid4(),
        user_id=user_id,
        session_id=session_id,
        endpoint=device.endpoint,
        p256dh=device.p256dh,
        auth_secret=device.auth,
        platform=device.platform,
        created_at=now,
        last_opened_at=now,
    )
    same_owner = PushSubscription.user_id == new.excluded.user_id
    device_id = session.scalars(
        new.on_conflict_do_update(
            index_elements=[PushSubscription.endpoint],
            set_={
                "id": case((same_owner, PushSubscription.id), else_=new.excluded.id),
                "user_id": new.excluded.user_id,
                "session_id": new.excluded.session_id,
                "p256dh": new.excluded.p256dh,
                "auth_secret": new.excluded.auth_secret,
                "platform": new.excluded.platform,
                "created_at": case(
                    (same_owner, PushSubscription.created_at),
                    else_=new.excluded.created_at,
                ),
                "last_opened_at": new.excluded.last_opened_at,
            },
        ).returning(PushSubscription.id)
    ).one()
    _evict_oldest(session, user_id, keep=device_id)
    return device_id


def renew_device(
    session: Session,
    *,
    user_id: int,
    session_id: UUID,
    device_id: UUID,
    device: DeviceRenew,
    clock: Clock,
) -> None:
    """Atualiza a sessao, o prazo e a inscricao de um aparelho. Nunca cria."""
    own = select(PushSubscription).where(
        PushSubscription.id == device_id, PushSubscription.user_id == user_id
    )
    _lock_settings(session, user_id)
    # Antes da trava de todos: um `id` qualquer nao pode fazer as outras contas
    # esperarem.
    if session.scalar(own.with_only_columns(PushSubscription.id)) is None:
        raise DeviceNotFoundError
    _lock_endpoints(session)
    # De novo: outra conta pode ter tomado o endereco durante a espera.
    row = session.scalar(
        own.with_for_update().execution_options(populate_existing=True)
    )
    if row is None:
        raise DeviceNotFoundError
    # O mesmo navegador ja esteve ligado por outra linha: ela sai antes, para o
    # UNIQUE nunca ser violado (o erro poria o endereco no log do PostgreSQL).
    session.execute(
        delete(PushSubscription).where(
            PushSubscription.endpoint == device.endpoint,
            PushSubscription.id != device_id,
        )
    )
    row.session_id = session_id
    row.endpoint = device.endpoint
    row.p256dh = device.p256dh
    row.auth_secret = device.auth
    row.last_opened_at = clock()
    session.flush()


def remove_device(session: Session, *, user_id: int, device_id: UUID) -> None:
    _lock_settings(session, user_id)
    removed = session.scalar(
        delete(PushSubscription)
        .where(PushSubscription.id == device_id, PushSubscription.user_id == user_id)
        .returning(PushSubscription.id)
    )
    if removed is None:
        raise DeviceNotFoundError


def claim_next_student(session: Session, *, clock: Clock) -> int | None:
    """Encerra o dia de um aluno cuja hora chegou e o devolve; `None` se nao ha.

    Commita antes de voltar: se o processo cair depois, o aluno fica sem aviso
    hoje, mas nunca recebe dois. A linha presa por outro fica para a proxima rodada.
    """
    now = clock()
    today = dia_de(now)
    hour = now.astimezone(FUSO_PREFERENCIAS).hour
    # CTE: o PostgreSQL a executa uma vez so, e o LIMIT vale para o comando todo.
    due = (
        select(ReminderSettings.user_id)
        .where(
            ReminderSettings.reminder_hour.between(hour - WINDOW_HOURS + 1, hour),
            or_(
                ReminderSettings.last_run_on.is_(None),
                ReminderSettings.last_run_on < today,
            ),
        )
        .order_by(ReminderSettings.user_id)
        .limit(1)
        .with_for_update(skip_locked=True)
        .cte("due")
    )
    user_id = session.scalar(
        update(ReminderSettings)
        .where(ReminderSettings.user_id == due.c.user_id)
        .values(last_run_on=today)
        .returning(ReminderSettings.user_id)
        .execution_options(synchronize_session=False)
    )
    session.commit()
    return user_id


def eligible_targets(
    session: Session, user_id: int, *, clock: Clock
) -> tuple[PushTarget, ...]:
    """Os aparelhos da conta que podem receber agora."""
    return tuple(
        PushTarget(row.id, row.endpoint, row.p256dh, row.auth_secret)
        for row in session.scalars(_receiving(user_id, clock()))
    )


def is_still_eligible(session: Session, target: PushTarget, *, clock: Clock) -> bool:
    """Se aquele aparelho, com aquela inscricao, ainda pode receber."""
    found = session.scalar(
        _receiving_anyone(clock())
        .where(
            PushSubscription.id == target.id,
            PushSubscription.endpoint == target.endpoint,
        )
        .with_only_columns(PushSubscription.id)
    )
    return found is not None


def drop_target(session: Session, target: PushTarget) -> None:
    """Apaga o aparelho que o servico de push deu como morto.

    Se o navegador ja trocou a inscricao, a resposta era sobre a antiga: a linha
    fica.
    """
    owner = session.scalar(
        select(PushSubscription.user_id).where(PushSubscription.id == target.id)
    )
    if owner is None:
        return
    _lock_settings(session, owner)
    session.execute(
        delete(PushSubscription).where(
            PushSubscription.id == target.id,
            PushSubscription.endpoint == target.endpoint,
        )
    )


def _open_settings(session: Session, user_id: int, clock: Clock) -> ReminderSettings:
    """Cria, se faltar, e trava a linha do aluno.

    Um comando so: entre um INSERT e um SELECT separados, a exclusao da conta
    poderia apagar a linha.
    """
    new = insert(ReminderSettings).values(user_id=user_id, updated_at=clock())
    return session.scalars(
        new.on_conflict_do_update(
            index_elements=[ReminderSettings.user_id],
            # Nada muda: a atualizacao existe pela trava.
            set_={"updated_at": ReminderSettings.updated_at},
        ).returning(ReminderSettings),
        execution_options={"populate_existing": True},
    ).one()


def _lock_settings(session: Session, user_id: int) -> None:
    """Trava a linha do aluno sem cria-la: sem ela, nao ha aparelho nenhum."""
    session.execute(
        select(ReminderSettings.user_id)
        .where(ReminderSettings.user_id == user_id)
        .with_for_update()
    )


def _lock_endpoints(session: Session) -> None:
    """Uma gravacao de `endpoint` por vez, no app inteiro, ate o fim da transacao.

    Sao transacoes curtas e raras (o aparelho renova uma vez por dia).
    """
    session.execute(select(func.pg_advisory_xact_lock(_ENDPOINTS_LOCK)))


def _start_tomorrow_if_passed(settings: ReminderSettings, now: datetime) -> None:
    if hour_has_passed(settings.reminder_hour, now):
        settings.last_run_on = dia_de(now)


def _dismiss_offer(settings: ReminderSettings, now: datetime) -> None:
    if settings.offer_dismissed_at is None:
        settings.offer_dismissed_at = now


def _evict_oldest(session: Session, user_id: int, *, keep: UUID) -> None:
    extra = (
        select(PushSubscription.id)
        .where(PushSubscription.user_id == user_id, PushSubscription.id != keep)
        .order_by(PushSubscription.last_opened_at.desc(), PushSubscription.id)
        .offset(MAX_DEVICES - 1)
    )
    session.execute(delete(PushSubscription).where(PushSubscription.id.in_(extra)))


def _receiving_anyone(now: datetime) -> Select[PushSubscription]:
    """Aparelhos que podem receber em `now`, de qualquer conta.

    A sessao vencida por falta de uso continua valendo; a revogada, nao.
    """
    return (
        select(PushSubscription)
        .join(AuthSession, AuthSession.id == PushSubscription.session_id)
        .join(User, User.id == PushSubscription.user_id)
        .where(
            AuthSession.revoked_at.is_(None),
            User.state == AccountState.ACTIVE,
            PushSubscription.last_opened_at > now - DEVICE_LIFETIME,
        )
    )


def _receiving(user_id: int, now: datetime) -> Select[PushSubscription]:
    """Os da conta, do aberto ha menos tempo para o mais antigo."""
    return (
        _receiving_anyone(now)
        .where(PushSubscription.user_id == user_id)
        .order_by(PushSubscription.last_opened_at.desc(), PushSubscription.id)
        .execution_options(populate_existing=True)
    )
