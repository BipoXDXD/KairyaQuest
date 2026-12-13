"""A exclusao contra o resto do app, com o mesmo aluno em outra aba.

Os dois lados sao codigo de producao. Cada fluxo corre nas duas ordens:

- **app primeiro**: o fluxo para com a linha-mae dele ja travada, logo antes de
  precisar de `users`; a exclusao chega e espera;
- **exclusao primeiro**: ela para com tudo travado, antes do primeiro DELETE; o
  fluxo chega e espera.

Ninguem pode receber `40P01` (deadlock).
"""

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from psycopg.errors import ForeignKeyViolation, LockNotAvailable
from sqlalchemy import Engine, delete, func, inspect, select, text
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session, sessionmaker

from aparelho_de_teste import ENDERECO, AparelhoDeTeste
from integration.conftest import POLITICA_DE_TESTE
from integration.conta_completa import (
    ContaDeTeste,
    conta_gravada,
    contar_linhas,
)
from integration.dados_de_estudo import criar_materia_com_cartoes, criar_simulado
from integration.palco_da_exclusao import (
    AGORA,
    Comando,
    Operacao,
    Palco,
    antes_de,
    comeca_com,
    confirmar,
    emitir_link,
    nova_missao,
    outra_aba,
    pid_de,
    primeira_trava,
    releitura,
    trava_do_usuario,
)
from kairyaquest.core.base import Base
from kairyaquest.core.errors import (
    AcaoNaoEncontradaError,
    MateriaNaoEncontradaError,
    MissaoNaoEncontradaError,
)
from kairyaquest.modules.ai_usage.domain import AIRequestKind
from kairyaquest.modules.ai_usage.service import reserve_ai_request
from kairyaquest.modules.flashcards.errors import FlashcardNaoEncontradoError
from kairyaquest.modules.flashcards.models import Flashcard, FlashcardDeck
from kairyaquest.modules.flashcards.schemas import CardInput, CardsCreate, DeckCreate
from kairyaquest.modules.flashcards.service import create_cards, create_deck
from kairyaquest.modules.missions.domain import MissionState, MotivoDoReagendamento
from kairyaquest.modules.missions.idempotency import VALIDADE_DA_CHAVE, criar_com_chave
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.missions.service import concluir_missao
from kairyaquest.modules.operations.domain import NotificationKind, Screen
from kairyaquest.modules.operations.models import NotificationEmail, UserFeedback
from kairyaquest.modules.privacy.deletion_service import LOCK_ORDER, MAX_LOCK_ROUNDS
from kairyaquest.modules.privacy.models import AccountDeletion
from kairyaquest.modules.quizzes.domain import QuizMark, QuizState
from kairyaquest.modules.quizzes.errors import QuizNotFoundError
from kairyaquest.modules.quizzes.models import QuizAttempt, QuizItem
from kairyaquest.modules.quizzes.requeue import requeue_wrong
from kairyaquest.modules.quizzes.schemas import (
    QuizCreate,
    QuizMarksWrite,
    QuizMarkWrite,
    QuizResponseWrite,
)
from kairyaquest.modules.quizzes.service import (
    close_quiz,
    create_quiz,
    discard_quiz,
    save_response,
    set_marks,
)
from kairyaquest.modules.quizzes.state import lock_attempt
from kairyaquest.modules.reminders.errors import DeviceNotFoundError
from kairyaquest.modules.reminders.models import PushSubscription, ReminderSettings
from kairyaquest.modules.reminders.schemas import DeviceActivate, DeviceRenew
from kairyaquest.modules.reminders.service import activate_device, renew_device
from kairyaquest.modules.subjects.models import Subject
from kairyaquest.modules.subjects.schemas import SubjectLinkCreate
from kairyaquest.modules.subjects.service import adicionar_vinculo
from kairyaquest.modules.tutoring.domain import EstadoDaAcao, Papel, TipoDeAcao
from kairyaquest.modules.tutoring.models import TutorAction, TutorMessage
from kairyaquest.modules.tutoring.service import Executada, confirmar_acao
from kairyaquest.modules.users.auth_crypto import token_digest
from kairyaquest.modules.users.auth_domain import (
    AuthenticatedAccount,
    EmailIntentionState,
)
from kairyaquest.modules.users.auth_errors import (
    InvalidAuthTokenError,
    SessionNotFoundError,
)
from kairyaquest.modules.users.auth_models import AuthSession, UserCredential
from kairyaquest.modules.users.auth_sessions import revoke_session
from kairyaquest.modules.users.models import User

