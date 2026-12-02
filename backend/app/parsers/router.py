"""
backend/app/parsers/router.py

REST API for the DBF resurrection pipeline.

POST /api/resurrect         — parse, normalise, load, verify
GET  /api/resurrections     — list all resurrections (no raw_header_bytes)
GET  /api/resurrections/{id} — single resurrection (raw_header_bytes base64-encoded)
"""
from __future__ import annotations

import base64
import json
import logging
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse

from .dbf import MemoFieldError, ParseError, parse_dbf
from .evidence import encoding_evidence
from .loader import load
from .normalise import normalise
from ..verifier.verify import verify

logger = logging.getLogger(__name__)

router = APIRouter()

MAX_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MB


def _get_pools():
    """Fetch connection pools lazily (they are created in lifespan)."""
    from ..db.pools import ingestor_pool, readonly_pool
    return ingestor_pool, readonly_pool


# ---------------------------------------------------------------------------
# POST /api/resurrect
# ---------------------------------------------------------------------------

@router.post("/api/resurrect")
async def resurrect(
    file: UploadFile = File(...),
    encoding: str | None = Form(default=None),
) -> JSONResponse:
    ingestor_pool, readonly_pool = _get_pools()
    data = await file.read()

    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File exceeds 50 MB limit")

    # Parse
    try:
        parse_result = parse_dbf(data, encoding_override=encoding or None)
    except MemoFieldError as exc:
        raise HTTPException(status_code=422, detail=f"MemoFieldError: {exc}") from None
    except (ParseError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None

    # Normalise
    try:
        normalised = normalise(parse_result)
    except (ParseError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None

    # Load
    try:
        load_result = await load(
            normalised, parse_result, file.filename or "upload.dbf", data, ingestor_pool
        )
    except Exception as exc:
        logger.exception("Load failed")
        raise HTTPException(status_code=500, detail=f"Load error: {exc}") from None

    # Verify
    try:
        result = await verify(
            load_result, parse_result, normalised, ingestor_pool, readonly_pool
        )
    except Exception as exc:
        logger.exception("Verify failed")
        raise HTTPException(status_code=500, detail=f"Verify error: {exc}") from None

    # Serialise fields
    fields_out = [
        {
            "name": nf.name,
            "column_name": nf.column_name,
            "type": nf.type,
            "length": nf.length,
            "decimal_count": nf.decimal_count,
            "fallback": nf.fallback,
        }
        for nf in normalised.fields
    ]

    byte_map_out = [
        {
            "offset": s.offset,
            "length": s.length,
            "name": s.name,
            "value_repr": s.value_repr,
        }
        for s in parse_result.byte_map
    ]

    body: dict[str, Any] = {
        "resurrection_id": load_result.resurrection_id,
        "table_name": load_result.table_name,
        "row_count": load_result.row_count_loaded,
        "encoding": parse_result.encoding,
        "encoding_source": parse_result.encoding_source,
        "fields": fields_out,
        "byte_map": byte_map_out,
        "warnings": parse_result.warnings,
        "verification": {
            "record_count_ok": result.record_count_ok,
            "checksum_ok": result.checksum_ok,
            "round_trip_ok": result.round_trip_ok,
            "round_trip_verified": (
                result.record_count_ok and result.checksum_ok and result.round_trip_ok
            ),
            "source_checksum": result.source_checksum,
            "table_checksum": result.table_checksum,
            "verification_detail": result.verification_detail,
        },
        "certificate_id": result.certificate_id,
        "property_tests": {
            "example_count": result.pbt_examples,
            "profile": result.pbt_profile,
            "last_run": result.pbt_last_run,
        },
    }
    return JSONResponse(content=body, status_code=200)


# ---------------------------------------------------------------------------
# GET /api/resurrections
# ---------------------------------------------------------------------------

@router.get("/api/resurrections")
async def list_resurrections() -> JSONResponse:
    _, readonly_pool = _get_pools()
    async with readonly_pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT id, source_filename, source_sha256, target_table,
                   encoding, encoding_source, byte_map, field_list,
                   created_at
              FROM lazarus_meta.resurrections
             ORDER BY created_at DESC
            """
        )
    result = []
    for row in rows:
        result.append({
            "id": str(row["id"]),
            "source_filename": row["source_filename"],
            "source_sha256": row["source_sha256"],
            "target_table": row["target_table"],
            "encoding": row["encoding"],
            "encoding_source": row["encoding_source"],
            "byte_map": row["byte_map"],
            "field_list": row["field_list"],
            "created_at": row["created_at"].isoformat(),
        })
    return JSONResponse(content=result)


# ---------------------------------------------------------------------------
# GET /api/resurrections/{resurrection_id}
# ---------------------------------------------------------------------------

@router.get("/api/resurrections/{resurrection_id}")
async def get_resurrection(resurrection_id: str) -> JSONResponse:
    _, readonly_pool = _get_pools()
    async with readonly_pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT id, source_filename, source_sha256, target_table,
                   encoding, encoding_source, byte_map, field_list,
                   raw_header_bytes, created_at
              FROM lazarus_meta.resurrections
             WHERE id = $1::uuid
            """,
            resurrection_id,
        )
    if row is None:
        raise HTTPException(status_code=404, detail="Resurrection not found")

    # Evidence for the X-Ray encoding callout, only when the encoding was not
    # declared by the header (Detected or Assumed).
    evidence = None
    if row["encoding_source"] in ("Detected", "Assumed"):
        fields = row["field_list"]
        fields = json.loads(fields) if isinstance(fields, str) else fields
        async with readonly_pool.acquire() as conn:
            evidence = await encoding_evidence(conn, row["target_table"], fields, row["encoding"])

    return JSONResponse(content={
        "id": str(row["id"]),
        "source_filename": row["source_filename"],
        "source_sha256": row["source_sha256"],
        "target_table": row["target_table"],
        "encoding": row["encoding"],
        "encoding_source": row["encoding_source"],
        "byte_map": row["byte_map"],
        "field_list": row["field_list"],
        "raw_header_bytes": base64.b64encode(row["raw_header_bytes"]).decode(),
        "encoding_evidence": evidence,
        "created_at": row["created_at"].isoformat(),
    })
