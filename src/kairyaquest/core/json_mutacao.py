"""Barreira CSRF do contrato JSON, inclusive nas mutacoes sem corpo."""

from email.message import Message

from fastapi import HTTPException, Request, status

_MUTACOES = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def exigir_json_na_mutacao(request: Request) -> None:
    """Recusa formularios antes de resolver banco, provedor ou caso de uso.

    Basic Auth e credencial ambiente: um formulario externo pode leva-la sem
    a intencao do dono. JSON nao e um Content-Type simples de CORS: o browser
    precisa de preflight para envia-lo a outra origem, e esta API nao concede
    CORS. A guarda vale sem Origin tambem, pois sua ausencia nao autentica um
    cliente. Nao substitui Basic nem autorizacao por recurso.

    A leitura do media type acompanha o FastAPI: application/json e subtipos
    application/*+json, sem diferenca de caixa, com parametros opcionais. O
    corpo continua por conta de cada rota; JSON malformado preserva seu 422.
    """
    if request.method not in _MUTACOES:
        return
    tipo = Message()
    tipo["content-type"] = request.headers.get("content-type", "")
    if tipo.get_content_maintype() == "application":
        subtipo = tipo.get_content_subtype()
        if subtipo == "json" or subtipo.endswith("+json"):
            return
    raise HTTPException(
        status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
        detail="mutacoes exigem Content-Type application/json ou application/*+json",
    )
