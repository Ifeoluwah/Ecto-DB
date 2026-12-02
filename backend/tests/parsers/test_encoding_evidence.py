"""
backend/tests/parsers/test_encoding_evidence.py

GET /api/resurrections/{id} -> encoding_evidence (spec 05 polish, item 3).

The count is rebuilt from the resurrected table, so each test checks it against
the ground truth: the number of bytes > 0x7F in the original file's record area.
"""
from __future__ import annotations

import glob
import os
import struct
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

import asyncpg
import httpx
import pytest
import pytest_asyncio

from app.parsers.dbf import parse_dbf
from app.parsers.loader import load
from app.parsers.normalise import normalise
from tests.helpers.dbf_writer import make_dbf

ROOT = os.path.join(os.path.dirname(__file__), "..", "..", "..")


def raw_non_ascii(data: bytes) -> int:
    """Ground truth: bytes > 0x7F in the record area of a DBF file."""
    n_records = struct.unpack_from("<I", data, 4)[0]
    header_length, record_length = struct.unpack_from("<HH", data, 8)
    area = data[header_length: header_length + n_records * record_length]
    return sum(b > 0x7F for b in area)


@pytest_asyncio.fixture
async def pools(ingestor_dsn, readonly_dsn):
    import app.db.pools as pool_module
    ip = await asyncpg.create_pool(ingestor_dsn, min_size=1, max_size=3)
    rp = await asyncpg.create_pool(readonly_dsn, min_size=1, max_size=3)
    old = (pool_module.ingestor_pool, pool_module.readonly_pool)
    pool_module.ingestor_pool, pool_module.readonly_pool = ip, rp
    created: list = []
    try:
        yield ip, rp, created
    finally:
        async with ip.acquire() as conn:
            for lr in created:
                await conn.execute(f'DROP TABLE IF EXISTS resurrected."{lr.table_name}"')
                await conn.execute("DELETE FROM lazarus_meta.resurrections WHERE id = $1::uuid", lr.resurrection_id)
        pool_module.ingestor_pool, pool_module.readonly_pool = old
        await ip.close()
        await rp.close()


async def resurrect_and_get(pools, data: bytes, filename: str) -> dict:
    ip, _, created = pools
    parsed = parse_dbf(data)
    lr = await load(normalise(parsed), parsed, filename, data, ip)
    created.append(lr)
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get(f"/api/resurrections/{lr.resurrection_id}")
    assert resp.status_code == 200, resp.text
    return resp.json()


FIELDS = [{"name": "NAME", "type": "C", "length": 24}, {"name": "POP", "type": "N", "length": 6}]


async def test_detected_utf8_counts_utf8_bytes_and_picks_first_live_example(pools) -> None:
    data = make_dbf(
        fields=FIELDS,
        records=[
            {"NAME": "Ñdeleted", "POP": "     1"},   # deleted: not the example
            {"NAME": "Autauga", "POP": "     2"},
            {"NAME": "Mayagüez", "POP": "     3"},
            {"NAME": "Doña Ana", "POP": "     4"},
        ],
        encoding="utf-8",
        deleted_flags=[True, False, False, False],
        lang_driver_byte=0x00,
    )
    body = await resurrect_and_get(pools, data, "evidence_utf8.dbf")
    assert (body["encoding"], body["encoding_source"]) == ("utf-8", "Detected")
    ev = body["encoding_evidence"]
    assert ev["non_ascii_bytes"] == raw_non_ascii(data) == 6  # Ñ, ü, ñ: 2 bytes each
    assert ev["example"] == "Mayagüez"


async def test_assumed_cp1252_counts_single_bytes(pools) -> None:
    data = make_dbf(
        fields=FIELDS,
        records=[{"NAME": "Plain", "POP": "     1"}, {"NAME": "Cost is £9.99", "POP": "     2"}],
        encoding="cp1252",
        lang_driver_byte=0x00,
    )
    body = await resurrect_and_get(pools, data, "evidence_cp1252.dbf")
    assert (body["encoding"], body["encoding_source"]) == ("cp1252", "Assumed")
    ev = body["encoding_evidence"]
    assert ev["non_ascii_bytes"] == raw_non_ascii(data) == 1
    assert ev["example"] == "Cost is £9.99"


async def test_assumed_ascii_only_has_zero_and_no_example(pools) -> None:
    data = make_dbf(fields=FIELDS, records=[{"NAME": "Autauga", "POP": "     1"}], lang_driver_byte=0x00)
    body = await resurrect_and_get(pools, data, "evidence_ascii.dbf")
    assert body["encoding_source"] == "Assumed"
    assert body["encoding_evidence"] == {"non_ascii_bytes": 0, "example": None}


async def test_header_extracted_has_no_evidence(pools) -> None:
    data = make_dbf(fields=FIELDS, records=[{"NAME": "Café", "POP": "     1"}], lang_driver_byte=0x57)
    body = await resurrect_and_get(pools, data, "evidence_header.dbf")
    assert body["encoding_source"] == "Header-Extracted"
    assert body["encoding_evidence"] is None


async def test_tiger_county_evidence_matches_raw_file(pools) -> None:
    paths = glob.glob(os.path.join(ROOT, "sample-data", "tl_*.dbf"))
    if not paths:
        pytest.skip("TIGER file not present")
    data = open(paths[0], "rb").read()
    body = await resurrect_and_get(pools, data, os.path.basename(paths[0]))
    assert body["encoding_source"] == "Detected"
    ev = body["encoding_evidence"]
    assert ev["non_ascii_bytes"] == raw_non_ascii(data)
    assert ev["non_ascii_bytes"] > 0
    assert any(ord(ch) > 0x7F for ch in ev["example"])
