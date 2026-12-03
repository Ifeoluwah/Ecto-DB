"""
Per-check verification results: record count, checksum, round trip, each with
pass/fail, short evidence and, on failure, the first difference (PII-redacted).
"""
from __future__ import annotations

import uuid

import httpx

from app.verifier.proof import proof_for
from app.verifier.verify import check_results, first_difference
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import ctx, drop_resurrection, loaded, pools  # noqa: F401

FIELDS = [
    {"name": "NAME", "type": "C", "length": 40},
    {"name": "PHONE", "type": "C", "length": 14},
    {"name": "AMOUNT", "type": "N", "length": 8, "decimal_count": 2},
]


def records() -> list[dict]:
    return [
        {"NAME": uuid.uuid4().hex, "PHONE": "205-555-0142", "AMOUNT": "   12.50"},
        {"NAME": "Baldwin", "PHONE": "", "AMOUNT": "    3.00"},
        {"NAME": "Barbour", "PHONE": "", "AMOUNT": "        "},
    ]


def _by_id(checks: list[dict]) -> dict:
    return {c["id"]: c for c in checks}


async def test_upload_response_has_three_passing_checks(pools) -> None:  # noqa: F811
    ip, _ = pools
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.post("/api/resurrect", files={"file": ("checks.dbf", make_dbf(fields=FIELDS, records=records()), "x")})
    body = r.json()
    try:
        checks = body["verification"]["checks"]
        assert [c["id"] for c in checks] == ["record_count", "checksum", "round_trip"]
        assert [c["name"] for c in checks] == ["record count", "checksum", "round trip"]
        assert all(c["passed"] is True and c["failure"] is None for c in checks)
        by = _by_id(checks)
        assert by["record_count"]["evidence"] == "header 3 = table 3"
        assert by["checksum"]["evidence"].startswith("SHA-256 ") and by["checksum"]["evidence"].endswith("on both sides")
        assert by["round_trip"]["evidence"] == "export → re-parse: 9 values equal"
    finally:
        await drop_resurrection(ip, body["table_name"], body["resurrection_id"])


async def test_forced_checksum_failure_names_first_difference_redacted(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(make_dbf(fields=FIELDS, records=records()))
    async with ctx.ingestor_pool.acquire() as conn:
        t = f'resurrected."{lr.table_name}"'
        await conn.execute(f"UPDATE {t} SET phone = '205-555-9999' WHERE _lazarus_row = 1")
        await conn.execute(f"UPDATE {t} SET amount = 99 WHERE _lazarus_row = 2")
    by = _by_id((await proof_for(ctx, lr.resurrection_id))["check_results"])
    assert by["record_count"]["passed"] is True
    assert by["round_trip"]["passed"] is True  # the source itself still round-trips
    cs = by["checksum"]
    assert cs["passed"] is False and "≠" in cs["evidence"]
    # First difference in row order; the phone value is withheld by column name
    assert cs["failure"] == {"row": 1, "column": "phone", "expected": "[REDACTED:PHONE]", "actual": "[REDACTED:PHONE]"}


async def test_forced_record_count_and_missing_row(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(make_dbf(fields=FIELDS, records=records()))
    async with ctx.ingestor_pool.acquire() as conn:
        await conn.execute(f'DELETE FROM resurrected."{lr.table_name}" WHERE _lazarus_row = 2')
    by = _by_id((await proof_for(ctx, lr.resurrection_id))["check_results"])
    assert by["record_count"]["passed"] is False
    assert by["record_count"]["evidence"] == "header 3 ≠ table 2"
    assert by["record_count"]["failure"] == {"row": None, "column": None, "expected": 3, "actual": 2}
    assert by["checksum"]["failure"] == {"row": 2, "column": "*", "expected": "row present", "actual": "row missing"}


def test_round_trip_failure_evidence() -> None:
    src = [{"name": "a", "_lazarus_row": 1, "_lazarus_deleted": False}]
    checks = _by_id(check_results(
        header_count=1, loaded_count=1, source_checksum="a" * 64, table_checksum="a" * 64,
        source_records=src, table_records=src, column_names=["name"], round_trip_ok=False,
        round_trip_detail={"round_trip": {"mismatches": [{"row": 1, "column": "name", "original": "'a'", "exported": "'b'"}]}},
    ))
    assert checks["round_trip"]["passed"] is False
    assert checks["round_trip"]["failure"] == {"row": 1, "column": "name", "expected": "'a'", "actual": "'b'"}
    assert first_difference(src, src, ["name"]) is None
    extra = src + [{"name": "x", "_lazarus_row": 9, "_lazarus_deleted": False}]
    assert first_difference(src, extra, ["name"]) == {"row": 9, "column": "*", "expected": "no such row", "actual": "extra row"}
