"""
GET /api/demo/samples: the Altar's sample chips read their facts from the files (Altar polish).
"""
from __future__ import annotations

import httpx
import pytest

from app.parsers.dbf import parse_dbf
from tests.helpers.dbf_writer import make_dbf


@pytest.fixture
def sample_dir(tmp_path, monkeypatch):
    from app.config import settings
    monkeypatch.setattr(settings, "sample_data_dir", tmp_path)
    return tmp_path


def client() -> httpx.AsyncClient:
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def test_facts_come_from_each_file(sample_dir) -> None:
    census = make_dbf(fields=[{"name": "NAME", "type": "C", "length": 10}],
                      records=[{"NAME": "Autauga"}, {"NAME": "Baldwin"}, {"NAME": "Barbour"}], lang_driver_byte=0x03)
    (sample_dir / "tl_2019_us_county.dbf").write_bytes(census)
    (sample_dir / "injection_fixture.dbf").write_bytes(b"\x03tiny")  # unreadable: an error, never a guess
    g = sample_dir / "graveyard"
    g.mkdir()
    (g / "pbt_monuments.dbf").write_bytes(make_dbf(
        fields=[{"name": "N", "type": "C", "length": 12}], records=[{"N": "Mayagüez"}] * 5,
        encoding="utf-8", lang_driver_byte=0x00))
    async with client() as c:
        body = (await c.get("/api/demo/samples")).json()["samples"]
    by_name = {s["name"]: s for s in body}
    assert list(by_name) == ["census", "injection", "graveyard:pbt_monuments.dbf"]  # countries file absent: not offered
    expected = parse_dbf(census)
    assert by_name["census"]["record_count"] == expected.header["record_count"] == 3
    assert by_name["census"]["encoding"] == expected.encoding
    assert by_name["census"]["encoding_source"] == "Header-Extracted"
    assert by_name["injection"]["error"].startswith("ParseError") and "record_count" not in by_name["injection"]
    mon = by_name["graveyard:pbt_monuments.dbf"]
    assert mon["record_count"] == 5 and mon["encoding"] == "utf-8" and mon["encoding_source"] == "Detected"


async def test_a_changed_file_gives_new_facts(sample_dir) -> None:
    import os
    path = sample_dir / "tl_2019_us_county.dbf"
    path.write_bytes(make_dbf(fields=[{"name": "A", "type": "C", "length": 2}], records=[{"A": "x"}]))
    async with client() as c:
        first = (await c.get("/api/demo/samples")).json()["samples"][0]["record_count"]
        path.write_bytes(make_dbf(fields=[{"name": "A", "type": "C", "length": 2}], records=[{"A": "x"}, {"A": "y"}]))
        os.utime(path, ns=(path.stat().st_atime_ns, path.stat().st_mtime_ns + 1_000_000_000))
        second = (await c.get("/api/demo/samples")).json()["samples"][0]["record_count"]
    assert (first, second) == (1, 2)
