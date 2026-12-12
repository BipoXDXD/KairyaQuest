"""Diario de estudo unificado com paginacao por cursor opaco deterministico.

Importacao estritamente unidirecional (`progression -> missions`,
`progression -> flashcards.models`) para preservar a fronteira entre modulos
sem criar ciclo novo.
"""

from __future__ import annotations

import base64
import binascii
import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from enum import StrEnum
from typing import Any, Literal, cast

from pydantic import BaseModel
from sqlalchemy import ColumnElement, and_, or_, select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.core.errors import CursorInvalidoError
from kairyaquest.modules.flashcards.models import (
    Flashcard,
    FlashcardDeck,
    FlashcardReview,
)
from kairyaquest.modules.missions.cycle_domain import FUSO_DO_CICLO, dia_de
from kairyaquest.modules.missions.domain import (
    EstadoDaAvaliacao,
    MissionState,
    Veredito,
    prazo_em_utc,
    xp_da_missao,
)
from kairyaquest.modules.missions.models import (
    Mission,
    MissionEvaluation,
    MissionFocusSession,
    MissionReschedule,
)
from kairyaquest.modules.progression.domain import (
    CATALOGO,
    CONQUISTA_POR_CODIGO,
    Codigo,
    bonus_da_avaliacao,
)
from kairyaquest.modules.progression.models import UserAchievement

FUSO_DIARIO = FUSO_DO_CICLO.key
DEFAULT_JOURNAL_LIMIT = 20
MAX_JOURNAL_LIMIT = 50
MAX_JOURNAL_CURSOR_LENGTH = 256
_JANELAS_VALIDAS = (7, 30, 90)
_MAX_INT32 = 2**31 - 1
_MAX_INT64 = 2**63 - 1
_TRECHO_MAX = 120


class JournalKind(StrEnum):
    """Categorias de eventos registradas no diario de estudo."""

    FOCUS = "focus"
    MISSION = "mission"
    EVALUATION = "evaluation"
    RESCHEDULE = "reschedule"
    ACHIEVEMENT = "achievement"
    FLASHCARDS = "flashcards"


JournalFilterKind = Literal[
    "all",
    "focus",
    "mission",
    "evaluation",
    "reschedule",
    "achievement",
    "flashcards",
]
JournalWindowDays = Literal[7, 30, 90]
JournalMetadataValue = str | int | None

_KIND_ORDER: dict[JournalKind, int] = {
    JournalKind.FOCUS: 1,
    JournalKind.MISSION: 2,
    JournalKind.EVALUATION: 3,
    JournalKind.RESCHEDULE: 4,
    JournalKind.ACHIEVEMENT: 5,
    JournalKind.FLASHCARDS: 6,
}
_ORDENS_VALIDAS = frozenset(_KIND_ORDER.values())
_CATALOGO_ORDEM: dict[Codigo, int] = {
    item.codigo: idx for idx, item in enumerate(CATALOGO, start=1)
}


class JournalEntryRead(BaseModel):
    """Uma entrada da linha do tempo unificada do diario de estudo."""

    id: str
    kind: JournalKind
    occurred_at: datetime
    civil_date: date
    title: str
    subtitle: str | None
    xp_delta: int | None
    metadata: dict[str, JournalMetadataValue]


class JournalPageRead(BaseModel):
    """Pagina do diario de estudo com cursor opaco para paginacao."""

    timezone: str
    days: JournalWindowDays
    kind: str
    items: list[JournalEntryRead]
    next_cursor: str | None


@dataclass(frozen=True)
class JournalCursor:
    """Posicao decodificada do cursor `(occurred_at, kind_order, source_id)`."""

    occurred_at: datetime
    kind_order: int
    source_id: int

    @property
    def sort_key(self) -> tuple[datetime, int, int]:
        return (self.occurred_at, self.kind_order, self.source_id)


