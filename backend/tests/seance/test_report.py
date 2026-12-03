"""
Séance Report data: exact stats per numeric column (redacted, flagged and NULL
cells left out and counted), the tables a query read, and provenance from the
real resurrection and certificate records.
"""
from __future__ import annotations

import datetime as dt
import hashlib
from decimal import Decimal

import httpx
import sqlglot

from app.tools.guarded_query import referenced_tables
from app.tools.stats import column_stats, redacted_cell_count
from tests.helpers.dbf_writer import make_dbf
from tests.seance.test_presets_audit import client, demos  # noqa: F401
from tests.tools.conftest import SAMPLE_DATA, ctx, loaded, pools  # noqa: F401


def test_stats_are_exact_and_leave_out_null_redacted_and_flagged() -> None:
    columns = ["name", "n", "phone", "_lazarus_row"]
    types = ["text", "numeric", "numeric", "int4"]
    records = [
        ["a", Decimal("0.1"), Decimal("5551234567"), 1],
        ["b", Decimal("0.2"), Decimal("5551234568"), 2],
        ["c", None, None, 3],
        ["d", Decimal("10"), Decimal("1"), 4],
    ]
    shown = [["a", "0.1", "[REDACTED:PHONE]", 1], ["b", "0.2", "[REDACTED:PHONE]", 2],
             ["c", None, None, 3], ["d", "10", "[REDACTED:PHONE]", 4]]
    flags = [{"row_index": 3, "column": "n", "reasons": ["x"]}]
    n, phone = column_stats(columns, types, records, shown, flags)
    # 0.1 + 0.2 is exactly 0.3 (Decimal, not float); row 4 is flagged, row 3 is NULL
    assert n == {"column": "n", "type": "numeric", "count": 2, "nulls": 1, "redacted": 0, "flagged": 1,
                 "min": "0.1", "max": "0.2", "sum": "0.3", "mean": "0.15"}
    assert phone["count"] == 0 and phone["redacted"] == 3 and phone["sum"] is None
    assert redacted_cell_count(records, shown) == 3


def test_mean_has_28_significant_digits_and_no_exponent() -> None:
    (s,) = column_stats(["x"], ["int8"], [[1], [1], [2]], [[1], [1], [2]], [])
    assert s["mean"] == "1.333333333333333333333333333" and s["sum"] == "4"
    (big,) = column_stats(["x"], ["numeric"], [[Decimal("4E+4")]], [["4E+4"]], [])  # shown as returned
    assert big["max"] == "40000"


def test_referenced_tables_excludes_ctes() -> None:
    tree = sqlglot.parse_one("WITH c AS (SELECT * FROM t1) SELECT * FROM c JOIN resurrected.t2 ON true, t1",
                             read="postgres")
    assert referenced_tables(tree, ["t1", "t2", "t3"]) == ["t1", "t2"]


async def test_preset_report_data_from_real_records(ctx, demos) -> None:  # noqa: F811
    async with client() as c:
        body = (await c.post("/api/seance/presets/chart-states/run")).json()
    table = demos["census"]
    async with ctx.readonly_pool.acquire() as conn:
        counts = [r["n"] for r in await conn.fetch(
            f'SELECT count(*) AS n FROM resurrected."{table}" WHERE NOT _lazarus_deleted '
            "GROUP BY statefp ORDER BY n DESC, statefp LIMIT 10")]
        cert = await conn.fetchrow(
            "SELECT seq, round_trip_verified FROM lazarus_audit.resurrection_certificates "
            "WHERE target_table = $1 ORDER BY seq DESC LIMIT 1", table)
        audit = await conn.fetchval("SELECT max(seq) FROM lazarus_audit.query_audit_log")
    (stats,) = body["column_stats"]
    assert stats["column"] == "counties" and stats["count"] == 10
    assert stats["min"] == str(min(counts)) and stats["max"] == str(max(counts)) and stats["sum"] == str(sum(counts))
    assert Decimal(stats["mean"]) == (Decimal(sum(counts)) / 10)
    assert body["redacted_cells"] == 0

    (prov,) = body["provenance"]
    sha = hashlib.sha256((SAMPLE_DATA / "tl_2019_us_county.dbf").read_bytes()).hexdigest()
    assert prov["table"] == table and prov["source_filename"] == "tl_2019_us_county.dbf"
    assert prov["source_sha256"] == sha
    assert prov["certificate"]["seq"] == cert["seq"]
    assert prov["certificate"]["verified"] is (cert["round_trip_verified"] is True)
    assert body["chain_intact"] is True and body["first_broken_seq"] is None
    assert body["audit_seq"] <= audit
    assert dt.datetime.fromisoformat(body["executed_at"]).tzinfo is not None


async def test_redacted_numbers_are_counted_not_used(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 8}, {"name": "PHONE", "type": "N", "length": 11},
                {"name": "N", "type": "N", "length": 4}],
        records=[{"NAME": "a", "PHONE": "5551234567", "N": "   2"}, {"NAME": "b", "PHONE": "5551234568", "N": "   3"}],
    ), "seance_report.dbf")
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        body = (await c.post("/api/seance/sql", json={"sql": f'SELECT name, phone, n FROM "{lr.table_name}"'})).json()
    phone, n = body["column_stats"]
    assert phone["count"] == 0 and phone["redacted"] == 2
    assert n["sum"] == "5" and n["count"] == 2
    assert body["redacted_cells"] == 2
    assert all(r[1] == "[REDACTED:PHONE]" for r in body["rows"])
    assert body["provenance"][0]["source_filename"] == "seance_report.dbf"
    assert body["provenance"][0]["certificate"] is None  # loaded without the verifier: no certificate
