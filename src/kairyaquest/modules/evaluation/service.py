"""O processo de avaliar uma entrega: duas transacoes e o modelo entre elas.

Direcao unica (E11): este modulo escreve por `missions.evaluation_records` e
`progression.service`, fala com o modelo pelo `Protocol` de `tutoring` e le o
idioma do estudante por `users.service`.
Ninguem alem de `main.py` (pelo router) importa `evaluation`.

Por que duas transacoes, e nao uma: a chamada ao modelo leva segundos, e uma
transacao aberta durante ela seguraria a trava da missao e uma conexao do pool
esse tempo todo (E9). A primeira grava `avaliando` e commita; a segunda grava
o resultado -- ou a falha -- e commita ANTES de a rota responder (E13).
"""

import logging
from dataclasses import dataclass
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy.orm import Session, sessionmaker

from kairyaquest.core.clock import Clock
from kairyaquest.core.errors import (
    AvaliacaoEmAndamentoError,
    MissaoNaoEncontradaError,
)
from kairyaquest.modules.ai_usage.domain import (
    AIObservedUsage,
    AIOutcome,
    AIRequestKind,
)
from kairyaquest.modules.ai_usage.errors import (
    AIReservationNotFoundError,
    AIReservationStateError,
)
from kairyaquest.modules.ai_usage.service import (
    finalize_ai_request,
    mark_ai_dispatched,
    reserve_ai_request,
)
from kairyaquest.modules.evaluation.errors import AvaliacaoFalhouError
from kairyaquest.modules.evaluation.rubric import (
    FERRAMENTA_DA_AVALIACAO,
    montar_turno_da_avaliacao,
)
from kairyaquest.modules.evaluation.schemas import EvaluationOutput
from kairyaquest.modules.missions.domain import FalhaDaAvaliacao
from kairyaquest.modules.missions.evaluation_records import (
    abrir_tentativa,
    registrar_falha,
    registrar_resultado,
)
from kairyaquest.modules.missions.models import Mission, MissionEvaluation
from kairyaquest.modules.progression.service import (
    Recompensa,
    recompensa_do_bonus,
    registrar_bonus,
)
from kairyaquest.modules.tutoring.provider import (
    ProvedorIndisponivelError,
    TempoEsgotadoError,
    Turno,
)
from kairyaquest.modules.tutoring.service import (
    FOLGA_DO_ORFAO,
    Tutoria,
    estimar_tokens_do_turno,
    impressao_do_turno,
)
from kairyaquest.modules.users.service import ler_idioma

_log = logging.getLogger(__name__)


@dataclass(frozen=True)
class ResultadoDaAvaliacao:
    """A avaliacao concluida e o bonus dela, ou `None` sem bonus."""

    avaliacao: MissionEvaluation
    recompensa: Recompensa | None


