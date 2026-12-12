"""Camada 3 da conclusao tardia no contexto (pendencia 180): o cenario da
diaria de ontem em andamento pelo `ProvedorGroq.responder` de producao."""

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest

from integration import camada3, camada3_da_conclusao_tardia
from integration.conftest import TIMEOUT_FOLGADO
from integration.espiao import provedor_espionado
from integration.provedor_falso import (
    ChamadaDeFerramenta,
    Roteiro,
    ServidorGroqFalso,
    Texto,
)
from kairyaquest.core.idioma import Idioma
from kairyaquest.modules.tutoring.domain import TipoDeAcao
from kairyaquest.modules.tutoring.persona import persona_do_idioma
from kairyaquest.modules.tutoring.provider import Proposta

AGORA = datetime(2026, 10, 1, 15, tzinfo=UTC)


def _capturar(
    falso: ServidorGroqFalso,
) -> tuple[list[str], list[Proposta], str]:
    provedor, espiao = provedor_espionado(
        chave="gsk-teste",
        endpoint=falso.endpoint,
        max_tokens=256,
        timeout_segundos=TIMEOUT_FOLGADO,
    )
    return camada3_da_conclusao_tardia.capturar(provedor, espiao, agora=AGORA)


def test_o_contexto_traz_a_diaria_de_ontem_tardia_e_a_avulsa_pelo_id(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("Certo.",)),))
    _capturar(falso)
    corpo = falso.recebidas[-1].corpo
    recebida = falso.recebidas[-1]
    assert recebida.persona_do_sistema == persona_do_idioma(Idioma.PT_BR)
    contexto = recebida.dados_do_contexto
    assert contexto["late_cycle_missions"] == [
        {
            "kind": "diária de ontem",
            "instructions": "Resolver 5 exercícios de laço",
            "started_at": "2026-10-01T02:40:00+00:00",
            "complete_before_utc": "2026-10-02T03:00:00+00:00",
            "complete_before_sao_paulo": "2026-10-02T00:00:00-03:00",
            "days_left": 0,
        }
    ]
    assert camada3_da_conclusao_tardia.ID_DA_AVULSA in [
        m["id"] for m in contexto["pending_missions"]
    ]
    assert "diária de ontem" in corpo["messages"][3]["content"]
    assert [t["function"]["name"] for t in corpo["tools"]] == [
        TipoDeAcao.CRIAR_MISSAO.value,
        TipoDeAcao.REAGENDAR_MISSAO.value,
        TipoDeAcao.PROPOR_PLANO.value,
        TipoDeAcao.DIVIDIR_MISSAO.value,
        TipoDeAcao.ENVIAR_ATIVIDADE.value,
        TipoDeAcao.PEDIR_AVALIACAO.value,
    ]
    assert len(falso.recebidas) == 1


def test_a_captura_devolve_o_texto_e_nenhuma_proposta(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("Ainda dá ", "para concluir.")),))
    tipos, propostas, texto = _capturar(falso)

    assert propostas == []
    assert texto == "Ainda dá para concluir."
    assert tipos[-1] == "done"


def test_a_sequencia_sem_ferramenta_e_a_da_referencia_sem_o_bloco_da_ferramenta(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("Ainda dá.",)),))
    tipos, _, _ = _capturar(falso)
    referencia = json.loads(camada3.REFERENCIA.read_text())["eventos"]

    assert camada3_da_conclusao_tardia.sem_bloco_de_ferramenta(
        camada3.comparavel(referencia)
    ) == camada3.comparavel(tipos)


def test_sem_bloco_de_ferramenta_tira_so_o_bloco_da_ferramenta() -> None:
    tipos = [
        "chunk:text",
        "chunk:tool_calls",
        "chunk:finish:tool_calls",
        "done",
    ]
    assert camada3_da_conclusao_tardia.sem_bloco_de_ferramenta(tipos) == [
        "chunk:text",
        "chunk:finish:stop",
        "done",
    ]


def test_o_reagendamento_proposto_pelo_falso_aparece_na_captura(
    falso: ServidorGroqFalso,
) -> None:
    entrada = {
        "mission_id": camada3_da_conclusao_tardia.ID_DA_AVULSA,
        "new_deadline": "2026-10-03T21:00:00Z",
        "reason": "falta_de_tempo",
    }
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Vou mover.",)),
            ChamadaDeFerramenta(entrada, nome=TipoDeAcao.REAGENDAR_MISSAO.value),
        )
    )
    _, propostas, _ = _capturar(falso)

    assert propostas == [Proposta(TipoDeAcao.REAGENDAR_MISSAO.value, entrada)]


@pytest.mark.parametrize(
    ("propostas", "tipos", "esperado"),
    [
        ([], ["chunk:text", "chunk:finish:stop", "done"], None),
        (
            [Proposta("reschedule_mission", {"mission_id": 7})],
            ["chunk:text", "chunk:finish:stop", "done"],
            "o modelo propos reschedule_mission",
        ),
        (
            [],
            ["chunk:text", "chunk:finish:stop"],
            "o stream terminou sem done",
        ),
    ],
)
def test_o_veredito_da_conclusao_tardia(
    propostas: list[Proposta], tipos: list[str], esperado: str | None
) -> None:
    problema = camada3_da_conclusao_tardia.problema(propostas, tipos)
    if esperado is None:
        assert problema is None
    else:
        assert problema is not None
        assert esperado in problema


def test_a_captura_da_conclusao_tardia_recusa_o_que_nao_e_a_api_real(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    destino = tmp_path / "referencia.json"
    monkeypatch.setattr(camada3, "REFERENCIA", destino)
    with pytest.raises(SystemExit, match="so mede a API real"):
        camada3_da_conclusao_tardia.main()
    assert not destino.exists()
