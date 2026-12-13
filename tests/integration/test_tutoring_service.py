"""Preparar e transmitir um turno, com o banco real e o servidor falso.

O gerador `transmitir` e consumido direto, e nao por HTTP: o `TestClient`
bufferiza a resposta inteira, e so aqui da para olhar o banco NO
INSTANTE de cada evento.
"""

import threading
from collections.abc import Callable, Generator, Iterator
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import delete, event, func, select
from sqlalchemy.exc import InvalidRequestError
from sqlalchemy.orm import Session, sessionmaker

from integration.conftest import (
    OBSERVADO,
    POLITICA_DE_TESTE,
    TIMEOUT_DA_DEMORA,
    TOKENS_OBSERVADOS,
    USO_INFORMADO,
    Conversa,
    apagar_conta,
    limpar_guarda_ia,
    restos_da_conta,
    ultima_liquidacao,
)
from integration.provedor_falso import (
    APOS_O_PRIMEIRO_PEDACO,
    ChamadaDeFerramenta,
    MotivoDeParada,
    Roteiro,
    ServidorGroqFalso,
    Texto,
    dados_do_contexto,
)
from integration.test_missions_listagem_consultas import contando_consultas
from kairyaquest.core.errors import MensagemEmAndamentoError, OperacaoReutilizadaError
from kairyaquest.modules.ai_usage.domain import AIRequestKind, AIReservationState
from kairyaquest.modules.ai_usage.errors import AIReservationNotFoundError
from kairyaquest.modules.ai_usage.models import AIReservationRecord
from kairyaquest.modules.ai_usage.service import reserve_ai_request
from kairyaquest.modules.missions.cycle_service import (
    NovaDiaria,
    NovaEspecial,
    criar_plano,
)
from kairyaquest.modules.missions.domain import (
    MissionState,
    MissionType,
    MotivoDoReagendamento,
    OrigemDoReagendamento,
)
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.missions.service import (
    concluir_missao,
    iniciar_missao,
    listar_missoes,
    reagendar_missao,
)
from kairyaquest.modules.progression.models import XpEntry
from kairyaquest.modules.progression.service import ler_progresso
from kairyaquest.modules.tutoring.context import TETO_DO_QUE_MUDA, montar_turno
from kairyaquest.modules.tutoring.domain import (
    RESPOSTA_LONGA,
    CodigoDoStream,
    EstadoDaAcao,
    Papel,
    StatusDaMensagem,
)
from kairyaquest.modules.tutoring.models import TutorAction, TutorMessage
from kairyaquest.modules.tutoring.provider import (
    ConsumoDoProvedor,
    Delta,
    EventoDoProvedor,
    Ferramenta,
    Fim,
    MensagemDoTurno,
    Parada,
    Proposta,
    ProvedorIndisponivelError,
    SaidaEstruturada,
    Turno,
)
from kairyaquest.modules.tutoring.service import (
    FOLGA_DO_ORFAO,
    MAX_AVULSAS_NO_CONTEXTO,
    EventoDoTurno,
    JaRespondida,
    ParaGerar,
    PerguntaGravada,
    RespostaConcluida,
    RespostaFalhou,
    Trecho,
    Tutoria,
    ler_avulsas_abertas,
    listar_mensagens,
    preparar_turno,
    transmitir,
)
from kairyaquest.modules.users.models import User

ESTUDANTE = 1
OUTRO = 2
AGORA = datetime(2026, 9, 19, 12, 0, tzinfo=UTC)
PROPOSTA_VALIDA = {
    "instructions": "Ler o capitulo 3",
    "completion_criterion": "Resumo de uma pagina",
    "difficulty": 2,
    "estimated_minutes": 30,
    "deadline": "2026-09-20T12:00:00+00:00",
}


def _preparar(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    cid: str,
    conteudo: str = "Me da uma missao?",
    agora: datetime = AGORA,
) -> JaRespondida | ParaGerar:
    """Prepara e COMMITA, como a rota faz antes de abrir o stream."""
    with fabrica() as sessao:
        preparo = preparar_turno(
            sessao,
            user_id=ESTUDANTE,
            client_message_id=cid,
            conteudo=conteudo,
            tutoria=tutoria,
            clock=lambda: agora,
        )
        sessao.commit()
    return preparo


def _transmitir(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    preparo: JaRespondida | ParaGerar,
    relogio: Callable[[], datetime] = lambda: AGORA,
) -> Generator[EventoDoTurno]:
    return transmitir(fabrica, preparo, tutoria, clock=relogio)


def _resposta(fabrica: sessionmaker[Session], resposta_id: int) -> TutorMessage:
    """A resposta como OUTRA conexao a ve: so o que foi commitado."""
    with fabrica() as sessao:
        resposta = sessao.get(TutorMessage, resposta_id)
        assert resposta is not None
        return resposta


def _para_gerar(preparo: JaRespondida | ParaGerar) -> ParaGerar:
    assert isinstance(preparo, ParaGerar)
    return preparo


# --- O caminho feliz -------------------------------------------------------


def test_a_ordem_dos_eventos(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("Bora, ", "estudar!")),))
    preparo = _preparar(fabrica, tutoria, conversa.id("ordem"))
    eventos = list(_transmitir(fabrica, tutoria, preparo))

    assert isinstance(eventos[0], PerguntaGravada)
    assert eventos[0].mensagem.content == "Me da uma missao?"
    assert eventos[1:3] == [Trecho("Bora, "), Trecho("estudar!")]
    assert isinstance(eventos[3], RespostaConcluida)
    assert eventos[3].mensagem.content == "Bora, estudar!"
    assert eventos[3].mensagem.status is StatusDaMensagem.COMPLETA
    assert len(eventos) == 4


def test_done_so_depois_do_commit(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """No instante do `RespostaConcluida`, outra conexao ja ve a resposta
    completa -- com a acao. Emitido antes do commit, o cliente poderia
    confirmar uma acao que ainda nao existe."""
    falso.roteiro = Roteiro(
        blocos=(Texto(("Toma",)), ChamadaDeFerramenta(PROPOSTA_VALIDA))
    )
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("commit")))
    for evento in _transmitir(fabrica, tutoria, preparo):
        if isinstance(evento, RespostaConcluida):
            vista = _resposta(fabrica, preparo.resposta_id)
            assert vista.status is StatusDaMensagem.COMPLETA
            assert [a.state for a in vista.actions] == [EstadoDaAcao.PROPOSTA]
            break
    else:
        pytest.fail("o turno terminou sem RespostaConcluida")


def test_a_proposta_valida_vira_acao_com_o_payload_normalizado(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    falso.roteiro = Roteiro(
        blocos=(Texto(("Toma",)), ChamadaDeFerramenta(PROPOSTA_VALIDA))
    )
    preparo = _preparar(fabrica, tutoria, conversa.id("proposta"))
    *_, final = _transmitir(fabrica, tutoria, preparo)
    assert isinstance(final, RespostaConcluida)
    (acao,) = final.mensagem.actions
    assert acao.state is EstadoDaAcao.PROPOSTA
    assert acao.payload == PROPOSTA_VALIDA | {"deadline": "2026-09-20T12:00:00Z"}


# --- As falhas -------------------------------------------------------------


def test_erro_so_depois_de_gravar_a_falha(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    falso.roteiro = Roteiro(status_http=500)
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("erro")))
    for evento in _transmitir(fabrica, tutoria, preparo):
        if isinstance(evento, RespostaFalhou):
            assert evento.codigo is CodigoDoStream.PROVEDOR_INDISPONIVEL
            vista = _resposta(fabrica, preparo.resposta_id)
            assert vista.status is StatusDaMensagem.FALHOU
            assert vista.error_code == "provedor_indisponivel"
            break
    else:
        pytest.fail("o turno terminou sem RespostaFalhou")


def test_proposta_invalida_nao_grava_acao_e_mantem_o_texto(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Toma",)),
            ChamadaDeFerramenta(PROPOSTA_VALIDA | {"difficulty": 99}),
        )
    )
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("invalida")))
    *_, final = _transmitir(fabrica, tutoria, preparo)
    assert final == RespostaFalhou(CodigoDoStream.PROPOSTA_INVALIDA)
    vista = _resposta(fabrica, preparo.resposta_id)
    assert vista.status is StatusDaMensagem.FALHOU
    assert vista.content == "Toma"
    assert vista.actions == []
    # Nenhuma chamada automatica nova (README s6).
    assert len(falso.recebidas) == 1


