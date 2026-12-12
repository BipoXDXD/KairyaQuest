"""A migracao 0024: teto de 500 nos textos da missao e o estado `expired`.

As linhas entram por SQL puro, sem modelos: na 0023 o esquema e outro. Os
`VALIDATE` rodam fora da transacao do DDL, entao uma parada no meio deixa a
revisao na 0023 com os CHECKs ja criados, e o mesmo comando pode ser repetido.
"""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from alembic import command
from sqlalchemy import Connection, Engine, text
from sqlalchemy.exc import IntegrityError

from .conftest import alembic_config

REVISAO = "0024"
ANTERIOR = "0023"
AGORA = datetime(2026, 12, 12, 15, tzinfo=UTC)
SEGUNDA = datetime(2026, 12, 7, tzinfo=UTC).date()
CHECKS_DA_MISSAO = {
    "instructions": "ck_missions_instructions",
    "completion_criterion": "ck_missions_completion_criterion",
}
CHECKS = (*CHECKS_DA_MISSAO.values(), "ck_ai_reservations_state")
TIPOS = ("avulsa", "diaria", "especial")


@pytest.fixture
def estudante(banco_migrado: Engine) -> Iterator[int]:
    """Conta commitada; o fim apaga os dados dela e devolve o esquema a `head`."""
    with banco_migrado.begin() as conexao:
        user_id = conexao.scalar(
            text(
                "INSERT INTO users(display_name, state) "
                "VALUES ('10.1 migracao', 'active') RETURNING id"
            )
        )
        assert isinstance(user_id, int)
    try:
        yield user_id
    finally:
        # Antes do upgrade: um texto grande que sobrasse impediria a validacao.
        with banco_migrado.begin() as conexao:
            for tabela in ("ai_reservations", "missions", "weekly_plans"):
                conexao.execute(
                    text(f"DELETE FROM {tabela} WHERE user_id = :u"), {"u": user_id}
                )
            conexao.execute(text("DELETE FROM users WHERE id = :u"), {"u": user_id})
        command.upgrade(alembic_config(), "head")


def _inserir_missao(
    conexao: Connection, dono: int, tipo: str = "avulsa", **textos: str
) -> int:
    plano = None
    if tipo != "avulsa":
        plano = conexao.scalar(
            text(
                "INSERT INTO weekly_plans(user_id, week_start, created_at) "
                "VALUES (:u, :semana, :em) RETURNING id"
            ),
            {"u": dono, "semana": SEGUNDA, "em": AGORA},
        )
    missao = conexao.scalar(
        text(
            "INSERT INTO missions(user_id, instructions, completion_criterion, "
            "difficulty, estimated_minutes, deadline, mission_type, plan_id, day, "
            "state) VALUES (:u, :instructions, :completion_criterion, 5, 30, "
            ":prazo, :tipo, :plano, :dia, 'pendente') RETURNING id"
        ),
        {
            "u": dono,
            "instructions": "Ler",
            "completion_criterion": "Resumo",
            "prazo": AGORA if tipo == "avulsa" else None,
            "tipo": tipo,
            "plano": plano,
            "dia": SEGUNDA if tipo == "diaria" else None,
            **textos,
        },
    )
    assert isinstance(missao, int)
    return missao


def _inserir_reserva(
    conexao: Connection, dono: int, estado: str, tokens: int = 150
) -> UUID:
    reserva = uuid4()
    conexao.execute(
        text(
            "INSERT INTO ai_reservations(id, user_id, kind, operation_id, "
            "fingerprint, state, estimated_input_tokens, max_output_tokens, "
            "accounted_tokens, day_start, minute_start, created_at, expires_at) "
            "VALUES (:id, :u, 'chat', :op, 'f', :estado, 100, 50, :tokens, "
            ":em, :em, :em, :ate)"
        ),
        {
            "id": reserva,
            "u": dono,
            "op": str(reserva),
            "estado": estado,
            "tokens": tokens,
            "em": AGORA,
            "ate": AGORA + timedelta(seconds=120),
        },
    )
    return reserva


def _linhas(conexao: Connection, tabela: str, dono: int) -> list[dict[str, Any]]:
    consulta = text(f"SELECT * FROM {tabela} WHERE user_id = :u ORDER BY id")
    return [dict(x) for x in conexao.execute(consulta, {"u": dono}).mappings()]


def _versao(conexao: Connection) -> str:
    return str(conexao.scalar(text("SELECT version_num FROM alembic_version")))


def _validados(conexao: Connection) -> dict[str, bool]:
    consulta = text(
        "SELECT conname, convalidated FROM pg_constraint WHERE conname = ANY(:nomes)"
    )
    return {
        nome: validado
        for nome, validado in conexao.execute(consulta, {"nomes": list(CHECKS)})
    }


