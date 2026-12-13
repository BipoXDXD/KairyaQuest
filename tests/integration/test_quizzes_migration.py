"""A migracao 0026: tabelas do simulado e XP sem missao.

Cada recusa e vista pelo NOME da restricao, por `INSERT` cru. O `downgrade` recusa
se houver simulado, e um XP de simulado nao existe sem o dele.
"""

from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from alembic import command
from sqlalchemy import Connection, Engine, inspect, text
from sqlalchemy.exc import IntegrityError

from integration.conta_completa import conta_gravada
from integration.palco_da_exclusao import esperar_bloqueio_por

from .conftest import alembic_config

REVISAO = "0026"
ANTERIOR = "0025"
AGORA = datetime(2026, 12, 12, 15, tzinfo=UTC)
HOJE = date(2026, 12, 12)
TABELAS = ("quiz_attempts", "quiz_items")


@dataclass(frozen=True)
class Aluno:
    id: int
    materia: int
    cartao: int
    missao: int


def _inserir(conexao: Connection, tabela: str, valores: dict[str, Any]) -> int:
    colunas = ", ".join(valores)
    marcas = ", ".join(f":{c}" for c in valores)
    return int(
        conexao.execute(
            text(f"INSERT INTO {tabela}({colunas}) VALUES ({marcas}) RETURNING id"),
            valores,
        ).scalar_one()
    )


def _aluno(conexao: Connection, nome: str) -> Aluno:
    dono = _inserir(conexao, "users", {"display_name": nome, "state": "active"})
    baralho = _inserir(
        conexao, "flashcard_decks", {"user_id": dono, "title": "Baralho"}
    )
    return Aluno(
        id=dono,
        materia=_inserir(conexao, "subjects", {"user_id": dono, "title": "Redes"}),
        cartao=_inserir(
            conexao,
            "flashcards",
            {
                "user_id": dono,
                "deck_id": baralho,
                "question": "P",
                "answer": "R",
                "subject": "Redes",
                "due_at": AGORA,
            },
        ),
        missao=_inserir(
            conexao,
            "missions",
            {
                "user_id": dono,
                "instructions": "Ler",
                "completion_criterion": "Resumo",
                "difficulty": 2,
                "estimated_minutes": 30,
                "deadline": AGORA,
                "state": "concluida",
                "mission_type": "avulsa",
                "completed_at": AGORA,
            },
        ),
    )


@pytest.fixture
def alunos(banco_migrado: Engine) -> Iterator[tuple[Aluno, Aluno]]:
    """Dois alunos commitados; o fim devolve o esquema a `head` e apaga os dois."""
    with banco_migrado.begin() as conexao:
        criados = _aluno(conexao, "Ana"), _aluno(conexao, "Bia")
    try:
        yield criados
    finally:
        command.upgrade(alembic_config(), "head")
        with banco_migrado.begin() as conexao:
            donos = {"donos": [aluno.id for aluno in criados]}
            for tabela in (
                "xp_entries",
                "quiz_items",
                "quiz_attempts",
                "flashcards",
                "flashcard_decks",
                "subjects",
                "missions",
            ):
                conexao.execute(
                    text(f"DELETE FROM {tabela} WHERE user_id = ANY(:donos)"), donos
                )
            conexao.execute(text("DELETE FROM users WHERE id = ANY(:donos)"), donos)


@pytest.fixture
def ana(alunos: tuple[Aluno, Aluno]) -> Aluno:
    return alunos[0]


@pytest.fixture
def bia(alunos: tuple[Aluno, Aluno]) -> Aluno:
    return alunos[1]


EM_CORRECAO = {"state": "grading", "answers_closed_at": AGORA}
CONCLUIDO = {
    "state": "completed",
    "answers_closed_at": AGORA,
    "completed_at": AGORA,
    "correct_count": 3,
    "partial_count": 1,
    "wrong_count": 1,
}
ABANDONADO = {"state": "abandoned", "abandoned_at": AGORA}


def _simulado(conexao: Connection, dono: Aluno, **troca: Any) -> int:
    return _inserir(
        conexao,
        "quiz_attempts",
        {
            "user_id": dono.id,
            "subject_id": dono.materia,
            "subject_title": "Redes",
            "operation_id": uuid4(),
            "fingerprint": "a" * 64,
            "requested_count": 10,
            "question_count": 5,
            "state": "answering",
            "started_at": AGORA,
            **troca,
        },
    )


