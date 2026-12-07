"""Regras puras de dominio do grafo aciclico de materias (DAG) e bloqueios."""

from collections import defaultdict, deque
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum

from kairyaquest.core.errors import (
    CicloDePrerequisitosError,
    PrerequisitoPendenteError,
)


class MasteryState(StrEnum):
    """Estado de dominio de uma materia no plano do estudante."""

    NOT_STARTED = "not_started"
    STUDYING = "studying"
    MASTERED = "mastered"


@dataclass(frozen=True)
class MateriaNoGrafo:
    """Representacao minima de uma materia ativa para calculo de bloqueio e nivel."""

    id: int
    title: str
    mastery_state: MasteryState


@dataclass(frozen=True)
class BloqueioDeMateria:
    """Pre-requisito ativo ainda nao dominado que bloqueia uma materia."""

    id: int
    title: str


def instante_em_utc(valor: datetime) -> datetime:
    """Exige datetime com fuso horario e normaliza para UTC."""
    if valor.tzinfo is None or valor.utcoffset() is None:
        raise ValueError("instante precisa de fuso horario explicito")
    return valor.astimezone(UTC)


def validar_sem_ciclo(
    arestas: Iterable[tuple[int, int]],
    subject_id: int,
    novos_prereqs: Iterable[int],
) -> None:
    """Garante que definir `novos_prereqs` para `subject_id` mantem o grafo aciclico.

    Cada tupla em `arestas` tem a forma `(subject_id, prerequisite_id)`.
    Autorreferencia levanta `ValueError`; ciclo direto ou indireto levanta
    `CicloDePrerequisitosError`.
    """
    prereqs_novos = list(dict.fromkeys(novos_prereqs))
    if subject_id in prereqs_novos:
        raise ValueError("uma materia nao pode ser pre-requisito de si mesma")

    grafo: dict[int, list[int]] = defaultdict(list)
    for origem, destino in arestas:
        if origem != subject_id:
            grafo[origem].append(destino)
    grafo[subject_id] = prereqs_novos

    pilha = list(prereqs_novos)
    visitados: set[int] = set()
    while pilha:
        atual = pilha.pop()
        if atual == subject_id:
            raise CicloDePrerequisitosError(
                "a definicao de pre-requisitos formaria um ciclo no grafo"
            )
        if atual in visitados:
            continue
        visitados.add(atual)
        pilha.extend(grafo.get(atual, ()))


def calcular_bloqueios(
    materias_ativas: Iterable[MateriaNoGrafo],
    arestas: Iterable[tuple[int, int]],
) -> dict[int, list[BloqueioDeMateria]]:
    """Calcula `blocked_by` de cada materia ativa a partir de pre-requisitos ativos."""
    por_id = {materia.id: materia for materia in materias_ativas}
    pendentes: dict[int, set[int]] = {mid: set() for mid in por_id}
    for subject_id, prerequisite_id in arestas:
        if subject_id not in por_id or prerequisite_id not in por_id:
            continue
        prereq = por_id[prerequisite_id]
        if prereq.mastery_state != MasteryState.MASTERED:
            pendentes[subject_id].add(prereq.id)

    return {
        mid: [
            BloqueioDeMateria(id=pid, title=por_id[pid].title) for pid in sorted(pids)
        ]
        for mid, pids in pendentes.items()
    }


def calcular_profundidades(
    materias_ativas: Iterable[MateriaNoGrafo],
    arestas: Iterable[tuple[int, int]],
) -> dict[int, int]:
    """Calcula o nivel topologico (`depth`) de cada materia ativa no DAG."""
    ids_ativos = {materia.id for materia in materias_ativas}
    indegree: dict[int, int] = {mid: 0 for mid in ids_ativos}
    dependentes: dict[int, list[int]] = defaultdict(list)
    pares = {
        (subject_id, prerequisite_id)
        for subject_id, prerequisite_id in arestas
        if subject_id in ids_ativos and prerequisite_id in ids_ativos
    }
    for subject_id, prerequisite_id in pares:
        dependentes[prerequisite_id].append(subject_id)
        indegree[subject_id] += 1

    fila: deque[int] = deque(sorted(mid for mid, grau in indegree.items() if grau == 0))
    profundidades: dict[int, int] = {mid: 0 for mid in fila}
    while fila:
        atual = fila.popleft()
        nivel_filho = profundidades[atual] + 1
        for dependente in dependentes[atual]:
            profundidades[dependente] = max(
                profundidades.get(dependente, 0), nivel_filho
            )
            indegree[dependente] -= 1
            if indegree[dependente] == 0:
                fila.append(dependente)

    if len(profundidades) != len(ids_ativos):
        raise CicloDePrerequisitosError("ciclo detectado ao calcular niveis do grafo")
    return profundidades


def ordenar_topologicamente(
    materias_ativas: Sequence[MateriaNoGrafo],
    arestas: Iterable[tuple[int, int]],
) -> list[tuple[MateriaNoGrafo, int]]:
    """Ordena materias ativas por nivel de profundidade (`depth`) e `id`."""
    profundidades = calcular_profundidades(materias_ativas, arestas)
    return sorted(
        ((materia, profundidades[materia.id]) for materia in materias_ativas),
        key=lambda item: (item[1], item[0].id),
    )


def validar_mudanca_para_dominada(
    novo_estado: MasteryState,
    bloqueios: Sequence[BloqueioDeMateria],
) -> None:
    """Impede marcar uma materia como `mastered` enquanto houver bloqueio ativo."""
    if novo_estado == MasteryState.MASTERED and bloqueios:
        raise PrerequisitoPendenteError(
            "nao e possivel dominar a materia com pre-requisitos ativos pendentes"
        )
