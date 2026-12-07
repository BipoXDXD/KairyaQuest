"""Casos de uso de materias, grafo DAG de pre-requisitos e vinculos."""

from collections import defaultdict
from collections.abc import Collection, Sequence

from sqlalchemy import and_, delete, func, select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.core.errors import (
    LimiteDeMateriasError,
    MateriaNaoEncontradaError,
    MissaoNaoEncontradaError,
    VinculoDeMateriaDuplicadoError,
)
from kairyaquest.modules.flashcards.models import FlashcardDeck
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.subjects.domain import (
    MasteryState,
    MateriaNoGrafo,
    calcular_bloqueios,
    instante_em_utc,
    ordenar_topologicamente,
    validar_mudanca_para_dominada,
    validar_sem_ciclo,
)
from kairyaquest.modules.subjects.models import (
    Subject,
    SubjectLink,
    SubjectPrerequisite,
)
from kairyaquest.modules.subjects.schemas import (
    BlockedByRead,
    PrerequisitesUpdate,
    SubjectArchiveRead,
    SubjectCreate,
    SubjectLinkCreate,
    SubjectLinkDeleteRead,
    SubjectLinkRead,
    SubjectPatch,
    SubjectRead,
)

MAX_MATERIAS_ATIVAS = 200
MAX_VINCULOS_POR_MATERIA = 100


def _carregar_materias_ativas(
    session: Session,
    user_id: int,
    *,
    travar: bool = False,
) -> list[Subject]:
    stmt = (
        select(Subject)
        .where(Subject.user_id == user_id, Subject.archived_at.is_(None))
        .order_by(Subject.id)
    )
    if travar:
        stmt = stmt.with_for_update()
    return list(session.scalars(stmt).all())


def _carregar_arestas_ativas(
    session: Session,
    user_id: int,
    ids_ativos: set[int],
) -> list[tuple[int, int]]:
    if not ids_ativos:
        return []
    linhas = session.execute(
        select(SubjectPrerequisite.subject_id, SubjectPrerequisite.prerequisite_id)
        .where(SubjectPrerequisite.user_id == user_id)
        .order_by(SubjectPrerequisite.subject_id, SubjectPrerequisite.prerequisite_id)
    ).all()
    return [
        (sid, pid) for sid, pid in linhas if sid in ids_ativos and pid in ids_ativos
    ]


def _carregar_vinculos_ativos(
    session: Session,
    user_id: int,
    ids_ativos: set[int],
) -> dict[int, list[SubjectLinkRead]]:
    if not ids_ativos:
        return {}
    linhas = session.execute(
        select(SubjectLink, Mission.instructions, FlashcardDeck.title)
        .outerjoin(
            Mission,
            and_(
                SubjectLink.mission_id == Mission.id,
                SubjectLink.user_id == Mission.user_id,
            ),
        )
        .outerjoin(
            FlashcardDeck,
            and_(
                SubjectLink.deck_id == FlashcardDeck.id,
                SubjectLink.user_id == FlashcardDeck.user_id,
                FlashcardDeck.archived_at.is_(None),
            ),
        )
        .where(
            SubjectLink.user_id == user_id,
            SubjectLink.subject_id.in_(ids_ativos),
        )
        .order_by(SubjectLink.id)
    ).all()
    por_subject: dict[int, list[SubjectLinkRead]] = defaultdict(list)
    for link, mission_title, deck_title in linhas:
        titulo = mission_title if link.mission_id is not None else deck_title
        if titulo is None:
            continue
        por_subject[link.subject_id].append(
            SubjectLinkRead(
                id=link.id,
                mission_id=link.mission_id,
                deck_id=link.deck_id,
                title=titulo,
            )
        )
    return dict(por_subject)


def _montar_leituras(
    session: Session,
    user_id: int,
    materias: Sequence[Subject],
    *,
    ids_para_vinculos: Collection[int] | None = None,
) -> list[SubjectRead]:
    por_id = {m.id: m for m in materias}
    ids_ativos = set(por_id)
    nos = [
        MateriaNoGrafo(
            id=m.id,
            title=m.title,
            mastery_state=MasteryState(m.mastery_state),
        )
        for m in materias
    ]
    arestas = _carregar_arestas_ativas(session, user_id, ids_ativos)
    bloqueios = calcular_bloqueios(nos, arestas)
    ordenados = ordenar_topologicamente(nos, arestas)
    ids_vinculos = ids_ativos if ids_para_vinculos is None else set(ids_para_vinculos)
    vinculos_por_subject = _carregar_vinculos_ativos(session, user_id, ids_vinculos)

    prereqs_por_subject: dict[int, list[int]] = defaultdict(list)
    for sid, pid in arestas:
        prereqs_por_subject[sid].append(pid)

    resultado: list[SubjectRead] = []
    for no, depth in ordenados:
        materia = por_id[no.id]
        bloqueadores = bloqueios[no.id]
        links = vinculos_por_subject.get(no.id, [])
        resultado.append(
            SubjectRead(
                id=materia.id,
                title=materia.title,
                description=materia.description,
                mastery_state=MasteryState(materia.mastery_state),
                prerequisites=sorted(prereqs_por_subject.get(no.id, [])),
                blocked_by=[
                    BlockedByRead(id=b.id, title=b.title) for b in bloqueadores
                ],
                is_unlocked=len(bloqueadores) == 0,
                depth=depth,
                linked_missions_count=sum(
                    1 for link in links if link.mission_id is not None
                ),
                linked_decks_count=sum(1 for link in links if link.deck_id is not None),
                links=links,
                created_at=instante_em_utc(materia.created_at),
                updated_at=instante_em_utc(materia.updated_at),
            )
        )
    return resultado