def _item(conexao: Connection, dono: Aluno, simulado: int, **troca: Any) -> int:
    return _inserir(
        conexao,
        "quiz_items",
        {
            "user_id": dono.id,
            "attempt_id": simulado,
            "position": 1,
            "card_id": dono.cartao,
            "question": "P",
            "answer": "R",
            **troca,
        },
    )


def _xp(conexao: Connection, dono: Aluno, **troca: Any) -> int:
    return _inserir(
        conexao,
        "xp_entries",
        {
            "user_id": dono.id,
            "amount": 20,
            "source": "quiz_completed",
            "credited_at": AGORA,
            **troca,
        },
    )


def _versao(conexao: Connection) -> str:
    return str(conexao.scalar(text("SELECT version_num FROM alembic_version")))


def _colunas_do_xp(conexao: Connection) -> dict[str, bool]:
    """Nome da coluna e se ela aceita nulo."""
    return {
        str(c["name"]): bool(c["nullable"])
        for c in inspect(conexao).get_columns("xp_entries")
    }


# --- Subir e descer -----------------------------------------------------------


def test_vazias_desce_a_0025_e_sobe_de_novo_com_o_xp_antigo(
    banco_migrado: Engine, ana: Aluno
) -> None:
    command.downgrade(alembic_config(), ANTERIOR)
    antigo = {"mission_id": ana.missao, "source": "mission_completed"}
    with banco_migrado.begin() as conexao:
        assert _versao(conexao) == ANTERIOR
        assert not [t for t in TABELAS if inspect(conexao).has_table(t)]
        colunas = _colunas_do_xp(conexao)
        assert not {"quiz_attempt_id", "credited_on"} & set(colunas)
        assert colunas["mission_id"] is False
        lancamento = _xp(conexao, ana, **antigo)
        with (
            pytest.raises(IntegrityError, match="ck_xp_entries_source"),
            conexao.begin_nested(),
        ):
            _xp(conexao, ana, mission_id=ana.missao)

    command.upgrade(alembic_config(), REVISAO)
    with banco_migrado.begin() as conexao:
        assert _versao(conexao) == REVISAO
        assert _colunas_do_xp(conexao)["mission_id"] is True
        linha = conexao.execute(
            text(
                "SELECT mission_id, amount, source, quiz_attempt_id, credited_on "
                "FROM xp_entries WHERE id = :i"
            ),
            {"i": lancamento},
        ).one()
        assert tuple(linha) == (ana.missao, 20, "mission_completed", None, None)
        _item(conexao, ana, _simulado(conexao, ana))


def test_descer_recusa_com_simulado_gravado_e_nao_muda_nada(
    banco_migrado: Engine, ana: Aluno
) -> None:
    with banco_migrado.begin() as conexao:
        simulado = _simulado(conexao, ana, **CONCLUIDO)
        _xp(conexao, ana, quiz_attempt_id=simulado, credited_on=HOJE)
        versao = _versao(conexao)

    with pytest.raises(RuntimeError, match=r"1 .*quiz_attempts.*0025"):
        command.downgrade(alembic_config(), ANTERIOR)

    with banco_migrado.connect() as conexao:
        assert _versao(conexao) == versao
        assert all(inspect(conexao).has_table(t) for t in TABELAS)
        assert conexao.scalar(
            text("SELECT quiz_attempt_id FROM xp_entries WHERE user_id = :u"),
            {"u": ana.id},
        ) == (simulado)


def test_descer_espera_um_simulado_nao_commitado_antes_de_contar(
    banco_migrado: Engine, ana: Aluno
) -> None:
    with ThreadPoolExecutor(max_workers=1) as executor:
        with banco_migrado.connect() as gravando:
            _simulado(gravando, ana)
            dono = gravando.scalar(text("SELECT pg_backend_pid()"))
            descida = executor.submit(command.downgrade, alembic_config(), ANTERIOR)
            esperar_bloqueio_por(banco_migrado, dono, descida)
            gravando.commit()
        with pytest.raises(RuntimeError, match=r"1 .*quiz_attempts.*0025"):
            descida.result(15)


# --- quiz_attempts ------------------------------------------------------------


@pytest.mark.parametrize(
    "estado",
    [
        {},
        {"deadline_at": AGORA + timedelta(minutes=5)},
        EM_CORRECAO,
        CONCLUIDO,
        {**CONCLUIDO, "requeued_at": AGORA},
        ABANDONADO,
        {**ABANDONADO, "answers_closed_at": AGORA},
    ],
    ids=[
        "respondendo",
        "com-tempo",
        "corrigindo",
        "concluido",
        "trazido",
        "descartado",
        "descartado-na-correcao",
    ],
)
def test_todo_estado_coerente_e_aceito(
    banco_migrado: Engine, ana: Aluno, estado: dict[str, Any]
) -> None:
    with banco_migrado.connect() as conexao:
        assert _simulado(conexao, ana, **estado)


