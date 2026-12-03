"""
Source files are kept, deduplicated, in the same transaction; uploads are
idempotent (spec 06 R1, R7.1).
"""
from __future__ import annotations

import hashlib
import uuid

import httpx
import pytest

from app.verifier.source import backfill_sample_sources
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import ctx, drop_resurrection, pools  # noqa: F401


def unique_dbf() -> bytes:
    return make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 40}],
        records=[{"NAME": uuid.uuid4().hex}, {"NAME": "Autauga"}],
    )


def client() -> httpx.AsyncClient:
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=120)


async def _post(c, data: bytes, **params) -> dict:
    r = await c.post("/api/resurrect", files={"file": ("idem.dbf", data, "application/octet-stream")}, params=params)
    assert r.status_code == 200, r.text
    return r.json()


async def _source_count(rp, sha: str) -> int:
    async with rp.acquire() as conn:
        return await conn.fetchval("SELECT count(*) FROM lazarus_meta.source_files WHERE sha256 = $1", sha)


async def test_upload_stores_source_and_is_idempotent(pools) -> None:  # noqa: F811
    ip, rp = pools
    data = unique_dbf()
    sha = hashlib.sha256(data).hexdigest()
    created = []
    try:
        async with client() as c:
            first = await _post(c, data)
            created.append(first)
            assert first["already_resurrected"] is False
            assert await _source_count(rp, sha) == 1
            async with rp.acquire() as conn:
                stored = await conn.fetchval("SELECT bytes FROM lazarus_meta.source_files WHERE sha256 = $1", sha)
            assert bytes(stored) == data

            again = await _post(c, data)
            assert again["already_resurrected"] is True
            assert again["resurrection_id"] == first["resurrection_id"]
            assert again["table_name"] == first["table_name"]
            assert again["verification"]["round_trip_verified"] is True
            assert again["created_at"]

            forced = await _post(c, data, force="true")
            created.append(forced)
            assert forced["already_resurrected"] is False
            assert forced["resurrection_id"] != first["resurrection_id"]
            assert await _source_count(rp, sha) == 1  # deduplicated by SHA-256
    finally:
        for b in created:
            await drop_resurrection(ip, b["table_name"], b["resurrection_id"])


async def test_encoding_override_always_resurrects(pools) -> None:  # noqa: F811
    ip, _ = pools
    data = unique_dbf()
    created = []
    try:
        async with client() as c:
            created.append(await _post(c, data))
            r = await c.post("/api/resurrect", files={"file": ("idem.dbf", data, "application/octet-stream")},
                             data={"encoding": "cp850"})
            body = r.json()
            created.append(body)
            assert body["already_resurrected"] is False and body["encoding"] == "cp850"
    finally:
        for b in created:
            await drop_resurrection(ip, b["table_name"], b["resurrection_id"])


async def test_source_is_written_in_the_same_transaction(pools) -> None:  # noqa: F811
    """A failing source insert rolls back the table and the metadata row too.

    The source bytes exceed the source_files 50 MB CHECK, so the insert fails
    inside the loader's transaction, after the table and metadata were written.
    """
    ip, rp = pools
    data = unique_dbf()
    oversized = data + b"\x00" * (50 * 1024 * 1024)
    sha = hashlib.sha256(oversized).hexdigest()
    from app.parsers import loader
    from app.parsers.dbf import parse_dbf
    from app.parsers.normalise import normalise
    parsed = parse_dbf(data)
    async with rp.acquire() as conn:
        tables_before = await conn.fetchval(
            "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'resurrected'")
    with pytest.raises(Exception, match="source_files_bytes_check"):
        await loader.load(normalise(parsed), parsed, "rollback.dbf", oversized, ip)
    async with rp.acquire() as conn:
        assert await conn.fetchval("SELECT count(*) FROM lazarus_meta.source_files WHERE sha256 = $1", sha) == 0
        assert await conn.fetchval(
            "SELECT count(*) FROM lazarus_meta.resurrections WHERE source_sha256 = $1", sha) == 0
        assert await conn.fetchval(
            "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'resurrected'") == tables_before

async def test_backfill_stores_sample_sources_only_when_needed(ctx) -> None:  # noqa: F811
    # The demo files already have resurrections and stored sources: nothing to do.
    assert await backfill_sample_sources(ctx) == 0
    async with ctx.readonly_pool.acquire() as conn:
        for name in ("tl_2019_us_county.dbf", "injection_fixture.dbf"):
            sha = hashlib.sha256((ctx.sample_data_dir / name).read_bytes()).hexdigest()
            assert await conn.fetchval("SELECT count(*) FROM lazarus_meta.source_files WHERE sha256 = $1", sha) == 1
