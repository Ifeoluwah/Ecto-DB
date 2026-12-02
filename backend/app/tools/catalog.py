"""
backend/app/tools/catalog.py

Read-only catalog tools: list_tables, read_certificate, inspect_hex_headers.
"""
from __future__ import annotations

import uuid
from typing import Any

from .context import NotFound, ToolContext


async def resurrection_row(ctx: ToolContext, resurrection_id: str) -> Any:
    """The lazarus_meta.resurrections row, or NotFound for unknown or malformed ids."""
    try:
        rid = uuid.UUID(str(resurrection_id).strip())
    except ValueError:
        raise NotFound(f"Resurrection {resurrection_id!r} not found") from None
    async with ctx.readonly_pool.acquire() as conn:
        row = await conn.fetchrow(
            "SELECT * FROM lazarus_meta.resurrections WHERE id = $1", rid
        )
    if row is None:
        raise NotFound(f"Resurrection {resurrection_id!r} not found")
    return row
