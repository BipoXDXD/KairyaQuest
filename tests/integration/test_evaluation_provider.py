"""O provedor avalia contra o falso: `tool_choice` auto com
`parallel_tool_calls=False` e a ferramenta em modo `strict` (EM3)."""

import pytest

from integration.conftest import TIMEOUT_DA_DEMORA
from integration.provedor_falso import (
    APOS_O_PRIMEIRO_PEDACO,
    ChamadaDeFerramenta,
    Roteiro,
    ServidorGroqFalso,
    Texto,
)
from kairyaquest.modules.tutoring.groq_provider import MAX_TOKENS_DA_AVALIACAO
from kairyaquest.modules.tutoring.provider import (
    Ferramenta,
    MensagemDoTurno,
    ProvedorIndisponivelError,
    TempoEsgotadoError,
    Turno,
)
from kairyaquest.modules.tutoring.service import Tutoria

FERRAMENTA = Ferramenta(
    nome="record_evaluation",
    descricao="Registra o veredito.",
    esquema={
        "type": "object",
        "properties": {"verdict": {"type": "string"}},
        "required": ["verdict"],
    },
)
TURNO = Turno(
    sistema="Avalie.", mensagens=(MensagemDoTurno("user", '{"evidence": "x"}'),)
)


def test_avaliar_devolve_a_entrada_da_ferramenta(
    falso: ServidorGroqFalso, tutoria: Tutoria
) -> None:
    falso.roteiro = Roteiro(
        blocos=(ChamadaDeFerramenta({"verdict": "atende"}, nome="record_evaluation"),)
    )
    assert tutoria.provedor.avaliar(TURNO, FERRAMENTA).entrada == {"verdict": "atende"}


def test_avaliar_pede_a_ferramenta_com_tool_choice_auto_e_strict(
    falso: ServidorGroqFalso, tutoria: Tutoria
) -> None:
    """EM3: `tool_choice` e `"auto"`, `parallel_tool_calls` e `False` e a
    ferramenta vai com `"strict": True`."""
    falso.roteiro = Roteiro(
        blocos=(ChamadaDeFerramenta({"verdict": "atende"}, nome="record_evaluation"),)
    )
    tutoria.provedor.avaliar(TURNO, FERRAMENTA)
    corpo = falso.recebidas[-1].corpo
    assert corpo["tool_choice"] == "auto"
    assert corpo["parallel_tool_calls"] is False
    assert [t["function"]["name"] for t in corpo["tools"]] == ["record_evaluation"]
    assert corpo["tools"][0]["function"]["strict"] is True
    assert corpo["tools"][0]["function"]["parameters"] == FERRAMENTA.esquema
    assert corpo["messages"] == [
        {"role": "system", "content": TURNO.sistema},
        {"role": "user", "content": '{"evidence": "x"}'},
    ]


def test_avaliar_manda_o_max_tokens_proprio_da_avaliacao(
    falso: ServidorGroqFalso, tutoria: Tutoria
) -> None:
    falso.roteiro = Roteiro(
        blocos=(ChamadaDeFerramenta({"verdict": "atende"}, nome="record_evaluation"),)
    )
    tutoria.provedor.avaliar(TURNO, FERRAMENTA)
    assert (
        falso.recebidas[-1].corpo["max_completion_tokens"]
        == MAX_TOKENS_DA_AVALIACAO
        == 2048
    )


def test_avaliar_sem_chamar_a_ferramenta_e_none(
    falso: ServidorGroqFalso, tutoria: Tutoria
) -> None:
    """Com `tool_choice` auto o modelo PODE so conversar: resposta so de texto
    (`stop`, sem `tool_calls`) e `None`, nao erro."""
    falso.roteiro = Roteiro(blocos=(Texto(("Nao vou avaliar.",)),))
    assert tutoria.provedor.avaliar(TURNO, FERRAMENTA).entrada is None


def test_avaliar_ignora_chamada_de_outra_ferramenta(
    falso: ServidorGroqFalso, tutoria: Tutoria
) -> None:
    falso.roteiro = Roteiro(
        blocos=(ChamadaDeFerramenta({"instructions": "x"}, nome="create_mission"),)
    )
    assert tutoria.provedor.avaliar(TURNO, FERRAMENTA).entrada is None


def test_avaliar_com_duas_chamadas_da_mesma_ferramenta_e_none(
    falso: ServidorGroqFalso, tutoria: Tutoria
) -> None:
    falso.roteiro = Roteiro(
        blocos=(
            ChamadaDeFerramenta({"verdict": "nao_atende"}, nome="record_evaluation"),
            ChamadaDeFerramenta({"verdict": "atende"}, nome="record_evaluation"),
        )
    )
    assert tutoria.provedor.avaliar(TURNO, FERRAMENTA).entrada is None


def test_avaliar_com_uma_chamada_da_ferramenta_e_outra_de_outra_devolve_a_da_ferramenta(
    falso: ServidorGroqFalso, tutoria: Tutoria
) -> None:
    falso.roteiro = Roteiro(
        blocos=(
            ChamadaDeFerramenta({"instructions": "x"}, nome="create_mission"),
            ChamadaDeFerramenta({"verdict": "atende"}, nome="record_evaluation"),
        )
    )
    assert tutoria.provedor.avaliar(TURNO, FERRAMENTA).entrada == {"verdict": "atende"}


def test_avaliar_com_stream_cortado_e_provedor_indisponivel(
    falso: ServidorGroqFalso, tutoria: Tutoria
) -> None:
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("parcial",)),
            ChamadaDeFerramenta({"verdict": "atende"}, nome="record_evaluation"),
        ),
        cortar_apos_eventos=APOS_O_PRIMEIRO_PEDACO,
    )
    with pytest.raises(ProvedorIndisponivelError):
        tutoria.provedor.avaliar(TURNO, FERRAMENTA)


def test_avaliar_com_a_ferramenta_completa_mas_sem_done_e_indisponivel(
    falso: ServidorGroqFalso, tutoria: Tutoria
) -> None:
    falso.roteiro = Roteiro(
        blocos=(ChamadaDeFerramenta({"verdict": "atende"}, nome="record_evaluation"),),
        cortar_apos_eventos=2,
    )
    with pytest.raises(ProvedorIndisponivelError):
        tutoria.provedor.avaliar(TURNO, FERRAMENTA)


def test_avaliar_com_resposta_truncada_por_length_e_none(
    falso: ServidorGroqFalso, tutoria: Tutoria
) -> None:
    falso.roteiro = Roteiro(
        blocos=(ChamadaDeFerramenta({"verdict": "atende"}, nome="record_evaluation"),),
        stop_reason="length",
    )
    assert tutoria.provedor.avaliar(TURNO, FERRAMENTA).entrada is None


def test_avaliar_com_erro_http_e_provedor_indisponivel(
    falso: ServidorGroqFalso, tutoria: Tutoria
) -> None:
    falso.roteiro = Roteiro(status_http=500)
    with pytest.raises(ProvedorIndisponivelError):
        tutoria.provedor.avaliar(TURNO, FERRAMENTA)


@pytest.mark.parametrize("prazo_do_provedor", [TIMEOUT_DA_DEMORA])
def test_avaliar_com_demora_e_tempo_esgotado(
    falso: ServidorGroqFalso, tutoria: Tutoria
) -> None:
    falso.roteiro = Roteiro(atrasar_cabecalhos=TIMEOUT_DA_DEMORA * 3)
    with pytest.raises(TempoEsgotadoError):
        tutoria.provedor.avaliar(TURNO, FERRAMENTA)