Fabrica = sessionmaker[Session]
PRIMEIRO_DELETE = comeca_com("DELETE FROM user_achievements")


def _propor(s: Session, user_id: int, kind: TipoDeAcao, payload: dict[str, Any]) -> int:
    resposta = s.scalars(
        select(TutorMessage).where(
            TutorMessage.user_id == user_id, TutorMessage.role == Papel.TUTORA
        )
    ).one()
    acao = TutorAction(
        user_id=user_id,
        message_id=resposta.id,
        kind=kind,
        payload=payload,
        state=EstadoDaAcao.PROPOSTA,
        created_at=AGORA,
    )
    s.add(acao)
    s.flush()
    return acao.id


@pytest.fixture
def ana(banco_migrado: Engine, fabrica: Fabrica) -> Iterator[ContaDeTeste]:
    """A conta completa, mais uma missao avulsa e uma proposta sem decisao."""
    with conta_gravada(banco_migrado, email="ana@example.org", agora=AGORA) as criada:
        with fabrica() as s:
            nova_missao(s, criada.id)
            _propor(
                s,
                criada.id,
                TipoDeAcao.CRIAR_MISSAO,
                {
                    "instructions": "Ler",
                    "completion_criterion": "Lido",
                    "difficulty": 1,
                    "estimated_minutes": 10,
                    "deadline": (AGORA + timedelta(days=1)).isoformat(),
                },
            )
            s.commit()
        yield criada


@pytest.fixture
def bia(banco_migrado: Engine, fabrica: Fabrica) -> Iterator[ContaDeTeste]:
    with conta_gravada(banco_migrado, email="bia@example.org", agora=AGORA) as criada:
        yield criada


@pytest.fixture(autouse=True)
def _sem_registros(banco_migrado: Engine) -> Iterator[None]:
    yield
    with banco_migrado.begin() as conexao:
        conexao.execute(delete(AccountDeletion))


def _concluir(s: Session, user_id: int, mission_id: int) -> None:
    concluir_missao(s, user_id, mission_id, f"op-{uuid4()}", clock=lambda: AGORA)


def _cartoes(s: Session, user_id: int, deck_id: int) -> None:
    create_cards(
        s,
        user_id=user_id,
        deck_id=deck_id,
        data=CardsCreate(
            operation_id=uuid4(),
            cards=[CardInput(question="P", answer="R", subject="Grafos")],
        ),
        clock=lambda: AGORA,
    )


def _pendente(s: Session, user_id: int) -> int:
    return s.scalars(
        select(Mission.id).where(
            Mission.user_id == user_id,
            Mission.state == MissionState.PENDENTE,
            Mission.plan_id.is_(None),
        )
    ).one()


def _logins(s: Session, user_id: int) -> list[UUID]:
    """Do mais antigo, dono do aparelho de `conta_completa`, ao mais novo."""
    return list(
        s.scalars(
            select(AuthSession.id)
            .where(AuthSession.user_id == user_id)
            .order_by(AuthSession.created_at)
        )
    )


def _ativar(s: Session, user_id: int, login: UUID, aparelho: AparelhoDeTeste) -> UUID:
    return activate_device(
        s,
        user_id=user_id,
        session_id=login,
        device=DeviceActivate.model_validate({**aparelho.corpo, "platform": "ios"}),
        clock=lambda: AGORA,
    )