ESTADO = "ck_quiz_attempts_state_data"
CONTAGENS = "ck_quiz_attempts_counts"


@pytest.mark.parametrize(
    ("troca", "restricao"),
    [
        ({"state": "lido"}, "ck_quiz_attempts_state"),
        ({"subject_title": ""}, "ck_quiz_attempts_subject_title"),
        ({"subject_title": "x" * 121}, "ck_quiz_attempts_subject_title"),
        ({"fingerprint": "A" * 64}, "ck_quiz_attempts_fingerprint"),
        ({"requested_count": 15}, "ck_quiz_attempts_requested_count"),
        ({"question_count": 4}, "ck_quiz_attempts_question_count"),
        ({"question_count": 11}, "ck_quiz_attempts_question_count"),
        ({"deadline_at": AGORA}, "ck_quiz_attempts_deadline_at"),
        ({"requeued_at": AGORA}, "ck_quiz_attempts_requeued_at"),
        ({"answers_closed_at": AGORA}, ESTADO),
        ({"completed_at": AGORA}, ESTADO),
        ({"abandoned_at": AGORA}, ESTADO),
        ({"state": "grading"}, ESTADO),
        ({**EM_CORRECAO, "completed_at": AGORA}, ESTADO),
        ({**CONCLUIDO, "answers_closed_at": None}, ESTADO),
        ({**CONCLUIDO, "completed_at": None}, ESTADO),
        ({**CONCLUIDO, "abandoned_at": AGORA}, ESTADO),
        ({"state": "abandoned"}, ESTADO),
        ({**ABANDONADO, "completed_at": AGORA}, ESTADO),
        ({**CONCLUIDO, "wrong_count": None}, CONTAGENS),
        ({**CONCLUIDO, "wrong_count": 2}, CONTAGENS),
        ({**CONCLUIDO, "correct_count": 5, "wrong_count": -1}, CONTAGENS),
        ({**EM_CORRECAO, "correct_count": 0}, CONTAGENS),
    ],
    ids=str,
)
def test_simulado_incoerente_e_recusado(
    banco_migrado: Engine, ana: Aluno, troca: dict[str, Any], restricao: str
) -> None:
    with (
        banco_migrado.connect() as conexao,
        pytest.raises(IntegrityError, match=f'"{restricao}"'),
    ):
        _simulado(conexao, ana, **troca)


def test_um_simulado_aberto_por_aluno(
    banco_migrado: Engine, ana: Aluno, bia: Aluno
) -> None:
    with banco_migrado.connect() as conexao:
        for fechado in (CONCLUIDO, CONCLUIDO, ABANDONADO):
            _simulado(conexao, ana, **fechado)
        _simulado(conexao, ana, **EM_CORRECAO)
        _simulado(conexao, bia)
        with pytest.raises(IntegrityError, match="uq_quiz_attempts_open"):
            _simulado(conexao, ana)


def test_uma_operacao_por_aluno_cria_um_simulado(
    banco_migrado: Engine, ana: Aluno, bia: Aluno
) -> None:
    operacao = uuid4()
    with banco_migrado.connect() as conexao:
        _simulado(conexao, ana, operation_id=operacao, **ABANDONADO)
        _simulado(conexao, bia, operation_id=operacao)
        with pytest.raises(
            IntegrityError, match="uq_quiz_attempts_user_id_operation_id"
        ):
            _simulado(conexao, ana, operation_id=operacao)


# --- quiz_items ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("troca", "restricao"),
    [
        ({"position": 0}, "ck_quiz_items_position"),
        ({"position": 31}, "ck_quiz_items_position"),
        ({"question": ""}, "ck_quiz_items_question"),
        ({"question": "x" * 501}, "ck_quiz_items_question"),
        ({"answer": ""}, "ck_quiz_items_answer"),
        ({"answer": "x" * 4001}, "ck_quiz_items_answer"),
        ({"response": ""}, "ck_quiz_items_response"),
        ({"response": "x" * 2001}, "ck_quiz_items_response"),
        ({"mark": "certo"}, "ck_quiz_items_mark"),
    ],
)
def test_item_invalido_e_recusado(
    banco_migrado: Engine, ana: Aluno, troca: dict[str, Any], restricao: str
) -> None:
    with (
        banco_migrado.connect() as conexao,
        pytest.raises(IntegrityError, match=restricao),
    ):
        _item(conexao, ana, _simulado(conexao, ana), **troca)


