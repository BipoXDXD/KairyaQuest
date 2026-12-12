"""Assunto e corpo dos avisos, em texto puro.

O texto do aluno so entra no corpo da opiniao, sem controles nem inversao de
direcao, e nunca no assunto.
"""

import unicodedata
from collections import defaultdict
from collections.abc import Iterable
from datetime import date, datetime
from uuid import UUID
from zoneinfo import ZoneInfo

from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.operations.domain import Screen, Signal

SAO_PAULO = ZoneInfo("America/Sao_Paulo")

_BIDI = frozenset(map(chr, (*range(0x202A, 0x202F), *range(0x2066, 0x206A))))

# Sem `locale` do sistema: ele muda o processo inteiro e depende da imagem.
_MESES = (
    "janeiro",
    "fevereiro",
    "março",
    "abril",
    "maio",
    "junho",
    "julho",
    "agosto",
    "setembro",
    "outubro",
    "novembro",
    "dezembro",
)
_MONTHS = (
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)

_SCREEN_NAMES = {
    Screen.HEADQUARTERS: "Quartel-General",
    Screen.CAMPAIGNS: "Campanhas",
    Screen.SUBJECTS: "Matérias",
    Screen.FLASHCARDS: "Flashcards",
    Screen.JOURNAL: "Diário",
    Screen.DRAFTS: "Rascunhos",
    Screen.SESSIONS: "Sessões",
}


def retention_message(
    *, name: str, deletion_day: date, language: Idioma, origin: str
) -> tuple[str, str]:
    """O aviso de conta sem uso. O primeiro e o segundo so mudam na data."""
    shown = " ".join(_clean(name.replace("\n", " ")).split())
    month = deletion_day.month - 1
    if language is Idioma.EN:
        day = f"{_MONTHS[month]} {deletion_day.day}, {deletion_day.year}"
        return (
            f"Your KairyaQuest account will be deleted on {day}",
            f"Hi {shown}. You haven’t signed in to KairyaQuest for almost a year. "
            f"If you don’t sign in by {day}, we’ll delete the account and everything "
            f"in it. To keep it, just sign in: {origin}. If you no longer want the "
            "account, there’s nothing to do.",
        )
    day = f"{deletion_day.day} de {_MESES[month]} de {deletion_day.year}"
    return (
        f"Sua conta no KairyaQuest será apagada em {day}",
        f"Olá, {shown}. Faz quase um ano que você não entra no KairyaQuest. Se você "
        f"não entrar até {day}, apagaremos a conta e tudo o que está nela. Para "
        f"manter, basta entrar: {origin}. Se não quer mais a conta, não precisa "
        "fazer nada.",
    )


def feedback_message(
    *, account_id: UUID, screen: Screen, body: str, created_at: datetime
) -> tuple[str, str]:
    """A opiniao, identificada so pelo numero da conta."""
    where = _SCREEN_NAMES[screen]
    when = created_at.astimezone(SAO_PAULO).strftime("%d/%m/%Y %H:%M")
    return (
        f"[KairyaQuest] Opinião: {where}",
        f"Conta: {account_id}\nTela: {where}\nData: {when} (Brasília)\n\n"
        f"{_clean(body)}",
    )


def digest_message(
    counts: Iterable[tuple[Signal, datetime, int]],
) -> tuple[str, str]:
    """O resumo de alertas: so sinal, quantidade e horario."""
    by_signal: defaultdict[Signal, list[tuple[datetime, int]]] = defaultdict(list)
    for signal, hour, count in counts:
        by_signal[signal].append((hour, count))
    lines = []
    for signal in sorted(by_signal):
        hours = [hour for hour, _ in by_signal[signal]]
        first, last = _hour(min(hours)), _hour(max(hours))
        total = sum(count for _, count in by_signal[signal])
        when = f"em {first}" if first == last else f"de {first} a {last}"
        lines.append(f"{signal.value}: {total}, {when}")
    return (
        "[KairyaQuest] Resumo de alertas",
        "Falhas desde o último resumo (horário de Brasília):\n\n" + "\n".join(lines),
    )


def _hour(instant: datetime) -> str:
    return instant.astimezone(SAO_PAULO).strftime("%d/%m/%Y %Hh")


def _clean(text: str) -> str:
    return "".join(
        char
        for char in text
        if char == "\n" or (unicodedata.category(char) != "Cc" and char not in _BIDI)
    )
