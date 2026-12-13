"""Apaga uma conta e tudo o que e dela, em uma transacao. Nao commita.

Toda outra gravacao do app pode estar em andamento para o mesmo aluno. O que
evita deadlock e a ordem das travas, a mesma dos fluxos do app:

    credencial -> token -> LOCK_ORDER -> users -> DELETEs -> limites
    -> bucket global de IA -> DELETE de users

O bucket global fica por ultimo porque toda chamada de IA, de todos os alunos,
passa por ele.
"""

import logging
from collections.abc import Mapping
from datetime import timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import Select, delete, insert, select
from sqlalchemy.orm import Session

from kairyaquest.core.base import Base
from kairyaquest.core.clock import Clock
from kairyaquest.modules.ai_usage.service import settle_and_delete_account_usage
from kairyaquest.modules.privacy.classification import owned_by
from kairyaquest.modules.privacy.models import AccountDeletion
from kairyaquest.modules.users.auth_abuse import delete_auth_limits
from kairyaquest.modules.users.auth_crypto import token_digest
from kairyaquest.modules.users.auth_errors import InvalidAuthTokenError
from kairyaquest.modules.users.auth_service import lock_deletion_target

_log = logging.getLogger(__name__)

# Acima da copia de seguranca mais antiga (ate 7 meses): enquanto um backup puder
# trazer a conta de volta, o registro que manda apaga-la de novo existe.
DELETION_RECORD_RETENTION = timedelta(days=245)

# As linhas que algum fluxo do app trava antes de pedir `users`, na ordem em que
# ele as trava. `idempotency_keys` esta aqui porque a criacao de missao apaga as
# chaves vencidas e so depois insere a nova, cuja FK espera `users`. As duas dos
# lembretes ficam no fim: toda gravacao de aparelho trava antes `reminder_settings`.
LOCK_ORDER: tuple[str, ...] = (
    "tutor_actions",
    "weekly_plans",
    "quiz_attempts",
    "subjects",
    "missions",
    "flashcard_decks",
    "flashcards",
    "idempotency_keys",
    "reminder_settings",
    "push_subscriptions",
)

# Voltas para travar `users` sem que surja linha nova em `LOCK_ORDER`.
MAX_LOCK_ROUNDS = 5

# Das filhas para as maes. As tabelas de IA e os limites tem funcao propria.
ERASE_ORDER: tuple[str, ...] = (
    "user_achievements",
    "xp_entries",
    "quiz_items",
    "quiz_attempts",
    "flashcard_suggestions",
    "flashcard_reviews",
    "flashcard_operations",
    "subject_links",
    "subject_prerequisites",
    "subjects",
    "flashcards",
    "flashcard_decks",
    "mission_reschedules",
    "mission_operations",
    "mission_focus_sessions",
    "mission_evidence",
    "mission_evaluations",
    "idempotency_keys",
    "tutor_actions",
    "tutor_messages",
    "missions",
    "weekly_plans",
    "user_checkin_dismissals",
    "user_coaching_preferences",
    "user_cosmetic_loadouts",
    "push_subscriptions",
    "reminder_settings",
    "notification_emails",
    "user_feedback",
    "email_intentions",
    "auth_tokens",
    "auth_sessions",
    "user_oauth_identities",
    "user_credentials",
    "users",
)


def confirm_account_deletion(
    session: Session, *, token: str, abuse_secret: bytes, clock: Clock
) -> UUID:
    """Exclui a conta do link e devolve o `account_id`. Nao commita.

    Repetir o link ja usado devolve o mesmo `account_id`: a resposta pode ter se
    perdido depois do commit. Quem chama commita e so entao registra a exclusao
    com `log_account_deleted`.
    """
    digest = token_digest(token)
    deleted = _recorded_account(session, digest)
    if deleted is not None:
        return deleted
    try:
        target = lock_deletion_target(session, token=token, clock=clock)
    except InvalidAuthTokenError:
        # Uma confirmacao simultanea pode ter terminado durante a espera.
        deleted = _recorded_account(session, digest)
        if deleted is None:
            raise
        return deleted
    erase_account(
        session,
        user_id=target.user_id,
        identifiers=target.identifiers,
        abuse_secret=abuse_secret,
        clock=clock,
    )
    now = clock()
    session.execute(
        insert(AccountDeletion).values(
            account_id=target.account_id, token_hash=digest, deleted_at=now
        )
    )
    session.execute(
        delete(AccountDeletion).where(
            AccountDeletion.deleted_at < now - DELETION_RECORD_RETENTION
        )
    )
    return target.account_id


