"""O que cada tabela entrega na exportacao e como ela some na exclusao.

Fonte unica das duas operacoes. `test_privacy_classification.py` confronta este
mapa com o `Base.metadata`: tabela ou coluna nova sem classificacao reprova o
gate, em vez de ficar de fora sem ninguem perceber.
"""

from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum

from sqlalchemy import ColumnElement, Table, select

# Registram no `Base.metadata` as tabelas classificadas, mesmo quando este modulo
# e importado sozinho. As de `operations` ficam de fora: ele depende deste modulo.
# O app as registra pelas rotas, e o `reapply`, por `kairyaquest.model_registry`.
import kairyaquest.modules.ai_usage.models
import kairyaquest.modules.flashcards.models
import kairyaquest.modules.missions.models
import kairyaquest.modules.privacy.models
import kairyaquest.modules.progression.models
import kairyaquest.modules.quizzes.models
import kairyaquest.modules.reminders.models
import kairyaquest.modules.subjects.models
import kairyaquest.modules.tutoring.models
import kairyaquest.modules.users.auth_models
import kairyaquest.modules.users.models  # noqa: F401
from kairyaquest.core.base import Base


class Erase(StrEnum):
    """Como achar as linhas de um aluno na hora de apagar."""

    OWNER = "owner"  # pelo `user_id` (ou pelo `id`, em `users`)
    VIA_MISSION = "via_mission"  # sem dono na linha: pela missao
    RATE_KEYS = "rate_keys"  # chaves pseudonimizadas do e-mail e da conta
    AI_SETTLEMENT = "ai_settlement"  # acerto dos contadores antes de apagar
    GLOBAL = "global"  # nao pertence a um aluno


@dataclass(frozen=True)
class TableRule:
    """`reason` preenchido deixa a tabela inteira fora do arquivo; sem ele, toda
    coluna esta em `exported` ou em `omitted`, com o motivo."""

    erase: Erase
    exported: tuple[str, ...] = ()
    omitted: Mapping[str, str] = field(default_factory=dict)
    reason: str | None = None


_DONO = "identificador interno do dono, que é a própria conta"
_ANINHADA = "a ligação já aparece no aninhamento do arquivo"
_INTERNO = "identificador interno sem referência no arquivo"
_IDEMPOTENCIA = "controle interno de repetição de pedidos"
_VERSAO = "controle interno de edição concorrente"
_SEGREDO = "segurança: serve para autenticar a conta"
_ENVIO = "segurança: permite enviar avisos ao aparelho"