def test_upgrade_preserva_missoes_e_reservas(
    banco_migrado: Engine, estudante: int
) -> None:
    command.downgrade(alembic_config(), ANTERIOR)
    with banco_migrado.begin() as conexao:
        _inserir_missao(
            conexao,
            estudante,
            instructions="é" * 500,
            completion_criterion="😀" * 500,
        )
        _inserir_reserva(conexao, estudante, "unknown")
        missoes = _linhas(conexao, "missions", estudante)
        reservas = _linhas(conexao, "ai_reservations", estudante)
    assert len(missoes) == len(reservas) == 1

    command.upgrade(alembic_config(), REVISAO)

    with banco_migrado.connect() as conexao:
        assert _versao(conexao) == REVISAO
        assert _linhas(conexao, "missions", estudante) == missoes
        assert _linhas(conexao, "ai_reservations", estudante) == reservas


@pytest.mark.parametrize("tipo", TIPOS)
@pytest.mark.parametrize("coluna", CHECKS_DA_MISSAO)
def test_banco_aceita_500_e_recusa_501(
    banco_migrado: Engine, estudante: int, coluna: str, tipo: str
) -> None:
    with banco_migrado.connect() as conexao:
        _inserir_missao(conexao, estudante, tipo, **{coluna: "é" * 500})
        conexao.rollback()
        with pytest.raises(IntegrityError, match=CHECKS_DA_MISSAO[coluna]):
            _inserir_missao(conexao, estudante, tipo, **{coluna: "é" * 501})


def test_banco_aceita_expired_e_recusa_estado_desconhecido(
    banco_migrado: Engine, estudante: int
) -> None:
    with banco_migrado.connect() as conexao:
        _inserir_reserva(conexao, estudante, "expired")
        with pytest.raises(IntegrityError, match="ck_ai_reservations_state"):
            _inserir_reserva(conexao, estudante, "vencida")


def test_checks_ficam_validados(banco_migrado: Engine) -> None:
    with banco_migrado.connect() as conexao:
        assert _validados(conexao) == dict.fromkeys(CHECKS, True)


@pytest.mark.parametrize("coluna", CHECKS_DA_MISSAO)
def test_texto_grande_antigo_aborta_sem_alterar_nada_e_permite_repetir(
    banco_migrado: Engine, estudante: int, coluna: str
) -> None:
    command.downgrade(alembic_config(), ANTERIOR)
    with banco_migrado.begin() as conexao:
        missao = _inserir_missao(conexao, estudante, **{coluna: "é" * 501})

    with pytest.raises(RuntimeError, match=r"^1 missao\(oes\) com texto acima de 500"):
        command.upgrade(alembic_config(), REVISAO)

    with banco_migrado.begin() as conexao:
        assert _versao(conexao) == ANTERIOR
        assert _validados(conexao) == {"ck_ai_reservations_state": True}
        conexao.execute(
            text(f"UPDATE missions SET {coluna} = :t WHERE id = :m"),
            {"t": "é" * 500, "m": missao},
        )

    command.upgrade(alembic_config(), REVISAO)

    with banco_migrado.connect() as conexao:
        assert _versao(conexao) == REVISAO
        assert _validados(conexao) == dict.fromkeys(CHECKS, True)


def test_upgrade_continua_de_uma_parada_depois_do_ddl(
    banco_migrado: Engine, estudante: int
) -> None:
    command.downgrade(alembic_config(), ANTERIOR)
    with banco_migrado.begin() as conexao:
        for coluna, check in CHECKS_DA_MISSAO.items():
            conexao.execute(
                text(
                    f"ALTER TABLE missions ADD CONSTRAINT {check} "
                    f"CHECK (char_length({coluna}) <= 500) NOT VALID"
                )
            )

    command.upgrade(alembic_config(), REVISAO)

    with banco_migrado.connect() as conexao:
        assert _versao(conexao) == REVISAO
        assert _validados(conexao) == dict.fromkeys(CHECKS, True)


def test_downgrade_troca_expired_por_failed(
    banco_migrado: Engine, estudante: int
) -> None:
    command.downgrade(alembic_config(), REVISAO)
    with banco_migrado.begin() as conexao:
        vencida = _inserir_reserva(conexao, estudante, "expired")
        for estado in (
            "reserved",
            "dispatching",
            "succeeded",
            "failed",
            "unknown",
            "released",
        ):
            _inserir_reserva(conexao, estudante, estado)
        antes = _linhas(conexao, "ai_reservations", estudante)

    command.downgrade(alembic_config(), ANTERIOR)

    esperado = [
        {**linha, "state": "failed"} if linha["id"] == vencida else linha
        for linha in antes
    ]
    with banco_migrado.connect() as conexao:
        assert _versao(conexao) == ANTERIOR
        assert _linhas(conexao, "ai_reservations", estudante) == esperado
        assert _validados(conexao) == {"ck_ai_reservations_state": True}
        with pytest.raises(IntegrityError, match="ck_ai_reservations_state"):
            _inserir_reserva(conexao, estudante, "expired")