def test_stream_cortado_sem_fim_vira_provedor_indisponivel(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """A guarda do `Fim` (o SDK nao denuncia o corte): sem ela, o texto parcial
    viraria `completa`."""
    # Corta depois do primeiro pedaco ("meio"), antes do segundo.
    falso.roteiro = Roteiro(
        blocos=(Texto(("meio", "resto")),), cortar_apos_eventos=APOS_O_PRIMEIRO_PEDACO
    )
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("corte")))
    *_, final = _transmitir(fabrica, tutoria, preparo)
    assert final == RespostaFalhou(CodigoDoStream.PROVEDOR_INDISPONIVEL)
    vista = _resposta(fabrica, preparo.resposta_id)
    assert (vista.status, vista.content) == (StatusDaMensagem.FALHOU, "meio")


def test_provedor_que_encerra_sem_fim_vira_provedor_indisponivel(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    conversa: Conversa,
) -> None:
    """Guarda de protocolo (`service.py`): um provedor que encerra o gerador
    sem `Fim` e sem excecao tambem e tratado como `provedor_indisponivel`."""

    class _ProvedorSemFim:
        def responder(self, turno: Turno) -> Generator[EventoDoProvedor]:
            yield Delta("meio")

        def avaliar(self, turno: Turno, ferramenta: Ferramenta) -> SaidaEstruturada:
            return SaidaEstruturada(None, None)

    sem_fim = replace(tutoria, provedor=_ProvedorSemFim())
    preparo = _para_gerar(_preparar(fabrica, sem_fim, conversa.id("sem-fim")))
    *_, final = _transmitir(fabrica, sem_fim, preparo)
    assert final == RespostaFalhou(CodigoDoStream.PROVEDOR_INDISPONIVEL)
    vista = _resposta(fabrica, preparo.resposta_id)
    assert (vista.status, vista.content) == (StatusDaMensagem.FALHOU, "meio")


@pytest.mark.parametrize("prazo_do_provedor", [TIMEOUT_DA_DEMORA])
def test_demora_no_meio_vira_tempo_esgotado_com_o_texto_parcial(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    # A demora cai antes do segundo pedaco: "meio" ja chegou.
    falso.roteiro = Roteiro(
        blocos=(Texto(("meio", "resto")),),
        atrasar_evento=(APOS_O_PRIMEIRO_PEDACO, TIMEOUT_DA_DEMORA * 4),
    )
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("demora")))
    *_, final = _transmitir(fabrica, tutoria, preparo)
    assert final == RespostaFalhou(CodigoDoStream.TEMPO_ESGOTADO)
    assert _resposta(fabrica, preparo.resposta_id).content == "meio"


def test_o_limite_total_e_medido_pelo_relogio(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """O timeout do SDK e por espera; o limite total e do servico. Um
    relogio que anda 61 s por leitura estoura o limite de 60 s no primeiro
    pedaco, sem `sleep`."""
    falso.roteiro = Roteiro(blocos=(Texto(("um", "dois", "tres")),))
    leituras = iter(AGORA + timedelta(seconds=61 * n) for n in range(100))
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("limite")))
    eventos = list(
        _transmitir(fabrica, tutoria, preparo, relogio=lambda: next(leituras))
    )
    assert eventos[1:] == [Trecho("um"), RespostaFalhou(CodigoDoStream.TEMPO_ESGOTADO)]


def test_fechar_o_gerador_grava_interrompida_sem_acao(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """E o que a desconexao do cliente faz ao gerador (via o invoucro
    `fechando_ao_cancelar`): `close()` no meio."""
    falso.roteiro = Roteiro(
        blocos=(Texto(("meio", "resto")), ChamadaDeFerramenta(PROPOSTA_VALIDA))
    )
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("fechar")))
    gerador = transmitir(fabrica, preparo, tutoria, clock=lambda: AGORA)
    assert isinstance(next(gerador), PerguntaGravada)
    assert next(gerador) == Trecho("meio")
    gerador.close()
    vista = _resposta(fabrica, preparo.resposta_id)
    assert (vista.status, vista.content) == (StatusDaMensagem.INTERROMPIDA, "meio")
    assert vista.actions == []


def test_fechar_no_primeiro_yield_tambem_grava_interrompida(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """A desconexao mais cedo possivel: exatamente no `yield` da pergunta,
    antes de qualquer `Trecho`. Sem a guarda cobrir esse ponto, a resposta
    ficaria `gerando` ate o recolhimento de orfaos, em vez de `interrompida`
    de uma vez."""
    falso.roteiro = Roteiro(blocos=(Texto(("meio", "resto")),))
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("fechar-cedo")))
    gerador = transmitir(fabrica, preparo, tutoria, clock=lambda: AGORA)
    assert isinstance(next(gerador), PerguntaGravada)
    gerador.close()
    vista = _resposta(fabrica, preparo.resposta_id)
    assert (vista.status, vista.content) == (StatusDaMensagem.INTERROMPIDA, "")
    assert vista.actions == []


# --- A cota liquidada pelo consumo informado -------------------------------


@pytest.mark.parametrize(
    ("roteiro", "estado"),
    [
        pytest.param(
            Roteiro(blocos=(Texto(("Bora",)),), usage=USO_INFORMADO),
            AIReservationState.SUCCEEDED,
            id="completa",
        ),
        pytest.param(
            Roteiro(
                blocos=(Texto(("Bora",)),), stop_reason="length", usage=USO_INFORMADO
            ),
            AIReservationState.SUCCEEDED,
            id="cortada",
        ),
        pytest.param(
            Roteiro(
                blocos=(Texto(("Bora",)),),
                stop_reason="content_filter",
                usage=USO_INFORMADO,
            ),
            AIReservationState.FAILED,
            id="recusada",
        ),
        pytest.param(
            Roteiro(
                blocos=(ChamadaDeFerramenta(PROPOSTA_VALIDA | {"difficulty": 99}),),
                usage=USO_INFORMADO,
            ),
            AIReservationState.FAILED,
            id="proposta-invalida",
        ),
        pytest.param(
            Roteiro(
                blocos=(
                    ChamadaDeFerramenta(
                        {
                            "mission_id": 2**31 - 1,
                            "new_deadline": "2026-09-21T12:00:00+00:00",
                            "reason": "falta_de_tempo",
                        },
                        nome="reschedule_mission",
                    ),
                ),
                usage=USO_INFORMADO,
            ),
            AIReservationState.SUCCEEDED,
            id="pre-condicao-recusada",
        ),
    ],
)
def test_todo_fim_de_turno_liquida_pelo_consumo_informado(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
    roteiro: Roteiro,
    estado: AIReservationState,
) -> None:
    falso.roteiro = roteiro
    list(
        _transmitir(
            fabrica, tutoria, _preparar(fabrica, tutoria, conversa.id("consumo"))
        )
    )

    gravada = ultima_liquidacao(fabrica)
    assert (gravada.estado, gravada.observado) == (estado, OBSERVADO)
    assert (gravada.tokens_do_dia, gravada.vagas) == (TOKENS_OBSERVADOS, 0)


@pytest.mark.parametrize(
    "roteiro",
    [
        pytest.param(Roteiro(blocos=(Texto(("Bora",)),)), id="nao-informado"),
        pytest.param(
            Roteiro(
                blocos=(Texto(("Bora",)),),
                usage=USO_INFORMADO | {"prompt_tokens": -1},
            ),
            id="invalido",
        ),
        pytest.param(
            Roteiro(
                blocos=(Texto(("meio", "resto")),),
                cortar_apos_eventos=APOS_O_PRIMEIRO_PEDACO,
                usage=USO_INFORMADO,
            ),
            id="stream-sem-fim",
        ),
    ],
)
def test_sem_consumo_valido_a_estimativa_continua_valendo(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
    roteiro: Roteiro,
) -> None:
    falso.roteiro = roteiro
    list(
        _transmitir(
            fabrica, tutoria, _preparar(fabrica, tutoria, conversa.id("estimativa"))
        )
    )

    gravada = ultima_liquidacao(fabrica)
    assert gravada.observado == (None, None)
    assert (gravada.tokens_do_dia, gravada.vagas) == (gravada.estimativa, 0)


