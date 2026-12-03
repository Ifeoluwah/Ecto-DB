"""
POST /api/demo/resurrect: allowlist, reuse of a verified resurrection, per-IP
rate limit; GET /api/resurrections/{id} certificate block.
"""
from __future__ import annotations

import uuid

import httpx
import pytest

from app.demo import router as demo
from app.demo.ratelimit import RateLimiter
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import drop_resurrection
from tests.tools.conftest import pools  # noqa: F401  (fixture)


@pytest.fixture(autouse=True)
def fresh_limiter(monkeypatch):
    monkeypatch.setattr(demo, "limiter", RateLimiter(1000, 60))


def client(ip: str = "203.0.113.7") -> httpx.AsyncClient:
    from app.main import app
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=(ip, 50000)), base_url="http://test"
    )


async def _table_count(ip_pool) -> int:
    async with ip_pool.acquire() as conn:
        return await conn.fetchval(
            "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'resurrected'"
        )


@pytest.fixture
def unique_demo(tmp_path, monkeypatch):
    """A demo entry pointing at a freshly generated file (unique bytes, unique SHA-256)."""
    from app.config import settings
    marker = uuid.uuid4().hex[:20]
    data = make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 24}],
        records=[{"NAME": marker}, {"NAME": "Autauga"}],
    )
    (tmp_path / "unique_demo.dbf").write_bytes(data)
    monkeypatch.setattr(settings, "sample_data_dir", tmp_path)
    monkeypatch.setattr(demo, "DEMO_FILES", {**demo.DEMO_FILES, "unique": "unique_demo.dbf"})
    monkeypatch.setitem(demo._locks, "unique", __import__("asyncio").Lock())
    return "unique"


@pytest.mark.parametrize("name", ["nope", "../../etc/passwd", "tl_2019_us_county.dbf", "CENSUS", ""])
async def test_allowlist_enforced(pools, name) -> None:  # noqa: F811
    async with client() as c:
        r = await c.post("/api/demo/resurrect", params={"name": name})
    assert r.status_code == 404
    assert "Unknown demo file" in r.json()["detail"]


async def test_name_required(pools) -> None:  # noqa: F811
    async with client() as c:
        r = await c.post("/api/demo/resurrect")
    assert r.status_code == 422


async def test_second_call_reuses_the_verified_resurrection(pools, unique_demo) -> None:  # noqa: F811
    ip_pool, _ = pools
    async with client() as c:
        first = await c.post("/api/demo/resurrect", params={"name": unique_demo})
        assert first.status_code == 200, first.text
        a = first.json()
        try:
            assert a["reused"] is False
            assert a["verification"]["round_trip_verified"] is True
            tables_after_first = await _table_count(ip_pool)

            second = await c.post("/api/demo/resurrect", params={"name": unique_demo})
            assert second.status_code == 200
            b = second.json()
            assert b["reused"] is True
            assert b["resurrection_id"] == a["resurrection_id"]
            assert b["table_name"] == a["table_name"]
            assert b["certificate_id"] == a["certificate_id"]
            assert b["row_count"] == a["row_count"] == 2
            assert b["verification"]["table_checksum"] == a["verification"]["table_checksum"]
            assert await _table_count(ip_pool) == tables_after_first  # no new table

            detail = (await c.get(f"/api/resurrections/{a['resurrection_id']}")).json()
            assert detail["certificate"]["certificate_id"] == a["certificate_id"]
            assert detail["certificate"]["round_trip_verified"] is True
            assert detail["certificate"]["loaded_record_count"] == 2
            assert detail["certificate"]["header_record_count"] == 2
        finally:
            await drop_resurrection(ip_pool, a["table_name"], a["resurrection_id"])


async def test_dropped_table_is_not_reused(pools, unique_demo) -> None:  # noqa: F811
    ip_pool, _ = pools
    async with client() as c:
        a = (await c.post("/api/demo/resurrect", params={"name": unique_demo})).json()
        async with ip_pool.acquire() as conn:
            await conn.execute(f'DROP TABLE resurrected."{a["table_name"]}"')
        b = (await c.post("/api/demo/resurrect", params={"name": unique_demo})).json()
    try:
        assert b["reused"] is False
        assert b["resurrection_id"] != a["resurrection_id"]
    finally:
        await drop_resurrection(ip_pool, a["table_name"], a["resurrection_id"])
        await drop_resurrection(ip_pool, b["table_name"], b["resurrection_id"])


async def test_rate_limit_per_ip(pools, monkeypatch) -> None:  # noqa: F811
    monkeypatch.setattr(demo, "limiter", RateLimiter(2, 60))
    async with client("198.51.100.1") as c:
        codes = [(await c.post("/api/demo/resurrect", params={"name": "nope"})).status_code for _ in range(3)]
        limited = await c.post("/api/demo/resurrect", params={"name": "nope"})
        # A spoofed X-Forwarded-For does not get a fresh bucket unless trusted
        spoofed = await c.post("/api/demo/resurrect", params={"name": "nope"},
                               headers={"X-Forwarded-For": "192.0.2.99"})
    assert codes == [404, 404, 429]
    assert limited.status_code == 429
    assert int(limited.headers["Retry-After"]) >= 1
    assert spoofed.status_code == 429
    async with client("198.51.100.2") as other:
        assert (await other.post("/api/demo/resurrect", params={"name": "nope"})).status_code == 404


def test_rate_limiter_window_slides() -> None:
    now = [0.0]
    rl = RateLimiter(2, 10, clock=lambda: now[0])
    assert rl.check("a") is None and rl.check("a") is None
    assert rl.check("a") == pytest.approx(10)
    now[0] = 9.5
    assert rl.check("a") == pytest.approx(0.5)
    assert rl.check("b") is None
    now[0] = 10.0
    assert rl.check("a") is None

async def test_natural_earth_countries_sample_is_allowlisted(pools, monkeypatch) -> None:  # noqa: F811
    """The Altar's "Natural Earth countries" chip: same endpoint, one more allowlisted file."""
    from app.config import settings
    from tests.tools.conftest import SAMPLE_DATA
    monkeypatch.setattr(settings, "sample_data_dir", SAMPLE_DATA)
    assert demo.DEMO_FILES["countries"] == "ne_10m_admin_0_countries.dbf"
    async with client() as c:
        r = await c.post("/api/demo/resurrect", params={"name": "countries"})
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["verification"]["round_trip_verified"] is True
        # Anything else is still refused
        assert (await c.post("/api/demo/resurrect", params={"name": "ne_10m_admin_0_countries.dbf"})).status_code == 404