def test_item_guarda_o_maior_texto_contado_em_caracteres(
    banco_migrado: Engine, ana: Aluno
) -> None:
    with banco_migrado.connect() as conexao:
        assert _item(
            conexao,
            ana,
            _simulado(conexao, ana),
            question="😀" * 500,
            answer="😀" * 4000,
            response="😀" * 2000,
            mark="partial",
        )


@pytest.mark.parametrize(
    ("troca", "restricao"),
    [
        ({"position": 2}, "uq_quiz_items_attempt_id_card_id"),
        ({}, "uq_quiz_items_attempt_id_position"),
    ],
)
def test_cartao_e_posicao_nao_se_repetem_no_simulado(
    banco_migrado: Engine, ana: Aluno, troca: dict[str, Any], restricao: str
) -> None:
    with banco_migrado.connect() as conexao:
        simulado = _simulado(conexao, ana)
        _item(conexao, ana, simulado)
        with pytest.raises(IntegrityError, match=restricao):
            _item(conexao, ana, simulado, **troca)


def test_nada_liga_dados_de_dois_alunos(
    banco_migrado: Engine, ana: Aluno, bia: Aluno
) -> None:
    with banco_migrado.connect() as conexao:
        simulado = _simulado(conexao, ana, **CONCLUIDO)
        recusas: dict[str, Callable[[], int]] = {
            "fk_quiz_items_card_owner": lambda: _item(
                conexao, ana, simulado, card_id=bia.cartao
            ),
            "fk_quiz_items_attempt_owner": lambda: _item(conexao, bia, simulado),
            "fk_quiz_attempts_subject_owner": lambda: _simulado(
                conexao, ana, subject_id=bia.materia
            ),
            "fk_xp_entries_quiz_attempt_owner": lambda: _xp(
                conexao, bia, quiz_attempt_id=simulado, credited_on=HOJE
            ),
        }
        for restricao, inserir in recusas.items():
            with (
                pytest.raises(IntegrityError, match=restricao),
                conexao.begin_nested(),
            ):
                inserir()


def test_apagar_o_simulado_leva_os_itens_e_o_xp(
    banco_migrado: Engine, ana: Aluno
) -> None:
    with banco_migrado.connect() as conexao:
        simulado = _simulado(conexao, ana, **CONCLUIDO)
        _item(conexao, ana, simulado)
        _xp(conexao, ana, quiz_attempt_id=simulado, credited_on=HOJE)
        conexao.execute(
            text("DELETE FROM quiz_attempts WHERE id = :i"), {"i": simulado}
        )
        for tabela in ("quiz_items", "xp_entries"):
            restam = conexao.scalar(
                text(f"SELECT count(*) FROM {tabela} WHERE user_id = :u"), {"u": ana.id}
            )
            assert restam == 0, tabela


def test_a_ordem_de_exclusao_da_imagem_anterior_ainda_apaga_tudo(
    banco_migrado: Engine,
) -> None:
    """Se so a imagem voltar, ela apaga materias e cartoes sem conhecer o simulado:
    a conta precisa poder sair mesmo assim."""
    with (
        conta_gravada(banco_migrado, email="ana@example.org", agora=AGORA) as conta,
        banco_migrado.connect() as conexao,
    ):
        for tabela in (
            "flashcard_suggestions",
            "flashcard_reviews",
            "flashcard_operations",
            "subject_links",
            "subject_prerequisites",
            "subjects",
            "flashcards",
            "flashcard_decks",
            "user_achievements",
            "xp_entries",
        ):
            conexao.execute(
                text(f"DELETE FROM {tabela} WHERE user_id = :u"), {"u": conta.id}
            )
        for tabela in (*TABELAS, "xp_entries"):
            restam = conexao.scalar(
                text(f"SELECT count(*) FROM {tabela} WHERE user_id = :u"),
                {"u": conta.id},
            )
            assert restam == 0, tabela


def test_apagar_o_cartao_leva_so_o_item(banco_migrado: Engine, ana: Aluno) -> None:
    with banco_migrado.connect() as conexao:
        _item(conexao, ana, _simulado(conexao, ana))
        conexao.execute(text("DELETE FROM flashcards WHERE id = :i"), {"i": ana.cartao})
        contagens = [
            conexao.scalar(
                text(f"SELECT count(*) FROM {tabela} WHERE user_id = :u"), {"u": ana.id}
            )
            for tabela in TABELAS
        ]
        assert contagens == [1, 0]


