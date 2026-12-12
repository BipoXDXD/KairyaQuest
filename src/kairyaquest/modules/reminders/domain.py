"""Regras dos lembretes, sem banco nem rede."""

import json
from base64 import urlsafe_b64decode, urlsafe_b64encode
from dataclasses import dataclass
from datetime import datetime, time, timedelta
from enum import StrEnum

from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.missions.cycle_domain import dia_de, fim_do_dia
from kairyaquest.modules.tutoring.checkin_domain import (
    CheckInReason,
    CheckInSnapshot,
    CheckInStatus,
)
from kairyaquest.modules.users.preferences_domain import (
    FUSO_PREFERENCIAS,
    CoachingPreferences,
    em_horario_silencioso,
)

# Hora cheia em que a Kairya avisa, no fuso do app.
FIRST_HOUR = 6
LAST_HOUR = 22
DEFAULT_HOUR = 19

# Por quantas horas, depois da escolhida, ainda vale avisar: na reserva do dia, se
# a API esteve fora, e no servico de push, se o aparelho estiver desligado.
WINDOW_HOURS = 3

MAX_DEVICES = 5
# Sem abrir o app no aparelho por esse tempo, ele deixa de receber e e apagado.
DEVICE_LIFETIME = timedelta(days=30)

# O que o navegador entrega ao se inscrever (RFC 8291): a chave publica P-256 sem
# compressao e o segredo de autenticacao. O limite do endereco e em bytes: o indice
# do UNIQUE recusa linhas de mais de ~2700.
MAX_ENDPOINT_BYTES = 1024
P256DH_BYTES = 65
AUTH_SECRET_BYTES = 16


class Platform(StrEnum):
    """Onde o navegador inscrito roda; so identifica o aparelho para o aluno."""

    IOS = "ios"
    ANDROID = "android"
    MACOS = "macos"
    WINDOWS = "windows"
    LINUX = "linux"
    OTHER = "other"


def encode_base64url(value: bytes) -> str:
    """Base64url sem `=`, como o navegador e o VAPID escrevem as chaves."""
    return urlsafe_b64encode(value).decode("ascii").rstrip("=")


def decode_base64url(text: str) -> bytes:
    """O inverso exato de `encode_base64url`; qualquer outra escrita e `ValueError`.

    O decodificador da biblioteca padrao pula em silencio o que nao conhece: a
    volta precisa dar o mesmo texto.
    """
    value = urlsafe_b64decode(text + "=" * (-len(text) % 4))
    if encode_base64url(value) != text:
        raise ValueError("base64url invalido")
    return value


class Target(StrEnum):
    """Tela que o toque no aviso abre."""

    HEADQUARTERS = "headquarters"
    FLASHCARDS = "flashcards"


class Kind(StrEnum):
    """Cada tipo so substitui na tela um aviso do mesmo tipo."""

    REMINDER = "reminder"
    TEST = "test"


class BlockedBy(StrEnum):
    """Por que nada sera enviado, embora haja aparelho ligado."""

    PAUSED = "paused"
    QUIET_HOURS = "quiet_hours"


@dataclass(frozen=True)
class ReminderMessage:
    body: str
    target: Target
    kind: Kind = Kind.REMINDER

    def payload(self) -> bytes:
        """O que o service worker le, depois de o navegador decifrar."""
        return json.dumps(
            {"body": self.body, "target": self.target, "kind": self.kind},
            ensure_ascii=False,
        ).encode()


def _overdue(language: Idioma, count: int) -> str:
    if language is Idioma.EN:
        return (
            "1 overdue mission is waiting for you."
            if count == 1
            else f"{count} overdue missions are waiting for you."
        )
    return (
        "1 missão atrasada esperando por você."
        if count == 1
        else f"{count} missões atrasadas esperando por você."
    )


def _daily(language: Idioma) -> str:
    if language is Idioma.EN:
        return "Today's daily mission is still open."
    return "A missão diária de hoje ainda está aberta."


def _upcoming(language: Idioma, count: int) -> str:
    if language is Idioma.EN:
        return (
            "1 mission is due in the next 24 hours."
            if count == 1
            else f"{count} missions are due in the next 24 hours."
        )
    return (
        "1 missão vence nas próximas 24 horas."
        if count == 1
        else f"{count} missões vencem nas próximas 24 horas."
    )


def _cards(language: Idioma, count: int) -> str:
    if language is Idioma.EN:
        return (
            "1 card to review today."
            if count == 1
            else f"{count} cards to review today."
        )
    return (
        "1 cartão para revisar hoje."
        if count == 1
        else f"{count} cartões para revisar hoje."
    )


def message_for(snapshot: CheckInSnapshot, language: Idioma) -> ReminderMessage | None:
    """O aviso do motivo mais importante, ou `None` se nao ha o que avisar.

    Vai para a tela bloqueada: so contagem, nunca nome de missao ou de baralho.
    """
    if snapshot.status is not CheckInStatus.ACTIVE:
        return None
    match snapshot.reason_codes[0]:
        case CheckInReason.OVERDUE_MISSIONS:
            body = _overdue(language, snapshot.overdue_missions_count)
        case CheckInReason.PENDING_DAILY:
            body = _daily(language)
        case CheckInReason.UPCOMING_MISSIONS:
            body = _upcoming(language, snapshot.upcoming_missions_count)
        case _:
            return ReminderMessage(
                _cards(language, snapshot.due_flashcards_count), Target.FLASHCARDS
            )
    return ReminderMessage(body, Target.HEADQUARTERS)


def trial_message(language: Idioma) -> ReminderMessage:
    """O aviso do botao de teste."""
    body = (
        "Test: this is how I will let you know when something is pending."
        if language is Idioma.EN
        else "Teste: é assim que eu aviso quando houver algo pendente."
    )
    return ReminderMessage(body, Target.HEADQUARTERS, Kind.TEST)


def seconds_to_live(now: datetime, *, quiet_start_hour: int | None) -> int:
    """Por quanto tempo o servico de push pode guardar um aviso enviado agora.

    Ate `WINDOW_HOURS`, e menos se antes disso comecar o horario silencioso ou
    acabar o dia. Um silencio que comecou em hora anterior nao conta: ou ja
    terminou, ou o check-in ja impediu o envio.
    """
    today = dia_de(now)
    limit = min(now + timedelta(hours=WINDOW_HOURS), fim_do_dia(today))
    if quiet_start_hour is not None and quiet_start_hour >= _local_hour(now):
        quiet_start = datetime.combine(
            today, time(quiet_start_hour), tzinfo=FUSO_PREFERENCIAS
        )
        limit = min(limit, quiet_start)
    return max(0, int((limit - now).total_seconds()))


def hour_has_passed(hour: int, now: datetime) -> bool:
    """Se a hora cheia ja chegou hoje; as 19:00 em ponto, 19 ja passou."""
    return _local_hour(now) >= hour


def blocked_by(preferences: CoachingPreferences, hour: int) -> BlockedBy | None:
    """O que impede o aviso naquela hora do dia. A pausa vence."""
    if preferences.reminders_paused:
        return BlockedBy.PAUSED
    # O dia e indiferente: a janela silenciosa se repete todos os dias.
    at_hour = datetime(2026, 1, 1, hour, tzinfo=FUSO_PREFERENCIAS)
    if em_horario_silencioso(
        preferences.quiet_start_hour, preferences.quiet_end_hour, at_hour
    ):
        return BlockedBy.QUIET_HOURS
    return None


def _local_hour(now: datetime) -> int:
    return now.astimezone(FUSO_PREFERENCIAS).hour
