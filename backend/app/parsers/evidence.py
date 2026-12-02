"""
backend/app/parsers/evidence.py

Evidence behind a Detected or Assumed encoding, for the X-Ray callout
(spec 05 polish): how many non-ASCII bytes the record text contained, and the
first value (in file order, non-deleted first) that contains one.

The raw file is not kept, so the count is rebuilt from the resurrected table.
Every value round-trips exactly (spec 02), so for UTF-8 the source bytes > 0x7F
are the UTF-8 octets of the non-ASCII characters, and for a single-byte code
page each non-ASCII character was exactly one byte. Numeric, date and logical
fields are ASCII in the source and are not counted.
"""
from __future__ import annotations

import asyncpg

from .loader import _qi

NON_ASCII = r"[^\x01-\x7f]"
MAX_EXAMPLE_CHARS = 80


async def encoding_evidence(
    conn: asyncpg.Connection,
    table: str,
    fields: list[dict],
    encoding: str,
) -> dict | None:
    """Return {non_ascii_bytes, example}, or None if the table no longer exists."""
    exists = await conn.fetchval("SELECT to_regclass($1) IS NOT NULL", f"resurrected.{_qi(table)}")
    if not exists:
        return None
    text_cols = [f["column_name"] for f in fields if f.get("type") == "C" or f.get("fallback")]
    if not text_cols:
        return {"non_ascii_bytes": 0, "example": None}

    utf8 = encoding.lower().replace("-", "").replace("_", "") == "utf8"
    size = "octet_length" if utf8 else "char_length"
    per_col = [
        f"coalesce(sum({size}({_qi(c)}) - char_length(regexp_replace({_qi(c)}, $1, '', 'g'))), 0)"
        for c in text_cols
    ]
    total = await conn.fetchval(
        f"SELECT ({' + '.join(per_col)})::bigint FROM resurrected.{_qi(table)}", NON_ASCII
    )

    examples = " UNION ALL ".join(
        f"""(SELECT {_qi(c)}::text AS v, _lazarus_deleted AS d, _lazarus_row AS r
               FROM resurrected.{_qi(table)}
              WHERE {_qi(c)} ~ $1
              ORDER BY _lazarus_deleted, _lazarus_row
              LIMIT 1)"""
        for c in text_cols
    )
    example = await conn.fetchval(f"SELECT v FROM ({examples}) e ORDER BY d, r LIMIT 1", NON_ASCII)
    return {
        "non_ascii_bytes": int(total or 0),
        "example": example[:MAX_EXAMPLE_CHARS] if example else None,
    }
