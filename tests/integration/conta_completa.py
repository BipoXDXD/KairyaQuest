"""Uma conta com linhas em todas as tabelas do aluno, e como conta-las.

Serve a exportacao e a exclusao. Os textos trazem aspas, emoji e quebra de
linha de proposito: e o que um arquivo mal serializado perderia.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from hashlib import sha256
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import ColumnElement, Engine, Table, delete, select
from sqlalchemy.orm import Session

from integration.authenticated_client import password_hash
from kairyaquest.core.base import Base
from kairyaquest.modules.ai_usage.domain import AIRequestKind, AIReservationState
from kairyaquest.modules.ai_usage.models import AIReservationRecord, AIUsageBucket
from kairyaquest.modules.flashcards.domain import ReviewResult
from kairyaquest.modules.flashcards.models import (
    Flashcard,
    FlashcardDeck,
    FlashcardOperation,
    FlashcardReview,
    FlashcardSuggestion,
)
from kairyaquest.modules.missions.domain import (
    EstadoDaAvaliacao,
    MissionState,
    MissionType,
    MotivoDoReagendamento,
    OrigemDoReagendamento,
    TipoDeOperacao,
    Veredito,
)
from kairyaquest.modules.missions.models import (
    IdempotencyKey,
    Mission,
    MissionEvaluation,
    MissionEvidence,
    MissionFocusSession,
    MissionOperation,
    MissionReschedule,
    WeeklyPlan,
)
from kairyaquest.modules.operations.domain import NotificationKind, Screen
from kairyaquest.modules.operations.models import NotificationEmail, UserFeedback
from kairyaquest.modules.privacy.classification import TABLES, Erase
from kairyaquest.modules.progression.domain import (
    FONTE_SIMULADO,
    XP_DO_SIMULADO,
    Codigo,
)
from kairyaquest.modules.progression.models import (
    FONTE_CONCLUSAO,
    UserAchievement,
    UserCosmeticLoadout,
    XpEntry,
)
from kairyaquest.modules.quizzes.domain import QuizMark, QuizState
from kairyaquest.modules.quizzes.models import QuizAttempt, QuizItem
from kairyaquest.modules.reminders.domain import Platform
from kairyaquest.modules.reminders.models import PushSubscription, ReminderSettings
from kairyaquest.modules.subjects.models import (
    Subject,
    SubjectLink,
    SubjectPrerequisite,
)
from kairyaquest.modules.tutoring.domain import (
    EstadoDaAcao,
    Papel,
    StatusDaMensagem,
    TipoDeAcao,
)
from kairyaquest.modules.tutoring.models import (
    TutorAction,
    TutorMessage,
    UserCheckinDismissal,
)
from kairyaquest.modules.users.auth_abuse import pseudonymize_identifier
from kairyaquest.modules.users.auth_domain import (
    AccountState,
    AuthTokenPurpose,
    EmailIntentionState,
    OAuthProvider,
)
from kairyaquest.modules.users.auth_models import (
    AuthRateBucket,
    AuthSession,
    AuthToken,
    EmailIntention,
    UserCredential,
    UserOAuthIdentity,
)
from kairyaquest.modules.users.models import User, UserCoachingPreference

# O segredo padrao das chaves de `auth_rate_buckets`. Um teste cujo app use outro
# `auth_abuse_secret` passa o dele em `segredo`.
SEGREDO_DE_ABUSO = "a" * 32
PERGUNTA = 'O que é "😀"?\nExplique'
TEXTO = 'Li o capítulo "Laços" 😀\ne resumi'


@dataclass(frozen=True)
class ContaDeTeste:
    """Os identificadores que sobrevivem a exclusao da conta."""

    id: int
    account_id: UUID
    email: str


def _digest(email: str, rotulo: str) -> str:
    return sha256(f"{email}:{rotulo}".encode()).hexdigest()


def criar_conta_vazia(session: Session, *, email: str, agora: datetime) -> ContaDeTeste:
    """So o perfil e a credencial, com a senha `authenticated_client.PASSWORD`."""
    user = User(
        display_name='Ana "😀"',
        state=AccountState.ACTIVE,
        created_at=agora,
        locale="pt-BR",
    )
    session.add(user)
    session.flush()
    session.add(
        UserCredential(
            user_id=user.id,
            canonical_email=email,
            delivery_email=email,
            password_hash=password_hash(),
            email_verified_at=agora,
            security_generation=1,
            created_at=agora,
            updated_at=agora,
        )
    )
    session.flush()
    return ContaDeTeste(id=user.id, account_id=user.account_id, email=email)


def criar_conta_completa(
    session: Session,
    *,
    email: str,
    agora: datetime,
    segredo: str = SEGREDO_DE_ABUSO,
) -> ContaDeTeste:
    """Grava ao menos uma linha por tabela do aluno; quem chama commita."""
    conta = criar_conta_vazia(session, email=email, agora=agora)
    _gravar_acesso(session, conta, agora, segredo)
    _gravar_lembretes(session, conta, agora)
    missao, plano = _gravar_missoes(session, conta, agora)
    baralho = _gravar_flashcards(session, conta, missao, agora)
    materia = _gravar_materias(session, conta, missao, baralho, agora)
    _gravar_simulado(session, conta, materia, baralho, agora)
    _gravar_tutoria(session, conta, missao, plano, agora)
    _gravar_opiniao(session, conta, agora)
    return conta


def _gravar_opiniao(session: Session, conta: ContaDeTeste, agora: datetime) -> None:
    opiniao = UserFeedback(
        user_id=conta.id,
        operation_id=uuid4(),
        body=TEXTO,
        screen=Screen.FLASHCARDS,
        created_at=agora,
    )
    session.add(opiniao)
    session.flush()
    session.add(
        NotificationEmail(
            kind=NotificationKind.FEEDBACK,
            dedupe_key=f"aviso-de-teste:{opiniao.id}",
            user_id=conta.id,
            feedback_id=opiniao.id,
            state=EmailIntentionState.SENT,
            attempts=1,
            created_at=agora,
            available_at=agora,
            sent_at=agora,
        )
    )
    session.flush()


def _gravar_acesso(
    session: Session, conta: ContaDeTeste, agora: datetime, segredo: str
) -> None:
    depois = agora + timedelta(hours=1)
    session.add_all(
        [
            UserOAuthIdentity(
                user_id=conta.id,
                provider=OAuthProvider.GOOGLE,
                provider_subject=_digest(conta.email, "provider_subject"),
                email=conta.email,
                created_at=agora,
            ),
            UserCoachingPreference(
                user_id=conta.id,
                intensity="firm",
                quiet_start_hour=22,
                quiet_end_hour=7,
                updated_at=agora,
            ),
            UserCosmeticLoadout(
                user_id=conta.id,
                equipped_title_code="title_keeper",
                equipped_emblem_code="emblem_first_flame",
                updated_at=agora,
            ),
            AuthSession(
                user_id=conta.id,
                auth_secret_hash=_digest(conta.email, "auth_secret"),
                revocation_secret_hash=_digest(conta.email, "revocation_secret"),
                credential_generation=1,
                created_at=agora,
                last_seen_at=agora,
                idle_expires_at=depois,
                expires_at=depois,
            ),
            AuthToken(
                user_id=conta.id,
                purpose=AuthTokenPurpose.PASSWORD_RESET,
                token_hash=_digest(conta.email, "token"),
                credential_generation=1,
                created_at=agora,
                expires_at=depois,
            ),
            EmailIntention(
                user_id=conta.id,
                purpose=AuthTokenPurpose.PASSWORD_RESET,
                credential_generation=1,
                state=EmailIntentionState.CANCELLED,
                created_at=agora,
                expires_at=depois,
                available_at=agora,
                attempts=0,
            ),
            *(
                AuthRateBucket(
                    scope=scope,
                    key_hash=chave,
                    window_start=agora,
                    count=1,
                    expires_at=depois,
                )
                for scope, chave in zip(
                    ("login.email", "password_change.email"),
                    _chaves_de_limite(conta, segredo),
                    strict=True,
                )
            ),
        ]
    )
    session.flush()


def _gravar_lembretes(session: Session, conta: ContaDeTeste, agora: datetime) -> None:
    session.add(
        ReminderSettings(
            user_id=conta.id,
            reminder_hour=20,
            last_run_on=agora.date(),
            offer_dismissed_at=agora,
            updated_at=agora,
        )
    )
    session.flush()
    session.add(
        novo_aparelho(session, conta.id, _digest(conta.email, "aparelho"), agora=agora)
    )
    session.flush()


def novo_aparelho(
    session: Session, user_id: int, rotulo: str, *, agora: datetime
) -> PushSubscription:
    """Um aparelho ainda fora da sessao, ligado ao login mais antigo da conta."""
    return PushSubscription(
        user_id=user_id,
        session_id=session.scalars(
            select(AuthSession.id)
            .where(AuthSession.user_id == user_id)
            .order_by(AuthSession.created_at)
            .limit(1)
        ).one(),
        endpoint=f"https://push.example.org/{rotulo}",
        p256dh=b"\x04" * 65,
        auth_secret=b"a" * 16,
        platform=Platform.IOS,
        created_at=agora,
        last_opened_at=agora,
    )


def _gravar_missoes(
    session: Session, conta: ContaDeTeste, agora: datetime
) -> tuple[Mission, WeeklyPlan]:
    hoje = agora.date()
    plano = WeeklyPlan(
        user_id=conta.id,
        week_start=hoje - timedelta(days=hoje.weekday()),
        created_at=agora,
        creation_fingerprint=_digest(conta.email, "plano"),
    )
    session.add(plano)
    session.flush()
    missao = Mission(
        user_id=conta.id,
        instructions=TEXTO,
        completion_criterion="Resumo entregue",
        difficulty=2,
        estimated_minutes=30,
        deadline=agora + timedelta(days=2),
        mission_type=MissionType.AVULSA,
        state=MissionState.CONCLUIDA,
        started_at=agora - timedelta(minutes=30),
        completed_at=agora,
        created_at=agora - timedelta(days=1),
    )
    diaria = Mission(
        user_id=conta.id,
        instructions="Revisar",
        completion_criterion="Revisado",
        difficulty=1,
        estimated_minutes=15,
        mission_type=MissionType.DIARIA,
        plan_id=plano.id,
        day=hoje,
        state=MissionState.PENDENTE,
        created_at=agora,
    )
    session.add_all([missao, diaria])
    session.flush()
    reagendamento = _digest(conta.email, "reagendamento")
    session.add(
        MissionOperation(
            operation_id=reagendamento,
            user_id=conta.id,
            mission_id=missao.id,
            kind=TipoDeOperacao.REAGENDAMENTO.value,
            created_at=agora,
        )
    )
    session.flush()
    lancamento = XpEntry(
        user_id=conta.id,
        mission_id=missao.id,
        amount=20,
        source=FONTE_CONCLUSAO,
        credited_at=agora,
    )
    session.add_all(
        [
            MissionReschedule(
                user_id=conta.id,
                mission_id=missao.id,
                operation_id=reagendamento,
                previous_deadline=agora + timedelta(days=1),
                new_deadline=agora + timedelta(days=2),
                reason=MotivoDoReagendamento.FALTA_DE_TEMPO,
                origin=OrigemDoReagendamento.USUARIO,
                rescheduled_at=agora - timedelta(hours=2),
            ),
            MissionEvidence(
                mission_id=missao.id,
                text=TEXTO,
                link="https://example.org/resumo",
                submitted_at=agora,
            ),
            MissionEvaluation(
                mission_id=missao.id,
                state=EstadoDaAvaliacao.CONCLUIDA,
                attempt=1,
                verdict=Veredito.ATENDE,
                feedback="Bom resumo 😀",
                model="modelo-de-teste",
                requested_at=agora,
                finished_at=agora,
            ),
            MissionFocusSession(
                mission_id=missao.id,
                user_id=conta.id,
                started_at=agora - timedelta(minutes=30),
                ended_at=agora,
            ),
            IdempotencyKey(
                user_id=conta.id,
                key=uuid4(),
                request_fingerprint=_digest(conta.email, "missao"),
                mission_id=missao.id,
                created_at=agora,
            ),
            lancamento,
        ]
    )
    session.flush()
    session.add(
        UserAchievement(
            user_id=conta.id,
            code=Codigo.FIRST_STEPS,
            unlocked_at=agora,
            xp_entry_id=lancamento.id,
        )
    )
    session.flush()
    return missao, plano


def _gravar_flashcards(
    session: Session, conta: ContaDeTeste, missao: Mission, agora: datetime
) -> FlashcardDeck:
    """Um baralho em uso e um arquivado, cada um com um cartao no mesmo estado."""
    baralho = FlashcardDeck(
        user_id=conta.id,
        title='Baralho "😀"',
        mission_id=missao.id,
        created_at=agora,
        updated_at=agora,
    )
    arquivado = FlashcardDeck(
        user_id=conta.id,
        title="Baralho antigo",
        created_at=agora,
        updated_at=agora,
        archived_at=agora,
    )
    session.add(baralho)
    session.flush()
    session.add(arquivado)
    session.flush()
    cartao = Flashcard(
        user_id=conta.id,
        deck_id=baralho.id,
        question=PERGUNTA,
        answer="Um emoji",
        subject="Unicode",
        step=1,
        due_at=agora + timedelta(days=1),
        created_at=agora,
        last_reviewed_at=agora,
    )
    session.add(cartao)
    session.flush()
    reserva = AIReservationRecord(
        id=uuid4(),
        user_id=conta.id,
        kind=AIRequestKind.CARD_GENERATION,
        operation_id=_digest(conta.email, "reserva"),
        fingerprint=_digest(conta.email, "reserva-fingerprint"),
        # Estado terminal: a vaga global ja foi devolvida, e nenhum bucket
        # `global:*` precisa existir para os numeros fecharem.
        state=AIReservationState.SUCCEEDED,
        estimated_input_tokens=10,
        max_output_tokens=10,
        accounted_tokens=20,
        observed_input_tokens=10,
        observed_output_tokens=10,
        day_start=agora,
        minute_start=agora,
        created_at=agora,
        expires_at=agora + timedelta(minutes=2),
        dispatched_at=agora,
        finished_at=agora,
    )
    session.add_all(
        [
            Flashcard(
                user_id=conta.id,
                deck_id=arquivado.id,
                question="Pergunta antiga",
                answer="Resposta antiga",
                subject="Unicode",
                due_at=agora,
                created_at=agora,
                archived_at=agora,
            ),
            FlashcardReview(
                user_id=conta.id,
                operation_id=uuid4(),
                card_id=cartao.id,
                fingerprint=_digest(conta.email, "revisao"),
                expected_content_version=1,
                expected_review_version=0,
                result=ReviewResult.REMEMBERED,
                reviewed_at=agora,
                effective_at=agora,
                received_at=agora,
                status="applied",
            ),
            FlashcardOperation(
                user_id=conta.id,
                operation_id=uuid4(),
                kind="create_deck",
                fingerprint=_digest(conta.email, "baralho"),
                result_ids=[baralho.id],
            ),
            reserva,
            AIUsageBucket(
                key=f"user:{conta.id}:concurrency", requests=0, tokens=0, active=0
            ),
            AIUsageBucket(
                key=f"user:{conta.id}:day:{agora.date().isoformat()}",
                requests=1,
                tokens=20,
                active=0,
            ),
        ]
    )
    session.flush()
    session.add_all(
        [
            FlashcardSuggestion(
                user_id=conta.id,
                operation_id=uuid4(),
                fingerprint=_digest(conta.email, "sugestao"),
                candidates=[
                    {"question": PERGUNTA, "answer": "Um", "subject": "Unicode"}
                ],
                state="ready",
                reservation_id=reserva.id,
            ),
            FlashcardSuggestion(
                user_id=conta.id,
                operation_id=uuid4(),
                fingerprint=_digest(conta.email, "sugestao-falha"),
                state="failed",
            ),
        ]
    )
    session.flush()
    return baralho


def _gravar_materias(
    session: Session,
    conta: ContaDeTeste,
    missao: Mission,
    baralho: FlashcardDeck,
    agora: datetime,
) -> Subject:
    base = Subject(
        user_id=conta.id,
        title="Lógica",
        description="Base",
        mastery_state="mastered",
        created_at=agora,
        updated_at=agora,
        archived_at=agora,
    )
    materia = Subject(
        user_id=conta.id,
        title='Python "😀"',
        description=TEXTO,
        mastery_state="studying",
        created_at=agora,
        updated_at=agora,
    )
    session.add(base)
    session.flush()
    session.add(materia)
    session.flush()
    session.add_all(
        [
            SubjectPrerequisite(
                user_id=conta.id, subject_id=materia.id, prerequisite_id=base.id
            ),
            SubjectLink(
                user_id=conta.id,
                subject_id=materia.id,
                mission_id=missao.id,
                created_at=agora,
            ),
            SubjectLink(
                user_id=conta.id,
                subject_id=materia.id,
                deck_id=baralho.id,
                created_at=agora,
            ),
        ]
    )
    session.flush()
    return materia


def _gravar_simulado(
    session: Session,
    conta: ContaDeTeste,
    materia: Subject,
    baralho: FlashcardDeck,
    agora: datetime,
) -> None:
    """Um simulado concluido, com um item e o XP do dia."""
    cartao = session.scalars(
        select(Flashcard).where(Flashcard.deck_id == baralho.id)
    ).one()
    simulado = QuizAttempt(
        user_id=conta.id,
        subject_id=materia.id,
        subject_title=materia.title,
        operation_id=uuid4(),
        fingerprint=_digest(conta.email, "simulado"),
        requested_count=10,
        question_count=5,
        state=QuizState.COMPLETED,
        started_at=agora - timedelta(minutes=6),
        deadline_at=agora - timedelta(minutes=1),
        answers_closed_at=agora - timedelta(minutes=1),
        completed_at=agora,
        correct_count=2,
        partial_count=2,
        wrong_count=1,
    )
    session.add(simulado)
    session.flush()
    session.add_all(
        [
            QuizItem(
                user_id=conta.id,
                attempt_id=simulado.id,
                position=1,
                card_id=cartao.id,
                question=cartao.question,
                answer=cartao.answer,
                response=TEXTO,
                mark=QuizMark.PARTIAL,
            ),
            XpEntry(
                user_id=conta.id,
                quiz_attempt_id=simulado.id,
                credited_on=agora.date(),
                amount=XP_DO_SIMULADO,
                source=FONTE_SIMULADO,
                credited_at=agora,
            ),
        ]
    )
    session.flush()


def _gravar_tutoria(
    session: Session,
    conta: ContaDeTeste,
    missao: Mission,
    plano: WeeklyPlan,
    agora: datetime,
) -> None:
    pergunta = TutorMessage(
        user_id=conta.id,
        role=Papel.USUARIO,
        content=TEXTO,
        status=StatusDaMensagem.COMPLETA,
        client_message_id=_digest(conta.email, "mensagem"),
        created_at=agora,
    )
    session.add(pergunta)
    session.flush()
    resposta = TutorMessage(
        user_id=conta.id,
        role=Papel.TUTORA,
        content="Vamos por partes 😀",
        status=StatusDaMensagem.COMPLETA,
        reply_to_id=pergunta.id,
        created_at=agora,
    )
    session.add(resposta)
    session.flush()
    session.add_all(
        [
            TutorAction(
                user_id=conta.id,
                message_id=resposta.id,
                kind=TipoDeAcao.CRIAR_MISSAO,
                payload={"instructions": TEXTO},
                state=EstadoDaAcao.EXECUTADA,
                mission_id=missao.id,
                operation_id=_digest(conta.email, "acao"),
                created_at=agora,
                decided_at=agora,
            ),
            TutorAction(
                user_id=conta.id,
                message_id=resposta.id,
                kind=TipoDeAcao.PROPOR_PLANO,
                payload={"days": []},
                state=EstadoDaAcao.EXECUTADA,
                plan_id=plano.id,
                created_at=agora,
                decided_at=agora,
            ),
            UserCheckinDismissal(
                user_id=conta.id, civil_date=agora.date(), dismissed_at=agora
            ),
        ]
    )
    session.flush()


def _chaves_de_limite(conta: ContaDeTeste, segredo: str) -> tuple[str, str]:
    """As chaves derivadas do e-mail e do `account_id`, nesta ordem."""
    chave = segredo.encode()
    return (
        pseudonymize_identifier(conta.email.casefold(), secret=chave),
        pseudonymize_identifier(str(conta.account_id), secret=chave),
    )


def _da_conta(tabela: Table, conta: ContaDeTeste, segredo: str) -> ColumnElement[bool]:
    """As linhas da conta em `tabela`, sem consultar `users`: o filtro precisa
    valer depois da exclusao, e e assim que uma linha esquecida aparece."""
    if tabela.name == "users":
        return tabela.c.id == conta.id
    if tabela.name == "auth_rate_buckets":
        return tabela.c.key_hash.in_(_chaves_de_limite(conta, segredo))
    if tabela.name == "ai_usage_buckets":
        return tabela.c.key.startswith(f"user:{conta.id}:")
    if TABLES[tabela.name].erase is Erase.VIA_MISSION:
        # A FK impede evidencia ou avaliacao sem missao: sem missoes da conta,
        # nao ha o que procurar aqui.
        missoes = Base.metadata.tables["missions"]
        return tabela.c.mission_id.in_(
            select(missoes.c.id).where(missoes.c.user_id == conta.id)
        )
    return tabela.c.user_id == conta.id


def _tabelas_do_aluno() -> list[Table]:
    """Dos pais para os filhos, sem as globais."""
    return [
        tabela
        for tabela in Base.metadata.sorted_tables
        if TABLES[tabela.name].erase is not Erase.GLOBAL
    ]


def contar_linhas(
    engine: Engine, conta: ContaDeTeste, *, segredo: str = SEGREDO_DE_ABUSO
) -> dict[str, int]:
    """Quantas linhas da conta restam em cada tabela nao global."""
    return {
        nome: len(linhas)
        for nome, linhas in ler_linhas(engine, conta, segredo=segredo).items()
    }


def ler_linhas(
    engine: Engine, conta: ContaDeTeste, *, segredo: str = SEGREDO_DE_ABUSO
) -> dict[str, list[tuple[Any, ...]]]:
    """As linhas inteiras da conta em cada tabela nao global."""
    with engine.connect() as conexao:
        return {
            tabela.name: [
                tuple(linha)
                for linha in conexao.execute(
                    select(tabela)
                    .where(_da_conta(tabela, conta, segredo))
                    .order_by(*tabela.primary_key.columns)
                )
            ]
            for tabela in _tabelas_do_aluno()
        }


@contextmanager
def conta_gravada(
    engine: Engine,
    *,
    email: str,
    agora: datetime,
    completa: bool = True,
    segredo: str = SEGREDO_DE_ABUSO,
) -> Iterator[ContaDeTeste]:
    """Commita a conta e apaga tudo dela ao final: o banco e da suite inteira.

    Uma fixture que a use junto com `fabrica` precisa depender de `fabrica`, para
    sair antes dela (`limpar_guarda_ia` apaga as reservas das sugestoes)."""
    with Session(engine) as session:
        conta = (
            criar_conta_completa(session, email=email, agora=agora, segredo=segredo)
            if completa
            else criar_conta_vazia(session, email=email, agora=agora)
        )
        session.commit()
    try:
        yield conta
    finally:
        with engine.begin() as conexao:
            for tabela in reversed(_tabelas_do_aluno()):
                conexao.execute(delete(tabela).where(_da_conta(tabela, conta, segredo)))
