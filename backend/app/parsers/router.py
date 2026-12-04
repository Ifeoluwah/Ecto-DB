"""
backend/app/parsers/router.py

REST API for the DBF resurrection pipeline.

POST /api/resurrect         — parse, normalise, load, verify
GET  /api/resurrections     — list all resurrections (no raw_header_bytes)
GET  /api/resurrections/{id} — single resurrection (raw_header_bytes base64-encoded)
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse

from ..meta.testruns import is_test_run
from .evidence import encoding_evidence
from ..ingest.limits import CPG_MAX_BYTES, DBT_MAX_BYTES
from .pipeline import MAX_UPLOAD_BYTES, PipelineError, resurrect_bytes  # noqa: F401

logger = logging.getLogger(__name__)

router = APIRouter()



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
    cpg: UploadFile | None = File(default=None),
    dbt: UploadFile | None = File(default=None),
    force: bool = False,
) -> JSONResponse:
    ingestor_pool, readonly_pool = _get_pools()
    data = await file.read(MAX_UPLOAD_BYTES + 1)  # never buffer more than the limit
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File exceeds 50 MB limit")
    sidecar = None
    if cpg is not None:
        # One byte past the .cpg limit, so an oversized sidecar is refused by size, never buffered whole.
        sidecar = (cpg.filename or "upload.cpg", await cpg.read(CPG_MAX_BYTES + 1))
    memo = None
    if dbt is not None:
        memo = (dbt.filename or "upload.dbt", await dbt.read(DBT_MAX_BYTES + 1))
    # Idempotent uploads (spec 06 R1.3): the same bytes with a verified
    # resurrection are returned as-is unless force=true. An explicit encoding
    # override (or a .cpg, spec 11) is a different request, so it always resurrects.
    if not force and not encoding and sidecar is None and memo is None:
        from ..demo.router import find_verified
        found = await find_verified(readonly_pool, hashlib.sha256(data).hexdigest())
        if found is not None:
            return JSONResponse(content={**found, "already_resurrected": True}, status_code=200)
    try:
        body = await resurrect_bytes(
            data, file.filename or "upload.dbf", encoding, ingestor_pool, readonly_pool, cpg=sidecar, dbt=memo
        )
    except PipelineError as exc:
        if exc.reasons:
            # Same status and detail as before, plus the list of reasons for the refusal card.
            return JSONResponse(
                status_code=exc.status,
                content={"detail": exc.detail, "refused": True, "reasons": exc.reasons},
            )
        raise HTTPException(status_code=exc.status, detail=exc.detail) from None
    return JSONResponse(content={**body, "already_resurrected": False}, status_code=200)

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
             WHERE project_id IS NULL  -- single files; project files are listed by their project (spec 10)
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
            "is_test_run": is_test_run(row["source_filename"]),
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
                   raw_header_bytes, created_at, project_id, sidecars, provenance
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

    # Latest Resurrection Certificate for this table and these bytes, so the
    # X-Ray can show the real verification result (read-only).
    async with readonly_pool.acquire() as conn:
        cert = await conn.fetchrow(
            """
            SELECT id, header_record_count, loaded_record_count,
                   normalised_table_checksum, round_trip_verified,
                   property_test_example_count
              FROM lazarus_audit.resurrection_certificates
             WHERE target_table = $1
             ORDER BY (source_sha256 = $2) DESC, seq DESC
             LIMIT 1
            """,
            row["target_table"], row["source_sha256"],
        )
    certificate = None
    if cert is not None:
        certificate = {
            "certificate_id": str(cert["id"]),
            "header_record_count": cert["header_record_count"],
            "loaded_record_count": cert["loaded_record_count"],
            "normalised_table_checksum": cert["normalised_table_checksum"],
            "round_trip_verified": cert["round_trip_verified"],
            "property_test_example_count": cert["property_test_example_count"],
        }

    # The table's actual Postgres column types (null if the table was dropped).
    async with readonly_pool.acquire() as conn:
        col_rows = await conn.fetch(
            """
            SELECT column_name, data_type FROM information_schema.columns
             WHERE table_schema = 'resurrected' AND table_name = $1
             ORDER BY ordinal_position
            """,
            row["target_table"],
        )
    columns = [{"name": c["column_name"], "data_type": c["data_type"].upper()} for c in col_rows] or None

    return JSONResponse(content={
        "certificate": certificate,
        "columns": columns,
        "id": str(row["id"]),
        "project_id": row["project_id"],  # spec 10; null for a single file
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
        # Spec 11: sidecars kept with the source (SHA-256 each) and where the bytes came from.
        "sidecars": _json(row["sidecars"]) or [],
        "provenance": _json(row["provenance"]),
    })


def _json(value):
    return json.loads(value) if isinstance(value, str) else value
