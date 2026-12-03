"""
backend/app/graveyard/router.py

GET /api/graveyard (spec 06 R6): every .dbf file directly in
sample-data/graveyard/, with its era (header last-update date), encoding and
source, record count, resurrection and certificate status, and what the real
tools (GDAL, pandas; default settings, the .dbf alone) did to it. Files are
read from disk; the only write is the real-tool result store
(lazarus_meta.real_tool_runs), shared with the Ghost Diff.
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
from ..tools.context import ToolContext
from ..verifier.realtools import LABEL, TOOLS, run_cached, worst_tool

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


def tool_totals(archives: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Per tool, in TOOLS order: values altered across the archives it read, and how many it failed on."""
    out = []
    for tool in TOOLS:
        runs = [t for a in archives for t in a["real_tools"] if t["tool"] == tool.id]
        ok = [t for t in runs if t["status"] == "ok"]
        out.append({
            "tool": tool.id, "name": tool.name, "short": tool.short,
            "status": "ok" if ok else "error",
            "total_altered": sum(t["total_altered"] for t in ok) if ok else None,
            "archives_read": len(ok),
            "archives_failed": len(runs) - len(ok),
        })
    return out


def headline(parsed: int, totals: list[dict[str, Any]], verified: int) -> str:
    if parsed == 0:
        return ("The graveyard is empty. Add real legacy .dbf files to sample-data/graveyard/ "
                "to see what standard tools do to them.")
    noun = "archive" if parsed == 1 else "archives"
    lazarus = "Lazarus: 0." if verified == parsed else f"Lazarus: 0 in the {verified} resurrected and verified so far."
    worst = worst_tool(totals)
    if worst is None:
        return f"Across {parsed} real {noun}, no standard tool could read them with default settings. {lazarus}"
    n = worst["total_altered"]
    if n == 0:
        return f"Across {parsed} real {noun}, standard tools with default settings altered no values. {lazarus}"
    failed = (f" It could not read {worst['archives_failed']} of them."
              if worst["archives_failed"] else "")
    return (f"Across {parsed} real {noun}, {worst['short']} (default settings) silently altered "
            f"{n:,} {'value' if n == 1 else 'values'}.{failed} {lazarus}")


def _tool_summary(t: dict[str, Any]) -> dict[str, Any]:
    return {k: t.get(k) for k in ("tool", "name", "short", "version", "status", "error", "total_altered")}


# File facts (header, encoding, real-tool results) per (path, size, mtime): a
# real archive can take most of a second to parse and normalise, and the Altar
# asks for these facts on every visit. Resurrection status is never cached.
_facts: dict[tuple[str, int, int], dict[str, Any]] = {}


async def entry(ctx: ToolContext, path: Path) -> dict[str, Any]:
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime_ns)
    facts = _facts.get(key)
    if facts is None:
        facts = await file_facts(ctx, path)
        for old in [k for k in _facts if k[0] == key[0]]:
            del _facts[old]  # the file changed: forget its old facts
        _facts[key] = facts
    if facts.get("error"):
        return dict(facts)
    found = await find_verified(ctx.readonly_pool, facts["sha256"])
    return {
        **facts,
        "resurrection_id": found["resurrection_id"] if found else None,
        "certificate_verified": bool(found),
    }


async def file_facts(ctx: ToolContext, path: Path) -> dict[str, Any]:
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
    results = [_tool_summary(t) for t in await run_cached(ctx, sha, path.name, data, parse, normalised)]
    worst = worst_tool(results)
    return {
        **item,
        "error": None,
        "era": header_date(parse),
        "encoding": parse.encoding,
        "encoding_source": parse.encoding_source,
        "record_count": parse.header["record_count"],
        "fields": len(parse.fields),
        "real_tools": results,
        "worst_tool": worst["tool"] if worst else None,
        "real_altered_total": worst["total_altered"] if worst else None,
    }


@router.get("/api/graveyard")
async def graveyard() -> JSONResponse:
    from ..tools.router import api_context
    ctx = api_context()
    entries = [await entry(ctx, p) for p in graveyard_files()]
    parsed = [e for e in entries if not e.get("error")]
    totals = tool_totals(parsed)
    worst = worst_tool(totals)
    verified = sum(1 for e in parsed if e["certificate_verified"])
    return JSONResponse({
        "label": LABEL,
        "directory": "sample-data/graveyard",
        "archives": entries,
        "parsed_count": len(parsed),
        "tool_totals": totals,
        "worst_tool": worst["tool"] if worst else None,
        "real_altered_total": worst["total_altered"] if worst else 0,
        "verified_count": verified,
        "headline": headline(len(parsed), totals, verified),
    })