@dataclass(frozen=True)
class _JournalRecord:
    entry: JournalEntryRead
    kind_order: int
    source_id: int

    @property
    def sort_key(self) -> tuple[datetime, int, int]:
        return (self.entry.occurred_at, self.kind_order, self.source_id)


def validar_janela_diario(days: int) -> JournalWindowDays:
    """Valida a janela do diario (`7 | 30 | 90`) para query params do FastAPI."""
    if days not in _JANELAS_VALIDAS:
        raise ValueError("days deve ser 7, 30 ou 90")
    return cast(JournalWindowDays, days)


def encode_journal_cursor(
    occurred_at: datetime, kind_order: int, source_id: int
) -> str:
    """Codifica `(occurred_at_iso, kind_order, source_id)` em cursor base64url."""
    if kind_order not in _ORDENS_VALIDAS:
        raise ValueError(f"kind_order invalido: {kind_order}")
    if source_id < 1:
        raise ValueError(f"source_id deve ser positivo: {source_id}")
    occurred_iso = prazo_em_utc(occurred_at).isoformat()
    payload = json.dumps(
        [occurred_iso, kind_order, source_id], separators=(",", ":")
    ).encode("utf-8")
    return base64.urlsafe_b64encode(payload).decode("ascii")


def decode_journal_cursor(cursor: str) -> JournalCursor:
    """Decodifica e valida estritamente o cursor opaco do diario."""
    if not cursor or len(cursor) > MAX_JOURNAL_CURSOR_LENGTH or not cursor.isascii():
        raise CursorInvalidoError("cursor de paginacao invalido")
    padded = cursor if "=" in cursor else f"{cursor}{'=' * (-len(cursor) % 4)}"
    try:
        raw = base64.b64decode(padded.encode("ascii"), altchars=b"-_", validate=True)
        parsed: Any = json.loads(raw.decode("utf-8"))
    except (binascii.Error, UnicodeDecodeError, json.JSONDecodeError) as erro:
        raise CursorInvalidoError("cursor de paginacao invalido") from erro

    if not isinstance(parsed, list) or len(parsed) != 3:
        raise CursorInvalidoError("cursor de paginacao invalido")

    occurred_raw, kind_order, source_id = parsed
    if not isinstance(occurred_raw, str):
        raise CursorInvalidoError("cursor de paginacao invalido")
    try:
        occurred_dt = datetime.fromisoformat(occurred_raw)
        occurred_utc = prazo_em_utc(occurred_dt)
    except ValueError as erro:
        raise CursorInvalidoError("cursor de paginacao invalido") from erro

    if type(kind_order) is not int or kind_order not in _ORDENS_VALIDAS:
        raise CursorInvalidoError("cursor de paginacao invalido")
    if type(source_id) is not int or not 1 <= source_id <= _MAX_INT64:
        raise CursorInvalidoError("cursor de paginacao invalido")

    return JournalCursor(
        occurred_at=occurred_utc,
        kind_order=kind_order,
        source_id=source_id,
    )


def trecho(texto: str, limite: int = _TRECHO_MAX) -> str:
    """O texto numa linha so, com reticencias quando passa do limite."""
    limpo = " ".join(texto.split())
    if len(limpo) <= limite:
        return limpo
    return f"{limpo[: limite - 1].rstrip()}…"


def _clausula_cursor_sql(
    ts_col: Any,
    id_col: Any,
    kind_order: int,
    cursor: JournalCursor | None,
) -> ColumnElement[bool] | None:
    if cursor is None:
        return None
    if kind_order > cursor.kind_order:
        return cast(ColumnElement[bool], ts_col < cursor.occurred_at)
    if kind_order < cursor.kind_order or cursor.source_id > _MAX_INT32:
        return cast(ColumnElement[bool], ts_col <= cursor.occurred_at)
    return or_(
        ts_col < cursor.occurred_at,
        and_(ts_col == cursor.occurred_at, id_col < cursor.source_id),
    )


