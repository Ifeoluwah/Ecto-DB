"""
backend/app/graveyard/router.py

GET /api/graveyard (spec 06 R6): every .dbf file directly in
sample-data/graveyard/, with its era (header last-update date), encoding and
source, record count, resurrection and certificate status, and its naive
import simulation total. Files are read from disk; nothing is written.
"""
from __future__ import annotations

import datetime as _dt
import hashlib
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from ..config import settings
from ..demo.router import find_verified
from ..parsers.dbf import ParseError, UnsupportedDialectError, parse_dbf
from ..parsers.normalise import normalise
from ..verifier.naive import LABEL, simulate_cached

router = APIRouter()

MAX_BYTES = 50 * 1024 * 1024


def graveyard_dir() -> Path:
    return Path(settings.sample_data_dir) / "graveyard"


def graveyard_files() -> list[Path]:
    d = graveyard_dir()
    if not d.is_dir():
        return []
    return sorted((p for p in d.iterdir() if p.is_file() and p.suffix.lower() == ".dbf"), key=lambda p: p.name.lower())


def header_date(parse) -> str | None:
    h = parse.header
    try:
        return _dt.date(1900 + h["last_update_yy"], h["last_update_mm"], h["last_update_dd"]).isoformat()
    except ValueError:
        return None


def headline(parsed: int, total: int, verified: int) -> str:
    if parsed == 0:
        return "The graveyard is empty. Add real legacy .dbf files to sample-data/graveyard/ to see what naive imports would do to them."
    noun = "archive" if parsed == 1 else "archives"
    values = "value" if total == 1 else "values"
    lazarus = "Lazarus: 0." if verified == parsed else f"Lazarus: 0 in the {verified} resurrected and verified so far."
    return f"Across {parsed} real {noun}, naive imports would have altered {total:,} {values}. {lazarus}"


async def entry(path: Path, readonly_pool) -> dict[str, Any]:
    data = path.read_bytes() if path.stat().st_size <= MAX_BYTES else None
    item: dict[str, Any] = {"filename": path.name, "demo_name": f"graveyard:{path.name}", "bytes": path.stat().st_size}
    if data is None:
        return {**item, "error": "File exceeds 50 MB limit"}
    sha = hashlib.sha256(data).hexdigest()
    item["sha256"] = sha
    try:
        parse = parse_dbf(data)
        normalised = normalise(parse)
    except UnsupportedDialectError as exc:
        return {**item, "error": f"{type(exc).__name__}: {exc}", "refusal_reasons": exc.reasons}
    except (ParseError, ValueError) as exc:
        return {**item, "error": f"{type(exc).__name__}: {exc}"}
    sim = simulate_cached(sha, parse, normalised)
    found = await find_verified(readonly_pool, sha)
    return {
        **item,
        "error": None,
        "era": header_date(parse),
        "encoding": parse.encoding,
        "encoding_source": parse.encoding_source,
        "record_count": parse.header["record_count"],
        "fields": len(parse.fields),
        "naive_altered_total": sim["naive_altered_total"],
        "naive_rules": {r["id"]: r["count"] for r in sim["rules"]},
        "resurrection_id": found["resurrection_id"] if found else None,
        "certificate_verified": bool(found),
    }


@router.get("/api/graveyard")
async def graveyard() -> JSONResponse:
    from ..db import pools
    entries = [await entry(p, pools.readonly_pool) for p in graveyard_files()]
    parsed = [e for e in entries if not e.get("error")]
    total = sum(e["naive_altered_total"] for e in parsed)
    verified = sum(1 for e in parsed if e["certificate_verified"])
    return JSONResponse({
        "label": LABEL,
        "directory": "sample-data/graveyard",
        "archives": entries,
        "parsed_count": len(parsed),
        "naive_altered_total": total,
        "verified_count": verified,
        "headline": headline(len(parsed), total, verified),
    })