# Cada fluxo recebe os ids ja lidos: no app eles vem da URL, e o fluxo precisa
# chegar a primeira trava dele mesmo com a conta sendo apagada.
def _fluxo_conclusao(s: Session, user_id: int) -> Operacao:
    missao = _pendente(s, user_id)
    return lambda sessao: _concluir(sessao, user_id, missao)


def _fluxo_confirmacao(s: Session, user_id: int) -> Operacao:
    acao = s.scalars(
        select(TutorAction.id).where(
            TutorAction.user_id == user_id, TutorAction.state == EstadoDaAcao.PROPOSTA
        )
    ).one()
    return lambda sessao: confirmar_acao(
        sessao, user_id, acao, "op-kairya", clock=lambda: AGORA
    )


def _fluxo_cartoes(s: Session, user_id: int) -> Operacao:
    baralho = s.scalars(
        select(FlashcardDeck.id).where(
            FlashcardDeck.user_id == user_id, FlashcardDeck.archived_at.is_(None)
        )
    ).one()
    return lambda sessao: _cartoes(sessao, user_id, baralho)


def _fluxo_vinculo(s: Session, user_id: int) -> Operacao:
    materia = s.scalars(
        select(Subject.id).where(
            Subject.user_id == user_id, Subject.archived_at.is_(None)
        )
    ).one()
    dados = SubjectLinkCreate(mission_id=_pendente(s, user_id))
    return lambda sessao: adicionar_vinculo(
        sessao, user_id=user_id, subject_id=materia, dados=dados
    )


def _fluxo_chave_vencida(_s: Session, user_id: int) -> Operacao:
    """A conta tem uma chave gravada em `AGORA`, vencida um dia depois."""
    return lambda sessao: criar_com_chave(
        sessao,
        user_id=user_id,
        chave=uuid4(),
        impressao="f" * 64,
        agora=AGORA + VALIDADE_DA_CHAVE,
        criar=lambda: nova_missao(sessao, user_id),
    )


def _fluxo_aparelho(s: Session, user_id: int) -> Operacao:
    """As FKs do aparelho travam `users` e a sessao do login."""
    login = _logins(s, user_id)[0]
    return lambda sessao: _ativar(sessao, user_id, login, AparelhoDeTeste())


def _fluxo_renovacao(s: Session, user_id: int) -> Operacao:
    """Trocar `session_id` trava a sessao nova com o aparelho ja preso."""
    aparelho = s.scalars(
        select(PushSubscription.id).where(PushSubscription.user_id == user_id)
    ).one()
    login = _logins(s, user_id)[-1]
    return lambda sessao: renew_device(
        sessao,
        user_id=user_id,
        session_id=login,
        device_id=aparelho,
        device=DeviceRenew.model_validate(AparelhoDeTeste().corpo),
        clock=lambda: AGORA,
    )


def _fluxo_revogacao(s: Session, user_id: int) -> Operacao:
    """Encerrar o login de onde o aparelho foi ligado."""
    login = _logins(s, user_id)[0]
    conta = AuthenticatedAccount(
        user_id=user_id, account_id=uuid4(), session_id=login, offline_until=AGORA
    )
    return lambda sessao: revoke_session(sessao, conta, login, clock=lambda: AGORA)


def _fluxo_opiniao(_s: Session, user_id: int) -> Operacao:
    """Opiniao e aviso na mesma transacao: a FK da primeira ja segura `users`."""

    def opinar(sessao: Session) -> None:
        opiniao = UserFeedback(
            user_id=user_id,
            operation_id=uuid4(),
            body="Nova",
            screen=Screen.JOURNAL,
            created_at=AGORA,
        )
        sessao.add(opiniao)
        sessao.flush()
        sessao.add(
            NotificationEmail(
                kind=NotificationKind.FEEDBACK,
                dedupe_key=f"feedback:{opiniao.id}",
                user_id=user_id,
                feedback_id=opiniao.id,
                state=EmailIntentionState.PENDING,
                attempts=0,
                created_at=AGORA,
                available_at=AGORA,
            )
        )
        sessao.flush()

    return opinar