def _leitura_unica(
    session: Session,
    user_id: int,
    subject_id: int,
    materias: Sequence[Subject],
) -> SubjectRead:
    por_id = {
        item.id: item
        for item in _montar_leituras(
            session, user_id, materias, ids_para_vinculos={subject_id}
        )
    }
    return por_id[subject_id]


def listar_materias(session: Session, *, user_id: int) -> list[SubjectRead]:
    """Lista materias ativas ordenadas por profundidade topologica no DAG."""
    materias = _carregar_materias_ativas(session, user_id)
    return _montar_leituras(session, user_id, materias)


def criar_materia(
    session: Session,
    *,
    user_id: int,
    dados: SubjectCreate,
    clock: Clock,
) -> SubjectRead:
    """Cria uma nova materia para o estudante autenticado."""
    total_ativas = session.scalar(
        select(func.count(Subject.id)).where(
            Subject.user_id == user_id,
            Subject.archived_at.is_(None),
        )
    )
    if (total_ativas or 0) >= MAX_MATERIAS_ATIVAS:
        raise LimiteDeMateriasError(
            f"limite de {MAX_MATERIAS_ATIVAS} materias ativas atingido"
        )
    agora = instante_em_utc(clock())
    materia = Subject(
        user_id=user_id,
        title=dados.title,
        description=dados.description,
        mastery_state=dados.mastery_state.value,
        created_at=agora,
        updated_at=agora,
    )
    session.add(materia)
    session.flush()
    return SubjectRead(
        id=materia.id,
        title=materia.title,
        description=materia.description,
        mastery_state=MasteryState(materia.mastery_state),
        prerequisites=[],
        blocked_by=[],
        is_unlocked=True,
        depth=0,
        linked_missions_count=0,
        linked_decks_count=0,
        links=[],
        created_at=instante_em_utc(materia.created_at),
        updated_at=instante_em_utc(materia.updated_at),
    )


def atualizar_materia(
    session: Session,
    *,
    user_id: int,
    subject_id: int,
    dados: SubjectPatch,
    clock: Clock,
) -> SubjectRead:
    """Atualiza titulo, descricao ou estado de dominio respeitando bloqueios."""
    materias = _carregar_materias_ativas(session, user_id, travar=True)
    por_id = {m.id: m for m in materias}
    materia = por_id.get(subject_id)
    if materia is None:
        raise MateriaNaoEncontradaError(f"materia {subject_id} nao encontrada")

    if dados.mastery_state is not None:
        nos = [
            MateriaNoGrafo(
                id=m.id,
                title=m.title,
                mastery_state=MasteryState(m.mastery_state),
            )
            for m in materias
        ]
        arestas = _carregar_arestas_ativas(session, user_id, set(por_id))
        bloqueios = calcular_bloqueios(nos, arestas)[subject_id]
        validar_mudanca_para_dominada(dados.mastery_state, bloqueios)
        materia.mastery_state = dados.mastery_state.value

    if dados.title is not None:
        materia.title = dados.title
    if dados.description is not None:
        materia.description = dados.description
    materia.updated_at = instante_em_utc(clock())
    session.flush()
    return _leitura_unica(session, user_id, subject_id, materias)


def arquivar_materia(
    session: Session,
    *,
    user_id: int,
    subject_id: int,
    clock: Clock,
) -> SubjectArchiveRead:
    """Arquiva logicamente a materia e libera dependentes ativos de bloqueios."""
    materias = _carregar_materias_ativas(session, user_id, travar=True)
    materia = next((m for m in materias if m.id == subject_id), None)
    if materia is None:
        raise MateriaNaoEncontradaError(f"materia {subject_id} nao encontrada")
    agora = instante_em_utc(clock())
    materia.archived_at = agora
    materia.updated_at = agora
    session.flush()
    return SubjectArchiveRead(id=materia.id, archived_at=agora)