def log_account_deleted(account_id: UUID) -> None:
    """Para depois do commit: antes dele, a exclusao ainda pode ser revertida."""
    _log.info(
        "account_deleted",
        extra={"event": "account_deleted", "account_id": account_id},
    )


def erase_account(
    session: Session,
    *,
    user_id: int,
    identifiers: tuple[str, ...],
    abuse_secret: bytes,
    clock: Clock,
) -> None:
    """Apaga todas as linhas da conta, sem depender de cascata. Nao commita.

    `identifiers` sao os valores em claro dos limites de tentativas: o e-mail e
    o `account_id`. A conta precisa existir.
    """
    _lock_account(session, user_id)
    for name in ERASE_ORDER[:-1]:
        _delete_owned(session, name, user_id)
    delete_auth_limits(session, identifiers=identifiers, secret=abuse_secret)
    settle_and_delete_account_usage(session, user_id=user_id, clock=clock)
    _delete_owned(session, ERASE_ORDER[-1], user_id)


def _recorded_account(session: Session, digest: str) -> UUID | None:
    return session.scalar(
        select(AccountDeletion.account_id).where(AccountDeletion.token_hash == digest)
    )


def _lock_account(session: Session, user_id: int) -> None:
    """Trava a credencial, as linhas de `LOCK_ORDER`, `users` e as sessoes.

    Entre a trava das missoes e a de `users`, outra aba ainda pode criar uma
    missao e comecar a conclui-la: ela seguraria a missao esperando `users`,
    enquanto a exclusao seguraria `users` esperando a missao. Por isso os ids
    sao relidos com `users` travado, quando nenhum INSERT novo consegue mais
    commitar.

    Se surgiu linha, voltar ao savepoint solta tudo menos a credencial e o token,
    e a volta recomeca na ordem. Soltar so `users` nao basta: a confirmacao de uma
    proposta nova segura a acao e espera uma missao antiga, que a exclusao ainda
    teria travada ao pedir a acao.

    Na ultima volta a exclusao segue sem reler: o pior caso e um deadlock raro,
    que reverte tudo e o app responde com 503.
    """
    _lock_rows(session, "user_credentials", user_id)
    for _ in range(MAX_LOCK_ROUNDS - 1):
        savepoint = session.begin_nested()
        locked = _lock_until_user(session, user_id)
        if not _has_new_rows(session, locked, user_id):
            # Liberar o savepoint mantem as travas na transacao.
            savepoint.commit()
            break
        savepoint.rollback()
    else:
        _lock_until_user(session, user_id)
    # Ninguem espera `users` segurando uma sessao que ja existia. Um aparelho novo
    # poderia: as FKs dele pedem `users` e a sessao. Por isso quem grava em
    # `push_subscriptions` trava antes a linha de `reminder_settings` do aluno, que
    # a esta altura ja e da exclusao. A ordem por `id` e so cautela contra quem
    # atualiza varias sessoes de uma vez.
    _lock_rows(session, "auth_sessions", user_id)


def _lock_until_user(session: Session, user_id: int) -> dict[str, set[object]]:
    """Trava `LOCK_ORDER` e depois `users`. Devolve as chaves de `LOCK_ORDER`."""
    locked = {name: _lock_rows(session, name, user_id) for name in LOCK_ORDER}
    _lock_rows(session, "users", user_id)
    return locked


def _owned_keys(name: str, user_id: int) -> Select[Any]:
    """As chaves primarias da conta em `name`, em ordem crescente."""
    table = Base.metadata.tables[name]
    (key,) = table.primary_key.columns
    return select(key).where(owned_by(table, user_id)).order_by(key)


def _lock_rows(session: Session, name: str, user_id: int) -> set[object]:
    return set(session.scalars(_owned_keys(name, user_id).with_for_update()))


def _has_new_rows(
    session: Session, locked: Mapping[str, set[object]], user_id: int
) -> bool:
    """Se alguma tabela tem linha da conta fora de `locked`."""
    return any(
        not keys.issuperset(session.scalars(_owned_keys(name, user_id)))
        for name, keys in locked.items()
    )


def _delete_owned(session: Session, name: str, user_id: int) -> None:
    table = Base.metadata.tables[name]
    session.execute(delete(table).where(owned_by(table, user_id)))
