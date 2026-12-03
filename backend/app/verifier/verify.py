"""
backend/app/verifier/verify.py

Three-part verifier for the DBF resurrection pipeline:
  1. Record count check
  2. Value-level SHA-256 checksum (Python-side vs Postgres read-back)
  3. DBF round-trip export check

Always writes a certificate row to lazarus_audit.resurrection_certificates.
"""
from __future__ import annotations

import datetime
import decimal
import hashlib
import json
import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import asyncpg

from ..parsers.dbf import ParseResult
from ..parsers.export_dbf import export_dbf
from ..parsers.loader import LoadResult, _qi
from ..parsers.normalise import NormalisedResult, normalise

logger = logging.getLogger(__name__)

# Path to pbt_summary.json (inside container: /app/.verification/pbt_summary.json)
PBT_SUMMARY_PATH = Path(__file__).parent.parent.parent / ".verification" / "pbt_summary.json"


# ---------------------------------------------------------------------------
# pbt_summary.json reader
# ---------------------------------------------------------------------------

def _read_pbt_summary() -> dict:
    try:
        return json.loads(PBT_SUMMARY_PATH.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return {"total_examples": 0, "profile": None, "last_run": None}


# ---------------------------------------------------------------------------
# Canonical checksum
# ---------------------------------------------------------------------------

def canonical_checksum(records: list[dict], column_names: list[str]) -> str:
    """
    Compute SHA-256 over the canonical JSON of all records.

    column_names: data column names in declaration order (without the two
                  _lazarus_* columns).
    Records are sorted by _lazarus_row.  Each row dict is serialised with
    keys in the order: *column_names, '_lazarus_row', '_lazarus_deleted'.
    """
    ordered_keys = list(column_names) + ["_lazarus_row", "_lazarus_deleted"]

    def _default(o: Any) -> Any:
        if isinstance(o, decimal.Decimal):
            return str(o)
        if isinstance(o, (datetime.date, datetime.datetime)):
            return o.isoformat()
        raise TypeError(f"not serialisable: {type(o)}")

    payload = json.dumps(
        [
            {k: row[k] for k in ordered_keys}
            for row in sorted(records, key=lambda r: r["_lazarus_row"])
        ],
        default=_default,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# Round-trip export check (also used by spec 06's re-checks)
# ---------------------------------------------------------------------------

def round_trip_check(
    parse_result: ParseResult, normalised: NormalisedResult, column_names: list[str]
) -> tuple[bool, dict]:
    """Export the normalised records as DBF, re-parse, and compare every value."""
    detail: dict = {}
    round_trip_ok = False
    try:
        exported_bytes = export_dbf(
            fields=parse_result.fields,
            records=normalised.records,
            encoding=parse_result.encoding,
            lang_driver_byte=parse_result.header["language_driver_byte"],
        )
        from ..parsers.dbf import parse_dbf
        re_parsed = parse_dbf(exported_bytes, encoding_override=parse_result.encoding)
        re_normalised = normalise(re_parsed)

        # Element-by-element comparison (data values only, not _lazarus_* cols)
        orig_records = normalised.records
        rt_records = re_normalised.records

        if len(orig_records) != len(rt_records):
            detail["round_trip"] = {
                "original_count": len(orig_records),
                "exported_count": len(rt_records),
            }
        else:
            mismatches = []
            for i, (orig, rt) in enumerate(zip(orig_records, rt_records)):
                for c in column_names:
                    ov = orig.get(c)
                    rv = rt.get(c)
                    if ov != rv:
                        mismatches.append({
                            "row": i + 1, "column": c,
                            "original": repr(ov), "exported": repr(rv),
                        })
            if mismatches:
                detail["round_trip"] = {"mismatches": mismatches[:10]}
            else:
                round_trip_ok = True
    except Exception as exc:
        detail["round_trip_error"] = str(exc)
        logger.exception("Round-trip export check failed")
    return round_trip_ok, detail


# ---------------------------------------------------------------------------
# VerificationResult
# ---------------------------------------------------------------------------

@dataclass
class VerificationResult:
    record_count_ok: bool
    checksum_ok: bool
    round_trip_ok: bool
    source_checksum: str
    table_checksum: str
    verification_detail: dict
    certificate_id: str
    pbt_examples: int
    pbt_profile: str | None
    pbt_last_run: str | None


# ---------------------------------------------------------------------------
# Main verifier
# ---------------------------------------------------------------------------

async def verify(
    load_result: LoadResult,
    parse_result: ParseResult,
    normalised: NormalisedResult,
    ingestor_pool: asyncpg.Pool,
    readonly_pool: asyncpg.Pool,
) -> VerificationResult:
    """Run all three verification checks and write a certificate."""
    table_name = load_result.table_name
    column_names = load_result.column_names  # data cols, declaration order
    filename = parse_result.header  # we need the actual filename — carried via parse_result.warnings?

    # We need source filename and sha256 from load_result — read them back
    async with readonly_pool.acquire() as conn:
        meta_row = await conn.fetchrow(
            """
            SELECT source_filename, source_sha256
              FROM lazarus_meta.resurrections
             WHERE id = $1::uuid
            """,
            load_result.resurrection_id,
        )
    source_filename = meta_row["source_filename"]
    source_sha256 = meta_row["source_sha256"]

    pbt = _read_pbt_summary()
    pbt_examples = pbt.get("total_examples", 0)
    pbt_profile = pbt.get("profile")
    pbt_last_run = pbt.get("last_run")

    detail: dict = {}

    # --- Check 1: record count ---
    expected_count = parse_result.header["record_count"]
    loaded_count = load_result.row_count_loaded
    record_count_ok = expected_count == loaded_count
    if not record_count_ok:
        detail["record_count"] = {
            "expected": expected_count,
            "loaded": loaded_count,
        }

    # --- Check 2: value-level checksum ---
    source_checksum = canonical_checksum(normalised.records, column_names)

    # Read back via readonly_pool
    quoted_data_cols = ", ".join(_qi(c) for c in column_names)
    async with readonly_pool.acquire() as conn:
        rows = await conn.fetch(
            f"""
            SELECT {quoted_data_cols}, _lazarus_row, _lazarus_deleted
              FROM resurrected.{_qi(table_name)}
             ORDER BY _lazarus_row
            """
        )

    # Convert asyncpg Records to dicts
    readback_records: list[dict] = []
    for row in rows:
        d: dict = {}
        for c in column_names:
            d[c] = row[c]
        d["_lazarus_row"] = row["_lazarus_row"]
        d["_lazarus_deleted"] = row["_lazarus_deleted"]
        readback_records.append(d)

    table_checksum = canonical_checksum(readback_records, column_names)
    checksum_ok = source_checksum == table_checksum
    if not checksum_ok:
        detail["checksum"] = {
            "source": source_checksum,
            "table": table_checksum,
        }

    # --- Check 3: round-trip export ---
    round_trip_ok, rt_detail = round_trip_check(parse_result, normalised, column_names)
    detail.update(rt_detail)

    all_ok = record_count_ok and checksum_ok and round_trip_ok

    # --- Write certificate (always, even on failure) ---
    async with ingestor_pool.acquire() as conn:
        cert_id = await conn.fetchval(
            """
            INSERT INTO lazarus_audit.resurrection_certificates
              (source_filename, source_sha256, target_table,
               header_record_count, loaded_record_count,
               normalised_table_checksum, round_trip_verified,
               property_test_example_count)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING id
            """,
            source_filename,
            source_sha256,
            table_name,
            expected_count,
            loaded_count,
            table_checksum,
            all_ok,
            pbt_examples,
        )

    return VerificationResult(
        record_count_ok=record_count_ok,
        checksum_ok=checksum_ok,
        round_trip_ok=round_trip_ok,
        source_checksum=source_checksum,
        table_checksum=table_checksum,
        verification_detail=detail,
        certificate_id=str(cert_id),
        pbt_examples=pbt_examples,
        pbt_profile=pbt_profile,
        pbt_last_run=pbt_last_run,
    )
