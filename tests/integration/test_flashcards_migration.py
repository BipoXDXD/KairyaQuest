"""0016: upgrade vazio/populado, propriedade e conservacao dos recibos.

Nao usa legacy_account: este contrato e da persistencia/migracao, sem criar
sessao/cookie nem provisionar a conta legada para as rotas autenticadas.
"""

from datetime import UTC, datetime
from pprint import pformat
from typing import Any
from uuid import UUID

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import (
    CheckConstraint,
    Engine,
    UniqueConstraint,
    inspect,
    text,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

import kairyaquest.modules.flashcards.models  # noqa: F401
from kairyaquest.core.base import Base
from kairyaquest.modules.ai_usage.domain import AIPolicy, AIRequestKind
from kairyaquest.modules.ai_usage.service import reserve_ai_request

from .conftest import alembic_config

TABELAS = {
    "flashcard_decks",
    "flashcards",
    "flashcard_reviews",
    "flashcard_operations",
    "flashcard_suggestions",
}
OPERACAO = "3f2a8c1e-5b7d-4e9a-8c6f-1d2e3f4a5b6c"
AGORA = datetime(2026, 12, 5, 12, tzinfo=UTC)


def test_0016_encadeia_na_0015() -> None:
    revisao = ScriptDirectory.from_config(alembic_config()).get_revision("0016")
    assert revisao is not None
    assert revisao.down_revision == "0015"


def test_upgrade_e_downgrade_em_banco_vazio(banco_migrado: Engine) -> None:
    cfg = alembic_config()
    try:
        command.downgrade(cfg, "0015")
        assert set(inspect(banco_migrado).get_table_names()).isdisjoint(TABELAS)
        command.upgrade(cfg, "0016")
        assert set(inspect(banco_migrado).get_table_names()) >= TABELAS
    finally:
        command.upgrade(cfg, "head")


def test_paridade_orm_migracao_flashcards(banco_migrado: Engine) -> None:
    with banco_migrado.connect() as conexao:
        contexto = MigrationContext.configure(
            connection=conexao,
            opts={"compare_type": True, "compare_server_default": True},
        )
        diferencas: list[Any] = compare_metadata(contexto, Base.metadata)
        assert diferencas == [], "modelo e migracao divergem:\n" + pformat(diferencas)

        inspector = inspect(conexao)
        for tabela_nome in sorted(TABELAS):
            tabela = Base.metadata.tables[tabela_nome]

            colunas_banco = {
                col["name"]: col["nullable"]
                for col in inspector.get_columns(tabela_nome)
            }
            colunas_modelo = {col.name: col.nullable for col in tabela.columns}
            assert colunas_banco == colunas_modelo

            fks_banco = {
                (
                    tuple(fk["constrained_columns"]),
                    fk["referred_table"],
                    tuple(fk["referred_columns"]),
                    (fk.get("options", {}).get("ondelete") or "NO ACTION").upper(),
                )
                for fk in inspector.get_foreign_keys(tabela_nome)
            }
            fks_modelo = {
                (
                    tuple(fk.columns.keys()),
                    fk.referred_table.name,
                    tuple(el.column.name for el in fk.elements),
                    (fk.ondelete or "NO ACTION").upper(),
                )
                for fk in tabela.foreign_key_constraints
            }
            assert fks_banco == fks_modelo
            fks_nomeadas_banco = {
                fk["name"] for fk in inspector.get_foreign_keys(tabela_nome)
            }
            fks_nomeadas_modelo = {
                fk.name for fk in tabela.foreign_key_constraints if fk.name is not None
            }
            assert fks_nomeadas_modelo <= fks_nomeadas_banco

            uniques_banco = {
                (restricao["name"], tuple(restricao["column_names"]))
                for restricao in inspector.get_unique_constraints(tabela_nome)
            }
            uniques_modelo = {
                (restricao.name, tuple(restricao.columns.keys()))
                for restricao in tabela.constraints
                if isinstance(restricao, UniqueConstraint)
            }
            assert uniques_banco == uniques_modelo

            nomes_uniques = {nome for nome, _ in uniques_banco}
            indices_banco = {
                (idx["name"], tuple(idx["column_names"]), bool(idx["unique"]))
                for idx in inspector.get_indexes(tabela_nome)
                if idx["name"] not in nomes_uniques
            }
            indices_modelo = {
                (idx.name, tuple(idx.columns.keys()), bool(idx.unique))
                for idx in tabela.indexes
            }
            assert indices_banco == indices_modelo

            checks_banco = {
                str(restricao["name"])
                for restricao in inspector.get_check_constraints(tabela_nome)
            }
            checks_modelo = {
                str(restricao.name)
                for restricao in tabela.constraints
                if isinstance(restricao, CheckConstraint)
            }
            assert checks_banco == checks_modelo


def test_upgrade_vazio_e_populado_preserva_legado(banco_migrado: Engine) -> None:
    cfg = alembic_config()
    try:
        command.downgrade(cfg, "0015")
        with banco_migrado.begin() as conexao:
            conexao.execute(
                text(
                    "INSERT INTO missions (user_id, mission_type, instructions, "
                    "completion_criterion, difficulty, estimated_minutes, "
                    "deadline, state) VALUES (1, 'avulsa', 'Legado flashcards', "
                    "'Preservar', 2, 15, '2026-12-08T12:00:00Z', 'pendente')"
                )
            )
            antes = conexao.execute(
                text("SELECT id,user_id,instructions,state FROM missions ORDER BY id")
            ).all()
        command.upgrade(cfg, "0016")
        assert set(inspect(banco_migrado).get_table_names()) >= TABELAS
        with banco_migrado.connect() as conexao:
            assert (
                conexao.execute(
                    text(
                        "SELECT id,user_id,instructions,state FROM missions ORDER BY id"
                    )
                ).all()
                == antes
            )
        command.downgrade(cfg, "0015")
        assert set(inspect(banco_migrado).get_table_names()).isdisjoint(TABELAS)
        command.upgrade(cfg, "0016")
        assert set(inspect(banco_migrado).get_table_names()) >= TABELAS
    finally:
        command.upgrade(cfg, "head")
        with banco_migrado.begin() as conexao:
            conexao.execute(
                text("DELETE FROM missions WHERE instructions = 'Legado flashcards'")
            )


def _deck(session: Session, user_id: int = 1, mission_id: int | None = None) -> int:
    return int(
        session.execute(
            text(
                "INSERT INTO flashcard_decks (user_id,title,mission_id) "
                "VALUES (:u,'Lógica',:m) RETURNING id"
            ),
            {"u": user_id, "m": mission_id},
        ).scalar_one()
    )


def _card(session: Session, deck_id: int, user_id: int = 1) -> int:
    return int(
        session.execute(
            text(
                "INSERT INTO flashcards "
                "(user_id,deck_id,question,answer,subject,due_at) VALUES "
                "(:u,:d,'Q','A','S',now()) RETURNING id"
            ),
            {"u": user_id, "d": deck_id},
        ).scalar_one()
    )


def _outro_usuario(session: Session) -> int:
    """A1 fornece account_id UUID/state por default; sem credencial implicita."""
    return int(
        session.execute(
            text(
                "INSERT INTO users (display_name) VALUES ('Outra conta F1') "
                "RETURNING id"
            )
        ).scalar_one()
    )


def _review(session: Session, *, user_id: int, card_id: int) -> None:
    session.execute(
        text(
            "INSERT INTO flashcard_reviews (user_id,operation_id,card_id,"
            "fingerprint,expected_content_version,expected_review_version,result,"
            "reviewed_at,effective_at,received_at,status,reason) VALUES "
            "(:u,:op,:c,:f,1,0,'again',:em,:em,:em,'applied',NULL)"
        ),
        {"u": user_id, "op": OPERACAO, "c": card_id, "f": "a" * 64, "em": AGORA},
    )


def _reservation(session: Session, user_id: int = 1) -> UUID:
    """Reserva real A7 na transacao de teste, sem despacho/chamada externa."""
    reservation = reserve_ai_request(
        session,
        user_id=user_id,
        kind=AIRequestKind.CARD_GENERATION,
        operation_id="f1-reservation",
        fingerprint="f1-reservation-body",
        estimated_input_tokens=1,
        max_output_tokens=1,
        policy=AIPolicy(10, 100, 1000, 10000, 100, 10000, 10, 100, 30),
        clock=lambda: AGORA,
    )
    return reservation.id


def _suggestion(session: Session, *, user_id: int, reservation_id: UUID) -> None:
    session.execute(
        text(
            "INSERT INTO flashcard_suggestions (user_id,operation_id,"
            "fingerprint,state,reservation_id) VALUES (:u,:op,:f,'reserved',:r)"
        ),
        {"u": user_id, "op": OPERACAO, "f": "a" * 64, "r": reservation_id},
    )


def test_cartao_novo_vencido_e_sem_revisao(session: Session) -> None:
    card_id = _card(session, _deck(session))
    linha = session.execute(
        text(
            "SELECT "
            "content_version,review_version,step,last_reviewed_at,due_at "
            "<= now() FROM flashcards WHERE id=:c"
        ),
        {"c": card_id},
    ).one()
    assert tuple(linha) == (1, 0, 0, None, True)


def test_cartao_nao_pode_ter_baralho_de_outro_dono(session: Session) -> None:
    outro = _outro_usuario(session)
    baralho = _deck(session)
    with pytest.raises(IntegrityError, match="fk_flashcards_deck_owner"):
        _card(session, baralho, outro)


def test_baralho_aceita_missao_do_mesmo_dono(session: Session) -> None:
    xp_antes = session.execute(text("SELECT count(*) FROM xp_entries")).scalar_one()
    missao = int(
        session.execute(
            text(
                "INSERT INTO missions "
                "(user_id,mission_type,instructions,completion_criterion,"
                "difficulty,estimated_minutes,deadline,state) "
                "VALUES (1,'avulsa','Q','A',1,1,now(),'pendente') RETURNING id"
            )
        ).scalar_one()
    )
    deck_id = _deck(session, user_id=1, mission_id=missao)
    assert (
        session.execute(
            text("SELECT mission_id FROM flashcard_decks WHERE id=:d"),
            {"d": deck_id},
        ).scalar_one()
        == missao
    )
    assert (
        session.execute(text("SELECT count(*) FROM xp_entries")).scalar_one()
        == xp_antes
    )


def test_baralho_nao_pode_ter_missao_de_outro_dono(session: Session) -> None:
    outro = _outro_usuario(session)
    missao = int(
        session.execute(
            text(
                "INSERT INTO missions "
                "(user_id,mission_type,instructions,completion_criterion,"
                "difficulty,estimated_minutes,deadline,state) "
                "VALUES (1,'avulsa','Q','A',1,1,now(),'pendente') RETURNING id"
            )
        ).scalar_one()
    )
    with pytest.raises(IntegrityError, match="fk_flashcard_decks_mission_owner"):
        _deck(session, outro, missao)


def test_operacao_tem_unicidade_por_conta(session: Session) -> None:
    outro = _outro_usuario(session)
    sql = text(
        "INSERT INTO flashcard_operations "
        "(user_id,operation_id,kind,fingerprint,result_ids) VALUES "
        "(:u,:op,'create_deck',:f,'[1]')"
    )
    for user_id in (1, outro):
        session.execute(sql, {"u": user_id, "op": OPERACAO, "f": "a" * 64})
    assert (
        session.execute(
            text("SELECT count(*) FROM flashcard_operations WHERE operation_id=:op"),
            {"op": OPERACAO},
        ).scalar_one()
        == 2
    )
    with pytest.raises(IntegrityError, match="uq_flashcard_operations_owner_operation"):
        session.execute(sql, {"u": 1, "op": OPERACAO, "f": "a" * 64})


def test_pratica_nao_pode_referenciar_cartao_de_outro_dono(session: Session) -> None:
    outro = _outro_usuario(session)
    cartao = _card(session, _deck(session))
    with pytest.raises(IntegrityError, match="fk_flashcard_reviews_card_owner"):
        _review(session, user_id=outro, card_id=cartao)


def test_mesma_operacao_de_pratica_em_duas_contas_e_independente(
    session: Session,
) -> None:
    outro = _outro_usuario(session)
    for dono in (1, outro):
        cartao = _card(session, _deck(session, dono), dono)
        _review(session, user_id=dono, card_id=cartao)
    assert (
        session.execute(
            text("SELECT count(*) FROM flashcard_reviews WHERE operation_id=:op"),
            {"op": OPERACAO},
        ).scalar_one()
        == 2
    )


def test_sugestao_aceita_reserva_real_do_mesmo_dono_sem_criar_cartao(
    session: Session,
) -> None:
    reserva = _reservation(session)
    _suggestion(session, user_id=1, reservation_id=reserva)
    assert (
        session.execute(
            text("SELECT reservation_id FROM flashcard_suggestions WHERE user_id=1")
        ).scalar_one()
        == reserva
    )
    assert session.execute(text("SELECT count(*) FROM flashcards")).scalar_one() == 0


def test_sugestao_nao_pode_consumir_reserva_de_outro_dono(session: Session) -> None:
    outro = _outro_usuario(session)
    reserva = _reservation(session)
    with pytest.raises(
        IntegrityError, match="fk_flashcard_suggestions_reservation_owner"
    ):
        _suggestion(session, user_id=outro, reservation_id=reserva)


@pytest.mark.parametrize(
    "tabela",
    ["flashcard_decks", "flashcard_operations", "flashcard_suggestions"],
)
def test_downgrade_recusa_apagar_dado_novo(banco_migrado: Engine, tabela: str) -> None:
    try:
        with banco_migrado.begin() as conexao:
            if tabela == "flashcard_decks":
                conexao.execute(
                    text(
                        "INSERT INTO flashcard_decks (user_id,title) VALUES "
                        "(1,'Recusar perda F1')"
                    )
                )
            elif tabela == "flashcard_operations":
                conexao.execute(
                    text(
                        "INSERT INTO flashcard_operations "
                        "(user_id,operation_id,kind,fingerprint,result_ids) VALUES "
                        "(1,:op,'create_deck',:f,'[1]')"
                    ),
                    {"op": OPERACAO, "f": "a" * 64},
                )
            else:
                conexao.execute(
                    text(
                        "INSERT INTO flashcard_suggestions "
                        "(user_id,operation_id,fingerprint,state,reservation_id) "
                        "VALUES (1,:op,:f,'reserved',NULL)"
                    ),
                    {"op": OPERACAO, "f": "a" * 64},
                )
        with pytest.raises(RuntimeError, match=f"perderia dados de {tabela}"):
            command.downgrade(alembic_config(), "0015")
        assert set(inspect(banco_migrado).get_table_names()) >= TABELAS
    finally:
        with banco_migrado.begin() as conexao:
            if tabela == "flashcard_decks":
                conexao.execute(
                    text("DELETE FROM flashcard_decks WHERE title='Recusar perda F1'")
                )
            else:
                conexao.execute(
                    text(f"DELETE FROM {tabela} WHERE operation_id=:op"),
                    {"op": OPERACAO},
                )