def _fluxo_simulado(s: Session, user_id: int) -> Operacao:
    """As travas do simulado na ordem do app: ele, os cartoes e o aluno."""
    simulado = s.scalars(
        select(QuizAttempt.id).where(QuizAttempt.user_id == user_id)
    ).one()

    def travar(sessao: Session) -> None:
        lock_attempt(sessao, user_id=user_id, quiz_id=simulado, clock=lambda: AGORA)
        sessao.scalars(
            select(Flashcard.id)
            .join(QuizItem, QuizItem.card_id == Flashcard.id)
            .where(QuizItem.attempt_id == simulado)
            .order_by(Flashcard.id)
            .with_for_update(of=Flashcard)
        ).all()
        sessao.scalars(
            select(User.id).where(User.id == user_id).with_for_update(key_share=True)
        ).one()

    return travar


def _fluxo_criar_simulado(s: Session, user_id: int) -> Operacao:
    """O `INSERT` pede `users` pela FK; a materia e os cartoes vem antes."""
    materia = criar_materia_com_cartoes(s, user_id, cartoes=5, titulo="Redes").id
    s.commit()
    dados = QuizCreate(
        operation_id=uuid4(), subject_id=materia, question_count=10, timed=False
    )
    return lambda sessao: create_quiz(
        sessao, user_id=user_id, data=dados, clock=lambda: AGORA
    )


def _simulado_em(s: Session, user_id: int, estado: QuizState) -> int:
    marcas = (QuizMark.WRONG,) * 5 if estado is QuizState.COMPLETED else ()
    simulado = criar_simulado(s, user_id, estado=estado, marcas=marcas).id
    s.commit()
    return simulado


def _fluxo_responder(s: Session, user_id: int) -> Operacao:
    simulado = _simulado_em(s, user_id, QuizState.ANSWERING)
    return lambda sessao: save_response(
        sessao,
        user_id=user_id,
        quiz_id=simulado,
        position=1,
        data=QuizResponseWrite(response="x"),
        clock=lambda: AGORA,
    )


def _fluxo_entregar(s: Session, user_id: int) -> Operacao:
    simulado = _simulado_em(s, user_id, QuizState.ANSWERING)
    return lambda sessao: close_quiz(
        sessao, user_id=user_id, quiz_id=simulado, clock=lambda: AGORA
    )


def _fluxo_marcar(s: Session, user_id: int) -> Operacao:
    simulado = _simulado_em(s, user_id, QuizState.GRADING)
    dados = QuizMarksWrite(marks=[QuizMarkWrite(position=1, mark=QuizMark.CORRECT)])
    return lambda sessao: set_marks(
        sessao, user_id=user_id, quiz_id=simulado, data=dados, clock=lambda: AGORA
    )


def _fluxo_descartar(s: Session, user_id: int) -> Operacao:
    simulado = _simulado_em(s, user_id, QuizState.GRADING)
    return lambda sessao: discard_quiz(
        sessao, user_id=user_id, quiz_id=simulado, clock=lambda: AGORA
    )


def _fluxo_trazer(s: Session, user_id: int) -> Operacao:
    simulado = _simulado_em(s, user_id, QuizState.COMPLETED)
    return lambda sessao: requeue_wrong(
        sessao, user_id=user_id, quiz_id=simulado, clock=lambda: AGORA
    )


@dataclass(frozen=True)
class Fluxo:
    montar: Callable[[Session, int], Operacao]
    # O comando em que ele para com a propria trava ja tomada.
    parada: Comando
    # Como ele termina quando a conta some enquanto espera.
    sem_conta: type[Exception]


def _trava_da_progressao(sql: str) -> bool:
    return "FROM users" in sql and "FOR NO KEY UPDATE" in sql