def _ler_foco(
    session: Session,
    user_id: int,
    *,
    inicio: datetime,
    agora: datetime,
    limit: int,
    cursor: JournalCursor | None,
) -> list[_JournalRecord]:
    order = _KIND_ORDER[JournalKind.FOCUS]
    filtros: list[ColumnElement[bool]] = [
        MissionFocusSession.user_id == user_id,
        MissionFocusSession.ended_at.is_not(None),
        MissionFocusSession.ended_at >= inicio,
        MissionFocusSession.ended_at <= agora,
    ]
    clausula_cursor = _clausula_cursor_sql(
        MissionFocusSession.ended_at, MissionFocusSession.id, order, cursor
    )
    if clausula_cursor is not None:
        filtros.append(clausula_cursor)

    rows = session.execute(
        select(
            MissionFocusSession.id,
            MissionFocusSession.mission_id,
            MissionFocusSession.started_at,
            MissionFocusSession.ended_at,
            Mission.instructions,
            Mission.mission_type,
        )
        .join(
            Mission,
            (Mission.user_id == MissionFocusSession.user_id)
            & (Mission.id == MissionFocusSession.mission_id),
        )
        .where(*filtros)
        .order_by(MissionFocusSession.ended_at.desc(), MissionFocusSession.id.desc())
        .limit(limit)
    ).all()

    registros: list[_JournalRecord] = []
    for row in rows:
        ended_at = prazo_em_utc(cast(datetime, row.ended_at))
        started_at = prazo_em_utc(row.started_at)
        duration_seconds = max(0, int((ended_at - started_at).total_seconds()))
        source_id = int(row.id)
        registros.append(
            _JournalRecord(
                entry=JournalEntryRead(
                    id=f"focus:{source_id}",
                    kind=JournalKind.FOCUS,
                    occurred_at=ended_at,
                    civil_date=dia_de(ended_at),
                    title=trecho(row.instructions),
                    subtitle=None,
                    xp_delta=None,
                    metadata={
                        "mission_id": int(row.mission_id),
                        "mission_type": row.mission_type.value,
                        "duration_seconds": duration_seconds,
                    },
                ),
                kind_order=order,
                source_id=source_id,
            )
        )
    return registros


def _ler_missoes(
    session: Session,
    user_id: int,
    *,
    inicio: datetime,
    agora: datetime,
    limit: int,
    cursor: JournalCursor | None,
) -> list[_JournalRecord]:
    order = _KIND_ORDER[JournalKind.MISSION]
    filtros: list[ColumnElement[bool]] = [
        Mission.user_id == user_id,
        Mission.state == MissionState.CONCLUIDA,
        Mission.completed_at.is_not(None),
        Mission.completed_at >= inicio,
        Mission.completed_at <= agora,
    ]
    clausula_cursor = _clausula_cursor_sql(
        Mission.completed_at, Mission.id, order, cursor
    )
    if clausula_cursor is not None:
        filtros.append(clausula_cursor)

    rows = session.execute(
        select(
            Mission.id,
            Mission.instructions,
            Mission.mission_type,
            Mission.difficulty,
            Mission.completed_at,
        )
        .where(*filtros)
        .order_by(Mission.completed_at.desc(), Mission.id.desc())
        .limit(limit)
    ).all()

    registros: list[_JournalRecord] = []
    for row in rows:
        completed_at = prazo_em_utc(cast(datetime, row.completed_at))
        source_id = int(row.id)
        xp = xp_da_missao(row.mission_type, int(row.difficulty))
        registros.append(
            _JournalRecord(
                entry=JournalEntryRead(
                    id=f"mission:{source_id}",
                    kind=JournalKind.MISSION,
                    occurred_at=completed_at,
                    civil_date=dia_de(completed_at),
                    title=trecho(row.instructions),
                    subtitle=row.mission_type.value,
                    xp_delta=xp,
                    metadata={
                        "mission_id": source_id,
                        "mission_type": row.mission_type.value,
                        "difficulty": int(row.difficulty),
                    },
                ),
                kind_order=order,
                source_id=source_id,
            )
        )
    return registros


