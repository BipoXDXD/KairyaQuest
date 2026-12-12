"""Vocabulario da operacao: tipos de aviso, sinais de falha e telas."""

from enum import StrEnum


class NotificationKind(StrEnum):
    """Os avisos por e-mail, na ordem em que a fila os envia."""

    RETENTION_FIRST = "retention_first"
    RETENTION_SECOND = "retention_second"
    ALERT_DIGEST = "alert_digest"
    FEEDBACK = "feedback"


class Signal(StrEnum):
    """As falhas contadas no resumo de alertas."""

    HTTP_5XX = "http_5xx"
    AI_EXHAUSTED = "ai_exhausted"
    EMAIL_BUDGET = "email_budget"
    EMAIL_FAILED = "email_failed"
    WORKER_FAILED = "worker_failed"
    UNTRUSTED_PROXY = "untrusted_proxy"


class Screen(StrEnum):
    """De onde a opiniao foi escrita. Os valores sao contrato HTTP."""

    HEADQUARTERS = "headquarters"
    CAMPAIGNS = "campaigns"
    SUBJECTS = "subjects"
    FLASHCARDS = "flashcards"
    JOURNAL = "journal"
    DRAFTS = "drafts"
    SESSIONS = "sessions"


MAX_FEEDBACK_LENGTH = 1000
