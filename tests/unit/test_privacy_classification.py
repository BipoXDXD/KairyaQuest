"""Toda tabela declara o que sai na exportacao e como some na exclusao."""

import pytest

import kairyaquest.main  # noqa: F401  (registra todos os modelos)
from kairyaquest.core.base import Base
from kairyaquest.modules.privacy.classification import TABLES, Erase
from kairyaquest.modules.privacy.deletion_service import ERASE_ORDER, LOCK_ORDER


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


def test_ordem_cobre_toda_tabela_apagavel_e_respeita_as_fks() -> None:
    especiais = {Erase.GLOBAL, Erase.RATE_KEYS, Erase.AI_SETTLEMENT}
    assert len(ERASE_ORDER) == len(set(ERASE_ORDER))
    assert set(ERASE_ORDER) == {
        nome for nome, regra in TABLES.items() if regra.erase not in especiais
    }
    posicao = {nome: i for i, nome in enumerate(ERASE_ORDER)}
    fora_de_ordem = [
        (filha, fk.column.table.name)
        for filha in ERASE_ORDER
        for fk in Base.metadata.tables[filha].foreign_keys
        if fk.column.table.name != filha
        and fk.column.table.name in posicao
        and posicao[filha] >= posicao[fk.column.table.name]
    ]
    assert fora_de_ordem == []
    assert ERASE_ORDER[-1] == "users"


def test_ordem_das_travas_dos_lembretes() -> None:
    assert LOCK_ORDER[-2:] == ("reminder_settings", "push_subscriptions")
    assert ERASE_ORDER.index("push_subscriptions") < ERASE_ORDER.index("auth_sessions")


def test_segredos_nunca_sao_exportados() -> None:
    proibidas = {
        "password_hash",
        "provider_subject",
        "token_hash",
        "auth_secret_hash",
        "revocation_secret_hash",
        "endpoint",
        "p256dh",
        "auth_secret",
    }
    assert not {c for r in TABLES.values() for c in r.exported} & proibidas
