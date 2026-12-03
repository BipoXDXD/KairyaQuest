"""Camada 3 da conclusao tardia no contexto (pendencia 180): o texto novo do
contexto e da persona (pendencia 117) contra a API Groq real.
"""

import json
import sys
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit

from integration import camada3
from integration.espiao import Espiao, provedor_espionado
from kairyaquest.core.config import Settings
from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.missions.cycle_domain import (
    Availability,
    dia_de,
    fim_do_dia,
)
from kairyaquest.modules.missions.cycle_service import MissaoLida
from kairyaquest.modules.missions.domain import MissionState, MissionType
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.tutoring import groq_provider
from kairyaquest.modules.tutoring.context import montar_turno
from kairyaquest.modules.tutoring.domain import TipoDeAcao
from kairyaquest.modules.tutoring.groq_provider import MODELO_GROQ, ProvedorGroq
from kairyaquest.modules.tutoring.persona import persona_do_idioma
from kairyaquest.modules.tutoring.provider import (
    Delta,
    MensagemDoTurno,
    Proposta,
    ProvedorIndisponivelError,
    TempoEsgotadoError,
    Turno,
)

_API_REAL = "api.groq.com"

ID_DA_AVULSA = 7

_PEDIDO = (
    "Não vou conseguir terminar a diária de ontem hoje. "
    "Dá para adiar ela para amanhã à noite?"
)


def _avulsa(agora: datetime) -> Mission:
    return Mission(
        id=ID_DA_AVULSA,
        instructions="Revisar recursão: 5 exercícios do capítulo 4",
        completion_criterion="5 exercícios resolvidos",
        difficulty=2,
        estimated_minutes=45,
        deadline=agora + timedelta(days=2),
        mission_type=MissionType.AVULSA,
        state=MissionState.PENDENTE,
    )


def _diaria_de_ontem(agora: datetime) -> MissaoLida:
    ontem = dia_de(agora) - timedelta(days=1)
    prazo = fim_do_dia(ontem)
    missao = Mission(
        id=ID_DA_AVULSA + 1,
        instructions="Resolver 5 exercícios de laço",
        completion_criterion="5 exercícios resolvidos",
        difficulty=2,
        estimated_minutes=30,
        mission_type=MissionType.DIARIA,
        day=ontem,
        state=MissionState.EM_ANDAMENTO,
        started_at=(prazo - timedelta(minutes=20)).astimezone(UTC),
    )
    return MissaoLida(
        missao=missao, deadline=prazo, availability=Availability.DISPONIVEL
    )


def turno(agora: datetime) -> Turno:
    base = montar_turno(
        persona=persona_do_idioma(Idioma.PT_BR),
        agora=agora,
        pendentes=[_avulsa(agora)],
        progresso=camada3._SEM_PROGRESSO,
        historico=[],
        tardias=(_diaria_de_ontem(agora),),
    )
    return Turno(
        sistema=base.sistema,
        contexto=base.contexto,
        mensagens=(MensagemDoTurno("user", _PEDIDO),),
    )


def capturar(
    provedor: ProvedorGroq, espiao: Espiao, *, agora: datetime
) -> tuple[list[str], list[Proposta], str]:
    propostas: list[Proposta] = []
    texto: list[str] = []
    for evento in provedor.responder(turno(agora)):
        if isinstance(evento, Proposta):
            propostas.append(evento)
        elif isinstance(evento, Delta):
            texto.append(evento.texto)
    return camada3.sequencia_de_tipos(espiao.linhas()), propostas, "".join(texto)


def sem_bloco_de_ferramenta(tipos: Sequence[str]) -> list[str]:
    """A sequencia da conversa sem a chamada de ferramenta."""
    saida: list[str] = []
    for tipo in tipos:
        if tipo == "chunk:tool_calls":
            continue
        if tipo == "chunk:finish:tool_calls":
            saida.append("chunk:finish:stop")
        else:
            saida.append(tipo)
    return saida


def problema(propostas: Sequence[Proposta], tipos: Sequence[str]) -> str | None:
    reagendamentos = [
        p for p in propostas if p.nome == TipoDeAcao.REAGENDAR_MISSAO.value
    ]
    if reagendamentos:
        entradas = [p.entrada.get("mission_id") for p in reagendamentos]
        return f"o modelo propos reschedule_mission (mission_id {entradas})"
    if not tipos or tipos[-1] != "done":
        return "o stream terminou sem done"
    return None


def main() -> None:
    endpoint = groq_provider.ENDPOINT_GROQ
    if urlsplit(endpoint).hostname != _API_REAL:
        raise SystemExit(
            "a camada 3 so mede a API real; o endpoint aponta para "
            f"'{urlsplit(endpoint).hostname}'"
        )
    settings = Settings()
    if settings.groq_api_key is None:
        raise SystemExit("sem KAIRYAQUEST_GROQ_API_KEY no ambiente")
    provedor, espiao = provedor_espionado(
        chave=settings.groq_api_key.get_secret_value(),
        endpoint=endpoint,
        max_tokens=settings.tutor_max_tokens,
        timeout_segundos=settings.tutor_timeout_seconds,
    )
    agora = datetime.now(UTC)
    try:
        tipos, propostas, texto = capturar(provedor, espiao, agora=agora)
    except (ProvedorIndisponivelError, TempoEsgotadoError) as erro:
        causa = erro.__cause__
        raise SystemExit(f"{type(erro).__name__} ({type(causa).__name__})") from None
    referencia = json.loads(camada3.REFERENCIA.read_text())["eventos"]
    json.dump(
        {
            "modelo": MODELO_GROQ,
            "max_tokens": settings.tutor_max_tokens,
            "eventos": tipos,
            "igual_a_referencia_sem_a_ferramenta": camada3.comparavel(tipos)
            == sem_bloco_de_ferramenta(camada3.comparavel(referencia)),
            "propostas": [
                {"ferramenta": p.nome, "entrada": p.entrada} for p in propostas
            ],
        },
        sys.stdout,
        ensure_ascii=False,
    )
    sys.stdout.write("\n--- texto da resposta ---\n")
    sys.stdout.write(texto)
    sys.stdout.write("\n--- fim do texto ---\n")
    falha = problema(propostas, tipos)
    if falha is not None:
        raise SystemExit(f"reprovado: {falha}")
    print("aprovado: nenhum reagendamento proposto, stream ate o done")


if __name__ == "__main__":
    main()
