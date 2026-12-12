"""A fila de espera da IA, na memoria do unico processo da API.

A espera e corrotina: nao prende thread nem conexao. O estado fica atras de um
`Lock` tomado por instantes, porque a rota da fila roda no laco de eventos e as
reservas, em threads. Reiniciar a API esvazia a fila.
"""

import logging
import threading
import time
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass, replace
from enum import StrEnum
from typing import Literal

import anyio

_log = logging.getLogger(__name__)

# Vezes que um aluno recebe sem voltar ao fim da fila.
_MAX_TURNS_IN_FRONT = 2

# Quem recebe a vez e a deixa passar sem tentar a reserva, ou a gasta num pedido
# que nunca caberia, fica este tempo sem
# entrar: sem isso, tres contas em rodizio ocupariam a fila sem gastar cota. Acima
# de 60 s, a tela le a espera como limite do dia (`failureText.ts`).
_BENCH_SECONDS = 60.0
# Folga: com uma vez por segundo, no maximo, nunca ha tantos ao mesmo tempo.
_MAX_BENCHED = 100

# Quem entra e sai sem chegar a tentar a reserva (fechamento ou timeout)
# acumula saidas nesta janela; acima do teto, evita que contas em rodizio
# ocupem os lugares da fila sem gastar cota.
_REENTRY_WINDOW_SECONDS = 120.0
_MAX_LEAVES_PER_WINDOW = 2
_MAX_REENTRY_TRACKED = 100


class Capacity(StrEnum):
    AVAILABLE = "available"
    BUSY = "busy"
    # So a concorrencia do proprio aluno impede: nao e motivo para segurar os outros.
    OWN_REQUEST = "own_request"
    DAILY_LIMIT = "daily_limit"


@dataclass(frozen=True)
class QueueEvent:
    kind: Literal["queued", "ready", "timeout", "full", "refused"]
    ahead: int | None = None


@dataclass(eq=False)
class _Place:
    """Um lugar na fila. Sai sozinho no prazo: o da espera ou, com a vez, o dela."""

    user_id: int
    deadline: float
    turn_until: float | None = None
    turns: int = 0
    # A reserva recusou depois do `ready`: a vez foi usada, e nao desperdicada.
    refused_in_turn: bool = False
    # O `ready` saiu mesmo. Se a conexao caiu antes, o aluno nao soube da vez.
    ready_sent: bool = False
    # Espera so pelo proprio pedido em andamento: os outros passam por ele.
    self_blocked: bool = False
    # Outra aba do mesmo aluno assumiu o lugar: fechar esta nao conta saida.
    replaced: bool = False

    @property
    def expires_at(self) -> float:
        return self.deadline if self.turn_until is None else self.turn_until

    @property
    def wasted_turn(self) -> bool:
        """Recebeu a vez e, ate agora, nem tentou a reserva."""
        return self.ready_sent and not self.refused_in_turn


