"""
backend/app/demo/router.py

POST /api/demo/resurrect?name=census

Resurrects an allowlisted sample file. If a resurrection of the same bytes
(same source SHA-256) already exists, its table is still present and its latest
certificate is verified, that resurrection is returned instead of creating a
new table. Rate-limited per client IP.
"""
from __future__ import annotations

import asyncio
import hashlib
import math

import asyncpg

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from ..config import settings
from ..parsers.pipeline import PipelineError, resurrect_bytes
from .ratelimit import RateLimiter

router = APIRouter()

# name -> file under settings.sample_data_dir. Nothing else can be requested.
DEMO_FILES = {
    "census": "tl_2019_us_county.dbf",
    "injection": "injection_fixture.dbf",
    "countries": "ne_10m_admin_0_countries.dbf",  # Natural Earth admin-0 countries
}

limiter = RateLimiter(settings.demo_rate_limit, settings.demo_rate_window_s)
_locks: dict[str, asyncio.Lock] = {name: asyncio.Lock() for name in DEMO_FILES}


GRAVEYARD_PREFIX = "graveyard:"


def demo_path(name: str):
    """The allowlisted file for a demo name, or None.

    Allowed: the fixed DEMO_FILES names, and "graveyard:<file>" for a .dbf that
    is listed directly in sample-data/graveyard/ (exact name, no paths).
    """
    if name in DEMO_FILES:
        return settings.sample_data_dir / DEMO_FILES[name]
    if name.startswith(GRAVEYARD_PREFIX):
        wanted = name[len(GRAVEYARD_PREFIX):]
        graveyard = settings.sample_data_dir / "graveyard"
        if not wanted or graveyard.is_dir() is False:
            return None
        for p in graveyard.iterdir():
            if p.name == wanted and p.is_file() and p.suffix.lower() == ".dbf":
                return p
    return None


# Facts for the Altar's sample chips, per (path, size, mtime): read from each file by the
# Lazarus parser, never written by hand, so a chip can only show what the file holds.
_sample_facts: dict[tuple[str, int, int], dict] = {}


def _read_sample_facts(path) -> dict:
    from ..parsers.dbf import ParseError, UnsupportedDialectError, parse_dbf
    try:
        parse = parse_dbf(path.read_bytes())
    except (ParseError, UnsupportedDialectError, ValueError, OSError) as exc:
        return {"error": f"{type(exc).__name__}: {exc}"[:200]}
    return {
        "error": None,
        "record_count": parse.header["record_count"],  # Header-Extracted
        "encoding": parse.encoding,
        "encoding_source": parse.encoding_source,
        "fields": len(parse.fields),
    }


async def sample_facts(path) -> dict:
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime_ns)
    facts = _sample_facts.get(key)
    if facts is None:
        facts = await asyncio.to_thread(_read_sample_facts, path)
        for old in [k for k in _sample_facts if k[0] == key[0]]:
            del _sample_facts[old]
        _sample_facts[key] = facts
    return facts


@router.get("/api/demo/samples")
async def demo_samples() -> JSONResponse:
    """Every sample the Altar offers (the allowlist, then the graveyard), with facts read from the file."""
    out = []
    names = list(DEMO_FILES)
    graveyard = settings.sample_data_dir / "graveyard"
    if graveyard.is_dir():
        names += sorted((GRAVEYARD_PREFIX + p.name for p in graveyard.iterdir()
                         if p.is_file() and p.suffix.lower() == ".dbf"), key=str.lower)
    for name in names:
        path = demo_path(name)
        if path is None or not path.is_file():
            continue
        out.append({"name": name, "filename": path.name, **(await sample_facts(path))})
    return JSONResponse({"samples": out})


def client_key(request: Request) -> str:
    if settings.trust_forwarded_for:
        forwarded = request.headers.get("x-forwarded-for", "")
        first = forwarded.split(",")[0].strip()
        if first:
            return first
    return request.client.host if request.client else "unknown"


