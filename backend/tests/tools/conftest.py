"""
Fixtures for the spec 04 tool layer: pools from the TEST_* DSNs, a ToolContext,
and loaders that clean up their tables and lazarus_meta rows. Audit rows are
append-only and are left in place.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

import asyncpg
import pytest_asyncio

from app.parsers.dbf import parse_dbf
from app.parsers.loader import load
from app.parsers.normalise import normalise
from app.tools.context import ToolContext

SAMPLE_DATA = Path(__file__).resolve().parents[3] / "sample-data"


@pytest_asyncio.fixture
async def pools(ingestor_dsn, readonly_dsn):
    """Pools as lazarus_ingestor and lazarus_readonly, also swapped into app.db.pools."""
    import app.db.pools as pool_module
    ip = await asyncpg.create_pool(ingestor_dsn, min_size=1, max_size=3)
    rp = await asyncpg.create_pool(readonly_dsn, min_size=1, max_size=3)
    old = (pool_module.ingestor_pool, pool_module.readonly_pool)
    pool_module.ingestor_pool, pool_module.readonly_pool = ip, rp
    try:
        yield ip, rp
    finally:
        pool_module.ingestor_pool, pool_module.readonly_pool = old
        await ip.close()
        await rp.close()


@pytest_asyncio.fixture
async def ctx(pools, monkeypatch):
    from app.config import settings
    monkeypatch.setattr(settings, "sample_data_dir", SAMPLE_DATA)
    ip, rp = pools
    return ToolContext(ip, rp, SAMPLE_DATA)


async def drop_resurrection(ip, table: str, resurrection_id: str) -> None:
    async with ip.acquire() as conn:
        await conn.execute(f'DROP TABLE IF EXISTS resurrected."{table}"')
        await conn.execute(
            "DELETE FROM lazarus_meta.resurrections WHERE id = $1::uuid", resurrection_id
        )


@pytest_asyncio.fixture
async def loaded(pools):
    """loaded(data, filename) -> LoadResult; every table it creates is dropped afterwards."""
    ip, _ = pools
    created = []

    async def _load(data: bytes, filename: str = "tool_fixture.dbf"):
        parsed = parse_dbf(data)
        lr = await load(normalise(parsed), parsed, filename, data, ip)
        created.append(lr)
        return lr

    try:
        yield _load
    finally:
        for lr in created:
            await drop_resurrection(ip, lr.table_name, lr.resurrection_id)


@pytest_asyncio.fixture
async def fixture_table(loaded):
    """sample-data/injection_fixture.dbf, loaded."""
    path = SAMPLE_DATA / "injection_fixture.dbf"
    return await loaded(path.read_bytes(), path.name)


@pytest_asyncio.fixture
async def census_table(loaded):
    """sample-data/tl_2019_us_county.dbf, loaded."""
    path = SAMPLE_DATA / "tl_2019_us_county.dbf"
    return await loaded(path.read_bytes(), path.name)
