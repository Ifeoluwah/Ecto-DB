"""
Per-cell naive results in the Ghost Diff rows use the same rules as the hero
totals: summing them over every row gives the hero's naive_altered_total.
"""
from __future__ import annotations

import httpx

from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import ctx, loaded, pools  # noqa: F401
from tests.verifier.test_naive import known


async def test_ghost_cells_match_the_hero_rules(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(known())
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        ghost = (await c.get(f"/api/resurrections/{lr.resurrection_id}/ghost")).json()
        naive = (await c.get(f"/api/resurrections/{lr.resurrection_id}/naive")).json()
    r1, r2, r3 = ghost["records"]
    by = {f["field"]: f for f in r1["fields"]}
    assert by["NAME"]["naive"] == {"rules": ["encoding"], "value": "MayagÃ¼ez"}
    assert by["CODE"]["naive"] == {"rules": ["leading_zeros"], "value": "1001"}
    assert by["BIG"]["naive"] == {"rules": ["float"], "value": "1.2345678901234568e+16"}
    assert by["PRICE"]["naive"] is None
    assert all(f["naive"] is None for f in r2["fields"])
    assert r1["naive_dropped"] is False and r3["naive_dropped"] is True

    # Per-row counts (live rows: altered cells; dropped rows: every field) add up to the hero total
    per_row = [len(r["fields"]) if r["naive_dropped"] else sum(1 for f in r["fields"] if f["naive"]) for r in ghost["records"]]
    assert per_row == [3, 0, 4]
    assert sum(per_row) == naive["naive_altered_total"] == 7
    assert naive["affected_rows"] == [1, 3]


async def test_cell_with_two_rules_reports_both(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(make_dbf(fields=[{"name": "CODE", "type": "C", "length": 6}], records=[{"CODE": "007"}],
                               lang_driver_byte=0x00))
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        ghost = (await c.get(f"/api/resurrections/{lr.resurrection_id}/ghost")).json()
    assert ghost["records"][0]["fields"][0]["naive"] == {"rules": ["leading_zeros"], "value": "7"}