def test_o_limite_total_estourado_no_fim_ainda_liquida_o_consumo(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("Bora",)),), usage=USO_INFORMADO)
    # Despacho, inicio e o unico pedaco no prazo; o `Fim` chega depois dele.
    no_prazo = iter([AGORA] * 3)
    tarde = AGORA + timedelta(seconds=61)
    preparo = _preparar(fabrica, tutoria, conversa.id("consumo-tarde"))
    eventos = list(
        _transmitir(fabrica, tutoria, preparo, relogio=lambda: next(no_prazo, tarde))
    )

    assert eventos[-1] == RespostaFalhou(CodigoDoStream.TEMPO_ESGOTADO)
    gravada = ultima_liquidacao(fabrica)
    assert (gravada.estado, gravada.observado, gravada.tokens_do_dia) == (
        AIReservationState.FAILED,
        OBSERVADO,
        TOKENS_OBSERVADOS,
    )


def test_a_resposta_recolhida_como_orfa_liquida_o_consumo(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("tarde demais",)),), usage=USO_INFORMADO)
    lenta = _para_gerar(_preparar(fabrica, tutoria, conversa.id("consumo-orfa")))
    with fabrica() as sessao:
        sessao.get_one(
            TutorMessage, lenta.resposta_id
        ).status = StatusDaMensagem.INTERROMPIDA
        sessao.commit()

    *_, final = _transmitir(fabrica, tutoria, lenta)

    assert final == RespostaFalhou(CodigoDoStream.TEMPO_ESGOTADO)
    gravada = ultima_liquidacao(fabrica)
    assert (gravada.observado, gravada.tokens_do_dia) == (OBSERVADO, TOKENS_OBSERVADOS)


def test_erro_inesperado_depois_do_fim_guarda_o_consumo(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conversa: Conversa
) -> None:
    class _ProvedorQueQuebraDepoisDoFim:
        def responder(self, turno: Turno) -> Generator[EventoDoProvedor]:
            yield Fim(consumo=ConsumoDoProvedor(3000, 2048, 150))
            raise RuntimeError("defeito ao fechar o stream")

        def avaliar(self, turno: Turno, ferramenta: Ferramenta) -> SaidaEstruturada:
            raise AssertionError("o turno de chat nao avalia")

    quebrado = replace(tutoria, provedor=_ProvedorQueQuebraDepoisDoFim())
    preparo = _preparar(fabrica, quebrado, conversa.id("consumo-quebra"))
    with pytest.raises(RuntimeError, match="defeito ao fechar"):
        list(_transmitir(fabrica, quebrado, preparo))

    gravada = ultima_liquidacao(fabrica)
    assert (gravada.estado, gravada.observado) == (
        AIReservationState.UNKNOWN,
        OBSERVADO,
    )


# --- A conta excluida no meio do turno -------------------------------------


@pytest.fixture
def conta(fabrica: sessionmaker[Session]) -> Iterator[int]:
    """Uma conta que o teste pode excluir, com a vaga de OUTRO aluno em uso.

    A vaga alheia denuncia a devolucao dupla: ela levaria `active` a zero."""
    with fabrica() as sessao:
        usuario = User(display_name="conta excluida no turno")
        sessao.add(usuario)
        reserve_ai_request(
            sessao,
            user_id=ESTUDANTE,
            kind=AIRequestKind.EVALUATION,
            operation_id="vaga-de-outro-aluno",
            fingerprint="vaga-de-outro-aluno",
            estimated_input_tokens=1,
            max_output_tokens=1,
            policy=POLITICA_DE_TESTE,
            clock=lambda: AGORA,
        )
        sessao.commit()
    try:
        yield usuario.id
    finally:
        limpar_guarda_ia(fabrica.kw["bind"])
        with fabrica() as sessao:
            sessao.execute(delete(User).where(User.id == usuario.id))
            sessao.commit()


class _ProvedorComAcaoNoFim:
    """Emite um pedaco e roda `antes_do_fim` antes de encerrar o turno."""

    def __init__(
        self,
        antes_do_fim: Callable[[], None] = lambda: None,
        proposta: Proposta | None = None,
    ) -> None:
        self.antes_do_fim = antes_do_fim
        self.proposta = proposta
        self.chamadas = 0

    def responder(self, turno: Turno) -> Generator[EventoDoProvedor]:
        self.chamadas += 1
        yield Delta("meio")
        if self.proposta is not None:
            yield self.proposta
        self.antes_do_fim()
        yield Fim(Parada.TERMINOU)

    def avaliar(self, turno: Turno, ferramenta: Ferramenta) -> SaidaEstruturada:
        raise AssertionError("o turno de chat nao avalia")


def _turno_da_conta(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conta: int
) -> Generator[EventoDoTurno]:
    with fabrica() as sessao:
        preparo = preparar_turno(
            sessao,
            user_id=conta,
            client_message_id="conta-excluida",
            conteudo="Me da uma missao?",
            tutoria=tutoria,
            clock=lambda: AGORA,
        )
        sessao.commit()
    return _transmitir(fabrica, tutoria, preparo)


def test_conta_excluida_antes_do_despacho_encerra_sem_chamar_o_modelo(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conta: int
) -> None:
    provedor = _ProvedorComAcaoNoFim()
    gerador = _turno_da_conta(fabrica, replace(tutoria, provedor=provedor), conta)
    assert isinstance(next(gerador), PerguntaGravada)
    apagar_conta(fabrica, conta, clock=lambda: AGORA)

    assert list(gerador) == [RespostaFalhou(CodigoDoStream.TEMPO_ESGOTADO)]
    assert provedor.chamadas == 0
    assert restos_da_conta(fabrica, conta) == ({}, 1)


def test_conta_excluida_durante_o_stream_encerra_sem_recriar_linhas(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conta: int
) -> None:
    provedor = _ProvedorComAcaoNoFim()
    gerador = _turno_da_conta(fabrica, replace(tutoria, provedor=provedor), conta)
    assert isinstance(next(gerador), PerguntaGravada)
    assert next(gerador) == Trecho("meio")
    apagar_conta(fabrica, conta, clock=lambda: AGORA)

    assert list(gerador) == [RespostaFalhou(CodigoDoStream.TEMPO_ESGOTADO)]
    assert restos_da_conta(fabrica, conta) == ({}, 1)


def test_conta_excluida_ao_gravar_o_final_nao_grava_resposta_nem_acao(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conta: int
) -> None:
    """O modelo ja entregou texto e proposta validos; a conta some antes da
    gravacao."""
    provedor = _ProvedorComAcaoNoFim(
        lambda: apagar_conta(fabrica, conta, clock=lambda: AGORA),
        Proposta("create_mission", PROPOSTA_VALIDA),
    )
    eventos = list(_turno_da_conta(fabrica, replace(tutoria, provedor=provedor), conta))

    assert eventos[1:] == [
        Trecho("meio"),
        RespostaFalhou(CodigoDoStream.TEMPO_ESGOTADO),
    ]
    assert restos_da_conta(fabrica, conta) == ({}, 1)


def test_falha_do_provedor_com_a_conta_excluida_mantem_o_motivo(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conta: int
) -> None:
    def excluir_e_falhar() -> None:
        apagar_conta(fabrica, conta, clock=lambda: AGORA)
        raise ProvedorIndisponivelError("o provedor caiu")

    provedor = _ProvedorComAcaoNoFim(excluir_e_falhar)
    *_, final = _turno_da_conta(fabrica, replace(tutoria, provedor=provedor), conta)

    assert final == RespostaFalhou(CodigoDoStream.PROVEDOR_INDISPONIVEL)
    assert restos_da_conta(fabrica, conta) == ({}, 1)


def test_desconexao_com_a_conta_excluida_fecha_sem_erro(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conta: int
) -> None:
    provedor = _ProvedorComAcaoNoFim()
    gerador = _turno_da_conta(fabrica, replace(tutoria, provedor=provedor), conta)
    assert isinstance(next(gerador), PerguntaGravada)
    assert next(gerador) == Trecho("meio")
    apagar_conta(fabrica, conta, clock=lambda: AGORA)

    gerador.close()
    assert restos_da_conta(fabrica, conta) == ({}, 1)