def _ler_avaliacoes(
    session: Session,
    user_id: int,
    *,
    inicio: datetime,
    agora: datetime,
    limit: int,
    cursor: JournalCursor | None,
) -> list[_JournalRecord]:
    order = _KIND_ORDER[JournalKind.EVALUATION]
    filtros: list[ColumnElement[bool]] = [
        Mission.user_id == user_id,
        MissionEvaluation.state == EstadoDaAvaliacao.CONCLUIDA,
        MissionEvaluation.finished_at.is_not(None),
        MissionEvaluation.verdict.is_not(None),
        MissionEvaluation.finished_at >= inicio,
        MissionEvaluation.finished_at <= agora,
    ]
    clausula_cursor = _clausula_cursor_sql(
        MissionEvaluation.finished_at, MissionEvaluation.id, order, cursor
    )
    if clausula_cursor is not None:
        filtros.append(clausula_cursor)

    rows = session.execute(
        select(
            MissionEvaluation.id,
            MissionEvaluation.mission_id,
            MissionEvaluation.verdict,
            MissionEvaluation.attempt,
            MissionEvaluation.finished_at,
            Mission.instructions,
            Mission.mission_type,
            Mission.difficulty,
        )
        .join(Mission, Mission.id == MissionEvaluation.mission_id)
        .where(*filtros)
        .order_by(MissionEvaluation.finished_at.desc(), MissionEvaluation.id.desc())
        .limit(limit)
    ).all()

    registros: list[_JournalRecord] = []
    for row in rows:
        finished_at = prazo_em_utc(cast(datetime, row.finished_at))
        verdict = cast(Veredito, row.verdict)
        bonus = bonus_da_avaliacao(
            verdict, xp_da_missao(row.mission_type, int(row.difficulty))
        )
        source_id = int(row.id)
        registros.append(
            _JournalRecord(
                entry=JournalEntryRead(
                    id=f"evaluation:{source_id}",
                    kind=JournalKind.EVALUATION,
                    occurred_at=finished_at,
                    civil_date=dia_de(finished_at),
                    title=trecho(row.instructions),
                    subtitle=verdict.value,
                    xp_delta=bonus if bonus > 0 else None,
                    metadata={
                        "mission_id": int(row.mission_id),
                        "verdict": verdict.value,
                        "attempt": int(row.attempt),
                    },
                ),
                kind_order=order,
                source_id=source_id,
            )
        )
    return registros


def _ler_reagendamentos(
    session: Session,
    user_id: int,
    *,
    inicio: datetime,
    agora: datetime,
    limit: int,
    cursor: JournalCursor | None,
) -> list[_JournalRecord]:
    order = _KIND_ORDER[JournalKind.RESCHEDULE]
    filtros: list[ColumnElement[bool]] = [
        MissionReschedule.user_id == user_id,
        MissionReschedule.rescheduled_at >= inicio,
        MissionReschedule.rescheduled_at <= agora,
    ]
    clausula_cursor = _clausula_cursor_sql(
        MissionReschedule.rescheduled_at, MissionReschedule.id, order, cursor
    )
    if clausula_cursor is not None:
        filtros.append(clausula_cursor)

    rows = session.execute(
        select(
            MissionReschedule.id,
            MissionReschedule.mission_id,
            MissionReschedule.reason,
            MissionReschedule.origin,
            MissionReschedule.previous_deadline,
            MissionReschedule.new_deadline,
            MissionReschedule.rescheduled_at,
            Mission.instructions,
        )
        .join(
            Mission,
            (Mission.user_id == MissionReschedule.user_id)
            & (Mission.id == MissionReschedule.mission_id),
        )
        .where(*filtros)
        .order_by(MissionReschedule.rescheduled_at.desc(), MissionReschedule.id.desc())
        .limit(limit)
    ).all()

    registros: list[_JournalRecord] = []
    for row in rows:
        rescheduled_at = prazo_em_utc(row.rescheduled_at)
        source_id = int(row.id)
        registros.append(
            _JournalRecord(
                entry=JournalEntryRead(
                    id=f"reschedule:{source_id}",
                    kind=JournalKind.RESCHEDULE,
                    occurred_at=rescheduled_at,
                    civil_date=dia_de(rescheduled_at),
                    title=trecho(row.instructions),
                    subtitle=row.reason.value,
                    xp_delta=None,
                    metadata={
                        "mission_id": int(row.mission_id),
                        "reason": row.reason.value,
                        "origin": row.origin.value,
                        "previous_deadline": prazo_em_utc(
                            row.previous_deadline
                        ).isoformat(),
                        "new_deadline": prazo_em_utc(row.new_deadline).isoformat(),
                    },
                ),
                kind_order=order,
                source_id=source_id,
            )
        )
    return registros