def avaliar_missao(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    *,
    user_id: int,
    mission_id: int,
    clock: Clock,
) -> ResultadoDaAvaliacao:
    """Pede a Kairya o veredito da entrega e aplica o bonus deterministico.

    Devolve a avaliacao `concluida` (a nova, ou a que ja existia, sem chamar o
    modelo: E8). Toda falha do modelo e GRAVADA e commitada antes de subir
    como `AvaliacaoFalhouError` (E13); a tentativa superada (E10) sobe como
    `AvaliacaoEmAndamentoError`, sem gravar nada.

    O veredito so vale se o esquema o aceitar (`EvaluationOutput`): e so ele,
    e nunca o texto da evidencia, que decide o bonus.
    """
    turno: Turno | None = None
    reserva_id: UUID | None = None
    with fabrica() as session:
        aberta = abrir_tentativa(
            session,
            user_id,
            mission_id,
            clock=clock,
            modelo=tutoria.modelo,
            limite_do_orfao=tutoria.limite + FOLGA_DO_ORFAO,
        )
        if not isinstance(aberta, MissionEvaluation):
            # Lido na transacao que abre a tentativa, antes do commit: o turno e
            # montado depois, sem sessao, com este valor.
            idioma = ler_idioma(session, user_id)
            turno = montar_turno_da_avaliacao(aberta, idioma)
            reserva = reserve_ai_request(
                session,
                user_id=user_id,
                kind=AIRequestKind.EVALUATION,
                operation_id=f"evaluation:{aberta.mission_id}:{aberta.attempt}",
                fingerprint=impressao_do_turno(
                    turno,
                    kind=AIRequestKind.EVALUATION,
                    modelo=tutoria.modelo,
                    max_tokens=tutoria.max_tokens,
                ),
                estimated_input_tokens=estimar_tokens_do_turno(turno),
                max_output_tokens=tutoria.max_tokens,
                policy=tutoria.politica_ia,
                clock=clock,
            )
            reserva_id = reserva.id
        session.commit()
    if isinstance(aberta, MissionEvaluation):
        return _reconstruir(fabrica, mission_id)
    assert turno is not None and reserva_id is not None

    try:
        with fabrica() as session:
            mark_ai_dispatched(
                session,
                reservation_id=reserva_id,
                clock=clock,
                response_window=tutoria.limite + FOLGA_DO_ORFAO,
            )
            session.commit()
    except AIReservationStateError, AIReservationNotFoundError:
        with fabrica() as session:
            registrar_falha(
                session,
                aberta,
                falha=FalhaDaAvaliacao.PROVEDOR_INDISPONIVEL,
                clock=clock,
            )
            session.commit()
        raise

    falha: FalhaDaAvaliacao | None = None
    saida: EvaluationOutput | None = None
    inesperada: Exception | None = None
    outcome = AIOutcome.UNKNOWN
    observado: AIObservedUsage | None = None
    # So a falha declarada do provedor, sem resposta, devolve o pedido ao aluno.
    devolver = False
    try:
        inicio = clock()
        try:
            chamada = tutoria.provedor.avaliar(turno, FERRAMENTA_DA_AVALIACAO)
        except TempoEsgotadoError as erro:
            falha = FalhaDaAvaliacao.TEMPO_ESGOTADO
            devolver = erro.devolve_o_pedido
        except ProvedorIndisponivelError as erro:
            falha = FalhaDaAvaliacao.PROVEDOR_INDISPONIVEL
            devolver = erro.devolve_o_pedido
        except Exception as erro:
            # Qualquer outra excecao do provedor (um defeito do SDK, um erro de
            # decodificacao) tambem e falha do outro lado: gravada, para a
            # tentativa nao ficar `avaliando` ate o corte do orfao com todo pedido
            # recebendo 409. So o TIPO vai para o log, como no adaptador do
            # provedor: a mensagem e o traceback podem carregar o texto da
            # entrega (#166). A causa completa segue encadeada no erro.
            _log.error(
                "excecao inesperada do provedor na avaliacao: %s", type(erro).__name__
            )
            falha = FalhaDaAvaliacao.PROVEDOR_INDISPONIVEL
            inesperada = erro
        else:
            # Antes de qualquer recusa: a resposta cortada, invalida ou
            # atrasada tambem gastou a cota.
            if chamada.consumo is not None:
                observado = chamada.consumo.para_a_cota()
            # O limite TOTAL: o timeout do SDK e por leitura, e uma resposta
            # que pinga devagar passaria por ele. Nem uma saida valida conta
            # depois do limite.
            if clock() - inicio > tutoria.limite:
                falha = FalhaDaAvaliacao.TEMPO_ESGOTADO
            else:
                try:
                    # `None` (o modelo nao chamou a ferramenta) tambem reprova
                    # aqui: `model_validate(None)` levanta `ValidationError`.
                    saida = EvaluationOutput.model_validate(chamada.entrada)
                except ValidationError:
                    falha = FalhaDaAvaliacao.AVALIACAO_INVALIDA

        if saida is None:
            assert falha is not None
            with fabrica() as session:
                gravou = registrar_falha(session, aberta, falha=falha, clock=clock)
                # Commit ANTES do raise: quem recebe o erro ja encontra a falha
                # gravada (E13).
                session.commit()
            outcome = AIOutcome.FAILED
            if not gravou:
                raise AvaliacaoEmAndamentoError(
                    f"missao {mission_id}: tentativa superada"
                )
            raise AvaliacaoFalhouError(falha) from inesperada

        with fabrica() as session:
            gravada = registrar_resultado(
                session,
                aberta,
                veredito=saida.verdict,
                feedback=saida.feedback,
                clock=clock,
            )
            if gravada is None:
                session.rollback()
                outcome = AIOutcome.SUCCEEDED
                raise AvaliacaoEmAndamentoError(
                    f"missao {mission_id}: tentativa superada"
                )
            registrar_bonus(session, gravada.missao, saida.verdict, gravada.agora)
            session.commit()
        outcome = AIOutcome.SUCCEEDED
    finally:
        _finalizar_ia(
            fabrica,
            reservation_id=reserva_id,
            outcome=outcome,
            observado=observado,
            # Se gravar a falha falhou, o desfecho ficou desconhecido.
            devolver=devolver and outcome is AIOutcome.FAILED,
            clock=clock,
        )
    return _reconstruir(fabrica, mission_id)


def _finalizar_ia(
    fabrica: sessionmaker[Session],
    *,
    reservation_id: UUID,
    outcome: AIOutcome,
    observado: AIObservedUsage | None,
    devolver: bool,
    clock: Clock,
) -> None:
    with fabrica() as session:
        finalize_ai_request(
            session,
            reservation_id=reservation_id,
            outcome=outcome,
            observed_usage=observado,
            clock=clock,
            refund_user_request=devolver,
        )
        session.commit()


def _reconstruir(
    fabrica: sessionmaker[Session], mission_id: int
) -> ResultadoDaAvaliacao:
    """A avaliacao e o bonus lidos do banco: um caminho so para o primeiro
    pedido e para o repetido, que por isso devolvem o mesmo corpo (D10)."""
    with fabrica() as session:
        missao = session.get(Mission, mission_id)
        # A missao (e a avaliacao, pelo CASCADE) apagada depois da transacao
        # 2: o mesmo 404 de sempre, e nao um 500.
        if missao is None or missao.evaluation is None:
            raise MissaoNaoEncontradaError(f"missao {mission_id} nao existe")
        return ResultadoDaAvaliacao(
            missao.evaluation, recompensa_do_bonus(session, missao)
        )