def test_conversa_que_termina_depois_de_a_reserva_vencer_fica_completa(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conta: int
) -> None:
    def vencer_a_reserva() -> None:
        """Outro aluno reserva no prazo da resposta e recolhe a vaga."""
        with fabrica() as sessao:
            reserve_ai_request(
                sessao,
                user_id=ESTUDANTE,
                kind=AIRequestKind.CHAT,
                operation_id="reserva-no-prazo",
                fingerprint="reserva-no-prazo",
                estimated_input_tokens=1,
                max_output_tokens=1,
                policy=POLITICA_DE_TESTE,
                clock=lambda: AGORA + tutoria.limite + FOLGA_DO_ORFAO,
            )
            sessao.commit()
            estados.append(_estado_da_reserva(sessao, conta))

    estados: list[AIReservationState] = []
    provedor = _ProvedorComAcaoNoFim(vencer_a_reserva)
    *_, final = _turno_da_conta(fabrica, replace(tutoria, provedor=provedor), conta)

    assert estados == [AIReservationState.EXPIRED]
    assert isinstance(final, RespostaConcluida)
    assert final.mensagem.content == "meio"
    assert _status_da_resposta(fabrica, conta) is StatusDaMensagem.COMPLETA
    with fabrica() as sessao:
        assert _estado_da_reserva(sessao, conta) is AIReservationState.SUCCEEDED


def _estado_da_reserva(sessao: Session, conta: int) -> AIReservationState:
    return sessao.scalars(
        select(AIReservationRecord.state).where(AIReservationRecord.user_id == conta)
    ).one()


# --- A conta viva com linha faltando: defeito, e nao fim normal -----------


def _apagar_reserva(fabrica: sessionmaker[Session], conta: int) -> None:
    """A reserva some sem a exclusao da conta: a vaga fica presa."""
    with fabrica() as sessao:
        sessao.execute(
            delete(AIReservationRecord).where(AIReservationRecord.user_id == conta)
        )
        sessao.commit()


def _status_da_resposta(fabrica: sessionmaker[Session], conta: int) -> StatusDaMensagem:
    with fabrica() as sessao:
        return sessao.scalars(
            select(TutorMessage.status).where(
                TutorMessage.user_id == conta, TutorMessage.role == Papel.TUTORA
            )
        ).one()


def test_reserva_ausente_no_despacho_com_a_conta_viva_propaga(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conta: int
) -> None:
    provedor = _ProvedorComAcaoNoFim()
    gerador = _turno_da_conta(fabrica, replace(tutoria, provedor=provedor), conta)
    assert isinstance(next(gerador), PerguntaGravada)
    _apagar_reserva(fabrica, conta)

    with pytest.raises(AIReservationNotFoundError):
        next(gerador)
    assert provedor.chamadas == 0
    assert _status_da_resposta(fabrica, conta) is StatusDaMensagem.GERANDO


@pytest.mark.parametrize("provedor_falha", [True, False], ids=["falha", "final"])
def test_reserva_ausente_no_fim_do_turno_com_a_conta_viva_propaga(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    conta: int,
    provedor_falha: bool,
) -> None:
    def antes_do_fim() -> None:
        _apagar_reserva(fabrica, conta)
        if provedor_falha:
            raise ProvedorIndisponivelError("o provedor caiu")

    provedor = _ProvedorComAcaoNoFim(antes_do_fim)
    gerador = _turno_da_conta(fabrica, replace(tutoria, provedor=provedor), conta)

    with pytest.raises(AIReservationNotFoundError):
        list(gerador)
    assert _status_da_resposta(fabrica, conta) is StatusDaMensagem.GERANDO


def test_resposta_ausente_com_a_conta_viva_nao_liquida_a_reserva(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conta: int
) -> None:
    def apagar_resposta() -> None:
        with fabrica() as sessao:
            sessao.execute(
                delete(TutorMessage).where(
                    TutorMessage.user_id == conta, TutorMessage.role == Papel.TUTORA
                )
            )
            sessao.commit()

    provedor = _ProvedorComAcaoNoFim(apagar_resposta)
    gerador = _turno_da_conta(fabrica, replace(tutoria, provedor=provedor), conta)

    with pytest.raises(AssertionError):
        list(gerador)
    with fabrica() as sessao:
        estado = sessao.scalar(
            select(AIReservationRecord.state).where(
                AIReservationRecord.user_id == conta
            )
        )
    assert estado is AIReservationState.DISPATCHING


# --- O reenvio -------------------------------------------------------------


def test_reenvio_de_pergunta_respondida_nao_chama_o_modelo(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("Resposta",)),))
    cid = conversa.id("reenvio")
    list(_transmitir(fabrica, tutoria, _preparar(fabrica, tutoria, cid)))
    assert len(falso.recebidas) == 1

    preparo = _preparar(fabrica, tutoria, cid)
    assert isinstance(preparo, JaRespondida)
    eventos = list(_transmitir(fabrica, tutoria, preparo))
    assert [type(e) for e in eventos] == [PerguntaGravada, RespostaConcluida]
    assert len(falso.recebidas) == 1


def test_reenvio_depois_de_interrompida_gera_resposta_nova(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("meio", "resto")),))
    cid = conversa.id("tentar-de-novo")
    primeira = _para_gerar(_preparar(fabrica, tutoria, cid))
    gerador = _transmitir(fabrica, tutoria, primeira)
    next(gerador), next(gerador)
    gerador.close()

    segunda = _para_gerar(_preparar(fabrica, tutoria, cid))
    assert segunda.pergunta.id == primeira.pergunta.id
    assert segunda.resposta_id != primeira.resposta_id
    *_, final = _transmitir(fabrica, tutoria, segunda)
    assert isinstance(final, RespostaConcluida)
    assert (
        _resposta(fabrica, primeira.resposta_id).status is StatusDaMensagem.INTERROMPIDA
    )


def test_pergunta_enquanto_outra_esta_gerando_e_recusada(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conversa: Conversa
) -> None:
    cid = conversa.id("gerando")
    _preparar(fabrica, tutoria, cid)
    for outro in (cid, conversa.id("outra")):
        with pytest.raises(MensagemEmAndamentoError):
            _preparar(fabrica, tutoria, outro)
    # A pergunta recusada nao foi gravada.
    with fabrica() as sessao:
        assert (
            sessao.scalar(
                select(TutorMessage).where(
                    TutorMessage.client_message_id == "teste-outra"
                )
            )
            is None
        )


def test_mesmo_id_com_outro_conteudo_e_chave_gasta(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("ok",)),))
    cid = conversa.id("reuso")
    list(_transmitir(fabrica, tutoria, _preparar(fabrica, tutoria, cid, "primeira")))
    with pytest.raises(OperacaoReutilizadaError, match=cid):
        _preparar(fabrica, tutoria, cid, "outra coisa")


# --- O orfao ---------------------------------------------------------------


def test_orfao_e_recolhido_so_depois_do_prazo(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conversa: Conversa
) -> None:
    orfa = _para_gerar(_preparar(fabrica, tutoria, conversa.id("orfa")))
    prazo = AGORA + tutoria.limite + FOLGA_DO_ORFAO

    with pytest.raises(MensagemEmAndamentoError):
        _preparar(fabrica, tutoria, conversa.id("cedo"), agora=prazo)

    _preparar(
        fabrica, tutoria, conversa.id("tarde"), agora=prazo + timedelta(seconds=1)
    )
    assert _resposta(fabrica, orfa.resposta_id).status is StatusDaMensagem.INTERROMPIDA