class AIQueue:
    """Da a vez por ordem de chegada; quem reserva pergunta a ela se pode.

    `max_waiting` conta todos os lugares, inclusive o de quem esta com a vez.
    """

    def __init__(
        self,
        *,
        max_waiting: int,
        wait_seconds: float,
        turn_seconds: float = 10,
        poll_seconds: float = 1,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._max_waiting = max_waiting
        self._wait_seconds = wait_seconds
        self._turn_seconds = turn_seconds
        self._poll_seconds = poll_seconds
        self._monotonic = monotonic
        self._lock = threading.Lock()
        self._places: list[_Place] = []
        self._needs: dict[int, int] = {}
        self._benched: dict[int, float] = {}
        self._reentries: dict[int, list[float]] = {}

    def remember_need(self, user_id: int, tokens: int) -> None:
        """Guarda quanto o pedido recusado precisava, para a consulta da vez."""
        with self._lock:
            self._needs[user_id] = tokens
        self.refused(user_id)

    def refused(self, user_id: int) -> None:
        """A reserva recusou o aluno: se ele estava com a vez, ela foi usada."""
        with self._lock:
            for place in self._current():
                if place.user_id == user_id and place.turn_until is not None:
                    place.refused_in_turn = True

    def never_fits(self, user_id: int) -> None:
        """O pedido passa do minuto inteiro: o aluno sai da fila.

        Quem gastou a vez nisso fica de castigo, como quem a deixa passar: a tela
        so entra na fila com um pedido que cabe.
        """
        with self._lock:
            places = self._current()
            if any(p.user_id == user_id and p.turn_until is not None for p in places):
                self._bench(user_id, self._monotonic() + _BENCH_SECONDS)
            self._places = [p for p in places if p.user_id != user_id]
            self._needs.pop(user_id, None)

    def benched_for(self, user_id: int) -> float:
        """Segundos ate a fila voltar a aceitar quem desperdicou a vez."""
        with self._lock:
            self._current()
            return self._benched.get(user_id, self._monotonic()) - self._monotonic()

    def may_start(self, user_id: int) -> bool:
        """Com alguem esperando por capacidade, so comeca quem esta com a vez."""
        with self._lock:
            places = self._current()
            return all(p.self_blocked for p in places) or any(
                p.user_id == user_id and p.turn_until is not None for p in places
            )

    def started(self, user_id: int) -> None:
        """O aluno reservou: o lugar e a necessidade dele acabam aqui."""
        with self._lock:
            for place in self._places:
                if place.user_id == user_id:
                    place.replaced = True
            self._places = [p for p in self._places if p.user_id != user_id]
            self._needs.pop(user_id, None)
            self._benched.pop(user_id, None)
            self._reentries.pop(user_id, None)

    async def wait(
        self, user_id: int, check: Callable[[int | None], Awaitable[Capacity]]
    ) -> AsyncGenerator[QueueEvent]:
        """Os eventos da espera. Fechar ou cancelar antes de `ready` sai da fila.

        So chama `check` quem nao tem ninguem a espera de capacidade na frente,
        com os tokens lembrados ou `None`. Quem acabou de chegar a essa posicao
        espera um intervalo antes: a reserva de quem saiu pode ainda nao estar
        commitada. Um erro de `check` encerra a espera com `timeout`.
        """
        place = self._enter(user_id)
        if place is None:
            yield QueueEvent("full")
            return
        last: Literal["ready", "timeout", "refused"] = "timeout"
        announced: int | None = None
        could_check = True
        failed_check = False
        try:
            while (position := self._position(place)) is not None:
                ahead, can_check = position
                if ahead != announced:
                    announced = ahead
                    yield QueueEvent("queued", ahead)
                if can_check and could_check:
                    try:
                        capacity = await check(self._need(user_id))
                    except Exception as error:
                        # So o tipo: a mensagem do banco traz o SQL.
                        _log.error(
                            "consulta da fila de IA falhou: %s", type(error).__name__
                        )
                        failed_check = True
                        break
                    if capacity is Capacity.DAILY_LIMIT:
                        last = "refused"
                        break
                    if self._give_turn(place, capacity):
                        last = "ready"
                        break
                could_check = can_check
                await anyio.sleep(self._poll_seconds)
        finally:
            self._leave(place, record_reentry=(last != "refused" and not failed_check))
        yield QueueEvent(last)
        # So chega aqui quem foi retomado depois do envio. Sem a vez, nao muda nada.
        place.ready_sent = last == "ready"

    def _current(self) -> list[_Place]:
        """Os lugares que ainda valem. Chamado com a trava tomada."""
        now = self._monotonic()
        for place in self._places:
            if place.wasted_turn and place.expires_at <= now:
                self._bench(place.user_id, place.expires_at + _BENCH_SECONDS)
        self._benched = {u: until for u, until in self._benched.items() if until > now}
        cutoff = now - _REENTRY_WINDOW_SECONDS
        self._reentries = {
            u: kept
            for u, times in self._reentries.items()
            if (kept := [t for t in times if t > cutoff])
        }
        self._places = [p for p in self._places if p.expires_at > now]
        return self._places

    def _bench(self, user_id: int, until: float) -> None:
        """Fecha a fila para o aluno ate `until`. Chamado com a trava tomada."""
        if len(self._benched) >= _MAX_BENCHED:
            del self._benched[min(self._benched, key=self._benched.__getitem__)]
        self._benched[user_id] = until

    def _record_reentry(self, user_id: int, now: float) -> None:
        """Anota uma saida sem uso na janela atual. Chamado com a trava tomada."""
        if (
            user_id not in self._reentries
            and len(self._reentries) >= _MAX_REENTRY_TRACKED
        ):
            del self._reentries[
                min(self._reentries, key=lambda uid: self._reentries[uid][-1])
            ]
        self._reentries.setdefault(user_id, []).append(now)

    def _enter(self, user_id: int) -> _Place | None:
        with self._lock:
            places = self._current()
            if user_id in self._benched:
                return None
            old = next((p for p in places if p.user_id == user_id), None)
            if old is not None:
                if self._keeps_position(old):
                    # O prazo e o do primeiro pedido: reabrir a fila sem parar
                    # nao segura a frente dela.
                    old.replaced = True
                    place = replace(
                        old,
                        turn_until=None,
                        refused_in_turn=False,
                        ready_sent=False,
                        replaced=False,
                    )
                    places[places.index(old)] = place
                    return place
                if old.wasted_turn:
                    # A vez segue valendo ate o prazo dela, sem recomecar.
                    return None
                places.remove(old)
            if (
                len(places) >= self._max_waiting
                or len(self._reentries.get(user_id, ())) >= _MAX_LEAVES_PER_WINDOW
            ):
                return None
            place = _Place(user_id, self._monotonic() + self._wait_seconds)
            places.append(place)
            return place

    def _keeps_position(self, old: _Place) -> bool:
        """Quem ainda espera, sim; quem ja teve a vez, so se a reserva a recusou."""
        return old.turn_until is None or (
            old.refused_in_turn
            and old.turns < _MAX_TURNS_IN_FRONT
            and old.deadline > self._monotonic()
        )

    def _position(self, place: _Place) -> tuple[int, bool] | None:
        """Quantos estao na frente e se ja pode consultar a capacidade.

        `None` sem o lugar: o prazo passou ou outra aba o assumiu.
        """
        with self._lock:
            places = self._current()
            if place not in places:
                return None
            return places.index(place), self._can_check(place)

    def _can_check(self, place: _Place) -> bool:
        """Ninguem com a vez, nem na frente a espera de capacidade. Com a trava."""
        ahead = self._places[: self._places.index(place)]
        return all(p.self_blocked for p in ahead) and all(
            p.turn_until is None for p in self._places
        )

    def _need(self, user_id: int) -> int | None:
        with self._lock:
            return self._needs.get(user_id)

    def _give_turn(self, place: _Place, capacity: Capacity) -> bool:
        """Anota o que a consulta disse e da a vez, se ainda for a dele."""
        with self._lock:
            place.self_blocked = capacity is Capacity.OWN_REQUEST
            if (
                capacity is not Capacity.AVAILABLE
                or place not in self._current()
                or not self._can_check(place)
            ):
                return False
            place.turn_until = self._monotonic() + self._turn_seconds
            place.turns += 1
            return True

    def _leave(self, place: _Place, *, record_reentry: bool = True) -> None:
        with self._lock:
            if place.turn_until is not None:
                return
            if place in self._places:
                self._places.remove(place)
            if record_reentry and not place.replaced:
                self._current()
                self._record_reentry(place.user_id, self._monotonic())
