"""
Per-cell real-tool results in the Ghost Diff rows come from the same stored
results as the hero: for each tool, its cells plus the fields of the records it
left out add up to that tool's total_altered.
"""
from __future__ import annotations

import httpx
import pytest

from tests.tools.conftest import ctx, loaded, pools  # noqa: F401
from tests.verifier.test_realtools import FIELDS, cp1252_file


async def test_ghost_cells_match_the_real_tool_totals(ctx, loaded) -> None:  # noqa: F811
    for mod in ("pyogrio", "geopandas", "pandas", "dbfread"):
        pytest.importorskip(mod)
    lr = await loaded(cp1252_file(0x57))
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=120) as c:
        ghost = (await c.get(f"/api/resurrections/{lr.resurrection_id}/ghost")).json()
        tools = (await c.get(f"/api/resurrections/{lr.resurrection_id}/real-tools")).json()

    records = ghost["records"]
    assert [r["row"] for r in records] == [1, 2, 3, 4]
    by_row = {r["row"]: {f["field"]: f for f in r["fields"]} for r in records}
    assert [x["tool"] for x in by_row[1]["CODE"]["real"]] == ["csv_round_trip"]
    assert by_row[1]["CODE"]["real"][0] == {"tool": "csv_round_trip", "name": "pandas CSV round trip",
                                           "class": "leading_zeros", "value": "1001"}
    assert by_row[1]["NAME"]["real"] == []  # é survives GDAL's latin-1 reading
    assert [x["tool"] for x in by_row[4]["NAME"]["real"]] == ["gdal", "csv_round_trip"]
    assert records[2]["real_missing"] == ["GDAL (pyogrio)", "pandas + dbfread", "pandas CSV round trip"]
    assert all(r["real_missing"] == [] for r in records if r["row"] != 3)

    names = {t["name"]: t for t in tools["tools"]}
    for name, t in names.items():
        cells = sum(1 for r in records for f in r["fields"] for x in f["real"] if x["name"] == name)
        dropped = sum(len(FIELDS) for r in records if name in r["real_missing"])
        assert cells + dropped == t["total_altered"], name
    assert tools["affected_rows"] == [1, 2, 3, 4]