FLUXOS = {
    "conclusao": Fluxo(
        _fluxo_conclusao, _trava_da_progressao, MissaoNaoEncontradaError
    ),
    "confirmacao": Fluxo(
        _fluxo_confirmacao, comeca_com("INSERT INTO missions"), AcaoNaoEncontradaError
    ),
    "cartoes": Fluxo(
        _fluxo_cartoes,
        comeca_com("INSERT INTO flashcards"),
        FlashcardNaoEncontradoError,
    ),
    "vinculo": Fluxo(
        _fluxo_vinculo,
        comeca_com("INSERT INTO subject_links"),
        MateriaNaoEncontradaError,
    ),
    "chave_vencida": Fluxo(
        _fluxo_chave_vencida,
        comeca_com("INSERT INTO idempotency_keys"),
        IntegrityError,
    ),
    "aparelho": Fluxo(
        _fluxo_aparelho,
        comeca_com("INSERT INTO push_subscriptions"),
        IntegrityError,
    ),
    "renovacao": Fluxo(
        _fluxo_renovacao,
        comeca_com("UPDATE push_subscriptions"),
        DeviceNotFoundError,
    ),
    "revogacao": Fluxo(
        _fluxo_revogacao, comeca_com("UPDATE auth_sessions"), SessionNotFoundError
    ),
    "opiniao": Fluxo(
        _fluxo_opiniao, comeca_com("INSERT INTO notification_emails"), IntegrityError
    ),
    "simulado": Fluxo(_fluxo_simulado, _trava_da_progressao, QuizNotFoundError),
    "criar_simulado": Fluxo(
        _fluxo_criar_simulado,
        comeca_com("INSERT INTO quiz_attempts"),
        QuizNotFoundError,
    ),
    "responder_simulado": Fluxo(
        _fluxo_responder, comeca_com("UPDATE quiz_items"), QuizNotFoundError
    ),
    "entregar_simulado": Fluxo(
        _fluxo_entregar, comeca_com("UPDATE quiz_attempts"), QuizNotFoundError
    ),
    "marcar_simulado": Fluxo(
        _fluxo_marcar, comeca_com("UPDATE quiz_items"), QuizNotFoundError
    ),
    "descartar_simulado": Fluxo(
        _fluxo_descartar, comeca_com("DELETE FROM quiz_items"), QuizNotFoundError
    ),
    "trazer_errados": Fluxo(
        _fluxo_trazer, comeca_com("UPDATE flashcards"), QuizNotFoundError
    ),
}


def _conta_apagada(engine: Engine, conta: ContaDeTeste) -> None:
    assert set(contar_linhas(engine, conta).values()) == {0}


@pytest.mark.parametrize("nome", list(FLUXOS))
def test_exclusao_espera_o_fluxo_ja_comecado(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste, nome: str
) -> None:
    fluxo = FLUXOS[nome]
    token = emitir_link(banco_migrado, ana)
    with fabrica() as s:
        operar = fluxo.montar(s, ana.id)
    with Palco(banco_migrado) as palco:
        app = palco.entrar(operar, parar_em=fluxo.parada)
        exclusao = palco.entrar(lambda s: confirmar(s, token))
        palco.esperar_bloqueio(exclusao, app.pid)
        app.seguir.set()
        app.resultado()
        assert exclusao.resultado() == ana.account_id
    _conta_apagada(banco_migrado, ana)


@pytest.mark.parametrize("nome", list(FLUXOS))
def test_fluxo_espera_a_exclusao_e_nao_acha_a_conta(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste, nome: str
) -> None:
    fluxo = FLUXOS[nome]
    token = emitir_link(banco_migrado, ana)
    with fabrica() as s:
        operar = fluxo.montar(s, ana.id)
    with Palco(banco_migrado) as palco:
        exclusao = palco.entrar(lambda s: confirmar(s, token), parar_em=PRIMEIRO_DELETE)
        app = palco.entrar(operar)
        palco.esperar_bloqueio(app, exclusao.pid)
        exclusao.seguir.set()
        assert exclusao.resultado() == ana.account_id
        with pytest.raises(fluxo.sem_conta) as erro:
            app.resultado()
    if isinstance(erro.value, IntegrityError):
        assert isinstance(erro.value.orig, ForeignKeyViolation)
    _conta_apagada(banco_migrado, ana)


