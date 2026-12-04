"""
backend/app/verifier/router.py

Spec 06 verification endpoints. All reads run as lazarus_readonly.

  GET  /api/resurrections/{id}/proof      column-level proof + re-checked checks
"""
from __future__ import annotations

import math

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response

from ..config import settings
from ..demo.ratelimit import RateLimiter
from ..demo.router import client_key
from .reverify import reverify

from ..tools.catalog import read_certificate
from ..tools.context import NotFound, ToolContext
from ..tools.router import api_context
from .export_sql import NotVerified, export_sql
from .ghost import ghost_rows
from .manifest import build_manifest
from .naive import headline, simulate_cached
from .proof import column_proof, proof_for
from .realtools import real_tools_for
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


@router.get("/api/resurrections/{resurrection_id}/ghost")
async def ghost(
    resurrection_id: str,
    row: int = Query(default=1, ge=1),
    limit: int = Query(default=20, ge=1, le=20),
    ctx: ToolContext = Depends(get_context),
) -> JSONResponse:
    """Raw source bytes next to typed Postgres values for up to 20 records."""
    try:
        src = await load_source(ctx, resurrection_id)
    except (NotFound, SourceMissing) as exc:
        raise _errors(exc) from None
    return JSONResponse(await ghost_rows(ctx, src, row, limit))


@router.get("/api/resurrections/{resurrection_id}/real-tools")
async def real_tools(resurrection_id: str, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    """GDAL and pandas run with default settings on the stored .dbf, compared with Lazarus.

    Runs lazily on first request (never during resurrection) and is stored per
    source SHA-256 + encoding + tool version.
    """
    try:
        src = await load_source(ctx, resurrection_id)
    except (NotFound, SourceMissing) as exc:
        raise _errors(exc) from None
    return JSONResponse(await real_tools_for(ctx, src, await lazarus_altered_count(ctx, src.row)))


@router.get("/api/resurrections/{resurrection_id}/manifest")
async def manifest(resurrection_id: str, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    """Unsigned W3C PROV-style JSON-LD verification manifest, as a download."""
    try:
        src = await load_source(ctx, resurrection_id)
    except (NotFound, SourceMissing) as exc:
        raise _errors(exc) from None
    proof_result = await column_proof(ctx, src)
    try:
        cert = await read_certificate(ctx, resurrection_id)
        proof_result["certificate"], proof_result["audit_chain"] = cert["certificate"], cert["audit_chain"]
    except NotFound:
        pass
    body = build_manifest(src.row, len(src.data), proof_result)
    filename = f"{src.row['target_table']}-verification-manifest.jsonld"
    return JSONResponse(
        body,
        media_type="application/ld+json",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/api/offline-verifier/verify.py")
async def offline_verifier() -> Response:
    """The standalone, standard-library-only offline verifier, as a download."""
    path = settings.tools_dir / "verify.py"
    try:
        body = path.read_bytes()
    except OSError:
        raise HTTPException(status_code=404, detail="The offline verifier is not available on this server") from None
    return Response(
        content=body,
        media_type="text/x-python; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="verify.py"'},
    )


export_limiter = RateLimiter(settings.demo_rate_limit, settings.demo_rate_window_s)


def export_rate_limit(request: Request) -> None:
    retry = export_limiter.check(client_key(request))
    if retry is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many SQL exports; try again shortly.",
            headers={"Retry-After": str(max(1, math.ceil(retry)))},
        )


@router.get("/api/resurrections/{resurrection_id}/export.parquet", dependencies=[Depends(export_rate_limit)])
async def export_verified_parquet(resurrection_id: str, ctx: ToolContext = Depends(get_context)) -> Response:
    """The verified table as one Parquet file (exact types, provenance in the file metadata). 409 unless verified."""
    from .export_parquet import export_parquet
    try:
        filename, body = await export_parquet(ctx, resurrection_id)
    except NotFound as exc:
        raise _errors(exc) from None
    except NotVerified as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    return Response(
        content=body,
        media_type="application/vnd.apache.parquet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/api/resurrections/{resurrection_id}/export.sql", dependencies=[Depends(export_rate_limit)])
async def export_verified_sql(resurrection_id: str, ctx: ToolContext = Depends(get_context)) -> Response:
    """The verified table as one SQL file (CREATE TABLE, column comments, COPY data). 409 unless verified."""
    try:
        filename, body = await export_sql(ctx, resurrection_id)
    except NotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except NotVerified as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    return Response(
        content=body,
        media_type="application/sql; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


reverify_limiter = RateLimiter(settings.seance_rate_limit, settings.seance_rate_window_s)


def reverify_rate_limit(request: Request) -> None:
    retry = reverify_limiter.check(client_key(request))
    if retry is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many re-verify requests; try again shortly.",
            headers={"Retry-After": str(max(1, math.ceil(retry)))},
        )


@router.post("/api/resurrections/{resurrection_id}/reverify", dependencies=[Depends(reverify_rate_limit)])
async def reverify_endpoint(resurrection_id: str, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    """Re-parse the stored source and compare it with the current table (tamper detection)."""
    try:
        src = await load_source(ctx, resurrection_id)
    except (NotFound, SourceMissing) as exc:
        raise _errors(exc) from None
    return JSONResponse(await reverify(ctx, src))


@router.get("/api/resurrections/{resurrection_id}/proof")
async def proof(resurrection_id: str, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    try:
        return JSONResponse(await proof_for(ctx, resurrection_id))
    except (NotFound, SourceMissing) as exc:
        raise _errors(exc) from None


# ---------------------------------------------------------------------------
# X-Ray findings, encoding telemetry, anatomy and hex excerpts (read-only)
# ---------------------------------------------------------------------------

_findings_cache: dict[tuple[str, str], dict] = {}


@router.get("/api/resurrections/{resurrection_id}/findings")
async def xray_findings(resurrection_id: str, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    """Deleted records, flagged text, trailing bytes, leading zeros, encoding telemetry and file anatomy."""
    from .findings import report
    try:
        src = await load_source(ctx, resurrection_id)
    except (NotFound, SourceMissing) as exc:
        raise _errors(exc) from None
    key = (str(src.row["id"]), src.row["source_sha256"])
    body = _findings_cache.get(key)
    if body is None:
        body = report(src)
        if len(_findings_cache) >= 32:
            _findings_cache.pop(next(iter(_findings_cache)))
        _findings_cache[key] = body
    return JSONResponse(body)


@router.get("/api/resurrections/{resurrection_id}/bytes")
async def xray_bytes(
    resurrection_id: str,
    offset: int = Query(0, ge=0),
    length: int = Query(512, ge=1, le=1024),
    ctx: ToolContext = Depends(get_context),
) -> JSONResponse:
    """Up to 1,024 raw bytes of the stored source at an offset (the X-Ray hex excerpt)."""
    import base64
    from ..tools.catalog import resurrection_row
    try:
        row = await resurrection_row(ctx, resurrection_id)
    except NotFound as exc:
        raise _errors(exc) from None
    async with ctx.readonly_pool.acquire() as conn:
        got = await conn.fetchrow(
            "SELECT length(bytes) AS size, substring(bytes FROM $2 FOR $3) AS part "
            "FROM lazarus_meta.source_files WHERE sha256 = $1",
            row["source_sha256"], offset + 1, length,
        )
    if got is None:
        raise _errors(SourceMissing(f"The source file of resurrection {resurrection_id} is not stored."))
    part = bytes(got["part"] or b"")
    return JSONResponse({"offset": min(offset, got["size"]), "length": len(part), "file_size": got["size"],
                         "bytes": base64.b64encode(part).decode()})
