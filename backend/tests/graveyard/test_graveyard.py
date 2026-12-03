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
    # 1997 header date; digit-only codes and an undeclared UTF-8 name
    data = bytearray(make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 12}, {"name": "CODE", "type": "C", "length": 5}],
        records=[{"NAME": "Mayagüez", "CODE": "00601"}, {"NAME": "Ponce", "CODE": "00716"}],
        encoding="utf-8", lang_driver_byte=0x00,
    ))
    data[1:4] = bytes([97, 3, 14])
    return bytes(data)


def ledger() -> bytes:
    # Declared cp850 and no digit-only text; one deleted record (2 values)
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
    assert body["archives"] == [] and body["parsed_count"] == 0 and body["real_altered_total"] == 0
    assert body["headline"] == (
        "The graveyard is empty. Add real legacy .dbf files to sample-data/graveyard/ to see what standard tools do to them."
    )
    assert "naive" not in body["headline"].lower()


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
    # Measured with the pinned tools (see test_realtools): GDAL garbles the UTF-8 name, the CSV round
    # trip also drops the codes' leading zeros, and dbfread refuses the undeclared UTF-8 bytes.
    totals = lambda e: {t["tool"]: t["total_altered"] for t in e["real_tools"]}  # noqa: E731
    assert totals(parish_entry) == {"gdal": 1, "dbfread_pandas": None, "csv_round_trip": 3}
    assert parish_entry["real_tools"][1]["error"].startswith("UnicodeDecodeError")
    assert parish_entry["worst_tool"] == "csv_round_trip" and parish_entry["real_altered_total"] == 3
    assert ledger_entry["encoding"] == "cp850" and ledger_entry["encoding_source"] == "Header-Extracted"
    # Every tool skips the deleted record: its 2 values
    assert totals(ledger_entry) == {"gdal": 2, "dbfread_pandas": 2, "csv_round_trip": 2}
    assert before["parsed_count"] == 2
    by_tool = {t["tool"]: t for t in before["tool_totals"]}
    assert by_tool["gdal"]["total_altered"] == 3 and by_tool["gdal"]["archives_failed"] == 0
    assert by_tool["dbfread_pandas"]["total_altered"] == 2 and by_tool["dbfread_pandas"]["archives_failed"] == 1
    assert by_tool["csv_round_trip"]["total_altered"] == 5
    assert before["worst_tool"] == "csv_round_trip" and before["real_altered_total"] == 5
    assert before["verified_count"] == 0
    assert "naive" not in repr(before).lower()
    assert before["headline"] == (
        "Across 2 real archives, a pandas CSV round trip (default settings) silently altered 5 values. "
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


# ---------------------------------------------------------------------------
# The real Historic England sample in sample-data/graveyard/ (OGL v3.0)
# ---------------------------------------------------------------------------
HE_FILE = "Scheduled_Monuments.dbf"


@pytest.fixture
def real_sample_dir(monkeypatch):
    from app.config import settings
    from tests.tools.conftest import SAMPLE_DATA
    if not (SAMPLE_DATA / "graveyard" / HE_FILE).is_file():
        pytest.skip(f"sample-data/graveyard/{HE_FILE} is not present")
    monkeypatch.setattr(settings, "sample_data_dir", SAMPLE_DATA)
    return SAMPLE_DATA


async def test_graveyard_lists_the_historic_england_sample(pools, real_sample_dir) -> None:  # noqa: F811
    from app.parsers.dbf import parse_dbf
    header = parse_dbf((real_sample_dir / "graveyard" / HE_FILE).read_bytes()).header
    async with client() as c:
        body = (await c.get("/api/graveyard")).json()
    entry = next(a for a in body["archives"] if a["filename"] == HE_FILE)
    assert entry["error"] is None
    assert entry["demo_name"] == f"graveyard:{HE_FILE}"
    assert entry["record_count"] == header["record_count"]
    assert entry["encoding"] == "utf-8" and entry["encoding_source"] == "Detected"  # LDID 0x00, UTF-8 bytes
    assert entry["era"] == (f"{1900 + header['last_update_yy']:04d}-{header['last_update_mm']:02d}-"
                            f"{header['last_update_dd']:02d}")
    assert {t["tool"] for t in entry["real_tools"]} == {"gdal", "dbfread_pandas", "csv_round_trip"}
    assert entry["real_altered_total"] is not None
    assert body["parsed_count"] >= 1


def test_the_historic_england_sample_is_on_the_demo_allowlist(real_sample_dir) -> None:
    assert demo.demo_path(f"graveyard:{HE_FILE}") == real_sample_dir / "graveyard" / HE_FILE


async def test_file_facts_are_cached_until_the_file_changes(pools, sample_dir, monkeypatch) -> None:  # noqa: F811
    import os

    from app.graveyard import router as gy
    parses = []
    real_parse = gy.parse_dbf
    monkeypatch.setattr(gy, "parse_dbf", lambda data: parses.append(1) or real_parse(data))
    g = sample_dir / "graveyard"
    g.mkdir()
    path = g / "parish.dbf"
    path.write_bytes(parish())
    async with client() as c:
        first = (await c.get("/api/graveyard")).json()
        second = (await c.get("/api/graveyard")).json()
        assert len(parses) == 1 and first == second
        # A changed file (one record fewer) is read again
        path.write_bytes(make_dbf(fields=[{"name": "NAME", "type": "C", "length": 12}], records=[{"NAME": "Ponce"}]))
        os.utime(path, ns=(path.stat().st_atime_ns, path.stat().st_mtime_ns + 1_000_000_000))
        third = (await c.get("/api/graveyard")).json()
    assert len(parses) == 2
    assert first["archives"][0]["record_count"] == 2 and third["archives"][0]["record_count"] == 1
