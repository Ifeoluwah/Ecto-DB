"""
Column-level proof (spec 06 R2, R7.2).
"""
from __future__ import annotations

import httpx
import pytest

from app.seance.presets import demo_tables
from app.verifier.proof import proof_for
from app.verifier.source import SourceMissing
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import SAMPLE_DATA, ctx, loaded, pools  # noqa: F401

FIELDS = [
    {"name": "NAME", "type": "C", "length": 12},
    {"name": "AMOUNT", "type": "N", "length": 8, "decimal_count": 2},
    {"name": "BORN", "type": "D", "length": 8},
    {"name": "OK", "type": "L", "length": 1},
    {"name": "CODE", "type": "N", "length": 4},  # one bad value -> fallback text
]
RECORDS = [
    {"NAME": "Autauga", "AMOUNT": "   12.50", "BORN": "19470102", "OK": "T", "CODE": "   1"},
    {"NAME": "Autauga", "AMOUNT": "        ", "BORN": "        ", "OK": "?", "CODE": "  x2"},
    {"NAME": "", "AMOUNT": "    3.25", "BORN": "20011231", "OK": "F", "CODE": "   3"},
    {"NAME": "Baldwin", "AMOUNT": "  -1.00", "BORN": "19990909", "OK": "T", "CODE": "   4"},
]


def _by_col(result: dict) -> dict:
    return {c["column"]: c for c in result["columns"]}


async def test_generated_fixture_proof_matches(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(make_dbf(fields=FIELDS, records=RECORDS, deleted_flags=[False, False, False, True]))
    result = await proof_for(ctx, lr.resurrection_id)
    assert result["all_match"] is True, result
    assert result["checks"] == {"record_count_ok": True, "checksum_ok": True, "round_trip_ok": True}
    cols = _by_col(result)
    assert list(cols) == ["name", "amount", "born", "ok", "code"]
    amount = cols["amount"]["table"]
    assert amount["non_null"] == 3 and amount["null"] == 1 and amount["distinct"] == 3
    assert amount["sum"] == "14.75"
    assert cols["name"]["table"]["distinct"] == 3  # "Autauga", "", "Baldwin"
    assert cols["name"]["table"]["null"] == 0
    assert cols["ok"]["table"]["null"] == 1
    assert cols["code"]["fallback"] is True and cols["code"]["match"]["sum"] is None
    assert cols["born"]["match"]["sum"] is None
    for c in cols.values():
        assert c["source"]["sha256"] == c["table"]["sha256"]
        assert all(v is not False for v in c["match"].values())


async def test_proof_detects_a_changed_value(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(make_dbf(fields=FIELDS, records=RECORDS))
    async with ctx.ingestor_pool.acquire() as conn:
        await conn.execute(f'UPDATE resurrected."{lr.table_name}" SET amount = 99 WHERE _lazarus_row = 1')
    result = await proof_for(ctx, lr.resurrection_id)
    assert result["all_match"] is False
    assert result["checks"]["checksum_ok"] is False
    amount = _by_col(result)["amount"]
    assert amount["match"] == {"non_null": True, "null": True, "distinct": True, "sum": False, "sha256": False}
    assert _by_col(result)["name"]["all_match"] is True


async def test_injection_fixture_and_census_proofs_match(ctx) -> None:  # noqa: F811
    tables = await demo_tables(ctx)
    if not all(tables.values()):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=__import__("app.main").main.app),
                                     base_url="http://test", timeout=300) as c:
            for name in ("census", "injection"):
                assert (await c.post("/api/demo/resurrect", params={"name": name})).status_code == 200
    from app.demo.router import find_verified
    import hashlib
    for filename, rows in (("injection_fixture.dbf", 2), ("tl_2019_us_county.dbf", 3233)):
        sha = hashlib.sha256((SAMPLE_DATA / filename).read_bytes()).hexdigest()
        found = await find_verified(ctx.readonly_pool, sha)
        result = await proof_for(ctx, found["resurrection_id"])
        assert result["all_match"] is True, [c for c in result["columns"] if not c["all_match"]]
        assert result["table_record_count"] == rows
        assert result["certificate"]["round_trip_verified"] is True
        assert result["audit_chain"]["chain_intact"] is True
    census = _by_col(result)
    assert census["aland"]["table"]["non_null"] == 3233
    assert census["name"]["table"]["distinct"] > 1800


async def test_source_missing_and_unknown(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(make_dbf(fields=FIELDS[:1], records=RECORDS[:1]))
    async with ctx.ingestor_pool.acquire() as conn:
        sha = await conn.fetchval("SELECT source_sha256 FROM lazarus_meta.resurrections WHERE id = $1::uuid",
                                  lr.resurrection_id)
        await conn.execute("DELETE FROM lazarus_meta.source_files WHERE sha256 = $1", sha)
    with pytest.raises(SourceMissing):
        await proof_for(ctx, lr.resurrection_id)
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        assert (await c.get(f"/api/resurrections/{lr.resurrection_id}/proof")).status_code == 409
        assert (await c.get("/api/resurrections/not-a-uuid/proof")).status_code == 404