def _missao_nova(engine: Engine, conta: ContaDeTeste) -> Operacao:
    with outra_aba(engine) as aba:
        missao = nova_missao(aba, conta.id).id
    return lambda sessao: _concluir(sessao, conta.id, missao)


def _baralho_novo(engine: Engine, conta: ContaDeTeste) -> Operacao:
    with outra_aba(engine) as aba:
        baralho = create_deck(
            aba,
            user_id=conta.id,
            data=DeckCreate(operation_id=uuid4(), title="Criado em outra aba"),
            clock=lambda: AGORA,
        ).id
    return lambda sessao: _cartoes(sessao, conta.id, baralho)


def _proposta_nova(engine: Engine, conta: ContaDeTeste) -> Operacao:
    """A linha nova e a acao; a missao que ela reagenda a exclusao ja travou."""
    with outra_aba(engine) as aba:
        acao = _propor(
            aba,
            conta.id,
            TipoDeAcao.REAGENDAR_MISSAO,
            {
                "mission_id": _pendente(aba, conta.id),
                "new_deadline": (AGORA + timedelta(days=3)).isoformat(),
                "reason": MotivoDoReagendamento.FALTA_DE_TEMPO,
            },
        )

    def confirmar_proposta(sessao: Session) -> None:
        resultado = confirmar_acao(
            sessao, conta.id, acao, "op-reagendar", clock=lambda: AGORA
        )
        assert isinstance(resultado, Executada)

    return confirmar_proposta


@pytest.mark.parametrize("criar", [_missao_nova, _baralho_novo, _proposta_nova])
def test_linha_criada_entre_as_travas_e_usada_em_seguida(
    banco_migrado: Engine,
    ana: ContaDeTeste,
    criar: Callable[[Engine, ContaDeTeste], Operacao],
) -> None:
    """A linha nasce depois da trava da tabela dela e antes da de `users`. Outra
    aba a trava e espera o que a exclusao ja segura: `users` ou, na proposta nova,
    a missao antiga que ela reagenda."""
    _criar_entre_as_travas_e_usar(banco_migrado, ana, criar)


