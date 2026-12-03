"""
The Graveyard: listing, aggregate headline and demo allowlist (spec 06 R6, R7.5).
"""
from __future__ import annotations

import httpx
import pytest

from app.demo import router as demo
from app.demo.ratelimit import RateLimiter
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import drop_resurrection, pools  # noqa: F401


@pytest.fixture(autouse=True)
def fresh_limiter(monkeypatch):
    monkeypatch.setattr(demo, "limiter", RateLimiter(1000, 60))


@pytest.fixture
def sample_dir(tmp_path, monkeypatch):
    from app.config import settings
    monkeypatch.setattr(settings, "sample_data_dir", tmp_path)
    return tmp_path


def client() -> httpx.AsyncClient:
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=120)


def parish() -> bytes:
    # 1997 header date; digit-only codes and an undeclared UTF-8 name: 2 + 1 naive alterations
    data = bytearray(make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 12}, {"name": "CODE", "type": "C", "length": 5}],
        records=[{"NAME": "Mayagüez", "CODE": "00601"}, {"NAME": "Ponce", "CODE": "00716"}],
        encoding="utf-8", lang_driver_byte=0x00,
    ))
    data[1:4] = bytes([97, 3, 14])
    return bytes(data)


def ledger() -> bytes:
    # Declared cp850 and no digit-only text; one deleted record, so its 2 values would be dropped
    return make_dbf(
        fields=[{"name": "ITEM", "type": "C", "length": 8}, {"name": "COST", "type": "N", "length": 6, "decimal_count": 2}],
        records=[{"ITEM": "Candles", "COST": "  1.50"}, {"ITEM": "Shroud", "COST": "  9.00"}],
        deleted_flags=[False, True], lang_driver_byte=0x02,
    )


@pytest.mark.parametrize("make_dir", [False, True])
async def test_empty_graveyard(pools, sample_dir, make_dir) -> None:  # noqa: F811
    if make_dir:
        (sample_dir / "graveyard").mkdir()
        (sample_dir / "graveyard" / "README.md").write_text("not a dbf")
    async with client() as c:
        body = (await c.get("/api/graveyard")).json()
    assert body["archives"] == [] and body["parsed_count"] == 0 and body["naive_altered_total"] == 0
    assert body["headline"].startswith("The graveyard is empty")


async def test_two_archives_and_one_click_resurrection(pools, sample_dir) -> None:  # noqa: F811
    ip, _ = pools
    g = sample_dir / "graveyard"
    g.mkdir()
    (g / "parish.dbf").write_bytes(parish())
    (g / "ledger.DBF").write_bytes(ledger())
    async with client() as c:
        before = (await c.get("/api/graveyard")).json()
        r = await c.post("/api/demo/resurrect", params={"name": "graveyard:parish.dbf"})
        assert r.status_code == 200, r.text
        made = r.json()
        try:
            again = (await c.post("/api/demo/resurrect", params={"name": "graveyard:parish.dbf"})).json()
            after = (await c.get("/api/graveyard")).json()
        finally:
            await drop_resurrection(ip, made["table_name"], made["resurrection_id"])

    assert [a["filename"] for a in before["archives"]] == ["ledger.DBF", "parish.dbf"]
    ledger_entry, parish_entry = before["archives"]
    assert parish_entry["era"] == "1997-03-14"
    assert parish_entry["encoding"] == "utf-8" and parish_entry["encoding_source"] == "Detected"
    assert parish_entry["record_count"] == 2
    assert parish_entry["naive_rules"] == {"encoding": 1, "leading_zeros": 2, "float": 0, "deleted": 0}
    assert parish_entry["naive_altered_total"] == 3
    assert ledger_entry["encoding"] == "cp850" and ledger_entry["encoding_source"] == "Header-Extracted"
    assert ledger_entry["naive_altered_total"] == 2  # the deleted record's 2 values
    assert before["parsed_count"] == 2 and before["naive_altered_total"] == 5
    assert before["verified_count"] == 0
    assert before["headline"] == (
        "Across 2 real archives, naive imports would have altered 5 values. "
        "Lazarus: 0 in the 0 resurrected and verified so far."
    )

    assert made["reused"] is False and made["verification"]["round_trip_verified"] is True
    assert again["reused"] is True and again["resurrection_id"] == made["resurrection_id"]
    parish_after = next(a for a in after["archives"] if a["filename"] == "parish.dbf")
    assert parish_after["certificate_verified"] is True
    assert parish_after["resurrection_id"] == made["resurrection_id"]
    assert after["verified_count"] == 1


async def test_unparseable_archive_is_listed_with_its_error(pools, sample_dir) -> None:  # noqa: F811
    g = sample_dir / "graveyard"
    g.mkdir()
    (g / "broken.dbf").write_bytes(b"\x03tiny")
    async with client() as c:
        body = (await c.get("/api/graveyard")).json()
    (entry,) = body["archives"]
    assert entry["error"].startswith("ParseError")
    assert body["parsed_count"] == 0


@pytest.mark.parametrize("name", [
    "graveyard:", "graveyard:../tl_2019_us_county.dbf", "graveyard:missing.dbf",
    "graveyard:notes.txt", "graveyard:sub/x.dbf", "graveyard:PARISH.DBF",
])
async def test_graveyard_allowlist(pools, sample_dir, name) -> None:  # noqa: F811
    g = sample_dir / "graveyard"
    (g / "sub").mkdir(parents=True)
    (g / "parish.dbf").write_bytes(parish())
    (g / "notes.txt").write_text("x")
    (g / "sub" / "x.dbf").write_bytes(parish())
    (sample_dir / "tl_2019_us_county.dbf").write_bytes(parish())
    async with client() as c:
        r = await c.post("/api/demo/resurrect", params={"name": name})
    assert r.status_code == 404
