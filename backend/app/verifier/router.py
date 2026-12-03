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
from .naive import headline, simulate_cached
from .proof import proof_for
from .source import SourceMissing, load_source

router = APIRouter()


def get_context() -> ToolContext:
    return api_context()


def _errors(exc: Exception) -> HTTPException:
    if isinstance(exc, NotFound):
        return HTTPException(status_code=404, detail=str(exc))
    if isinstance(exc, SourceMissing):
        return HTTPException(status_code=409, detail=str(exc))
    raise exc


@router.get("/api/resurrections/{resurrection_id}/naive")
async def naive(resurrection_id: str, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    """Naive import simulation of the stored source bytes (labelled as a simulation)."""
    try:
        src = await load_source(ctx, resurrection_id)
    except (NotFound, SourceMissing) as exc:
        raise _errors(exc) from None
    sim = simulate_cached(src.row["source_sha256"], src.parse, src.normalised)
    lazarus_altered = await lazarus_altered_count(ctx, src.row)
    return JSONResponse({
        "resurrection_id": str(src.row["id"]),
        **sim,
        "lazarus_altered": lazarus_altered,
        "headline": headline(sim["naive_altered_total"], lazarus_altered),
    })


async def lazarus_altered_count(ctx: ToolContext, row) -> int | None:
    """0 when the latest certificate for this table and these bytes is round_trip_verified, else None."""
    async with ctx.readonly_pool.acquire() as conn:
        verified = await conn.fetchval(
            """
            SELECT round_trip_verified FROM lazarus_audit.resurrection_certificates
             WHERE target_table = $1 AND source_sha256 = $2
             ORDER BY seq DESC LIMIT 1
            """,
            row["target_table"], row["source_sha256"],
        )
    return 0 if verified else None


@router.get("/api/resurrections/{resurrection_id}/proof")
async def proof(resurrection_id: str, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    try:
        return JSONResponse(await proof_for(ctx, resurrection_id))
    except (NotFound, SourceMissing) as exc:
        raise _errors(exc) from None