def test_primeiro_aparelho_ligado_entre_as_travas(
    banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    """Sem linha em `reminder_settings`, a exclusao nao tem o que travar ali: a
    primeira ativacao entra, e a seguinte segura a linha nova esperando `users`."""
    with banco_migrado.begin() as conexao:
        for modelo in (PushSubscription, ReminderSettings):
            conexao.execute(delete(modelo).where(modelo.user_id == ana.id))

    def ativar(engine: Engine, conta: ContaDeTeste) -> Operacao:
        with outra_aba(engine) as aba:
            login = _logins(aba, conta.id)[0]
            _ativar(aba, conta.id, login, AparelhoDeTeste(endpoint=f"{ENDERECO}/1"))
        segundo = AparelhoDeTeste(endpoint=f"{ENDERECO}/2")
        return lambda sessao: _ativar(sessao, conta.id, login, segundo)

    _criar_entre_as_travas_e_usar(banco_migrado, ana, ativar)


@pytest.fixture
def navegador_da_ana(
    banco_migrado: Engine, ana: ContaDeTeste, bia: ContaDeTeste
) -> Operacao:
    """A Bia ativa no navegador em que a Ana ja tinha ativado."""
    aparelho = AparelhoDeTeste()
    with Session(banco_migrado) as s:
        _ativar(s, ana.id, _logins(s, ana.id)[0], aparelho)
        login = _logins(s, bia.id)[0]
        s.commit()
    return lambda sessao: _ativar(sessao, bia.id, login, aparelho)


def _aparelhos(engine: Engine, conta: ContaDeTeste) -> set[UUID]:
    with Session(engine) as s:
        return set(
            s.scalars(
                select(PushSubscription.id).where(PushSubscription.user_id == conta.id)
            )
        )


def test_exclusao_espera_a_troca_de_dono_e_poupa_o_aparelho(
    banco_migrado: Engine,
    ana: ContaDeTeste,
    bia: ContaDeTeste,
    navegador_da_ana: Operacao,
) -> None:
    token = emitir_link(banco_migrado, ana)
    with Palco(banco_migrado) as palco:
        troca = palco.entrar(
            navegador_da_ana, parar_em=comeca_com("DELETE FROM push_subscriptions")
        )
        exclusao = palco.entrar(lambda s: confirmar(s, token))
        palco.esperar_bloqueio(exclusao, troca.pid)
        troca.seguir.set()
        novo = troca.resultado()
        assert exclusao.resultado() == ana.account_id
    _conta_apagada(banco_migrado, ana)
    assert novo in _aparelhos(banco_migrado, bia)


def test_troca_de_dono_espera_a_exclusao_e_liga_do_zero(
    banco_migrado: Engine,
    ana: ContaDeTeste,
    bia: ContaDeTeste,
    navegador_da_ana: Operacao,
) -> None:
    token = emitir_link(banco_migrado, ana)
    with Palco(banco_migrado) as palco:
        exclusao = palco.entrar(lambda s: confirmar(s, token), parar_em=PRIMEIRO_DELETE)
        troca = palco.entrar(navegador_da_ana)
        palco.esperar_bloqueio(troca, exclusao.pid)
        exclusao.seguir.set()
        assert exclusao.resultado() == ana.account_id
        novo = troca.resultado()
    _conta_apagada(banco_migrado, ana)
    assert novo in _aparelhos(banco_migrado, bia)


def _criar_entre_as_travas_e_usar(
    banco_migrado: Engine,
    ana: ContaDeTeste,
    criar: Callable[[Engine, ContaDeTeste], Operacao],
) -> None:
    token = emitir_link(banco_migrado, ana)
    usar: list[Operacao] = []

    def criar_uma_vez() -> None:
        if not usar:
            usar.append(criar(banco_migrado, ana))

    with Palco(banco_migrado) as palco:
        exclusao = palco.entrar(
            lambda s: confirmar(s, token),
            preparar=lambda s: antes_de(s, trava_do_usuario, criar_uma_vez),
            parar_em=releitura,
        )
        app = palco.entrar(usar[0])
        palco.esperar_bloqueio(app, exclusao.pid)
        exclusao.seguir.set()
        app.resultado()
        assert exclusao.resultado() == ana.account_id
    _conta_apagada(banco_migrado, ana)


def test_esgotar_as_voltas_nao_impede_a_exclusao(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    """Uma missao nova por volta, gravada logo antes da trava de `users`.

    Da segunda volta em diante, a criacao so consegue commitar porque voltar ao
    savepoint soltou `users`."""
    token = emitir_link(banco_migrado, ana)
    criadas = 0

    def criar_por_volta() -> None:
        nonlocal criadas
        # A trava seguinte e a do acerto de IA, com `users` ja preso.
        if criadas < MAX_LOCK_ROUNDS:
            criadas += 1
            _missao_nova(banco_migrado, ana)

    with fabrica() as s:
        s.execute(text("SET LOCAL statement_timeout = '15s'"))
        antes_de(s, trava_do_usuario, criar_por_volta)
        assert confirmar(s, token) == ana.account_id
        s.commit()
    assert criadas == MAX_LOCK_ROUNDS == 5
    _conta_apagada(banco_migrado, ana)


def test_voltar_ao_savepoint_solta_tudo_menos_credencial_e_token(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    token = emitir_link(banco_migrado, ana)
    with fabrica() as s:
        linhas: dict[str, tuple[str, object]] = {}
        for nome in LOCK_ORDER:
            tabela = Base.metadata.tables[nome]
            (chave,) = tabela.primary_key.columns
            linhas[nome] = (
                chave.name,
                s.scalars(
                    select(chave)
                    .where(tabela.c.user_id == ana.id)
                    .order_by(chave)
                    .limit(1)
                ).one(),
            )
        linhas["users"] = ("id", ana.id)
        linhas["user_credentials"] = ("user_id", ana.id)
        linhas["auth_tokens"] = ("token_hash", token_digest(token))

    def livre(nome: str) -> bool:
        coluna, chave = linhas[nome]
        with fabrica() as sonda:
            try:
                sonda.execute(
                    text(
                        f"SELECT 1 FROM {nome} WHERE {coluna} = :c FOR KEY SHARE NOWAIT"
                    ),
                    {"c": chave},
                ).one()
            except OperationalError as erro:
                assert isinstance(erro.orig, LockNotAvailable)
                return False
            return True

    livres: list[set[str]] = []

    def sondar() -> None:
        livres.append({nome for nome in linhas if livre(nome)})

    def sondar_e_criar() -> None:
        if len(livres) < 4:
            sondar()
        if len(livres) == 2:
            _missao_nova(banco_migrado, ana)

    with fabrica() as s:
        credencial = s.get_one(UserCredential, ana.id)
        antes_de(s, primeira_trava, sondar)
        antes_de(s, trava_do_usuario, sondar_e_criar)
        assert confirmar(s, token) == ana.account_id
        # O savepoint nao expirou o que a transacao ja tinha lido.
        assert not inspect(credencial).expired_attributes
        assert credencial.canonical_email == ana.email
        s.commit()
    so_a_conta_presa = {*LOCK_ORDER, "users"}
    # Duas voltas: antes da primeira trava e antes da trava de `users`.
    assert livres == [so_a_conta_presa, {"users"}, so_a_conta_presa, {"users"}]


def test_duas_confirmacoes_do_mesmo_link_terminam_com_um_registro(
    banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    token = emitir_link(banco_migrado, ana)
    with Palco(banco_migrado) as palco:
        primeira = palco.entrar(lambda s: confirmar(s, token), parar_em=PRIMEIRO_DELETE)
        segunda = palco.entrar(lambda s: confirmar(s, token))
        palco.esperar_bloqueio(segunda, primeira.pid)
        primeira.seguir.set()
        assert primeira.resultado() == segunda.resultado() == ana.account_id
    with Session(banco_migrado) as s:
        assert s.scalar(select(func.count()).select_from(AccountDeletion)) == 1


def test_dois_links_da_mesma_conta_so_o_primeiro_vale(
    banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    usado, outro = emitir_link(banco_migrado, ana), emitir_link(banco_migrado, ana)
    with Palco(banco_migrado) as palco:
        primeira = palco.entrar(lambda s: confirmar(s, usado), parar_em=PRIMEIRO_DELETE)
        segunda = palco.entrar(lambda s: confirmar(s, outro))
        palco.esperar_bloqueio(segunda, primeira.pid)
        primeira.seguir.set()
        assert primeira.resultado() == ana.account_id
        with pytest.raises(InvalidAuthTokenError):
            segunda.resultado()


def test_exclusao_parada_num_delete_nao_para_a_ia_dos_outros(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste, bia: ContaDeTeste
) -> None:
    token = emitir_link(banco_migrado, ana)
    with Palco(banco_migrado) as palco, fabrica() as retencao:
        retencao.execute(
            text("SELECT 1 FROM user_checkin_dismissals WHERE user_id=:u FOR UPDATE"),
            {"u": ana.id},
        )
        exclusao = palco.entrar(lambda s: confirmar(s, token))
        palco.esperar_bloqueio(exclusao, pid_de(retencao))
        with fabrica() as s:
            s.execute(text("SET LOCAL lock_timeout = '1s'"))
            reserve_ai_request(
                s,
                user_id=bia.id,
                kind=AIRequestKind.CHAT,
                operation_id="durante-a-exclusao",
                fingerprint="durante-a-exclusao",
                estimated_input_tokens=1,
                max_output_tokens=1,
                policy=POLITICA_DE_TESTE,
                clock=lambda: AGORA,
            )
            s.commit()
        assert not exclusao.futuro.done()
        retencao.rollback()
        assert exclusao.resultado() == ana.account_id
    _conta_apagada(banco_migrado, ana)
