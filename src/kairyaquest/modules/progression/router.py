"""Transporte HTTP da progressao: uma rota, so leitura (D14)."""

from fastapi import APIRouter

from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.modules.progression.schemas import ProgressRead
from kairyaquest.modules.progression.service import ler_progresso

router = APIRouter(prefix="/api/progress", tags=["progress"])


@router.get("")
def progresso(session: SessaoDaRequisicao) -> ProgressRead:
    """Saldo, nivel e o catalogo de conquistas. Sem `commit`: e leitura."""
    return ProgressRead.do_progresso(ler_progresso(session, USUARIO_UNICO))
