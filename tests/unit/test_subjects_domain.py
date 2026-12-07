"""Testes unitarios de dominio e contratos do modulo de materias (DAG)."""

from datetime import UTC, datetime, timedelta, timezone

import pytest
from pydantic import ValidationError

from kairyaquest.core.errors import (
    CicloDePrerequisitosError,
    PrerequisitoPendenteError,
)
from kairyaquest.modules.subjects.domain import (
    BloqueioDeMateria,
    MasteryState,
    MateriaNoGrafo,
    calcular_bloqueios,
    calcular_profundidades,
    instante_em_utc,
    ordenar_topologicamente,
    validar_mudanca_para_dominada,
    validar_sem_ciclo,
)
from kairyaquest.modules.subjects.schemas import (
    PrerequisitesUpdate,
    SubjectCreate,
    SubjectLinkCreate,
    SubjectPatch,
)


def _materia(
    mid: int,
    title: str = "Materia",
    state: MasteryState = MasteryState.NOT_STARTED,
) -> MateriaNoGrafo:
    return MateriaNoGrafo(id=mid, title=title, mastery_state=state)


def test_instante_em_utc_exige_fuso_e_normaliza() -> None:
    with pytest.raises(ValueError):
        instante_em_utc(datetime(2026, 12, 7, 10, 0))
    tz_sp = timezone(timedelta(hours=-3))
    convertido = instante_em_utc(datetime(2026, 12, 7, 10, 0, tzinfo=tz_sp))
    assert convertido == datetime(2026, 12, 7, 13, 0, tzinfo=UTC)


def test_validar_sem_ciclo_aceita_dag_valido_e_diamante() -> None:
    arestas = [(2, 1), (3, 1), (4, 2), (4, 3)]
    validar_sem_ciclo(arestas, subject_id=4, novos_prereqs=[2, 3, 2])
    validar_sem_ciclo(arestas, subject_id=1, novos_prereqs=[])


def test_validar_sem_ciclo_rejeita_autorreferencia() -> None:
    with pytest.raises(ValueError):
        validar_sem_ciclo([], subject_id=1, novos_prereqs=[1])


def test_validar_sem_ciclo_rejeita_ciclo_direto_e_indireto() -> None:
    with pytest.raises(CicloDePrerequisitosError):
        validar_sem_ciclo([(1, 2)], subject_id=2, novos_prereqs=[1])

    with pytest.raises(CicloDePrerequisitosError):
        validar_sem_ciclo([(1, 2), (2, 3)], subject_id=3, novos_prereqs=[1])


def test_calcular_bloqueios_considera_apenas_prerequisitos_ativos_nao_dominados() -> (
    None
):
    materias = [
        _materia(1, "Base", MasteryState.MASTERED),
        _materia(2, "Intermediaria", MasteryState.STUDYING),
        _materia(3, "Avancada", MasteryState.NOT_STARTED),
    ]
    arestas = [(2, 1), (3, 1), (3, 2), (3, 999), (999, 1)]
    bloqueios = calcular_bloqueios(materias, arestas)

    assert bloqueios[1] == []
    assert bloqueios[2] == []
    assert bloqueios[3] == [BloqueioDeMateria(id=2, title="Intermediaria")]


def test_calcular_profundidades_e_ordenacao_topologica() -> None:
    materias = [
        _materia(4, "D"),
        _materia(3, "C"),
        _materia(2, "B"),
        _materia(1, "A"),
    ]
    arestas = [(2, 1), (3, 1), (4, 2), (4, 3), (4, 999), (999, 1)]
    profundidades = calcular_profundidades(materias, arestas)
    assert profundidades == {1: 0, 2: 1, 3: 1, 4: 2}

    ordenado = ordenar_topologicamente(materias, arestas)
    assert [(m.id, d) for m, d in ordenado] == [(1, 0), (2, 1), (3, 1), (4, 2)]


def test_calcular_profundidades_detecta_ciclo_defensivamente() -> None:
    materias = [_materia(1, "A"), _materia(2, "B")]
    with pytest.raises(CicloDePrerequisitosError):
        calcular_profundidades(materias, [(1, 2), (2, 1)])


def test_calcular_profundidades_suporta_cadeia_profunda_sem_recursion_error() -> None:
    total = 1200
    materias = [_materia(i, f"M{i}") for i in range(1, total + 1)]
    arestas = [(i, i - 1) for i in range(2, total + 1)]
    profundidades = calcular_profundidades(materias, arestas)
    assert profundidades[1] == 0
    assert profundidades[total] == total - 1


def test_validar_mudanca_para_dominada() -> None:
    bloqueio = [BloqueioDeMateria(id=1, title="Base")]
    with pytest.raises(PrerequisitoPendenteError):
        validar_mudanca_para_dominada(MasteryState.MASTERED, bloqueio)

    validar_mudanca_para_dominada(MasteryState.MASTERED, [])
    validar_mudanca_para_dominada(MasteryState.STUDYING, bloqueio)


def test_schemas_validam_limites_e_regras() -> None:
    criado = SubjectCreate(title="  Calculo I  ", description="  Limites  ")
    assert criado.title == "Calculo I"
    assert criado.description == "Limites"

    with pytest.raises(ValidationError):
        SubjectCreate(title="   ")
    with pytest.raises(ValidationError):
        SubjectCreate(title="x" * 121)
    with pytest.raises(ValidationError):
        SubjectCreate(title="Ok", description="x" * 501)
    with pytest.raises(ValidationError):
        SubjectCreate(title="Ok\x00")

    with pytest.raises(ValidationError):
        SubjectPatch()
    with pytest.raises(ValidationError):
        SubjectPatch(title=None)
    with pytest.raises(ValidationError):
        SubjectPatch(description=None)
    with pytest.raises(ValidationError):
        SubjectPatch(mastery_state=None)

    patch_ok = SubjectPatch(mastery_state=MasteryState.STUDYING)
    assert patch_ok.mastery_state == MasteryState.STUDYING

    prereqs = PrerequisitesUpdate(prerequisite_ids=[1, 2])
    assert prereqs.prerequisite_ids == [1, 2]

    with pytest.raises(ValidationError):
        SubjectLinkCreate()
    with pytest.raises(ValidationError):
        SubjectLinkCreate(mission_id=1, deck_id=2)
    assert SubjectLinkCreate(mission_id=1).mission_id == 1
    assert SubjectLinkCreate(deck_id=2).deck_id == 2
