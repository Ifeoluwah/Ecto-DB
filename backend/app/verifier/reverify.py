"""
backend/app/verifier/reverify.py

Tamper detection (spec 06 R5.1): re-parse the stored source file and compare
every cell, and the set of rows, with the CURRENT table read as
lazarus_readonly. Uploading a modified file would not fail (it is a different
file, loaded consistently), so the comparison is always source vs table.
"""
from __future__ import annotations

import datetime as _dt
from typing import Any

from ..tools.context import ToolContext
from ..tools.envelope import redact_cell, to_jsonable
from .proof import table_readback
from .source import Source

MAX_MISMATCHES = 20


def compare(src: Source, readback: list[dict]) -> tuple[int, list[dict[str, Any]]]:
    """(mismatch count, first MAX_MISMATCHES mismatches) between source records and table rows."""
    columns = [f.column_name for f in src.normalised.fields] + ["_lazarus_deleted"]
    table = {r["_lazarus_row"]: r for r in readback}
    source_rows = set()
    count = 0
    out: list[dict[str, Any]] = []

    def add(row: int, column: str, expected: Any, actual: Any) -> None:
        nonlocal count
        count += 1
        if len(out) < MAX_MISMATCHES:
            out.append({
                "_lazarus_row": row,
                "column": column,
                "expected": redact_cell(column, to_jsonable(expected)) if column != "*" else expected,
                "actual": redact_cell(column, to_jsonable(actual)) if column != "*" else actual,
            })

    for rec in src.normalised.records:
        row = rec["_lazarus_row"]
        source_rows.add(row)
        current = table.get(row)
        if current is None:
            add(row, "*", "present in source", "missing from table")
            continue
        for c in columns:
            if rec[c] != current[c]:
                add(row, c, rec[c], current[c])
    for row in sorted(set(table) - source_rows):
        add(row, "*", "absent from source", "extra row in table")
    return count, out


async def reverify(ctx: ToolContext, src: Source) -> dict[str, Any]:
    table = src.row["target_table"]
    names = [f.column_name for f in src.normalised.fields]
    readback = await table_readback(ctx, table, names)
    count, mismatches = compare(src, readback)
    ok = count == 0
    if not ok:
        first = mismatches[0]
        async with ctx.ingestor_pool.acquire() as conn:
            await conn.execute(
                "INSERT INTO lazarus_audit.security_events (event_type, severity, payload_snippet, blocked_reason) "
                "VALUES ('tamper_detected', 'warning', $1, $2)",
                f"resurrected.{table}: {count} mismatch(es) against source {src.row['source_sha256'][:16]}…; "
                f"first at _lazarus_row={first['_lazarus_row']} column={first['column']}",
                "Re-verify found the table no longer matches its stored source file",
            )
    return {
        "resurrection_id": str(src.row["id"]),
        "table": table,
        "ok": ok,
        "source_rows": len(src.normalised.records),
        "table_rows": len(readback),
        "compared_cells": len(src.normalised.records) * (len(names) + 1),
        "mismatch_count": count,
        "mismatches": mismatches,
        "checked_at": _dt.datetime.now(_dt.timezone.utc).isoformat(),
        "method": "stored source file re-parsed and compared cell by cell with the current table (lazarus_readonly)",
    }
