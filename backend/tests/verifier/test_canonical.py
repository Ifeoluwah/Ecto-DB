"""
Checksum canonicalisation: the source and table checksums use one identical
canonical form (regression: Natural Earth countries, gdp_md 40000 read back by
asyncpg as Decimal("4E+4")).
"""
from __future__ import annotations

import decimal
from pathlib import Path

import pytest

from app.parsers.pipeline import resurrect_bytes
from app.verifier.proof import column_sha256, proof_for
from app.verifier.verify import canonical_checksum, canonical_value
from tests.tools.conftest import ctx, drop_resurrection, pools  # noqa: F401

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "ne_10m_admin_0_countries.dbf"
D = decimal.Decimal


def test_exponent_form_and_plain_form_are_one_canonical_value() -> None:
    assert canonical_value(D("4E+4")) == canonical_value(D("40000")) == "40000"
    assert canonical_value(D("1.2E-7")) == "0.00000012"
    assert canonical_value(D("-12.50")) == "-12.50"
    row = lambda v: [{"x": v, "_lazarus_row": 1, "_lazarus_deleted": False}]  # noqa: E731
    assert canonical_checksum(row(D("40000")), ["x"]) == canonical_checksum(row(D("4E+4")), ["x"])
    assert column_sha256([D("40000")]) == column_sha256([D("4E+4")])


@pytest.mark.parametrize("a, b", [
    ("12.50", "12.5"),   # the stored scale is part of the value: still different
    ("40000", "40001"),
    ("1", "-1"),
    ("0.1", "0.10"),
])
def test_check_is_not_loosened(a, b) -> None:
    assert canonical_value(D(a)) != canonical_value(D(b))
    row = lambda v: [{"x": D(v), "_lazarus_row": 1, "_lazarus_deleted": False}]  # noqa: E731
    assert canonical_checksum(row(a), ["x"]) != canonical_checksum(row(b), ["x"])


async def test_natural_earth_countries_verifies_fully(ctx) -> None:  # noqa: F811
    body = await resurrect_bytes(
        FIXTURE.read_bytes(), "ne_10m_admin_0_countries.dbf", None, ctx.ingestor_pool, ctx.readonly_pool
    )
    try:
        v = body["verification"]
        assert body["row_count"] == 258
        assert v["record_count_ok"] is True
        assert v["checksum_ok"] is True, v["verification_detail"]
        assert v["round_trip_ok"] is True
        assert v["round_trip_verified"] is True
        assert v["source_checksum"] == v["table_checksum"]
        assert [c["passed"] for c in v["checks"]] == [True, True, True]

        proof = await proof_for(ctx, body["resurrection_id"])
        assert proof["all_match"] is True, [c["column"] for c in proof["columns"] if not c["all_match"]]
        gdp = next(c for c in proof["columns"] if c["column"] == "gdp_md")
        assert gdp["match"]["sha256"] is True and gdp["match"]["sum"] is True
    finally:
        await drop_resurrection(ctx.ingestor_pool, body["table_name"], body["resurrection_id"])