def definir_prerequisitos(
    session: Session,
    *,
    user_id: int,
    subject_id: int,
    dados: PrerequisitesUpdate,
    clock: Clock,
) -> SubjectRead:
    """Substitui os pre-requisitos de `subject_id` sob trava ordenada `FOR UPDATE`."""
    materias = _carregar_materias_ativas(session, user_id, travar=True)
    por_id = {m.id: m for m in materias}
    materia = por_id.get(subject_id)
    if materia is None:
        raise MateriaNaoEncontradaError(f"materia {subject_id} nao encontrada")

    prereqs_unicos = list(dict.fromkeys(dados.prerequisite_ids))
    for pid in prereqs_unicos:
        if pid not in por_id:
            raise MateriaNaoEncontradaError(f"pre-requisito {pid} nao encontrado")

    arestas = _carregar_arestas_ativas(session, user_id, set(por_id))
    validar_sem_ciclo(arestas, subject_id, prereqs_unicos)

    session.execute(
        delete(SubjectPrerequisite).where(
            SubjectPrerequisite.user_id == user_id,
            SubjectPrerequisite.subject_id == subject_id,
        )
    )
    for pid in prereqs_unicos:
        session.add(
            SubjectPrerequisite(
                user_id=user_id,
                subject_id=subject_id,
                prerequisite_id=pid,
            )
        )
    materia.updated_at = instante_em_utc(clock())
    session.flush()
    return _leitura_unica(session, user_id, subject_id, materias)


def adicionar_vinculo(
    session: Session,
    *,
    user_id: int,
    subject_id: int,
    dados: SubjectLinkCreate,
) -> SubjectLinkRead:
    """Vincula uma materia ativa a uma missao ou baralho ativo do proprio dono."""
    materia = session.scalar(
        select(Subject)
        .where(
            Subject.id == subject_id,
            Subject.user_id == user_id,
            Subject.archived_at.is_(None),
        )
        .with_for_update()
    )
    if materia is None:
        raise MateriaNaoEncontradaError(f"materia {subject_id} nao encontrada")

    if dados.mission_id is not None:
        missao = session.scalar(
            select(Mission).where(
                Mission.id == dados.mission_id,
                Mission.user_id == user_id,
            )
        )
        if missao is None:
            raise MissaoNaoEncontradaError(f"missao {dados.mission_id} nao encontrada")
        duplicado = session.scalar(
            select(SubjectLink.id).where(
                SubjectLink.user_id == user_id,
                SubjectLink.subject_id == subject_id,
                SubjectLink.mission_id == dados.mission_id,
            )
        )
        if duplicado is not None:
            raise VinculoDeMateriaDuplicadoError("materia ja vinculada a esta missao")
        titulo = missao.instructions
    else:
        deck = session.scalar(
            select(FlashcardDeck).where(
                FlashcardDeck.id == dados.deck_id,
                FlashcardDeck.user_id == user_id,
                FlashcardDeck.archived_at.is_(None),
            )
        )
        if deck is None:
            raise MateriaNaoEncontradaError(f"baralho {dados.deck_id} nao encontrado")
        duplicado = session.scalar(
            select(SubjectLink.id).where(
                SubjectLink.user_id == user_id,
                SubjectLink.subject_id == subject_id,
                SubjectLink.deck_id == dados.deck_id,
            )
        )
        if duplicado is not None:
            raise VinculoDeMateriaDuplicadoError("materia ja vinculada a este baralho")
        titulo = deck.title

    total_vinculos = session.scalar(
        select(func.count(SubjectLink.id)).where(
            SubjectLink.user_id == user_id,
            SubjectLink.subject_id == subject_id,
        )
    )
    if (total_vinculos or 0) >= MAX_VINCULOS_POR_MATERIA:
        raise LimiteDeMateriasError(
            f"limite de {MAX_VINCULOS_POR_MATERIA} vinculos por materia atingido"
        )

    vinculo = SubjectLink(
        user_id=user_id,
        subject_id=subject_id,
        mission_id=dados.mission_id,
        deck_id=dados.deck_id,
    )
    session.add(vinculo)
    session.flush()
    return SubjectLinkRead(
        id=vinculo.id,
        mission_id=vinculo.mission_id,
        deck_id=vinculo.deck_id,
        title=titulo,
    )


def remover_vinculo(
    session: Session,
    *,
    user_id: int,
    subject_id: int,
    link_id: int,
) -> SubjectLinkDeleteRead:
    """Remove um vinculo existente entre materia ativa e missao/baralho."""
    materia_id = session.scalar(
        select(Subject.id).where(
            Subject.id == subject_id,
            Subject.user_id == user_id,
            Subject.archived_at.is_(None),
        )
    )
    if materia_id is None:
        raise MateriaNaoEncontradaError(f"materia {subject_id} nao encontrada")

    vinculo = session.scalar(
        select(SubjectLink)
        .where(
            SubjectLink.id == link_id,
            SubjectLink.subject_id == subject_id,
            SubjectLink.user_id == user_id,
        )
        .with_for_update()
    )
    if vinculo is None:
        raise MateriaNaoEncontradaError(f"vinculo {link_id} nao encontrado")

    session.delete(vinculo)
    session.flush()
    return SubjectLinkDeleteRead(id=link_id, subject_id=subject_id)
