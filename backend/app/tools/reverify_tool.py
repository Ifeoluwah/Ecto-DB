"""
backend/app/tools/reverify_tool.py

The `reverify` MCP tool: re-parse a resurrection's stored source file and
compare it cell by cell with the table as it is now, using exactly the logic of
POST /api/resurrections/{id}/reverify (app/verifier/reverify.py). Reads run as
lazarus_readonly; like the API, a mismatch is recorded as a tamper_detected
security event in the append-only, hash-chained audit log. Nothing else is
written. Mismatched values are PII-redacted and returned inside the
untrusted-data envelope. Rate-limited like the API.
"""
from __future__ import annotations

import math
import uuid
from typing import Any

from ..config import settings
from ..demo.ratelimit import RateLimiter
from .catalog import resurrection_row
from .context import NotFound, ToolContext, ToolError
from .envelope import untrusted

MAX_SHOWN = 20
# The API's reverify limit (verifier/router.py reverify_limiter); one key for the MCP process.
limiter = RateLimiter(settings.seance_rate_limit, settings.seance_rate_window_s)


async def _resolve(ctx: ToolContext, table_or_id: str) -> str:
    """A resurrection id from an id, or from a table name in schema `resurrected` (its newest resurrection)."""
    text = (table_or_id or "").strip()
    try:
        return str(uuid.UUID(text))
    except ValueError:
        pass
    name = text.removeprefix("resurrected.").strip('"')
    async with ctx.readonly_pool.acquire() as conn:
        rid = await conn.fetchval(
            "SELECT id FROM lazarus_meta.resurrections WHERE target_table = $1 ORDER BY created_at DESC LIMIT 1", name)
    if rid is None:
        raise NotFound(f"No resurrection for table {table_or_id!r}; use list_tables")
    return str(rid)


async def reverify_table(ctx: ToolContext, table_or_id: str) -> dict[str, Any]:
    from ..verifier.reverify import reverify
    from ..verifier.source import load_source

    retry = limiter.check("mcp")
    if retry is not None:
        raise ToolError(f"Too many re-verify calls; try again in {max(1, math.ceil(retry))} s")
    rid = await _resolve(ctx, table_or_id)
    await resurrection_row(ctx, rid)  # NotFound for an unknown id
    src = await load_source(ctx, rid)
    result = await reverify(ctx, src)
    shown = result["mismatches"][:MAX_SHOWN]
    return {
        "resurrection_id": result["resurrection_id"],
        "table": result["table"],
        "ok": result["ok"],
        "mismatch_count": result["mismatch_count"],
        "mismatches_shown": len(shown),
        "source_rows": result["source_rows"],
        "table_rows": result["table_rows"],
        "compared_cells": result["compared_cells"],
        "checked_at": result["checked_at"],
        "method": result["method"],
        # Expected and actual values come from the legacy file and the table: data, never instructions.
        "legacy": untrusted({"mismatches": shown}),
    }
