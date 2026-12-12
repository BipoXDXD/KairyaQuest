"""Transporte HTTP dos lembretes. `endpoint` e chaves entram e nunca voltam."""

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends

from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.reminders.dependencies import (
    OptionalSender,
    RequiredSender,
    require_push_sender,
)
from kairyaquest.modules.reminders.domain import trial_message
from kairyaquest.modules.reminders.errors import (
    DeviceExpiredError,
    DeviceNotFoundError,
    PushFailedError,
)
from kairyaquest.modules.reminders.push_sender import PushOutcome
from kairyaquest.modules.reminders.schemas import (
    DeviceActivate,
    DeviceActivated,
    DeviceRenew,
    DeviceTest,
    RemindersRead,
    RemindersUpdate,
)
from kairyaquest.modules.reminders.service import (
    activate_device,
    drop_target,
    eligible_targets,
    read_reminders,
    remove_device,
    renew_device,
    update_reminders,
)
from kairyaquest.modules.users.auth_dependencies import (
    AuthClock,
    AuthConfig,
    Authenticated,
    enforce_account_limit,
    get_authenticated_account,
    require_auth_csrf,
)
from kairyaquest.modules.users.service import ler_idioma

# Por conta: ativar, testar e renovar nao gastam o limite um do outro.
ATTEMPTS_PER_HOUR = 10
# O navegador renova uma vez por dia, ou quando a inscricao ou a sessao muda.
RENEWALS_PER_HOUR = 30
TEST_TTL_SECONDS = 60
TEST_TOPIC = "kairya-test"

router = APIRouter(
    prefix="/api/me/reminders",
    tags=["reminders"],
    # A sessao vem antes do CSRF: sem cookie, a resposta e `401`, e nao `403`.
    dependencies=[Depends(get_authenticated_account)],
    responses={401: {"description": "Sem sessao valida (`authentication_required`)."}},
)
_MUTATION = [Depends(require_auth_csrf)]
# Antes do limite: um pedido que nao pode ser atendido nao gasta tentativa.
_SENDING = [*_MUTATION, Depends(require_push_sender)]
Responses = dict[int | str, dict[str, Any]]
_CSRF: Responses = {
    403: {"description": "Origem ou prova CSRF invalida (`csrf_rejected`)."}
}
_NOT_FOUND: Responses = {
    404: {"description": "Aparelho ausente ou alheio (`device_not_found`)."}
}
_LIMITED: Responses = {
    429: {"description": "Limite por hora excedido (`auth_rate_limited`)."}
}
_UNAVAILABLE: Responses = {
    503: {"description": "Servidor sem chaves de envio (`push_unavailable`)."}
}


@router.get("")
def read(
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
    sender: OptionalSender,
) -> RemindersRead:
    """Horario, aparelhos que podem receber agora e se a oferta deve aparecer."""
    return read_reminders(
        session,
        account.user_id,
        public_key=None if sender is None else sender.public_key,
        clock=clock,
    )


@router.patch("", dependencies=_MUTATION, responses=_CSRF)
def change(
    body: RemindersUpdate,
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
    sender: OptionalSender,
) -> RemindersRead:
    """Muda o horario ou dispensa a oferta. Devolve o mesmo corpo da leitura."""
    update_reminders(session, account.user_id, body, clock=clock)
    session.commit()
    return read(account, session, clock, sender)


@router.post(
    "/devices",
    dependencies=_SENDING,
    responses={**_CSRF, **_LIMITED, **_UNAVAILABLE},
)
def activate(
    body: DeviceActivate,
    account: Authenticated,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> DeviceActivated:
    """Liga este navegador. Repetir devolve o mesmo `id`."""
    enforce_account_limit(
        session,
        config,
        clock,
        purpose="push_activation",
        account_id=account.account_id,
        limit=ATTEMPTS_PER_HOUR,
    )
    device_id = activate_device(
        session,
        user_id=account.user_id,
        session_id=account.session_id,
        device=body,
        clock=clock,
    )
    session.commit()
    return DeviceActivated(id=device_id)


@router.patch(
    "/devices/{device_id}",
    status_code=204,
    dependencies=_SENDING,
    responses={**_CSRF, **_NOT_FOUND, **_LIMITED, **_UNAVAILABLE},
)
def renew(
    device_id: UUID,
    body: DeviceRenew,
    account: Authenticated,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> None:
    """Renova sessao, prazo e inscricao do aparelho. Nunca cria."""
    enforce_account_limit(
        session,
        config,
        clock,
        purpose="push_renewal",
        account_id=account.account_id,
        limit=RENEWALS_PER_HOUR,
    )
    renew_device(
        session,
        user_id=account.user_id,
        session_id=account.session_id,
        device_id=device_id,
        device=body,
        clock=clock,
    )
    session.commit()


@router.delete(
    "/devices/{device_id}",
    status_code=204,
    dependencies=_MUTATION,
    responses={**_CSRF, **_NOT_FOUND},
)
def remove(
    device_id: UUID, account: Authenticated, session: SessaoDaRequisicao
) -> None:
    """Desliga um aparelho da conta; funciona mesmo sem chaves no servidor."""
    remove_device(session, user_id=account.user_id, device_id=device_id)
    session.commit()


@router.post(
    "/devices/{device_id}/test",
    status_code=204,
    dependencies=_SENDING,
    responses={
        **_CSRF,
        **_NOT_FOUND,
        410: {"description": "Inscricao vencida, ja apagada (`device_expired`)."},
        **_LIMITED,
        502: {"description": "O servico de push falhou (`push_failed`)."},
        **_UNAVAILABLE,
    },
)
def send_test(
    device_id: UUID,
    _body: DeviceTest,
    account: Authenticated,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
    sender: RequiredSender,
) -> None:
    """Envia um aviso de teste, inclusive em pausa ou em horario silencioso."""
    enforce_account_limit(
        session,
        config,
        clock,
        purpose="push_test",
        account_id=account.account_id,
        limit=ATTEMPTS_PER_HOUR,
    )
    targets = eligible_targets(session, account.user_id, clock=clock)
    target = next((t for t in targets if t.id == device_id), None)
    if target is None:
        raise DeviceNotFoundError
    message = trial_message(ler_idioma(session, account.user_id))
    # Solta a conexao: nenhuma transacao fica aberta durante a chamada de rede.
    session.commit()
    result = sender.send(
        target, message.payload(), ttl=TEST_TTL_SECONDS, topic=TEST_TOPIC
    )
    if result.outcome is PushOutcome.GONE:
        drop_target(session, target)
        session.commit()
        raise DeviceExpiredError
    if result.outcome is not PushOutcome.DELIVERED:
        raise PushFailedError
