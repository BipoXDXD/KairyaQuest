"""Toda tabela declara o que sai na exportacao e como some na exclusao."""

import pytest

import kairyaquest.main  # noqa: F401  (registra todos os modelos)
from kairyaquest.core.base import Base
from kairyaquest.modules.privacy.classification import TABLES, Erase


def test_toda_tabela_esta_classificada() -> None:
    assert set(TABLES) == set(Base.metadata.tables)


@pytest.mark.parametrize("nome", sorted(TABLES))
def test_toda_coluna_e_exportada_ou_omitida_com_motivo(nome: str) -> None:
    regra = TABLES[nome]
    colunas = {c.name for c in Base.metadata.tables[nome].columns}
    if regra.reason is not None:
        assert not regra.exported and not regra.omitted and regra.reason.strip()
        return
    assert set(regra.exported) | set(regra.omitted) == colunas
    assert not set(regra.exported) & set(regra.omitted)
    assert all(m.strip() for m in regra.omitted.values())


def test_tabela_global_nao_tem_dono() -> None:
    """`GLOBAL` tira a tabela da exclusao e de `contar_linhas`: com `user_id`,
    os dados do aluno ficariam para tras sem nenhum teste reclamar."""
    assert not [
        nome
        for nome, regra in TABLES.items()
        if regra.erase is Erase.GLOBAL
        and "user_id" in Base.metadata.tables[nome].columns
    ]


def test_segredos_nunca_sao_exportados() -> None:
    proibidas = {
        "password_hash",
        "provider_subject",
        "token_hash",
        "auth_secret_hash",
        "revocation_secret_hash",
    }
    assert not {c for r in TABLES.values() for c in r.exported} & proibidas
