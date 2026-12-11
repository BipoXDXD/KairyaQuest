"""Monta o arquivo com os dados do aluno, sem HTTP.

As colunas vem de `classification.TABLES`. Este modulo decide so onde cada
tabela entra no JSON.
"""

import json
from collections import defaultdict
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, MappingResult, Table, select
from sqlalchemy.orm import Session

# Registram no `Base.metadata` as tabelas lidas aqui, mesmo quando este modulo
# e importado sozinho.
import kairyaquest.modules.flashcards.models
import kairyaquest.modules.missions.models
import kairyaquest.modules.progression.models
import kairyaquest.modules.subjects.models
import kairyaquest.modules.tutoring.models
import kairyaquest.modules.users.auth_models
import kairyaquest.modules.users.models  # noqa: F401
from kairyaquest.core.base import Base
from kairyaquest.core.clock import Clock
from kairyaquest.modules.privacy.classification import TABLES, Erase

SCHEMA_VERSION = 1

type Linha = dict[str, Any]


@dataclass(frozen=True)
class ExportFile:
    filename: str
    # Fora do `repr`: o conteudo inteiro do aluno nao pode ir parar em um log.
    content: bytes = field(repr=False)


def export_account(session: Session, *, user_id: int, clock: Clock) -> ExportFile:
    """Le a conta inteira em um retrato unico e devolve o arquivo pronto.

    A sessao precisa chegar sem transacao aberta: o isolamento so pode ser
    escolhido antes da primeira instrucao. Encerrar a transacao cabe a quem
    chama.
    """
    if session.in_transaction():
        # O SQLAlchemy so avisaria e seguiria no isolamento anterior: o arquivo
        # sairia incoerente com cara de correto.
        raise RuntimeError("a exportacao exige uma sessao sem transacao aberta")
    session.connection(execution_options={"isolation_level": "REPEATABLE READ"})
    exported_at = clock().astimezone(UTC)
    leitor = _Leitor(session, user_id)
    dados = {
        "schema_version": SCHEMA_VERSION,
        "exported_at": exported_at,
        "account": _account(leitor),
        "preferences": {
            "coaching": leitor.uma("user_coaching_preferences"),
            "cosmetics": leitor.uma("user_cosmetic_loadouts"),
        },
        "subjects": _subjects(leitor),
        "weekly_plans": leitor.linhas("weekly_plans"),
        "missions": _missions(leitor),
        "progress": {
            "xp_entries": leitor.linhas("xp_entries"),
            "achievements": leitor.linhas("user_achievements"),
        },
        "flashcard_decks": _flashcard_decks(leitor),
        "flashcard_suggestions": _flashcard_suggestions(leitor),
        "tutor_conversation": _tutor_conversation(leitor),
    }
    return ExportFile(
        filename=f"kairyaquest-export-{exported_at.date().isoformat()}.json",
        content=json.dumps(dados, ensure_ascii=False, default=_para_json).encode(),
    )


class _Leitor:
    """Le as colunas exportadas de uma tabela, so as linhas do aluno."""

    def __init__(self, session: Session, user_id: int) -> None:
        self._session = session
        self._user_id = user_id

    def linhas(self, nome: str, *extras: str) -> list[Linha]:
        """Em ordem de chave primaria. `extras` sao colunas fora do arquivo, que
        quem chama usa e retira."""
        return [dict(linha) for linha in self._consultar(nome, *extras)]

    def uma(self, nome: str) -> Linha | None:
        return _unica(self.linhas(nome))

    def obrigatoria(self, nome: str) -> Linha:
        """A linha que toda conta autenticada tem. Sem ela a conta sumiu no meio
        do pedido, e o `NoResultFound` diz isso a quem chama."""
        return dict(self._consultar(nome).one())

    def por_pai(self, nome: str, ligacao: str) -> Mapping[int, list[Linha]]:
        """As linhas agrupadas pelo id do pai, ja sem a coluna de ligacao."""
        grupos: defaultdict[int, list[Linha]] = defaultdict(list)
        for linha in self.linhas(nome, ligacao):
            grupos[linha.pop(ligacao)].append(linha)
        return grupos

    def _consultar(self, nome: str, *extras: str) -> MappingResult:
        tabela = Base.metadata.tables[nome]
        return self._session.execute(
            select(*(tabela.c[c] for c in (*TABLES[nome].exported, *extras)))
            .where(self._do_aluno(tabela))
            .order_by(*tabela.primary_key.columns)
        ).mappings()

    def _do_aluno(self, tabela: Table) -> ColumnElement[bool]:
        if TABLES[tabela.name].erase is Erase.VIA_MISSION:
            missoes = Base.metadata.tables["missions"]
            return tabela.c.mission_id.in_(
                select(missoes.c.id).where(missoes.c.user_id == self._user_id)
            )
        dono = tabela.c.id if tabela.name == "users" else tabela.c.user_id
        return dono == self._user_id


