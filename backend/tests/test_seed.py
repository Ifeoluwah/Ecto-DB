"""
First-boot seeding (spec 08 R4): once, idempotent, and never over other work.
"""
from __future__ import annotations

import hashlib

import pytest

from app import seed
from app.demo.router import DEMO_FILES
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import drop_resurrection, pools  # noqa: F401


def _dbf(name: str) -> bytes:
    return make_dbf(fields=[{"name": "NAME", "type": "C", "length": 12}], records=[{"NAME": name}])


@pytest.fixture
def graveyard_only(tmp_path):
    """A sample dir with two graveyard files and none of the demo allowlist."""
    g = tmp_path / "graveyard"
    g.mkdir()
    (g / "pbt_seed_b.dbf").write_bytes(_dbf("Bede"))
    (g / "pbt_seed_a.dbf").write_bytes(_dbf("Aidan"))
    (g / "notes.txt").write_text("not a dbf")
    return tmp_path


def test_seed_files_are_the_allowlist_then_the_graveyard(tmp_path) -> None:
    for name in DEMO_FILES.values():
        (tmp_path / name).write_bytes(b"x")
    (tmp_path / "pbt_other.dbf").write_bytes(b"x")  # not on the allowlist: not seeded
    g = tmp_path / "graveyard"
    g.mkdir()
    (g / "pbt_Zed.dbf").write_bytes(b"x")
    (g / "pbt_abc.DBF").write_bytes(b"x")
    assert [p.name for p in seed.seed_files(tmp_path)] == [*DEMO_FILES.values(), "pbt_abc.DBF", "pbt_Zed.dbf"]


async def _rows(rp, data_list, project_id=None):
    """Resurrections of these bytes: single files (project_id None) or in one project."""
    shas = [hashlib.sha256(d).hexdigest() for d in data_list]
    async with rp.acquire() as conn:
        return await conn.fetch(
            "SELECT id::text, target_table, source_sha256 FROM lazarus_meta.resurrections "
            "WHERE source_sha256 = ANY($1::text[]) AND project_id IS NOT DISTINCT FROM $2", shas, project_id)


async def test_seeds_once_and_a_restart_adds_nothing(pools, graveyard_only, monkeypatch) -> None:  # noqa: F811
    from app.projects import service as projects
    ip, rp = pools
    files = [(graveyard_only / "graveyard" / n).read_bytes() for n in ("pbt_seed_a.dbf", "pbt_seed_b.dbf")]
    # Its own seed key, so a real demo project in this database is never touched.
    monkeypatch.setattr(projects, "DEMO_SEED_KEY", f"pbt-demo-{projects.new_id()}")

    async def no_other_work(conn, shas):
        return False  # stands in for a fresh database (the test database holds other work)
    monkeypatch.setattr(seed, "_other_work_exists", no_other_work)
    first = second = None
    try:
        first = await seed.seed_samples(ip, rp, graveyard_only)
        second = await seed.seed_samples(ip, rp, graveyard_only)
        singles = await _rows(rp, files)
        in_demo = await _rows(rp, files, first.demo_project)
        async with rp.acquire() as conn:
            demo = await conn.fetchrow("SELECT name, seed_key FROM lazarus_meta.projects WHERE id = $1",
                                       first.demo_project)
            demos = await conn.fetchval("SELECT count(*) FROM lazarus_meta.projects WHERE seed_key = $1",
                                        projects.DEMO_SEED_KEY)
    finally:
        for r in await _rows(rp, files):
            await drop_resurrection(ip, r["target_table"], r["id"])
        if first is not None and first.demo_project:
            for r in await _rows(rp, files, first.demo_project):
                await drop_resurrection(ip, r["target_table"], r["id"])
            async with ip.acquire() as conn:
                await conn.execute("DELETE FROM lazarus_meta.projects WHERE id = $1", first.demo_project)
    assert first.status == "seeded" and first.resurrected == ["pbt_seed_a.dbf", "pbt_seed_b.dbf"]
    assert second.status == "seeded" and second.resurrected == [] and second.already == first.resurrected
    assert len(singles) == 2  # one single-file resurrection per file, never two
    # The demo project: created once, holding each graveyard file once
    assert demo["name"] == projects.DEMO_PROJECT_NAME and demos == 1
    assert second.demo_project == first.demo_project
    assert first.demo_added == ["pbt_seed_a.dbf", "pbt_seed_b.dbf"] and second.demo_added == []
    assert len(in_demo) == 2


async def test_never_seeds_over_other_work(pools, graveyard_only) -> None:  # noqa: F811
    ip, rp = pools
    other = _dbf("Cuthbert")
    from app.parsers.pipeline import resurrect_bytes
    made = await resurrect_bytes(other, "pbt_seed_other.dbf", None, ip, rp)
    files = [(graveyard_only / "graveyard" / n).read_bytes() for n in ("pbt_seed_a.dbf", "pbt_seed_b.dbf")]
    try:
        result = await seed.seed_samples(ip, rp, graveyard_only)
        rows = await _rows(rp, files)
    finally:
        await drop_resurrection(ip, made["table_name"], str(made["resurrection_id"]))
        for r in await _rows(rp, files):
            await drop_resurrection(ip, r["target_table"], r["id"])
    assert result.status == "skipped" and result.resurrected == []
    assert rows == []


async def test_a_second_backend_does_not_seed_at_the_same_time(pools, graveyard_only) -> None:  # noqa: F811
    ip, rp = pools
    async with rp.acquire() as holder:
        assert await holder.fetchval("SELECT pg_try_advisory_lock($1)", seed.SEED_LOCK)
        try:
            result = await seed.seed_samples(ip, rp, graveyard_only)
        finally:
            await holder.fetchval("SELECT pg_advisory_unlock($1)", seed.SEED_LOCK)
    assert result.status == "locked" and result.resurrected == []


def test_seeding_is_off_unless_configured() -> None:
    from app.config import Settings
    assert Settings(ingestor_database_url="x", readonly_database_url="y").seed_samples is False