def _ler_conquistas(
    session: Session,
    user_id: int,
    *,
    inicio: datetime,
    agora: datetime,
    limit: int,
    cursor: JournalCursor | None,
) -> list[_JournalRecord]:
    order = _KIND_ORDER[JournalKind.ACHIEVEMENT]
    filtros: list[ColumnElement[bool]] = [
        UserAchievement.user_id == user_id,
        UserAchievement.unlocked_at >= inicio,
        UserAchievement.unlocked_at <= agora,
    ]
    if cursor is not None:
        if order > cursor.kind_order:
            filtros.append(UserAchievement.unlocked_at < cursor.occurred_at)
        else:
            filtros.append(UserAchievement.unlocked_at <= cursor.occurred_at)

    rows = session.execute(
        select(
            UserAchievement.code,
            UserAchievement.unlocked_at,
            UserAchievement.xp_entry_id,
        ).where(*filtros)
    ).all()

    registros: list[_JournalRecord] = []
    for row in rows:
        unlocked_at = prazo_em_utc(row.unlocked_at)
        xp_entry_id = int(row.xp_entry_id)
        code = row.code
        source_id = xp_entry_id * 100 + _CATALOGO_ORDEM[code]
        if cursor is not None and (unlocked_at, order, source_id) >= cursor.sort_key:
            continue
        conquista = CONQUISTA_POR_CODIGO[code]
        registros.append(
            _JournalRecord(
                entry=JournalEntryRead(
                    id=f"achievement:{code.value}",
                    kind=JournalKind.ACHIEVEMENT,
                    occurred_at=unlocked_at,
                    civil_date=dia_de(unlocked_at),
                    title=conquista.titulo,
                    subtitle=conquista.descricao,
                    xp_delta=None,
                    metadata={
                        "code": code.value,
                        "xp_entry_id": xp_entry_id,
                    },
                ),
                kind_order=order,
                source_id=source_id,
            )
        )
    registros.sort(key=lambda item: item.sort_key, reverse=True)
    return registros[:limit]