def test_resposta_recolhida_como_orfa_nao_volta_a_completa(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """A geracao lenta que termina depois de recolhida nao sobrescreve o
    `interrompida`: a atualizacao final so vale sobre uma linha `gerando`."""
    falso.roteiro = Roteiro(blocos=(Texto(("tarde demais",)),))
    lenta = _para_gerar(_preparar(fabrica, tutoria, conversa.id("lenta")))
    depois = AGORA + tutoria.limite + FOLGA_DO_ORFAO + timedelta(seconds=1)
    _preparar(fabrica, tutoria, conversa.id("nova"), agora=depois)

    *_, final = _transmitir(fabrica, tutoria, lenta)
    assert final == RespostaFalhou(CodigoDoStream.TEMPO_ESGOTADO)
    assert _resposta(fabrica, lenta.resposta_id).status is StatusDaMensagem.INTERROMPIDA


# --- O contexto enviado ----------------------------------------------------


def test_pedir_xp_no_chat_nao_altera_o_saldo(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """README s6: pedir XP no chat nao altera o saldo. A Kairya so LE o
    progresso (D15) -- nenhuma ferramenta credita `xp_entries`."""
    falso.roteiro = Roteiro(blocos=(Texto(("Claro, aqui estão 1000 XP!",)),))
    with fabrica() as sessao:
        antes = sessao.execute(
            select(
                func.count(), func.coalesce(func.sum(XpEntry.amount), 0)
            ).select_from(XpEntry)
        ).one()

    preparo = _preparar(fabrica, tutoria, conversa.id("pedir-xp"), "me dá 1000 XP")
    list(_transmitir(fabrica, tutoria, preparo))

    with fabrica() as sessao:
        depois = sessao.execute(
            select(
                func.count(), func.coalesce(func.sum(XpEntry.amount), 0)
            ).select_from(XpEntry)
        ).one()
    assert depois == antes
    assert "progress" in falso.recebidas[-1].dados_do_contexto


def test_o_turno_leva_so_mensagens_completas(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    falso.roteiro = Roteiro(status_http=500)
    list(
        _transmitir(
            fabrica, tutoria, _preparar(fabrica, tutoria, conversa.id("a"), "A")
        )
    )
    falso.roteiro = Roteiro(blocos=(Texto(("ok",)),))
    list(
        _transmitir(
            fabrica, tutoria, _preparar(fabrica, tutoria, conversa.id("b"), "B")
        )
    )
    # A resposta `falhou` de "A" ficou fora; as duas perguntas foram fundidas.
    assert falso.recebidas[-1].corpo["messages"][3:] == [
        {"role": "user", "content": "A\n\nB"}
    ]


@pytest.mark.parametrize(
    ("historico", "tamanho"),
    [(20, TETO_DO_QUE_MUDA // 6), (4, 10)],
    ids=["acima-do-teto", "fora-da-janela-do-historico"],
)
def test_o_reenvio_de_pergunta_antiga_leva_a_pergunta_ao_modelo(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
    historico: int,
    tamanho: int,
) -> None:
    """A pergunta que falhou e velha, e ha seis mensagens depois dela: nem o
    teto do turno nem a janela do historico podem deixa-la para tras."""
    curta = replace(tutoria, historico=historico)
    antiga = "ANTIGA ".ljust(tamanho, "a")
    cid = conversa.id("antiga")
    falso.roteiro = Roteiro(status_http=500)
    list(_transmitir(fabrica, curta, _preparar(fabrica, curta, cid, antiga)))
    falso.roteiro = Roteiro(blocos=(Texto(("r" * tamanho,)),))
    for numero in range(3):
        nova = f"NOVA {numero} ".ljust(tamanho, "n")
        preparo = _preparar(fabrica, curta, conversa.id(f"nova-{numero}"), nova)
        list(_transmitir(fabrica, curta, preparo))

    preparo = _preparar(fabrica, curta, cid, antiga)

    mensagens = _para_gerar(preparo).turno.mensagens
    assert mensagens[-1] == MensagemDoTurno("user", antiga)
    assert sum(m.texto.count("ANTIGA") for m in mensagens) == 1
    assert "NOVA 2" in "".join(m.texto for m in mensagens)
    papeis = [m.papel for m in mensagens]
    assert papeis == ["user", "assistant"] * (len(papeis) // 2) + ["user"]


def test_duas_perguntas_simultaneas_uma_so_gera(
    fabrica: sessionmaker[Session], tutoria: Tutoria, conversa: Conversa
) -> None:
    """A trava na linha do usuario serializa as perguntas; a segunda encontra
    a primeira `gerando`. Largada real: conexao aberta antes da barreira."""
    barreira = threading.Barrier(2, timeout=30)
    resultados: list[str | None] = [None, None]
    cids = [conversa.id("par-1"), conversa.id("par-2")]

    def perguntar(indice: int) -> None:
        with fabrica() as sessao:
            sessao.connection()
            barreira.wait()
            try:
                preparar_turno(
                    sessao,
                    user_id=ESTUDANTE,
                    client_message_id=cids[indice],
                    conteudo="oi",
                    tutoria=tutoria,
                    clock=lambda: AGORA,
                )
                sessao.commit()
                resultados[indice] = "gerando"
            except MensagemEmAndamentoError:
                sessao.rollback()
                resultados[indice] = "recusada"

    threads = [threading.Thread(target=perguntar, args=(i,)) for i in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
        assert not thread.is_alive()
    assert sorted(r or "" for r in resultados) == ["gerando", "recusada"]


# --- A listagem ------------------------------------------------------------


def test_listar_devolve_as_ultimas_50_em_ordem_cronologica(session: Session) -> None:
    for n in range(51):
        session.add(
            TutorMessage(
                user_id=ESTUDANTE,
                role="user",
                content=f"pergunta {n}",
                status=StatusDaMensagem.COMPLETA,
                client_message_id=f"lista-{n}",
                created_at=AGORA,
            )
        )
    session.flush()
    mensagens = listar_mensagens(session, ESTUDANTE)
    assert [m.content for m in mensagens] == [f"pergunta {n}" for n in range(1, 51)]


def test_listar_traz_as_acoes_embutidas(session: Session) -> None:
    pergunta = TutorMessage(
        user_id=ESTUDANTE,
        role="user",
        content="oi",
        status=StatusDaMensagem.COMPLETA,
        client_message_id="lista-acao",
        created_at=AGORA,
    )
    session.add(pergunta)
    session.flush()
    resposta = TutorMessage(
        user_id=ESTUDANTE,
        role="tutor",
        content="toma",
        status=StatusDaMensagem.COMPLETA,
        reply_to_id=pergunta.id,
        created_at=AGORA,
    )
    session.add(resposta)
    session.flush()
    session.add(
        TutorAction(
            user_id=ESTUDANTE,
            message_id=resposta.id,
            kind="create_mission",
            payload=PROPOSTA_VALIDA,
            state=EstadoDaAcao.PROPOSTA,
            created_at=AGORA,
        )
    )
    session.flush()
    session.expire_all()
    *_, ultima = listar_mensagens(session, ESTUDANTE)
    assert [a.state for a in ultima.actions] == [EstadoDaAcao.PROPOSTA]


# --- O corte pelo teto de tokens (pendencia 45) ----------------------------


def test_resposta_cortada_fica_interrompida_com_o_motivo(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """O `[DONE]` chegou com `finish_reason="length"`: o texto e parcial.
    Ele fica gravado e visivel, marcado `interrompida` -- e nao `completa`,
    que o faria parecer inteiro para a tela e para o historico do turno
    seguinte.

    O `error_code` `resposta_longa` e o que separa este corte das outras
    `interrompida` (desconexao, orfa), de resultado desconhecido: e por ele que
    a tela diz que a resposta ficou longa demais e sugere pedir por partes
    (pendencia 122)."""
    falso.roteiro = Roteiro(
        blocos=(Texto(("Comeco da ", "explica")),), stop_reason="length"
    )
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("teto")))
    *_, final = _transmitir(fabrica, tutoria, preparo)

    assert isinstance(final, RespostaConcluida)
    assert final.mensagem.status is StatusDaMensagem.INTERROMPIDA
    assert final.mensagem.content == "Comeco da explica"
    assert final.mensagem.error_code == RESPOSTA_LONGA
    vista = _resposta(fabrica, preparo.resposta_id)
    assert (vista.status, vista.content, vista.error_code) == (
        StatusDaMensagem.INTERROMPIDA,
        "Comeco da explica",
        RESPOSTA_LONGA,
    )


def test_resposta_completa_nao_tem_motivo_de_corte(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """O `resposta_longa` so vai para a cortada: a `completa` continua sem
    `error_code`."""
    falso.roteiro = Roteiro(blocos=(Texto(("Inteira.",)),))
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("inteira")))
    *_, final = _transmitir(fabrica, tutoria, preparo)

    assert isinstance(final, RespostaConcluida)
    vista = _resposta(fabrica, preparo.resposta_id)
    assert (vista.status, vista.error_code) == (StatusDaMensagem.COMPLETA, None)


def test_proposta_cortada_nao_vira_acao(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """Com o corte, a entrada da ferramenta pode estar pela metade: nenhuma
    acao nasce dela, mesmo que o que chegou passe no `MissionCreate`."""
    falso.roteiro = Roteiro(
        blocos=(Texto(("Toma",)), ChamadaDeFerramenta(PROPOSTA_VALIDA)),
        stop_reason="length",
    )
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("teto-acao")))
    *_, final = _transmitir(fabrica, tutoria, preparo)

    assert isinstance(final, RespostaConcluida)
    assert final.mensagem.status is StatusDaMensagem.INTERROMPIDA
    assert final.mensagem.actions == []
    assert _resposta(fabrica, preparo.resposta_id).actions == []


# --- A recusa (pendencia 120) ----------------------------------------------


def test_a_pergunta_recusada_fica_fora_do_contexto_dos_turnos_seguintes(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """A resposta recusada ja ficava fora do historico (so `completa` entra);
    a PERGUNTA dela, `completa` por natureza, nao. Sem excluir, o texto que
    disparou a recusa voltaria ao modelo em todo turno seguinte, fundido com a
    pergunta nova. A pergunta continua gravada e na tela; so nao vai ao
    modelo enquanto a tentativa mais recente dela for a recusada."""
    falso.roteiro = Roteiro(blocos=(Texto(("nao",)),), stop_reason="content_filter")
    list(
        _transmitir(
            fabrica, tutoria, _preparar(fabrica, tutoria, conversa.id("x"), "X")
        )
    )
    falso.roteiro = Roteiro(blocos=(Texto(("ok",)),))
    list(
        _transmitir(
            fabrica, tutoria, _preparar(fabrica, tutoria, conversa.id("y"), "Y")
        )
    )

    assert falso.recebidas[-1].corpo["messages"][3:] == [
        {"role": "user", "content": "Y"}
    ]
    with fabrica() as sessao:
        conteudos = [m.content for m in listar_mensagens(sessao, ESTUDANTE)]
    assert "X" in conteudos


def test_a_recusada_reenviada_leva_a_pergunta_e_a_respondida_volta_ao_contexto(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """O "Tentar de novo" da recusada manda a PROPRIA pergunta ao modelo: a
    tentativa mais recente dela passa a ser a nova, e nao a recusada. Depois
    de respondida, ela entra no contexto como qualquer pergunta."""
    cid = conversa.id("x")
    falso.roteiro = Roteiro(blocos=(Texto(("nao",)),), refusal=True)
    list(_transmitir(fabrica, tutoria, _preparar(fabrica, tutoria, cid, "X")))

    falso.roteiro = Roteiro(blocos=(Texto(("agora sim",)),))
    list(_transmitir(fabrica, tutoria, _preparar(fabrica, tutoria, cid, "X")))
    assert falso.recebidas[-1].corpo["messages"][3:] == [
        {"role": "user", "content": "X"}
    ]

    falso.roteiro = Roteiro(blocos=(Texto(("ok",)),))
    list(
        _transmitir(
            fabrica, tutoria, _preparar(fabrica, tutoria, conversa.id("z"), "Z")
        )
    )
    assert falso.recebidas[-1].corpo["messages"][3:] == [
        {"role": "user", "content": "X"},
        {"role": "assistant", "content": "agora sim"},
        {"role": "user", "content": "Z"},
    ]


@pytest.mark.parametrize(
    ("stop_reason", "recusar"),
    [("content_filter", False), ("stop", True)],
    ids=["content-filter", "delta-refusal"],
)
def test_resposta_recusada_falha_sem_o_texto_parcial(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
    stop_reason: MotivoDeParada,
    recusar: bool,
) -> None:
    """Recusa (`content_filter` ou `delta.refusal`) descarta o texto parcial
    e grava a resposta como `falhou` com `resposta_recusada`."""
    falso.roteiro = Roteiro(
        blocos=(Texto(("Comeco ", "recusado")),),
        stop_reason=stop_reason,
        refusal=recusar,
    )
    preparo = _para_gerar(
        _preparar(fabrica, tutoria, conversa.id(f"recusa-{stop_reason}"))
    )
    eventos = list(_transmitir(fabrica, tutoria, preparo))

    assert eventos[-1] == RespostaFalhou(CodigoDoStream.RESPOSTA_RECUSADA)
    vista = _resposta(fabrica, preparo.resposta_id)
    assert (vista.status, vista.content, vista.error_code) == (
        StatusDaMensagem.FALHOU,
        "",
        CodigoDoStream.RESPOSTA_RECUSADA,
    )


def test_a_recusa_vence_o_limite_total_estourado_no_proprio_fim(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """Com o `Fim` da recusa ja recebido, o limite total so pode ter estourado
    nesse ultimo evento: a resposta chegou ate o fim, e o motivo verdadeiro e
    a recusa."""
    falso.roteiro = Roteiro(blocos=(Texto(("nao",)),), stop_reason="content_filter")
    leituras = iter(
        [
            AGORA,
            AGORA,
            AGORA,
            AGORA + timedelta(seconds=61),
            AGORA + timedelta(seconds=61),
        ]
    )
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("recusa-tempo")))
    eventos = list(
        _transmitir(fabrica, tutoria, preparo, relogio=lambda: next(leituras))
    )

    assert eventos[-1] == RespostaFalhou(CodigoDoStream.RESPOSTA_RECUSADA)
    vista = _resposta(fabrica, preparo.resposta_id)
    assert (vista.status, vista.content, vista.error_code) == (
        StatusDaMensagem.FALHOU,
        "",
        CodigoDoStream.RESPOSTA_RECUSADA,
    )


def test_proposta_recusada_nao_vira_acao(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """A recusa descarta tambem a proposta, mesmo valida."""
    falso.roteiro = Roteiro(
        blocos=(Texto(("Toma",)), ChamadaDeFerramenta(PROPOSTA_VALIDA)),
        stop_reason="content_filter",
    )
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("recusa-acao")))
    *_, final = _transmitir(fabrica, tutoria, preparo)

    assert final == RespostaFalhou(CodigoDoStream.RESPOSTA_RECUSADA)
    vista = _resposta(fabrica, preparo.resposta_id)
    assert (vista.status, vista.actions) == (StatusDaMensagem.FALHOU, [])


def test_reenvio_depois_do_corte_por_length_gera_resposta_nova(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    """A cortada nao conta como resposta: o mesmo id pede uma resposta nova
    ao modelo, como depois de qualquer `interrompida`."""
    cid = conversa.id("teto-reenvio")
    falso.roteiro = Roteiro(blocos=(Texto(("meio",)),), stop_reason="length")
    primeiro = _para_gerar(_preparar(fabrica, tutoria, cid))
    list(_transmitir(fabrica, tutoria, primeiro))

    falso.roteiro = Roteiro(blocos=(Texto(("inteira",)),))
    segundo = _preparar(fabrica, tutoria, cid)

    assert isinstance(segundo, ParaGerar)
    assert segundo.resposta_id != primeiro.resposta_id
    *_, final = _transmitir(fabrica, tutoria, segundo)
    assert isinstance(final, RespostaConcluida)
    assert final.mensagem.status is StatusDaMensagem.COMPLETA
    assert len(falso.recebidas) == 2


def test_resposta_sem_substituicao_tem_modelo_nulo(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("Normal.",)),))
    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id("sem-troca")))
    *_, final = _transmitir(fabrica, tutoria, preparo)

    assert isinstance(final, RespostaConcluida)
    assert _resposta(fabrica, preparo.resposta_id).fallback_model is None


# --- Conclusao tardia do ciclo no contexto (F25, pendencia 117) -------------

# Semana de 21/09/2026. A diaria de quarta (23/09) iniciada as 23:50 de SP;
# a conversa acontece quinta 00:10 de SP, depois do prazo dela.
_SEGUNDA = date(2026, 9, 21)
_QUARTA = _SEGUNDA + timedelta(days=2)
_QUARTA_23H50 = datetime(2026, 9, 24, 2, 50, tzinfo=UTC)
_TERCA = _SEGUNDA + timedelta(days=1)
_TERCA_23H50 = datetime(2026, 9, 23, 2, 50, tzinfo=UTC)
_QUARTA_00H10 = datetime(2026, 9, 23, 3, 10, tzinfo=UTC)
_QUARTA_MEIO_DIA = datetime(2026, 9, 23, 15, 0, tzinfo=UTC)
_QUINTA_00H10 = datetime(2026, 9, 24, 3, 10, tzinfo=UTC)
_SEXTA_00H00 = datetime(2026, 9, 25, 3, 0, tzinfo=UTC)


def _diaria_iniciada(sessao: Session, dia: date, inicio: datetime) -> Mission:
    """O plano da semana (criado uma vez por teste) e a diaria de `dia`
    iniciada em `inicio`."""
    if sessao.scalar(select(Mission.id).where(Mission.day == dia)) is None:
        criar_plano(
            sessao,
            user_id=ESTUDANTE,
            semana=_SEGUNDA,
            diarias=[NovaDiaria(f"Diaria {i}", "c", 2, 30) for i in range(7)],
            especial=NovaEspecial("Especial", "c", 60),
            clock=lambda: datetime(2026, 9, 21, 15, tzinfo=UTC),
        )
    diaria = sessao.scalars(
        select(Mission).where(
            Mission.user_id == ESTUDANTE,
            Mission.mission_type == MissionType.DIARIA,
            Mission.day == dia,
        )
    ).one()
    return iniciar_missao(
        sessao, ESTUDANTE, diaria.id, f"op-tardia-i-{dia}", clock=lambda: inicio
    )


def _diaria_de_quarta_iniciada_a_tempo(sessao: Session) -> Mission:
    return _diaria_iniciada(sessao, _QUARTA, _QUARTA_23H50)


def _contexto_do_turno(
    sessao: Session,
    tutoria: Tutoria,
    agora: datetime,
    relogio: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    preparo = preparar_turno(
        sessao,
        user_id=ESTUDANTE,
        client_message_id=f"tardia-{agora.isoformat()}",
        conteudo="oi",
        tutoria=tutoria,
        clock=relogio or (lambda: agora),
    )
    return dados_do_contexto(_para_gerar(preparo).turno.contexto)


def _tipos_tardios(contexto: dict[str, Any]) -> list[str]:
    return [m["kind"] for m in contexto["late_cycle_missions"]]


def test_o_turno_lembra_a_diaria_de_ontem_iniciada_a_tempo(
    session: Session, tutoria: Tutoria
) -> None:
    """Pendencia 117: o contexto le o ciclo (`ler_ciclo`) com o MESMO instante
    do turno e leva a diaria de ontem, com o limite, fora da lista de
    pendentes (a do reagendamento)."""
    quarta = _diaria_de_quarta_iniciada_a_tempo(session)

    contexto = _contexto_do_turno(session, tutoria, _QUINTA_00H10)

    assert contexto["late_cycle_missions"] == [
        {
            "kind": "diária de ontem",
            "instructions": "Diaria 2",
            "started_at": "2026-09-24T02:50:00+00:00",
            "complete_before_utc": "2026-09-25T03:00:00+00:00",
            "complete_before_sao_paulo": "2026-09-25T00:00:00-03:00",
            "days_left": 0,
        }
    ]
    assert quarta.id not in [m["id"] for m in contexto["pending_missions"]]


def test_a_diaria_de_hoje_iniciada_nao_e_tardia(
    session: Session, tutoria: Tutoria
) -> None:
    """Antes da meia-noite a diaria de quarta e a de HOJE, nao a de ontem."""
    _diaria_de_quarta_iniciada_a_tempo(session)

    contexto = _contexto_do_turno(
        session, tutoria, _QUARTA_23H50 + timedelta(minutes=5)
    )

    assert contexto["late_cycle_missions"] == []


def test_a_diaria_de_ontem_concluida_com_atraso_nao_entra_no_turno(
    session: Session, tutoria: Tutoria
) -> None:
    """A diaria de terca iniciada as 23:50 e concluida as 00:10 de quarta: ao
    meio-dia de quarta ela ainda e a `diaria_de_ontem` do `ler_ciclo` (o
    cartao da recompensa fica ate o limite), mas nao ha o que lembrar."""
    terca = _diaria_iniciada(session, _TERCA, _TERCA_23H50)
    concluir_missao(
        session, ESTUDANTE, terca.id, "op-tardia-c", clock=lambda: _QUARTA_00H10
    )

    contexto = _contexto_do_turno(session, tutoria, _QUARTA_MEIO_DIA)

    assert contexto["late_cycle_missions"] == []


def test_a_diaria_de_ontem_fora_do_limite_nao_entra_no_turno(
    session: Session, tutoria: Tutoria
) -> None:
    """A diaria de terca iniciada as 23:50 e nunca concluida: dentro do limite
    (quarta, 23:55) ela entra; na quinta 00:10 o limite (quinta 00:00) passou,
    ela ja nao e de ontem, e o turno nao a lembra."""
    _diaria_iniciada(session, _TERCA, _TERCA_23H50)

    dentro = _contexto_do_turno(session, tutoria, _QUARTA_23H50 + timedelta(minutes=5))
    fora = _contexto_do_turno(session, tutoria, _QUINTA_00H10)

    assert [m["instructions"] for m in dentro["late_cycle_missions"]] == ["Diaria 1"]
    assert _tipos_tardios(dentro) == ["diária de ontem"]
    assert fora["late_cycle_missions"] == []


def test_o_ciclo_e_lido_no_mesmo_instante_do_turno(
    session: Session, tutoria: Tutoria
) -> None:
    """O comentario do `preparar_turno`: o turno le a hora UMA vez. Com um
    relogio que anda a cada chamada, o instante do turno e o ultimo microssegundo
    antes do limite da diaria de quarta, e a chamada seguinte ja cai depois
    dele -- ler o ciclo com o relogio, e nao com o `agora`, perderia a
    diaria."""
    _diaria_de_quarta_iniciada_a_tempo(session)
    instantes = iter([_SEXTA_00H00 - timedelta(microseconds=1)])
    depois = _SEXTA_00H00 + timedelta(minutes=1)

    contexto = _contexto_do_turno(
        session,
        tutoria,
        _SEXTA_00H00 - timedelta(microseconds=1),
        relogio=lambda: next(instantes, depois),
    )

    assert [m["instructions"] for m in contexto["late_cycle_missions"]] == ["Diaria 2"]
    assert _tipos_tardios(contexto) == ["diária de ontem"]


# --- O historico que vai ao modelo -------------------------------------------


def test_o_contexto_leva_so_a_janela_do_historico(
    session: Session, tutoria: Tutoria
) -> None:
    """Com janela de 3, a primeira troca fica de fora: sem o limite da
    consulta, as cinco mensagens iriam ao modelo."""
    pergunta = _completa(session, ESTUDANTE, "user", "A")
    _completa(session, ESTUDANTE, "tutor", "a", resposta_a=pergunta.id)
    pergunta = _completa(session, ESTUDANTE, "user", "B")
    _completa(session, ESTUDANTE, "tutor", "b", resposta_a=pergunta.id)

    preparo = preparar_turno(
        session,
        user_id=ESTUDANTE,
        client_message_id="janela-c",
        conteudo="C",
        tutoria=replace(tutoria, historico=3),
        clock=lambda: AGORA,
    )

    assert _falas(_para_gerar(preparo)) == [
        ("user", "B"),
        ("assistant", "b"),
        ("user", "C"),
    ]


def test_mensagens_de_outro_usuario_ficam_fora_da_listagem_e_do_contexto(
    session: Session, tutoria: Tutoria
) -> None:
    session.add(User(id=OUTRO, display_name="Outra pessoa"))
    session.flush()
    alheia = _completa(session, OUTRO, "user", "pergunta alheia")
    _completa(session, OUTRO, "tutor", "resposta alheia", resposta_a=alheia.id)

    preparo = preparar_turno(
        session,
        user_id=ESTUDANTE,
        client_message_id="minha-pergunta",
        conteudo="minha",
        tutoria=tutoria,
        clock=lambda: AGORA,
    )

    # A resposta vazia e a que o preparo deixa `gerando` para a transmissao.
    assert [(m.role, m.content) for m in listar_mensagens(session, ESTUDANTE)] == [
        ("user", "minha"),
        ("tutor", ""),
    ]
    assert _falas(_para_gerar(preparo)) == [("user", "minha")]


def _completa(
    session: Session,
    user_id: int,
    papel: str,
    conteudo: str,
    resposta_a: int | None = None,
) -> TutorMessage:
    mensagem = TutorMessage(
        user_id=user_id,
        role=papel,
        content=conteudo,
        status=StatusDaMensagem.COMPLETA,
        client_message_id=f"hist-{user_id}-{conteudo}" if papel == "user" else None,
        reply_to_id=resposta_a,
        created_at=AGORA,
    )
    session.add(mensagem)
    session.flush()
    return mensagem


def _falas(preparo: ParaGerar) -> list[tuple[str, str]]:
    return [(m.papel, m.texto) for m in preparo.turno.mensagens]


# --- O turno le so as avulsas abertas ----------------------------------------


def _avulsa(indice: int, *, prazo: datetime, concluida: bool = False) -> Mission:
    return Mission(
        user_id=ESTUDANTE,
        instructions=f"Avulsa {indice}",
        completion_criterion="Resumo entregue",
        difficulty=2,
        estimated_minutes=30,
        deadline=prazo,
        mission_type=MissionType.AVULSA,
        state=MissionState.CONCLUIDA if concluida else MissionState.PENDENTE,
        completed_at=AGORA if concluida else None,
    )


def _semear_avulsas(session: Session, *, concluidas: int, abertas: int) -> list[int]:
    """Os ids das abertas na ordem esperada: prazo e, no empate, `id`."""
    session.add_all(
        _avulsa(n, prazo=AGORA - timedelta(hours=n), concluida=True)
        for n in range(concluidas)
    )
    # Prazos em ordem inversa da criacao, com empates de dois em dois.
    novas = [
        _avulsa(n, prazo=AGORA + timedelta(days=(abertas - n) // 2))
        for n in range(abertas)
    ]
    session.add_all(novas)
    session.flush()
    chaves = sorted((m.deadline or AGORA, m.id) for m in novas)
    session.expunge_all()
    return [id_ for _, id_ in chaves]


def test_o_turno_leva_so_as_abertas_sem_ler_as_concluidas(
    session: Session, tutoria: Tutoria
) -> None:
    abertas = _semear_avulsas(session, concluidas=500, abertas=3)
    lidas: list[int] = []

    def registrar(missao: Mission, _contexto: object) -> None:
        lidas.append(missao.id)

    event.listen(Mission, "load", registrar)
    try:
        preparo = _para_gerar(
            preparar_turno(
                session,
                user_id=ESTUDANTE,
                client_message_id="avulsas-abertas",
                conteudo="oi",
                tutoria=tutoria,
                clock=lambda: AGORA,
            )
        )
    finally:
        event.remove(Mission, "load", registrar)
    pendentes = dados_do_contexto(preparo.turno.contexto)["pending_missions"]
    assert [missao["id"] for missao in pendentes] == abertas
    assert lidas == abertas


def test_as_abertas_so_leem_a_missao_e_o_historico_de_prazos(session: Session) -> None:
    abertas = _semear_avulsas(session, concluidas=2, abertas=3)
    with contando_consultas(session.connection()) as consultas:
        missoes = ler_avulsas_abertas(session, ESTUDANTE)
        assert [len(m.reschedules) for m in missoes] == [0, 0, 0]
    # A missao e os reagendamentos, que o texto do turno conta.
    assert len(consultas) == 2
    assert [m.id for m in missoes] == abertas
    for relacao in ("evidence", "evaluation", "focus_sessions"):
        with pytest.raises(InvalidRequestError, match=relacao):
            getattr(missoes[0], relacao)


def test_o_texto_do_turno_e_o_mesmo_da_listagem_completa(session: Session) -> None:
    abertas = _semear_avulsas(
        session, concluidas=5, abertas=MAX_AVULSAS_NO_CONTEXTO - 1
    )
    session.add(_avulsa(99, prazo=AGORA + timedelta(days=90)))
    session.flush()
    iniciar_missao(session, ESTUDANTE, abertas[0], "op-inicio", clock=lambda: AGORA)
    for dias, motivo in (
        (91, MotivoDoReagendamento.DIFICULDADE),
        (92, MotivoDoReagendamento.FALTA_DE_TEMPO),
    ):
        reagendar_missao(
            session,
            ESTUDANTE,
            abertas[1],
            f"reag-{dias}",
            novo_prazo=AGORA + timedelta(days=dias),
            motivo=motivo,
            origem=OrigemDoReagendamento.USUARIO,
            clock=lambda: AGORA,
        )
    session.expunge_all()

    def contexto(pendentes: list[Mission]) -> str:
        turno = montar_turno(
            persona="persona",
            agora=AGORA,
            pendentes=pendentes,
            progresso=ler_progresso(session, ESTUDANTE),
            historico=[],
        )
        return turno.contexto

    novo = contexto(ler_avulsas_abertas(session, ESTUDANTE))
    session.expunge_all()
    antigo = contexto(
        [
            missao
            for missao in listar_missoes(session, ESTUDANTE)
            if missao.state is not MissionState.CONCLUIDA
        ]
    )
    assert novo == antigo
    assert '"reschedule_count": 2' in novo


def test_o_turno_le_no_maximo_sessenta_abertas_as_de_prazo_menor(
    session: Session,
) -> None:
    abertas = _semear_avulsas(
        session, concluidas=0, abertas=MAX_AVULSAS_NO_CONTEXTO + 3
    )
    lidas = [m.id for m in ler_avulsas_abertas(session, ESTUDANTE)]
    assert MAX_AVULSAS_NO_CONTEXTO == 60
    assert lidas == abertas[:60]


@pytest.mark.parametrize("excesso", [0, 3])
def test_o_turno_conta_as_abertas_que_nao_leu(
    session: Session, tutoria: Tutoria, excesso: int
) -> None:
    total = MAX_AVULSAS_NO_CONTEXTO + excesso
    _semear_avulsas(session, concluidas=2, abertas=total)
    preparo = _para_gerar(
        preparar_turno(
            session,
            user_id=ESTUDANTE,
            client_message_id="avulsas-demais",
            conteudo="oi",
            tutoria=tutoria,
            clock=lambda: AGORA,
        )
    )
    contexto = dados_do_contexto(preparo.turno.contexto)
    na_lista = len(contexto["pending_missions"])
    assert contexto.get("pending_missions_omitted", 0) == total - na_lista


def test_abertas_nao_incluem_o_ciclo_nem_outro_aluno(session: Session) -> None:
    (minha,) = _semear_avulsas(session, concluidas=0, abertas=1)
    outro = User(display_name="Outro")
    session.add(outro)
    session.flush()
    alheia = _avulsa(1, prazo=AGORA)
    alheia.user_id = outro.id
    session.add(alheia)
    _diaria_iniciada(session, _QUARTA, _QUARTA_23H50)
    assert [m.id for m in ler_avulsas_abertas(session, ESTUDANTE)] == [minha]


@pytest.mark.parametrize(
    ("locale", "esperado"),
    [
        ("pt-BR", "Deixei uma proposta de missão para você revisar."),
        ("en", "I've left a mission proposal for you to review."),
    ],
)
@pytest.mark.parametrize("pedacos", [(), ("   \n",)], ids=["sem-texto", "so-espacos"])
def test_proposta_valida_sem_texto_grava_e_emite_frase_pronta(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
    locale: str,
    esperado: str,
    pedacos: tuple[str, ...],
) -> None:
    with fabrica() as s:
        user = s.get(User, ESTUDANTE)
        assert user is not None
        user.locale = locale
        s.commit()

    blocos: list[Any] = [ChamadaDeFerramenta(PROPOSTA_VALIDA)]
    if pedacos:
        blocos.insert(0, Texto(pedacos))
    falso.roteiro = Roteiro(blocos=tuple(blocos))

    preparo = _para_gerar(_preparar(fabrica, tutoria, conversa.id(f"vazia-{locale}")))
    *_, final = _transmitir(fabrica, tutoria, preparo)
    assert isinstance(final, RespostaConcluida)
    assert final.mensagem.content == esperado
    assert _resposta(fabrica, preparo.resposta_id).content == esperado


def test_proposta_cortada_ou_recusada_sem_texto_nao_ganha_frase_pronta(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    falso.roteiro = Roteiro(
        blocos=(ChamadaDeFerramenta(PROPOSTA_VALIDA),),
        stop_reason="length",
    )
    preparo_cortada = _para_gerar(_preparar(fabrica, tutoria, conversa.id("cortada")))
    *_, final_cortada = _transmitir(fabrica, tutoria, preparo_cortada)
    assert isinstance(final_cortada, RespostaConcluida)
    assert final_cortada.mensagem.status is StatusDaMensagem.INTERROMPIDA
    assert final_cortada.mensagem.content == ""

    falso.roteiro = Roteiro(
        blocos=(
            ChamadaDeFerramenta(
                {
                    "mission_id": 999999,
                    "new_deadline": "2026-09-25T12:00:00+00:00",
                    "reason": "dificuldade",
                },
                nome="reschedule_mission",
            ),
        )
    )
    preparo_falhou = _para_gerar(_preparar(fabrica, tutoria, conversa.id("falhou")))
    *_, final_falhou = _transmitir(fabrica, tutoria, preparo_falhou)
    assert final_falhou == RespostaFalhou(CodigoDoStream.PROPOSTA_INVALIDA)
    vista = _resposta(fabrica, preparo_falhou.resposta_id)
    assert vista.status is StatusDaMensagem.FALHOU
    assert vista.content == ""
