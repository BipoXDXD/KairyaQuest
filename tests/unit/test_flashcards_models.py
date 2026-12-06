"""O DDL emitido pelos modelos conserva elos de propriedade compostos."""

from sqlalchemy import ForeignKeyConstraint, UniqueConstraint, Uuid
from sqlalchemy.schema import CreateTable

import kairyaquest.modules.flashcards.models  # noqa: F401
from kairyaquest.core.base import Base


def test_ddl_de_cartao_vincula_baralho_do_mesmo_dono() -> None:
    ddl = str(CreateTable(Base.metadata.tables["flashcards"]).compile())
    assert (
        "FOREIGN KEY(user_id, deck_id) REFERENCES flashcard_decks (user_id, id)" in ddl
    )
    assert "CHECK (step BETWEEN 0 AND 5)" in ddl
    assert "review_version INTEGER DEFAULT '0' NOT NULL" in ddl


def test_baralho_referencia_missao_do_mesmo_dono() -> None:
    fks = [
        fk
        for fk in Base.metadata.tables["flashcard_decks"].constraints
        if isinstance(fk, ForeignKeyConstraint)
    ]
    assert any(
        [element.parent.name for element in fk.elements] == ["user_id", "mission_id"]
        and [element.target_fullname for element in fk.elements]
        == ["missions.user_id", "missions.id"]
        for fk in fks
    )


def test_ddl_da_pratica_preserva_dono_e_unicidade_por_conta() -> None:
    ddl = str(CreateTable(Base.metadata.tables["flashcard_reviews"]).compile())
    assert "FOREIGN KEY(user_id, card_id) REFERENCES flashcards (user_id, id)" in ddl
    assert "UNIQUE (user_id, operation_id)" in ddl


def test_sugestao_resolve_reserva_real_de_ia_do_mesmo_dono() -> None:
    """Importar a feature registra o alvo real, sem depender da ordem da suite."""
    sugestoes = Base.metadata.tables["flashcard_suggestions"]
    elo = next(
        fk
        for fk in sugestoes.constraints
        if isinstance(fk, ForeignKeyConstraint)
        and fk.name == "fk_flashcard_suggestions_reservation_owner"
    )
    assert [element.column.table.name for element in elo.elements] == [
        "ai_reservations",
        "ai_reservations",
    ]
    assert [element.column.name for element in elo.elements] == ["user_id", "id"]
    reservas = Base.metadata.tables["ai_reservations"]
    assert isinstance(reservas.c.id.type, Uuid)
    assert any(
        isinstance(restricao, UniqueConstraint)
        and [coluna.name for coluna in restricao.columns] == ["user_id", "id"]
        for restricao in reservas.constraints
    )


def test_missao_real_disponibiliza_chave_composta_do_dono() -> None:
    missoes = Base.metadata.tables["missions"]
    assert any(
        isinstance(restricao, UniqueConstraint)
        and [coluna.name for coluna in restricao.columns] == ["user_id", "id"]
        for restricao in missoes.constraints
    )
