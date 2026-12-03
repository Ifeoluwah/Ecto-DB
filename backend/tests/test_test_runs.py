"""
Test-run detection for the History sidebar: every fixture filename the suite
resurrects into the database is recognised, and the real sample files are not.
"""
from __future__ import annotations

import re
from pathlib import Path

import httpx

from app.meta.testruns import is_test_run
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import drop_resurrection, pools  # noqa: F401

TESTS = Path(__file__).resolve().parent

# Real sample files, and names only ever written to temporary folders (never resurrected
# into the shared database, or resurrected and then deleted with their metadata).
NOT_TEST_RUNS = {
    "injection_fixture.dbf", "tl_2019_us_county.dbf", "ne_10m_admin_0_countries.dbf",
    "broken.dbf", "dir.dbf", "link.dbf", "missing.dbf", "ok.dbf", "outside.dbf", "x.dbf",
    "parish.dbf", "ledger.dbf", "rollback.dbf",
    "scheduled_monuments.dbf",  # the real Historic England sample in sample-data/graveyard/
}


def suite_filenames() -> set[str]:
    names: set[str] = set()
    for path in TESTS.rglob("*.py"):
        names.update(m.lower() for m in re.findall(r'"([A-Za-z0-9_\-]+\.(?:dbf|DBF))"', path.read_text(encoding="utf-8")))
    return names


def test_every_suite_fixture_filename_is_a_test_run() -> None:
    names = suite_filenames()
    assert "pbt_checksum.dbf" in names  # sanity: the scan finds the suite's literals
    missing = sorted(n for n in names - NOT_TEST_RUNS if not is_test_run(n))
    assert missing == [], f"add a prefix to app/meta/testruns.py for: {missing}"


def test_real_sample_files_are_not_test_runs() -> None:
    for name in ("injection_fixture.dbf", "tl_2019_us_county.dbf", "ne_10m_admin_0_countries.dbf", "parish.dbf",
                 "Scheduled_Monuments.dbf"):
        assert is_test_run(name) is False


async def test_list_flags_test_runs(pools) -> None:  # noqa: F811
    ip, _ = pools
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = (await c.post("/api/resurrect", params={"force": "true"},
                          files={"file": ("pbt_listing.dbf", make_dbf(fields=[{"name": "A", "type": "C", "length": 4}],
                                                                       records=[{"A": "x"}]), "x")})).json()
        try:
            rows = (await c.get("/api/resurrections")).json()
        finally:
            await drop_resurrection(ip, r["table_name"], r["resurrection_id"])
    mine = next(x for x in rows if x["id"] == r["resurrection_id"])
    assert mine["is_test_run"] is True
    assert all(x["is_test_run"] is False for x in rows if x["source_filename"] == "tl_2019_us_county.dbf")