async def find_verified(readonly_pool, sha: str, project_id: str | None = None) -> dict | None:
    """The newest verified resurrection of these bytes whose table still exists.

    Within one project (spec 10), or among single files when project_id is None:
    a project's file never answers for a single upload, and vice versa.
    """
    async with readonly_pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT r.id, r.target_table, r.encoding, r.encoding_source, r.created_at,
                   c.id AS certificate_id, c.loaded_record_count,
                   c.normalised_table_checksum, c.property_test_example_count
              FROM lazarus_meta.resurrections r
              JOIN information_schema.tables t
                ON t.table_schema = 'resurrected' AND t.table_name = r.target_table
              JOIN LATERAL (
                    SELECT * FROM lazarus_audit.resurrection_certificates c
                     WHERE c.target_table = r.target_table AND c.source_sha256 = r.source_sha256
                     ORDER BY c.seq DESC LIMIT 1
              ) c ON true
             WHERE r.source_sha256 = $1 AND c.round_trip_verified
               AND r.project_id IS NOT DISTINCT FROM $2
             ORDER BY r.created_at DESC
             LIMIT 1
            """,
            sha, project_id,
        )
    if row is None:
        return None
    return {
        "resurrection_id": str(row["id"]),
        "created_at": row["created_at"].isoformat(),
        "table_name": row["target_table"],
        "row_count": row["loaded_record_count"],
        "encoding": row["encoding"],
        "encoding_source": row["encoding_source"],
        "warnings": [],
        # Only certificates with round_trip_verified are reused, and that flag
        # is recorded only when all three checks passed.
        "verification": {
            "record_count_ok": True,
            "checksum_ok": True,
            "round_trip_ok": True,
            "round_trip_verified": True,
            "table_checksum": row["normalised_table_checksum"],
        },
        "certificate_id": str(row["certificate_id"]),
        "property_tests": {"example_count": row["property_test_example_count"]},
    }


@router.post("/api/demo/rewrite-history")
async def rewrite_history(request: Request) -> JSONResponse:
    """Try to UPDATE the latest certificate row as lazarus_ingestor and report Postgres's refusal.

    Runs inside a transaction that is always rolled back, so even an
    unexpected success would change nothing. The attempt is logged.
    """
    retry = limiter.check(client_key(request))
    if retry is not None:
        raise HTTPException(status_code=429, detail="Too many demo requests; try again shortly.",
                            headers={"Retry-After": str(max(1, math.ceil(retry)))})
    from ..db import pools
    async with pools.readonly_pool.acquire() as conn:
        seq = await conn.fetchval("SELECT max(seq) FROM lazarus_audit.resurrection_certificates")
    if seq is None:
        raise HTTPException(status_code=409, detail="No certificate rows yet; resurrect a file first")
    sql = ("UPDATE lazarus_audit.resurrection_certificates "
           "SET loaded_record_count = loaded_record_count WHERE seq = $1")
    refused, sqlstate, message = False, None, "UPDATE was not refused (it was rolled back regardless)"
    async with pools.ingestor_pool.acquire() as conn:
        tr = conn.transaction()
        await tr.start()
        try:
            await conn.execute(sql, seq)
        except asyncpg.PostgresError as exc:
            refused, sqlstate, message = True, exc.sqlstate, str(exc)
        finally:
            await tr.rollback()
        await conn.execute(
            "INSERT INTO lazarus_audit.security_events (event_type, severity, payload_snippet, blocked_reason) "
            "VALUES ('audit_rewrite_attempt', 'info', $1, $2)",
            f"demo: UPDATE resurrection_certificates seq={seq} as lazarus_ingestor",
            f"{'Refused' if refused else 'Not refused (rolled back)'}: {message}"[:500],
        )
    return JSONResponse({
        "attempted": sql.replace("$1", str(seq)),
        "role": "lazarus_ingestor",
        "table": "lazarus_audit.resurrection_certificates",
        "seq": seq,
        "refused": refused,
        "sqlstate": sqlstate,
        "message": message,
        "note": "The append-only, hash-chained audit log refuses updates; this attempt was logged to security_events.",
    })


@router.post("/api/demo/resurrect")
async def demo_resurrect(request: Request, name: str = Query(...)) -> JSONResponse:
    retry = limiter.check(client_key(request))
    if retry is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many demo requests; try again shortly.",
            headers={"Retry-After": str(max(1, math.ceil(retry)))},
        )
    path = demo_path(name)
    if path is None:
        raise HTTPException(status_code=404, detail=f"Unknown demo file {name!r}")
    filename = path.name
    try:
        data = path.read_bytes()
    except OSError:
        raise HTTPException(status_code=404, detail=f"Demo file {filename} is not available") from None

    from ..db import pools
    sha = hashlib.sha256(data).hexdigest()
    async with _locks.setdefault(name, asyncio.Lock()):  # two first visits must not both create a table
        found = await find_verified(pools.readonly_pool, sha)
        if found is not None:
            return JSONResponse({**found, "reused": True})
        try:
            body = await resurrect_bytes(data, filename, None, pools.ingestor_pool, pools.readonly_pool)
        except PipelineError as exc:
            if exc.reasons:
                return JSONResponse(status_code=exc.status,
                                    content={"detail": exc.detail, "refused": True, "reasons": exc.reasons})
            raise HTTPException(status_code=exc.status, detail=exc.detail) from None
    body["resurrection_id"] = str(body["resurrection_id"])
    body["certificate_id"] = str(body["certificate_id"]) if body["certificate_id"] else None
    return JSONResponse({**body, "reused": False})