TABLES: Mapping[str, TableRule] = {
    "users": TableRule(
        Erase.OWNER,
        exported=("account_id", "state", "display_name", "created_at", "locale"),
        omitted={"id": "identificador interno; o arquivo usa account_id"},
    ),
    "user_credentials": TableRule(
        Erase.OWNER,
        exported=("delivery_email", "email_verified_at"),
        omitted={
            "user_id": _DONO,
            "canonical_email": "forma normalizada do e-mail já exportado",
            "password_hash": _SEGREDO,
            "security_generation": _SEGREDO,
            "created_at": "no cadastro, repete a data de criação da conta já exportada",
            "updated_at": "data técnica: muda com a senha e com a verificação",
        },
    ),
    "user_oauth_identities": TableRule(
        Erase.OWNER,
        exported=("provider", "email", "created_at"),
        omitted={
            "id": _INTERNO,
            "user_id": _DONO,
            "provider_subject": _SEGREDO,
        },
    ),
    "user_coaching_preferences": TableRule(
        Erase.OWNER,
        exported=(
            "intensity",
            "reminders_paused",
            "quiet_start_hour",
            "quiet_end_hour",
            "updated_at",
        ),
        omitted={"user_id": _DONO},
    ),
    "user_cosmetic_loadouts": TableRule(
        Erase.OWNER,
        exported=("equipped_title_code", "equipped_emblem_code", "updated_at"),
        omitted={"user_id": _DONO},
    ),
    "reminder_settings": TableRule(
        Erase.OWNER,
        exported=("reminder_hour",),
        omitted={
            "user_id": _DONO,
            "last_run_on": "controle interno: dia em que o lembrete já foi avaliado",
            "offer_dismissed_at": "controle interno: convite para ativar já dispensado",
            "updated_at": "data técnica: muda com o horário e com o convite",
        },
    ),
    "push_subscriptions": TableRule(
        Erase.OWNER,
        exported=("platform", "created_at", "last_opened_at"),
        omitted={
            "id": _INTERNO,
            "user_id": _DONO,
            "session_id": "segurança: aponta para a sessão, que fica fora",
            "endpoint": _ENVIO,
            "p256dh": _ENVIO,
            "auth_secret": _ENVIO,
        },
    ),
    "subjects": TableRule(
        Erase.OWNER,
        exported=(
            "id",
            "title",
            "description",
            "mastery_state",
            "archived_at",
            "created_at",
            "updated_at",
        ),
        omitted={"user_id": _DONO},
    ),
    "subject_prerequisites": TableRule(
        Erase.OWNER,
        exported=("prerequisite_id",),
        omitted={"user_id": _DONO, "subject_id": _ANINHADA},
    ),
    "subject_links": TableRule(
        Erase.OWNER,
        exported=("mission_id", "deck_id", "created_at"),
        omitted={"id": _INTERNO, "user_id": _DONO, "subject_id": _ANINHADA},
    ),
    "weekly_plans": TableRule(
        Erase.OWNER,
        exported=("id", "week_start", "created_at"),
        omitted={"user_id": _DONO, "creation_fingerprint": _IDEMPOTENCIA},
    ),
    "missions": TableRule(
        Erase.OWNER,
        exported=(
            "id",
            "instructions",
            "completion_criterion",
            "difficulty",
            "estimated_minutes",
            "deadline",
            "mission_type",
            "plan_id",
            "day",
            "state",
            "started_at",
            "completed_at",
            "created_at",
        ),
        omitted={"user_id": _DONO},
    ),
    "mission_evidence": TableRule(
        Erase.VIA_MISSION,
        exported=("text", "link", "submitted_at"),
        omitted={"mission_id": _ANINHADA},
    ),
    "mission_evaluations": TableRule(
        Erase.VIA_MISSION,
        exported=(
            "state",
            "attempt",
            "verdict",
            "feedback",
            "error_code",
            "model",
            "requested_at",
            "finished_at",
        ),
        omitted={"id": _INTERNO, "mission_id": _ANINHADA},
    ),
    "mission_reschedules": TableRule(
        Erase.OWNER,
        exported=(
            "previous_deadline",
            "new_deadline",
            "reason",
            "origin",
            "rescheduled_at",
        ),
        omitted={
            "id": _INTERNO,
            "user_id": _DONO,
            "mission_id": _ANINHADA,
            "operation_id": _IDEMPOTENCIA,
            "operation_kind": _IDEMPOTENCIA,
        },
    ),
    "mission_focus_sessions": TableRule(
        Erase.OWNER,
        exported=("started_at", "ended_at"),
        omitted={"id": _INTERNO, "user_id": _DONO, "mission_id": _ANINHADA},
    ),
    "xp_entries": TableRule(
        Erase.OWNER,
        exported=(
            "id",
            "mission_id",
            "quiz_attempt_id",
            "amount",
            "source",
            "credited_at",
            "credited_on",
        ),
        omitted={"user_id": _DONO},
    ),
    "user_achievements": TableRule(
        Erase.OWNER,
        exported=("code", "unlocked_at", "xp_entry_id"),
        omitted={"user_id": _DONO},
    ),
    "flashcard_decks": TableRule(
        Erase.OWNER,
        exported=(
            "id",
            "title",
            "mission_id",
            "created_at",
            "updated_at",
            "archived_at",
        ),
        omitted={"user_id": _DONO, "content_version": _VERSAO},
    ),
    "flashcards": TableRule(
        Erase.OWNER,
        exported=(
            "id",
            "question",
            "answer",
            "subject",
            "step",
            "due_at",
            "created_at",
            "last_reviewed_at",
            "archived_at",
        ),
        omitted={
            "user_id": _DONO,
            "deck_id": _ANINHADA,
            "content_version": _VERSAO,
            "review_version": _VERSAO,
        },
    ),
    "flashcard_reviews": TableRule(
        Erase.OWNER,
        exported=(
            "result",
            "reviewed_at",
            "effective_at",
            "received_at",
            "status",
            "reason",
        ),
        omitted={
            "id": _INTERNO,
            "user_id": _DONO,
            "operation_id": _IDEMPOTENCIA,
            "card_id": _ANINHADA,
            "fingerprint": _IDEMPOTENCIA,
            "expected_content_version": _VERSAO,
            "expected_review_version": _VERSAO,
        },
    ),
    "flashcard_suggestions": TableRule(
        Erase.OWNER,
        exported=("id", "candidates"),
        omitted={
            "user_id": _DONO,
            "operation_id": _IDEMPOTENCIA,
            "fingerprint": _IDEMPOTENCIA,
            "state": "só as sugestões prontas entram; o estado seria sempre ready",
            "reservation_id": "controle interno do uso de IA",
        },
    ),
    "quiz_attempts": TableRule(
        Erase.OWNER,
        exported=(
            "id",
            "subject_id",
            "subject_title",
            "requested_count",
            "question_count",
            "state",
            "started_at",
            "deadline_at",
            "answers_closed_at",
            "completed_at",
            "abandoned_at",
            "requeued_at",
            "correct_count",
            "partial_count",
            "wrong_count",
        ),
        omitted={
            "user_id": _DONO,
            "operation_id": _IDEMPOTENCIA,
            "fingerprint": _IDEMPOTENCIA,
        },
    ),
    "quiz_items": TableRule(
        Erase.OWNER,
        exported=("position", "card_id", "question", "answer", "response", "mark"),
        omitted={"id": _INTERNO, "user_id": _DONO, "attempt_id": _ANINHADA},
    ),
    "tutor_messages": TableRule(
        Erase.OWNER,
        exported=(
            "id",
            "role",
            "content",
            "status",
            "reply_to_id",
            "error_code",
            "fallback_model",
            "created_at",
        ),
        omitted={"user_id": _DONO, "client_message_id": _IDEMPOTENCIA},
    ),
    "tutor_actions": TableRule(
        Erase.OWNER,
        exported=(
            "id",
            "kind",
            "payload",
            "state",
            "mission_id",
            "plan_id",
            "error_code",
            "created_at",
            "decided_at",
        ),
        omitted={
            "user_id": _DONO,
            "message_id": _ANINHADA,
            "operation_id": _IDEMPOTENCIA,
        },
    ),
    "user_feedback": TableRule(
        Erase.OWNER,
        exported=("body", "screen", "created_at"),
        omitted={"id": _INTERNO, "user_id": _DONO, "operation_id": _IDEMPOTENCIA},
    ),
    "notification_emails": TableRule(
        Erase.OWNER, reason="controle interno: fila de avisos por e-mail"
    ),
    "auth_sessions": TableRule(
        Erase.OWNER, reason="segurança: sessões e seus verificadores"
    ),
    "auth_tokens": TableRule(
        Erase.OWNER, reason="segurança: verificadores dos links enviados"
    ),
    "auth_rate_buckets": TableRule(
        Erase.RATE_KEYS, reason="controle interno: limites de tentativas"
    ),
    "email_intentions": TableRule(
        Erase.OWNER, reason="controle interno: fila de e-mails"
    ),
    "mission_operations": TableRule(Erase.OWNER, reason=_IDEMPOTENCIA),
    "idempotency_keys": TableRule(Erase.OWNER, reason=_IDEMPOTENCIA),
    "flashcard_operations": TableRule(Erase.OWNER, reason=_IDEMPOTENCIA),
    "ai_reservations": TableRule(
        Erase.AI_SETTLEMENT, reason="controle interno: uso de IA"
    ),
    "ai_usage_buckets": TableRule(
        Erase.AI_SETTLEMENT, reason="controle interno: limites de uso de IA"
    ),
    "user_checkin_dismissals": TableRule(
        Erase.OWNER, reason="sem valor de histórico: aviso dispensado no dia"
    ),
    "account_deletions": TableRule(
        Erase.GLOBAL,
        reason="registro sem dados pessoais, que precisa sobreviver à conta",
    ),
    "alert_counters": TableRule(
        Erase.GLOBAL, reason="soma de falhas do serviço, sem nada de um aluno"
    ),
}


def owned_by(table: Table, user_id: int) -> ColumnElement[bool]:
    """As linhas do aluno em uma tabela `OWNER` ou `VIA_MISSION`."""
    if TABLES[table.name].erase is Erase.VIA_MISSION:
        missions = Base.metadata.tables["missions"]
        return table.c.mission_id.in_(
            select(missions.c.id).where(missions.c.user_id == user_id)
        )
    owner = table.c.id if table.name == "users" else table.c.user_id
    return owner == user_id