def _ler_flashcards(
    session: Session,
    user_id: int,
    *,
    inicio: datetime,
    agora: datetime,
    limit: int,
    cursor: JournalCursor | None,
) -> list[_JournalRecord]:
    order = _KIND_ORDER[JournalKind.FLASHCARDS]
    filtros: list[ColumnElement[bool]] = [
        FlashcardReview.user_id == user_id,
        FlashcardReview.status == "applied",
        FlashcardReview.effective_at.is_not(None),
        FlashcardReview.effective_at >= inicio,
        FlashcardReview.effective_at <= agora,
    ]
    clausula_cursor = _clausula_cursor_sql(
        FlashcardReview.effective_at, FlashcardReview.id, order, cursor
    )
    if clausula_cursor is not None:
        filtros.append(clausula_cursor)

    rows = session.execute(
        select(
            FlashcardReview.id,
            FlashcardReview.card_id,
            FlashcardReview.result,
            FlashcardReview.effective_at,
            Flashcard.subject,
            FlashcardDeck.id.label("deck_id"),
            FlashcardDeck.title.label("deck_title"),
        )
        .join(
            Flashcard,
            (Flashcard.user_id == FlashcardReview.user_id)
            & (Flashcard.id == FlashcardReview.card_id),
        )
        .join(
            FlashcardDeck,
            (FlashcardDeck.user_id == Flashcard.user_id)
            & (FlashcardDeck.id == Flashcard.deck_id),
        )
        .where(*filtros)
        .order_by(FlashcardReview.effective_at.desc(), FlashcardReview.id.desc())
        .limit(limit)
    ).all()

    registros: list[_JournalRecord] = []
    for row in rows:
        effective_at = prazo_em_utc(cast(datetime, row.effective_at))
        source_id = int(row.id)
        registros.append(
            _JournalRecord(
                entry=JournalEntryRead(
                    id=f"flashcards:{source_id}",
                    kind=JournalKind.FLASHCARDS,
                    occurred_at=effective_at,
                    civil_date=dia_de(effective_at),
                    title=row.deck_title,
                    subtitle=row.result.value,
                    xp_delta=None,
                    metadata={
                        "deck_id": int(row.deck_id),
                        "card_id": int(row.card_id),
                        "result": row.result.value,
                        "subject": row.subject,
                    },
                ),
                kind_order=order,
                source_id=source_id,
            )
        )
    return registros


_Reader = Callable[..., list[_JournalRecord]]
_READERS: dict[JournalKind, _Reader] = {
    JournalKind.FOCUS: _ler_foco,
    JournalKind.MISSION: _ler_missoes,
    JournalKind.EVALUATION: _ler_avaliacoes,
    JournalKind.RESCHEDULE: _ler_reagendamentos,
    JournalKind.ACHIEVEMENT: _ler_conquistas,
    JournalKind.FLASHCARDS: _ler_flashcards,
}


def ler_diario_de_estudo(
    session: Session,
    user_id: int,
    *,
    kind: JournalFilterKind = "all",
    days: JournalWindowDays = 30,
    limit: int = DEFAULT_JOURNAL_LIMIT,
    cursor: str | None = None,
    clock: Clock,
) -> JournalPageRead:
    """Lista entradas do diario de estudo em ordem deterministica com cursor opaco."""
    if days not in _JANELAS_VALIDAS:
        raise ValueError("days deve ser 7, 30 ou 90")
    if limit < 1 or limit > MAX_JOURNAL_LIMIT:
        raise ValueError(f"limit deve estar entre 1 e {MAX_JOURNAL_LIMIT}")

    decoded_cursor = None if cursor is None else decode_journal_cursor(cursor)
    agora = prazo_em_utc(clock())
    inicio = agora - timedelta(days=days)

    kinds = tuple(JournalKind) if kind == "all" else (JournalKind(kind),)
    candidatos: list[_JournalRecord] = []
    fetch_limit = limit + 1
    for item_kind in kinds:
        candidatos.extend(
            _READERS[item_kind](
                session,
                user_id,
                inicio=inicio,
                agora=agora,
                limit=fetch_limit,
                cursor=decoded_cursor,
            )
        )

    candidatos.sort(key=lambda item: item.sort_key, reverse=True)
    has_more = len(candidatos) > limit
    pagina = candidatos[:limit]
    next_cursor = (
        encode_journal_cursor(
            pagina[-1].entry.occurred_at,
            pagina[-1].kind_order,
            pagina[-1].source_id,
        )
        if has_more
        else None
    )

    return JournalPageRead(
        timezone=FUSO_DIARIO,
        days=days,
        kind=kind,
        items=[registro.entry for registro in pagina],
        next_cursor=next_cursor,
    )
