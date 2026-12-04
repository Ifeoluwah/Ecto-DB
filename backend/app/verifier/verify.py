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
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import asyncpg

from ..parsers.dbf import ParseResult
from ..ingest.dbt import MemoWriter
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

def canonical_value(o: Any) -> Any:
    """The one canonical JSON form for non-JSON values, used by every checksum.

    Decimals are written in fixed-point notation with their own scale:
    Decimal("40000") and Decimal("4E+4") (asyncpg decodes a Postgres numeric
    with trailing integer zeros in exponent form) both become "40000", while
    "12.50" and "12.5" stay different, because the stored scale is part of the
    value Lazarus promises to keep.
    """
    if isinstance(o, decimal.Decimal):
        return format(o, "f")
    if isinstance(o, (datetime.date, datetime.datetime)):
        return o.isoformat()
    raise TypeError(f"not serialisable: {type(o)}")


def canonical_checksum(records: list[dict], column_names: list[str]) -> str:
    """
    Compute SHA-256 over the canonical JSON of all records.

    column_names: data column names in declaration order (without the two
                  _lazarus_* columns).
    Records are sorted by _lazarus_row.  Each row dict is serialised with
    keys in the order: *column_names, '_lazarus_row', '_lazarus_deleted'.
    """
    ordered_keys = list(column_names) + ["_lazarus_row", "_lazarus_deleted"]
    payload = json.dumps(
        [
            {k: row[k] for k in ordered_keys}
            for row in sorted(records, key=lambda r: r["_lazarus_row"])
        ],
        default=canonical_value,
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
        # Memo fields (spec 11 Task D): the export writes a dBASE III .dbt too, and the re-parse reads it.
        writer = MemoWriter() if any(f.type == "M" for f in parse_result.fields) else None
        exported_bytes = export_dbf(
            fields=parse_result.fields,
            records=normalised.records,
            encoding=parse_result.encoding,
            lang_driver_byte=parse_result.header["language_driver_byte"],
            memo_writer=writer,
        )
        from ..parsers.dbf import parse_dbf
        re_parsed = parse_dbf(
            exported_bytes,
            encoding_override=parse_result.encoding,
            memo=writer.data() if writer is not None else None,
        )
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
# Per-check results (shown as the certificate's status dots)
# ---------------------------------------------------------------------------

def _shown(column: str, value: Any) -> Any:
    from ..tools.envelope import redact_cell  # PII-redacted for display
    # Pass the value itself, so a number keeps its type and gets no ID-pattern detectors.
    return redact_cell(column, value)


def first_difference(source_records: list[dict], table_records: list[dict], column_names: list[str]) -> dict | None:
    """The first cell (in _lazarus_row, then column order) where source and table differ."""
    columns = list(column_names) + ["_lazarus_deleted"]
    table = {r["_lazarus_row"]: r for r in table_records}
    for rec in sorted(source_records, key=lambda r: r["_lazarus_row"]):
        current = table.get(rec["_lazarus_row"])
        if current is None:
            return {"row": rec["_lazarus_row"], "column": "*", "expected": "row present", "actual": "row missing"}
        for c in columns:
            if rec[c] != current[c]:
                return {"row": rec["_lazarus_row"], "column": c,
                        "expected": _shown(c, rec[c]), "actual": _shown(c, current[c])}
    source_rows = {r["_lazarus_row"] for r in source_records}
    extra = sorted(set(table) - source_rows)
    if extra:
        return {"row": extra[0], "column": "*", "expected": "no such row", "actual": "extra row"}
    return None


def check_results(
    *,
    header_count: int,
    loaded_count: int,
    source_checksum: str,
    table_checksum: str,
    source_records: list[dict],
    table_records: list[dict],
    column_names: list[str],
    round_trip_ok: bool,
    round_trip_detail: dict,
) -> list[dict]:
    """One entry per verification check: id, name, passed, short evidence, first failure."""
    short = lambda h: f"{h[:8]}…{h[-4:]}"  # noqa: E731
    count_ok = header_count == loaded_count
    checksum_ok = source_checksum == table_checksum
    checksum_failure = None if checksum_ok else first_difference(source_records, table_records, column_names)

    rt_failure = None
    values = len(source_records) * len(column_names)
    if round_trip_ok:
        rt_evidence = f"export → re-parse: {values:,} values equal"
    elif "round_trip" in round_trip_detail and "mismatches" in round_trip_detail["round_trip"]:
        m = round_trip_detail["round_trip"]["mismatches"][0]
        rt_failure = {"row": m["row"], "column": m["column"],
                      "expected": _shown(m["column"], m["original"]), "actual": _shown(m["column"], m["exported"])}
        rt_evidence = "export → re-parse changed a value"
    elif "round_trip" in round_trip_detail:
        d = round_trip_detail["round_trip"]
        rt_evidence = f"export → re-parse: {d.get('original_count')} records became {d.get('exported_count')}"
    else:
        rt_evidence = f"export failed: {round_trip_detail.get('round_trip_error', 'unknown error')}"[:160]

    return [
        {
            "id": "record_count",
            "name": "record count",
            "passed": count_ok,
            "evidence": f"header {header_count:,} {'=' if count_ok else '≠'} table {loaded_count:,}",
            "failure": None if count_ok else {"row": None, "column": None,
                                              "expected": header_count, "actual": loaded_count},
        },
        {
            "id": "checksum",
            "name": "checksum",
            "passed": checksum_ok,
            "evidence": (f"SHA-256 {short(table_checksum)} on both sides" if checksum_ok
                         else f"SHA-256 source {short(source_checksum)} ≠ table {short(table_checksum)}"),
            "failure": checksum_failure,
        },
        {
            "id": "round_trip",
            "name": "round trip",
            "passed": round_trip_ok,
            "evidence": rt_evidence,
            "failure": rt_failure,
        },
    ]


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
    checks: list = field(default_factory=list)  # check_results(): per-check pass/fail and evidence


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
        checks=check_results(
            header_count=expected_count,
            loaded_count=loaded_count,
            source_checksum=source_checksum,
            table_checksum=table_checksum,
            source_records=normalised.records,
            table_records=readback_records,
            column_names=column_names,
            round_trip_ok=round_trip_ok,
            round_trip_detail=detail,
        ),
    )