# --- xp_entries ---------------------------------------------------------------


@pytest.mark.parametrize("fonte", ["mission_completed", "evaluation_bonus"])
@pytest.mark.parametrize(
    "ligacoes",
    [
        {"missao": False, "simulado": False, "dia": False},
        {"missao": True, "simulado": True, "dia": False},
        {"missao": True, "simulado": False, "dia": True},
        {"missao": False, "simulado": True, "dia": True},
    ],
    ids=["nada", "com-simulado", "com-dia", "so-simulado"],
)
def test_xp_de_missao_exige_so_a_missao(
    banco_migrado: Engine, ana: Aluno, fonte: str, ligacoes: dict[str, bool]
) -> None:
    _recusar_origem(banco_migrado, ana, fonte, **ligacoes)


@pytest.mark.parametrize(
    "ligacoes",
    [
        {"missao": True, "simulado": False, "dia": False},
        {"missao": True, "simulado": True, "dia": True},
        {"missao": False, "simulado": True, "dia": False},
        {"missao": False, "simulado": False, "dia": True},
    ],
    ids=["so-missao", "com-missao", "sem-dia", "sem-simulado"],
)
def test_xp_de_simulado_exige_o_simulado_e_o_dia(
    banco_migrado: Engine, ana: Aluno, ligacoes: dict[str, bool]
) -> None:
    _recusar_origem(banco_migrado, ana, "quiz_completed", **ligacoes)


def _recusar_origem(
    engine: Engine, ana: Aluno, fonte: str, *, missao: bool, simulado: bool, dia: bool
) -> None:
    with engine.connect() as conexao:
        gravado = _simulado(conexao, ana, **CONCLUIDO)
        with pytest.raises(IntegrityError, match="ck_xp_entries_origin"):
            _xp(
                conexao,
                ana,
                source=fonte,
                mission_id=ana.missao if missao else None,
                quiz_attempt_id=gravado if simulado else None,
                credited_on=HOJE if dia else None,
            )


def test_um_xp_de_simulado_por_dia_e_por_simulado(
    banco_migrado: Engine, ana: Aluno, bia: Aluno
) -> None:
    amanha = HOJE + timedelta(days=1)
    with banco_migrado.connect() as conexao:
        primeiro = _simulado(conexao, ana, **CONCLUIDO)
        segundo = _simulado(conexao, ana, **CONCLUIDO)
        da_bia = _simulado(conexao, bia, **CONCLUIDO)
        _xp(conexao, ana, quiz_attempt_id=primeiro, credited_on=HOJE)
        _xp(conexao, bia, quiz_attempt_id=da_bia, credited_on=HOJE)
        for restricao, simulado, dia in (
            ("uq_xp_entries_quiz_day", segundo, HOJE),
            ("uq_xp_entries_quiz_attempt", primeiro, amanha),
        ):
            with (
                pytest.raises(IntegrityError, match=restricao),
                conexao.begin_nested(),
            ):
                _xp(conexao, ana, quiz_attempt_id=simulado, credited_on=dia)
        _xp(conexao, ana, quiz_attempt_id=segundo, credited_on=amanha)


def test_indices_das_fks_e_os_parciais(banco_migrado: Engine) -> None:
    with banco_migrado.connect() as conexao:
        indices = {
            str(nome): str(definicao)
            for nome, definicao in conexao.execute(
                text(
                    "SELECT indexname, indexdef FROM pg_indexes "
                    "WHERE tablename = ANY(:t)"
                ),
                {"t": [*TABELAS, "xp_entries"]},
            )
        }
    for nome, colunas in (
        ("ix_quiz_attempts_user_subject", "(user_id, subject_id)"),
        ("ix_quiz_items_user_attempt", "(user_id, attempt_id)"),
        ("ix_quiz_items_user_card", "(user_id, card_id)"),
    ):
        assert colunas in indices[nome]
    aberto = indices["uq_quiz_attempts_open"]
    assert "UNIQUE" in aberto and "answering" in aberto and "grading" in aberto
    concluidos = indices["ix_quiz_attempts_user_completed"]
    assert "(user_id, completed_at) WHERE" in concluidos and "completed'" in concluidos
    por_dia = indices["uq_xp_entries_quiz_day"]
    assert "UNIQUE" in por_dia and "(user_id, credited_on) WHERE" in por_dia
    por_simulado = indices["uq_xp_entries_quiz_attempt"]
    assert "UNIQUE" in por_simulado
    assert "(user_id, quiz_attempt_id) WHERE" in por_simulado
