"""
backend/app/verifier/ghost.py

Ghost Diff rows (spec 06 R4.1): for sample records, each field's raw bytes and
raw decoded string from the stored source next to the typed value read back
from Postgres as lazarus_readonly, with chips naming each change. All legacy
values are PII-redacted; raw bytes of a field containing PII are withheld.
Each field also carries what the real tools (GDAL, pandas) returned when they
altered it, and each record which tools left it out, from the same stored
real-tool results as the Ghost Diff hero.
"""
from __future__ import annotations

from typing import Any

from ..parsers.loader import _qi
from ..privacy.pii import redact_sample
from ..tools.context import ToolContext
from ..tools.envelope import NOTICE, redact_cell, to_jsonable
from .realtools import cell_index
from .source import Source

MAX_LIMIT = 20
PG_TYPE = {"C": "TEXT", "N": "NUMERIC", "F": "NUMERIC", "D": "DATE", "L": "BOOLEAN", "M": "TEXT"}


def chips(ftype: str, fallback: bool, raw_text: str, value: Any, encoding: str, encoding_source: str) -> list[str]:
    out: list[str] = []
    stripped = raw_text.rstrip(" \x00")
    if fallback:
        out.append("kept as text (fallback)")
        if stripped != raw_text:
            out.append("padding removed")
        return out
    if ftype == "C":
        if stripped != raw_text:
            out.append("padding removed")
        if isinstance(value, str) and any(ord(ch) > 127 for ch in value):
            label = encoding.upper() if encoding.lower().replace("-", "") == "utf8" else encoding
            out.append(f"detected {label}" if encoding_source == "Detected" else f"decoded as {label}")
        if value == "":
            out.append("blank → empty text")
    elif ftype in ("N", "F"):
        if value is None:
            out.append("blank → NULL")
        else:
            out.append("Decimal")
            if raw_text.strip() != raw_text:
                out.append("padding removed")
    elif ftype == "D":
        out.append("blank → NULL" if value is None else "YYYYMMDD → date")
    elif ftype == "L":
        out.append(f"{raw_text.strip() or 'blank'} → NULL" if value is None else f"{raw_text} → boolean")
    elif ftype == "M":
        out.append("no memo → NULL" if value is None else "memo text from .dbt")
    return out


async def ghost_rows(ctx: ToolContext, src: Source, start_row: int, limit: int) -> dict[str, Any]:
    limit = max(1, min(int(limit), MAX_LIMIT))
    total = len(src.normalised.records)
    start_row = max(1, min(int(start_row), max(1, total)))
    end_row = start_row + limit - 1
    fields = src.normalised.fields
    table = src.row["target_table"]
    cols = ", ".join(_qi(f.column_name) for f in fields)
    async with ctx.readonly_pool.acquire() as conn:
        rows = await conn.fetch(
            f"SELECT {cols}, _lazarus_row, _lazarus_deleted FROM resurrected.{_qi(table)} "
            "WHERE _lazarus_row BETWEEN $1 AND $2 ORDER BY _lazarus_row",
            start_row, end_row,
        )
    by_row = {r["_lazarus_row"]: r for r in rows}
    encoding, source = src.row["encoding"], src.row["encoding_source"]
    index = await cell_index(ctx, src)

    records = []
    for i in range(start_row - 1, min(end_row, total)):
        rec = src.normalised.records[i]
        raw = src.parse.raw_records[i]
        db = by_row.get(rec["_lazarus_row"])
        out_fields = []
        for f in fields:
            raw_bytes = raw[f.name]
            raw_text = raw_bytes.decode(encoding, errors="replace")
            shown_raw, findings = redact_sample(f.name, raw_text, numeric=f.type in ("N", "F"))
            typed = db[f.column_name] if db is not None else None
            out_fields.append({
                "field": f.name,
                "column": f.column_name,
                "type": f.type,
                "pg_type": "TEXT" if f.fallback else PG_TYPE.get(f.type, "TEXT"),
                "raw_hex": None if findings else raw_bytes.hex(" ").upper(),
                "raw_text": shown_raw,
                "typed": redact_cell(f.column_name, typed, f.type),
                "typed_is_null": typed is None,
                "chips": chips(f.type, f.fallback, raw_text, typed, encoding, source),
                "pii_withheld": bool(findings),
                # What each real tool returned for this cell, when it differs from Lazarus (redacted).
                "real": index.cells.get((rec["_lazarus_row"], f.column_name), []),
            })
        records.append({
            "row": rec["_lazarus_row"],
            "deleted": rec["_lazarus_deleted"],
            "deletion_flag": "*" if rec["_lazarus_deleted"] else " ",
            "in_table": db is not None,
            # Tools whose output left this record out (every field of it is lost there).
            "real_missing": index.missing.get(rec["_lazarus_row"], []),
            "fields": out_fields,
        })
    return {
        "resurrection_id": str(src.row["id"]),
        "encoding": encoding,
        "encoding_source": source,
        "total_records": total,
        "start_row": start_row,
        "records": records,
        "notice": NOTICE,
    }