def _unica(linhas: list[Linha]) -> Linha | None:
    """A linha de uma relacao um-para-um, ou None quando nao ha."""
    return linhas[0] if linhas else None


def _account(leitor: _Leitor) -> Linha:
    perfil = leitor.obrigatoria("users")
    credencial = leitor.obrigatoria("user_credentials")
    return {
        **perfil,
        "email": credencial["delivery_email"],
        "email_verified_at": credencial["email_verified_at"],
        "identities": leitor.linhas("user_oauth_identities"),
    }


def _subjects(leitor: _Leitor) -> list[Linha]:
    prerequisitos = leitor.por_pai("subject_prerequisites", "subject_id")
    vinculos = leitor.por_pai("subject_links", "subject_id")
    return [
        {
            **materia,
            "prerequisite_ids": [
                aresta["prerequisite_id"] for aresta in prerequisitos[materia["id"]]
            ],
            "links": vinculos[materia["id"]],
        }
        for materia in leitor.linhas("subjects")
    ]


def _missions(leitor: _Leitor) -> list[Linha]:
    evidencias = leitor.por_pai("mission_evidence", "mission_id")
    avaliacoes = leitor.por_pai("mission_evaluations", "mission_id")
    reagendamentos = leitor.por_pai("mission_reschedules", "mission_id")
    focos = leitor.por_pai("mission_focus_sessions", "mission_id")
    return [
        {
            **missao,
            "evidence": _unica(evidencias[missao["id"]]),
            "evaluation": _unica(avaliacoes[missao["id"]]),
            "reschedules": reagendamentos[missao["id"]],
            "focus_sessions": focos[missao["id"]],
        }
        for missao in leitor.linhas("missions")
    ]


def _flashcard_decks(leitor: _Leitor) -> list[Linha]:
    cartoes = leitor.por_pai("flashcards", "deck_id")
    revisoes = leitor.por_pai("flashcard_reviews", "card_id")
    return [
        {
            **baralho,
            "cards": [
                {**cartao, "reviews": revisoes[cartao["id"]]}
                for cartao in cartoes[baralho["id"]]
            ],
        }
        for baralho in leitor.linhas("flashcard_decks")
    ]


def _flashcard_suggestions(leitor: _Leitor) -> list[Linha]:
    """So as prontas: nos outros estados nao ha conteudo do aluno."""
    return [
        sugestao
        for sugestao in leitor.linhas("flashcard_suggestions", "state")
        if sugestao.pop("state") == "ready"
    ]


def _tutor_conversation(leitor: _Leitor) -> list[Linha]:
    acoes = leitor.por_pai("tutor_actions", "message_id")
    return [
        {**mensagem, "actions": acoes[mensagem["id"]]}
        for mensagem in leitor.linhas("tutor_messages")
    ]


def _instante(valor: datetime) -> str:
    return valor.astimezone(UTC).isoformat().replace("+00:00", "Z")


# Por tipo exato: `datetime` tambem e `date`. Os enums do dominio sao `StrEnum`,
# que o `json` ja escreve pelo valor. Um tipo novo de coluna falha com KeyError,
# em vez de sair como um texto qualquer.
_CONVERSORES: Mapping[type, Callable[[Any], str]] = {
    datetime: _instante,
    date: date.isoformat,
    UUID: str,
}


def _para_json(valor: object) -> str:
    return _CONVERSORES[type(valor)](valor)
