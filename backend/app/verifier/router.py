"""
backend/app/verifier/router.py

Spec 06 verification endpoints. All reads run as lazarus_readonly.

  GET  /api/resurrections/{id}/proof      column-level proof + re-checked checks
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse

from ..tools.context import NotFound, ToolContext
from ..tools.router import api_context
from .proof import proof_for
from .source import SourceMissing

router = APIRouter()


def get_context() -> ToolContext:
    return api_context()


def _errors(exc: Exception) -> HTTPException:
    if isinstance(exc, NotFound):
        return HTTPException(status_code=404, detail=str(exc))
    if isinstance(exc, SourceMissing):
        return HTTPException(status_code=409, detail=str(exc))
    raise exc


@router.get("/api/resurrections/{resurrection_id}/proof")
async def proof(resurrection_id: str, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    try:
        return JSONResponse(await proof_for(ctx, resurrection_id))
    except (NotFound, SourceMissing) as exc:
        raise _errors(exc) from None
