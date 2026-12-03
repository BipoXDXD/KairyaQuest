"""Camada 3 da conversa com DUAS ferramentas (pendencia 109): o pedido de
reagendamento pelo `ProvedorGroq.responder` de producao.
"""

import json
import sys
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit

import httpx2
from pydantic import ValidationError

from integration import camada3
from integration.espiao import Espiao, provedor_espionado
from kairyaquest.core.config import Settings
from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.missions.domain import MissionState, MissionType
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.tutoring import groq_provider
from kairyaquest.modules.tutoring.context import montar_turno
from kairyaquest.modules.tutoring.domain import TipoDeAcao
from kairyaquest.modules.tutoring.groq_provider import MODELO_GROQ, ProvedorGroq
from kairyaquest.modules.tutoring.persona import persona_do_idioma
from kairyaquest.modules.tutoring.provider import (
    MensagemDoTurno,
    Proposta,
    ProvedorIndisponivelError,
    TempoEsgotadoError,
    Turno,
)
from kairyaquest.modules.tutoring.schemas import RescheduleProposal

_API_REAL = "api.groq.com"

ID_DA_MISSAO = 7

_PEDIDO = (
    f"Estou sem tempo essa semana. Adie a missão #{ID_DA_MISSAO} para sexta, "
    "às 18h no horário de Brasília."
)


def _missao(agora: datetime) -> Mission:
    return Mission(
        id=ID_DA_MISSAO,
        instructions="Revisar recursão: 5 exercícios do capítulo 4",
        completion_criterion="5 exercícios resolvidos",
        difficulty=2,
        estimated_minutes=45,
        deadline=agora + timedelta(days=1),
        mission_type=MissionType.AVULSA,
        state=MissionState.PENDENTE,
    )


def turno(agora: datetime) -> Turno:
    base = montar_turno(
        persona=persona_do_idioma(Idioma.PT_BR),
        agora=agora,
        pendentes=[_missao(agora)],
        progresso=camada3._SEM_PROGRESSO,
        historico=[],
    )
    return Turno(
        sistema=base.sistema,
        contexto=base.contexto,
        mensagens=(MensagemDoTurno("user", _PEDIDO),),
    )


def capturar(
    provedor: ProvedorGroq, espiao: Espiao, *, agora: datetime
) -> tuple[list[str], list[Proposta]]:
    propostas = [
        evento
        for evento in provedor.responder(turno(agora))
        if isinstance(evento, Proposta)
    ]
    return camada3.sequencia_de_tipos(espiao.linhas()), propostas


def problema_da_proposta(
    propostas: Sequence[Proposta], *, agora: datetime
) -> str | None:
    if not propostas:
        return "o modelo nao propos nada"
    proposta = propostas[-1]
    if proposta.nome != TipoDeAcao.REAGENDAR_MISSAO.value:
        return f"o modelo chamou {proposta.nome}"
    try:
        valida = RescheduleProposal.model_validate(proposta.entrada)
    except ValidationError as erro:
        campos = [".".join(map(str, e["loc"])) for e in erro.errors()]
        return f"o RescheduleProposal recusou (campos: {campos})"
    if valida.mission_id != ID_DA_MISSAO:
        return f"o modelo reagendou outra missao (#{valida.mission_id})"
    if valida.new_deadline <= agora:
        return "o novo prazo esta no passado"
    return None


def main() -> None:
    endpoint = groq_provider.ENDPOINT_GROQ
    if urlsplit(endpoint).hostname != _API_REAL:
        raise SystemExit(
            "a camada 3 so grava a API real; o endpoint aponta para "
            f"'{urlsplit(endpoint).hostname}'"
        )
    settings = Settings()
    if settings.groq_api_key is None:
        raise SystemExit("sem KAIRYAQUEST_GROQ_API_KEY no ambiente; nada foi gravado")
    provedor, espiao = provedor_espionado(
        chave=settings.groq_api_key.get_secret_value(),
        endpoint=endpoint,
        max_tokens=settings.tutor_max_tokens,
        timeout_segundos=settings.tutor_timeout_seconds,
    )
    agora = datetime.now(UTC)
    try:
        tipos, propostas = capturar(provedor, espiao, agora=agora)
    except (ProvedorIndisponivelError, TempoEsgotadoError) as erro:
        causa = erro.__cause__
        raise SystemExit(
            f"{type(erro).__name__} ({type(causa).__name__}); nada foi gravado"
        ) from None
    json.dump({"eventos": tipos}, sys.stdout)
    sys.stdout.write("\n")
    for proposta in propostas:
        json.dump(
            {
                "ferramenta": proposta.nome,
                "reason": proposta.entrada.get("reason"),
                "new_deadline": proposta.entrada.get("new_deadline"),
                "mission_id": proposta.entrada.get("mission_id"),
            },
            sys.stdout,
        )
        sys.stdout.write("\n")
    problema = problema_da_proposta(propostas, agora=agora)
    if problema is not None:
        raise SystemExit(f"reprovado: {problema}; nada foi gravado")
    gravada = json.loads(camada3.REFERENCIA.read_text())["eventos"]
    if camada3.comparavel(tipos) == camada3.comparavel(gravada):
        print("aprovado; a sequencia e a da referencia gravada, que fica como esta")
        return
    camada3.REFERENCIA.write_text(
        json.dumps(
            {
                "capturada_em": datetime.now(UTC).date().isoformat(),
                "sdk": f"httpx2=={httpx2.__version__}",
                "modelo": MODELO_GROQ,
                "eventos": tipos,
            },
            indent=2,
        )
        + "\n"
    )
    print("aprovado; a sequencia MUDOU e a referencia da conversa foi regravada")


if __name__ == "__main__":
    main()
