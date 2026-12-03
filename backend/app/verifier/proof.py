"""
backend/app/verifier/proof.py

Column-level proof (spec 06 R2): for each data column, the re-parsed source
and the table read back as lazarus_readonly are compared on non-null count,
null count, distinct count, numeric sum (Decimal, N/F columns only) and a
per-column SHA-256 of normalised values. The three verification checks are
re-run against the stored source with the verifier's own functions.
"""
from __future__ import annotations

import datetime
import decimal
import hashlib
import json
from typing import Any

from ..parsers.loader import _qi
from ..tools.catalog import CHAIN_NOTE, read_certificate
from ..tools.context import NotFound, ToolContext
from .source import Source, load_source
from .verify import canonical_checksum, check_results, round_trip_check

METRICS = ["non_null", "null", "distinct", "sum", "sha256"]


def _json_default(o: Any) -> Any:
    # Same rules as canonical_checksum.
    if isinstance(o, decimal.Decimal):
        return str(o)
    if isinstance(o, (datetime.date, datetime.datetime)):
        return o.isoformat()
    raise TypeError(f"not serialisable: {type(o)}")


def column_sha256(values: list[Any]) -> str:
    """SHA-256 of a column's normalised values in _lazarus_row order."""
    payload = json.dumps(values, default=_json_default, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _summable(field) -> bool:
    return field.type in ("N", "F") and not field.fallback


def source_metrics(values: list[Any], summable: bool) -> dict[str, Any]:
    present = [v for v in values if v is not None]
    total = None
    if summable:
        with decimal.localcontext() as c:
            c.prec = 1000  # exact for any realistic DBF column
            total = sum(present, decimal.Decimal(0))
    return {
        "non_null": len(present),
        "null": len(values) - len(present),
        "distinct": len(set(present)),
        "sum": total,
        "sha256": column_sha256(values),
    }


async def table_readback(ctx: ToolContext, table: str, columns: list[str]) -> list[dict]:
    cols = ", ".join(_qi(c) for c in columns)
    async with ctx.readonly_pool.acquire() as conn:
        rows = await conn.fetch(
            f"SELECT {cols}, _lazarus_row, _lazarus_deleted FROM resurrected.{_qi(table)} ORDER BY _lazarus_row"
        )
    return [dict(r) for r in rows]


async def table_aggregates(ctx: ToolContext, table: str, fields) -> dict[str, dict[str, Any]]:
    parts = []
    for i, f in enumerate(fields):
        c = _qi(f.column_name)
        parts += [f"count({c}) AS nn{i}", f"count(*) - count({c}) AS nu{i}", f"count(DISTINCT {c}) AS di{i}"]
        if _summable(f):
            parts.append(f"sum({c}) AS su{i}")
    async with ctx.readonly_pool.acquire() as conn:
        row = await conn.fetchrow(f"SELECT {', '.join(parts)} FROM resurrected.{_qi(table)}")
    return {
        f.column_name: {
            "non_null": row[f"nn{i}"],
            "null": row[f"nu{i}"],
            "distinct": row[f"di{i}"],
            "sum": (row[f"su{i}"] if row[f"su{i}"] is not None else decimal.Decimal(0)) if _summable(f) else None,
        }
        for i, f in enumerate(fields)
    }


def _show(v: Any) -> Any:
    return str(v) if isinstance(v, decimal.Decimal) else v


async def column_proof(ctx: ToolContext, src: Source) -> dict[str, Any]:
    table = src.row["target_table"]
    fields = src.normalised.fields
    names = [f.column_name for f in fields]
    readback = await table_readback(ctx, table, names)
    aggregates = await table_aggregates(ctx, table, fields)

    columns = []
    for f in fields:
        source_values = [r[f.column_name] for r in src.normalised.records]
        table_values = [r[f.column_name] for r in readback]
        s = source_metrics(source_values, _summable(f))
        t = {**aggregates[f.column_name], "sha256": column_sha256(table_values)}
        checks = {}
        for m in METRICS:
            if m == "sum" and not _summable(f):
                checks[m] = None  # not applicable
            else:
                checks[m] = s[m] == t[m]
        columns.append({
            "column": f.column_name,
            "field": f.name,
            "type": f.type,
            "fallback": f.fallback,
            "source": {m: _show(s[m]) for m in METRICS},
            "table": {m: _show(t[m]) for m in METRICS},
            "match": checks,
            "all_match": all(v is not False for v in checks.values()),
        })

    header_count = src.parse.header["record_count"]
    source_checksum = canonical_checksum(src.normalised.records, names)
    table_checksum = canonical_checksum(readback, names)
    rt_ok, rt_detail = round_trip_check(src.parse, src.normalised, names)
    checks = {
        "record_count_ok": header_count == len(readback),
        "checksum_ok": source_checksum == table_checksum,
        "round_trip_ok": rt_ok,
    }
    return {
        "resurrection_id": str(src.row["id"]),
        "table": table,
        "source_sha256": src.row["source_sha256"],
        "header_record_count": header_count,
        "table_record_count": len(readback),
        "source_checksum": source_checksum,
        "table_checksum": table_checksum,
        "checks": checks,
        "check_results": check_results(
            header_count=header_count, loaded_count=len(readback),
            source_checksum=source_checksum, table_checksum=table_checksum,
            source_records=src.normalised.records, table_records=readback, column_names=names,
            round_trip_ok=rt_ok, round_trip_detail=rt_detail,
        ),
        "round_trip_detail": rt_detail or None,
        "metrics": METRICS,
        "columns": columns,
        "all_match": all(checks.values()) and all(c["all_match"] for c in columns),
        "checked": "re-checked now: stored source file vs current table, read as lazarus_readonly",
    }


async def proof_for(ctx: ToolContext, resurrection_id: str) -> dict[str, Any]:
    src = await load_source(ctx, resurrection_id)
    result = await column_proof(ctx, src)
    try:
        cert = await read_certificate(ctx, resurrection_id)
        result["certificate"] = cert["certificate"]
        result["audit_chain"] = cert["audit_chain"]
    except NotFound:
        # No certificate for this table (e.g. a tampered demo copy); the chain is still checked.
        result["certificate"] = None
        async with ctx.readonly_pool.acquire() as conn:
            broken_at = await conn.fetchval("SELECT lazarus_audit.verify_chain('resurrection_certificates')")
        result["audit_chain"] = {"table": "lazarus_audit.resurrection_certificates", "chain_intact": broken_at is None,
                                 "first_broken_seq": broken_at, "note": CHAIN_NOTE}
    return result
