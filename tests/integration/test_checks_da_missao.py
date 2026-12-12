"""Os CHECKs de tamanho dos textos da missao batem com os limites dos schemas.

O 500 vive em tres declaracoes: a missao avulsa, o plano semanal e o banco, que
guarda as duas na mesma tabela. O teste le a definicao no banco MIGRADO, e nao
no modelo: e o banco que recusa de fato, e o autogenerate do Alembic nao compara
texto de CHECK.
"""

import re

import pytest
from sqlalchemy import Engine, text

from kairyaquest.modules.missions.cycle_schemas import TAMANHO_MAXIMO_DO_TEXTO_DO_PLANO
from kairyaquest.modules.missions.schemas import TAMANHO_MAXIMO_DO_TEXTO_DA_MISSAO


@pytest.mark.parametrize("coluna", ["instructions", "completion_criterion"])
def test_check_do_banco_usa_o_limite_dos_schemas(
    banco_migrado: Engine, coluna: str
) -> None:
    with banco_migrado.connect() as conexao:
        definicao = conexao.execute(
            text(
                "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                "WHERE conname = :nome"
            ),
            {"nome": f"ck_missions_{coluna}"},
        ).scalar_one()
    achado = re.search(rf"char_length\({coluna}\) <= (\d+)", definicao)
    assert achado is not None, f"sem teto de char_length({coluna}) em {definicao}"
    assert (
        int(achado.group(1))
        == TAMANHO_MAXIMO_DO_TEXTO_DA_MISSAO
        == TAMANHO_MAXIMO_DO_TEXTO_DO_PLANO
    )
