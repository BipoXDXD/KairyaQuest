"""Transporte HTTP da cota e da fila de IA."""

import json
import logging
from collections.abc import AsyncGenerator
from contextlib import aclosing
from typing import Annotated

import anyio
from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy import Engine
from sqlalchemy.orm import Session
from starlette.types import Send

from kairyaquest.core.clock import Clock, get_clock
from kairyaquest.core.database import (
    SessaoDaRequisicao,
    e_falha_transitoria_do_banco,
    get_engine,
    motivo_da_falha_transitoria,
)
from kairyaquest.modules.ai_usage.dependencies import get_ai_queue, get_quota_policy
from kairyaquest.modules.ai_usage.domain import AIPolicy
from kairyaquest.modules.ai_usage.queue import AIQueue, Capacity, QueueEvent
from kairyaquest.modules.ai_usage.schemas import QueueCreate, QuotaRead
from kairyaquest.modules.ai_usage.service import read_capacity, read_quota
from kairyaquest.modules.users.auth_dependencies import (
    Authenticated,
    get_authenticated_account,
    require_auth_csrf,
)

_log = logging.getLogger(__name__)

# A sessao antes do CSRF, como nas outras rotas: sem ela, `401`.
router = APIRouter(
    prefix="/api/ai", tags=["ai"], dependencies=[Depends(get_authenticated_account)]
)

PING_SECONDS: float = 5

QuotaPolicy = Annotated[AIPolicy, Depends(get_quota_policy)]
RequestClock = Annotated[Clock, Depends(get_clock)]


@router.get("/quota")
def quota(
    account: Authenticated,
    session: SessaoDaRequisicao,
    policy: QuotaPolicy,
    clock: RequestClock,
) -> QuotaRead:
    return read_quota(session, user_id=account.user_id, policy=policy, clock=clock)


class _QueueStream(StreamingResponse):
    """Os eventos da fila em SSE, com um batimento enquanto nada muda.

    A desconexao cancela `stream_response`; o `aclosing` fecha a espera tambem
    quando o cancelamento a pega parada num `yield`, e o lugar volta na hora.
    """

    def __init__(self, events: AsyncGenerator[QueueEvent]) -> None:
        super().__init__((), media_type="text/event-stream")
        self._events = events

    async def stream_response(self, send: Send) -> None:
        async def emit(text: str, *, more: bool = True) -> None:
            await send(
                {
                    "type": "http.response.body",
                    "body": text.encode(),
                    "more_body": more,
                }
            )

        async def ping() -> None:
            while True:
                await anyio.sleep(PING_SECONDS)
                await emit(": ping\n\n")

        await send(
            {
                "type": "http.response.start",
                "status": self.status_code,
                "headers": self.raw_headers,
            }
        )
        async with aclosing(self._events) as events, anyio.create_task_group() as tasks:
            tasks.start_soon(ping)
            async for event in events:
                data = {} if event.ahead is None else {"ahead": event.ahead}
                await emit(f"event: {event.kind}\ndata: {json.dumps(data)}\n\n")
            tasks.cancel_scope.cancel()
        await emit("", more=False)


@router.post("/queue", dependencies=[Depends(require_auth_csrf)])
async def enter_queue(
    account: Authenticated,
    _body: QueueCreate,
    engine: Annotated[Engine, Depends(get_engine)],
    policy: QuotaPolicy,
    queue: Annotated[AIQueue, Depends(get_ai_queue)],
    clock: RequestClock,
) -> StreamingResponse:
    """Espera a vez. Entre uma consulta e outra nao ha sessao nem conexao aberta."""

    def read(tokens: int | None) -> Capacity:
        with Session(engine) as session:
            return read_capacity(
                session,
                user_id=account.user_id,
                tokens=tokens,
                policy=policy,
                clock=clock,
            )

    async def check(tokens: int | None) -> Capacity:
        try:
            return await anyio.to_thread.run_sync(read, tokens)
        except Exception as error:
            if not e_falha_transitoria_do_banco(error):
                raise
            _log.warning(
                "banco ocupado (%s) na consulta da fila de IA",
                motivo_da_falha_transitoria(error),
            )
            return Capacity.BUSY

    return _QueueStream(queue.wait(account.user_id, check))
