"""Casos de uso dos cosmeticos do dojo: leitura do catalogo e equipamento.

Como nos demais modulos de `service`, nada aqui commita: a rota fecha a transacao.
"""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from kairyaquest.core.errors import CosmeticoBloqueadoError
from kairyaquest.modules.progression.cosmetics_domain import (
    CosmeticsCatalog,
    EmblemCode,
    TitleCode,
    avaliar_catalogo_cosmeticos,
)
from kairyaquest.modules.progression.models import UserCosmeticLoadout
from kairyaquest.modules.progression.service import ler_progresso


def ler_cosmeticos(session: Session, user_id: int) -> CosmeticsCatalog:
    """Devolve o catalogo avaliado e o loadout persistido sem gravar nada."""
    progresso = ler_progresso(session, user_id)
    loadout = session.scalar(
        select(UserCosmeticLoadout).where(UserCosmeticLoadout.user_id == user_id)
    )
    return avaliar_catalogo_cosmeticos(progresso, loadout)


def atualizar_cosmeticos(
    session: Session,
    user_id: int,
    *,
    update_title: bool = False,
    equipped_title_code: TitleCode | None = None,
    update_emblem: bool = False,
    equipped_emblem_code: EmblemCode | None = None,
    now: datetime,
) -> CosmeticsCatalog:
    """Atualiza parcialmente e de forma atomica o loadout de cosmeticos."""
    if not update_title and not update_emblem:
        raise ValueError("ao menos um campo deve ser informado")

    progresso = ler_progresso(session, user_id)
    catalogo_atual = avaliar_catalogo_cosmeticos(progresso, None)

    if update_title and equipped_title_code is not None:
        titulos_desbloqueados = {
            item.code for item in catalogo_atual.titles if item.unlocked
        }
        if equipped_title_code.value not in titulos_desbloqueados:
            raise CosmeticoBloqueadoError(
                f"titulo '{equipped_title_code.value}' ainda nao foi desbloqueado"
            )

    if update_emblem and equipped_emblem_code is not None:
        emblemas_desbloqueados = {
            item.code for item in catalogo_atual.emblems if item.unlocked
        }
        if equipped_emblem_code.value not in emblemas_desbloqueados:
            raise CosmeticoBloqueadoError(
                f"emblema '{equipped_emblem_code.value}' ainda nao foi desbloqueado"
            )

    updates: dict[str, object] = {"updated_at": now}
    if update_title:
        updates["equipped_title_code"] = (
            equipped_title_code.value if equipped_title_code is not None else None
        )
    if update_emblem:
        updates["equipped_emblem_code"] = (
            equipped_emblem_code.value if equipped_emblem_code is not None else None
        )

    stmt = (
        pg_insert(UserCosmeticLoadout)
        .values(
            user_id=user_id,
            equipped_title_code=(
                equipped_title_code.value
                if update_title and equipped_title_code is not None
                else None
            ),
            equipped_emblem_code=(
                equipped_emblem_code.value
                if update_emblem and equipped_emblem_code is not None
                else None
            ),
            updated_at=now,
        )
        .on_conflict_do_update(
            index_elements=[UserCosmeticLoadout.user_id],
            set_=updates,
        )
        .returning(UserCosmeticLoadout)
    )
    gravado = session.execute(stmt).scalar_one()
    return avaliar_catalogo_cosmeticos(progresso, gravado)
