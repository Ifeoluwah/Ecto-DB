"""
Spec 11 Task D: dBASE III memo (.dbt). Hand-built fixtures (the .dbt is laid out
here byte by byte, independently of app/ingest/dbt.py's writer): short,
multi-block, empty, missing and non-ASCII cp1252 memos, checked against
dbfread as the oracle; then the API (checksum, column proof, re-verify, round
trip, .dbt SHA-256 on the certificate) and every refusal.
"""
from __future__ import annotations

import hashlib
import json
import struct

import httpx
import pytest

from app.config import settings
from app.ingest.dbt import MemoWriter
from app.ingest.limits import DBT_BLOCK_SIZE, DBT_MAX_BYTES, MEMO_MAX_VALUE_BYTES
from app.parsers.dbf import MemoFieldError, ParseError, parse_dbf
from app.parsers.export_dbf import export_dbf
from app.parsers.normalise import normalise
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import drop_resurrection, pools  # noqa: F401

SHORT = "Rang the bell at noon."
LONG = ("The churchwardens record that the north aisle roof was releaded. " * 30).strip()  # > 3 blocks
NON_ASCII = "Café paid £5 — the naïve sexton’s fee"
MEMOS = [SHORT, LONG, "", None, NON_ASCII]


def memo_pair(memos=MEMOS, encoding="cp1252", version=0x83, lang=0x57, pointers=None, dbt_tail=b""):
    """(.dbf, .dbt) bytes: dBASE III with memo, one C field and one M field."""
    dbt = bytearray(DBT_BLOCK_SIZE)
    ptrs = []
    for m in memos:
        if m is None:
            ptrs.append(" " * 10)
            continue
        ptrs.append(str(len(dbt) // DBT_BLOCK_SIZE).rjust(10))
        chunk = m.encode(encoding) + b"\x1a\x1a"
        dbt += chunk + b"\x00" * (-len(chunk) % DBT_BLOCK_SIZE)
    struct.pack_into("<I", dbt, 0, len(dbt) // DBT_BLOCK_SIZE)
    dbt[16] = 0x03
    dbt += dbt_tail
    if pointers is not None:
        ptrs = pointers
    dbf = bytearray(make_dbf(
        # The test writer pads unknown types with spaces, so NOTES is written as C and retyped M below.
        fields=[{"name": "NAME", "type": "C", "length": 8}, {"name": "NOTES", "type": "C", "length": 10}],
        records=[{"NAME": f"row{i + 1}", "NOTES": p} for i, p in enumerate(ptrs)],
        encoding=encoding, lang_driver_byte=lang,
    ))
    dbf[0] = version
    dbf[32 + 32 + 11] = ord("M")  # NOTES descriptor type byte
    return bytes(dbf), bytes(dbt)


def client() -> httpx.AsyncClient:
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=180)


# --- parsing ---------------------------------------------------------------------

def test_hand_built_memos_parse_exactly(tmp_path):
    dbf, dbt = memo_pair()
    p = parse_dbf(dbf, memo=dbt)
    assert [r["NOTES"] for r in p.records] == MEMOS
    assert p.encoding == "cp1252"
    assert len(LONG.encode()) > 3 * DBT_BLOCK_SIZE
    # dbfread (the test oracle) reads the same memo text from the same files.
    import dbfread
    (tmp_path / "pbt_memo.dbf").write_bytes(dbf)
    (tmp_path / "pbt_memo.dbt").write_bytes(dbt)
    oracle = [r["NOTES"] for r in dbfread.DBF(str(tmp_path / "pbt_memo.dbf"), encoding="cp1252", char_decode_errors="strict")]
    assert [m for m in oracle if m] == [m for m in MEMOS if m]
    # Normalised exactly: no stripping, "" stays "", no memo stays NULL.
    n = normalise(p)
    assert [r["notes"] for r in n.records] == MEMOS


def test_utf8_memo_text_counts_for_detection():
    dbf, dbt = memo_pair(memos=["Ålesund", "Tromsø"], encoding="utf-8", lang=0x00)
    p = parse_dbf(dbf, memo=dbt)
    assert (p.encoding, p.encoding_source) == ("utf-8", "Detected")
    assert [r["NOTES"] for r in p.records] == ["Ålesund", "Tromsø"]


def test_export_writes_a_dbase3_dbt_that_round_trips(tmp_path):
    dbf, dbt = memo_pair()
    p = parse_dbf(dbf, memo=dbt)
    n = normalise(p)
    writer = MemoWriter()
    out = export_dbf(p.fields, n.records, "cp1252", 0x57, memo_writer=writer)
    assert out[0] == 0x83
    again = parse_dbf(out, encoding_override="cp1252", memo=writer.data())
    assert [r["NOTES"] for r in again.records] == MEMOS
    import dbfread
    (tmp_path / "pbt_rt.dbf").write_bytes(out)
    (tmp_path / "pbt_rt.dbt").write_bytes(writer.data())
    assert [r["NOTES"] for r in dbfread.DBF(str(tmp_path / "pbt_rt.dbf"), encoding="cp1252")][:2] == [SHORT, LONG]
    with pytest.raises(ParseError):
        export_dbf(p.fields, n.records, "cp1252", 0x57)  # memo fields need a writer


# --- refusals ---------------------------------------------------------------------

def _refused(dbf, dbt, *needles):
    with pytest.raises(ParseError) as exc:
        parse_dbf(dbf, memo=dbt)
    for n in needles:
        assert n in str(exc.value), str(exc.value)
    return str(exc.value)


def test_a_pointer_past_the_end_of_the_dbt_is_refused():
    dbf, dbt = memo_pair(memos=[SHORT, SHORT], pointers=["         1", "        99"])
    _refused(dbf, dbt, "record 2, field 'NOTES'", "block 99", f"offset {99 * 512:,}", "past the end")


def test_a_pointer_into_the_header_block_is_refused():
    dbf, dbt = memo_pair(memos=[SHORT], pointers=["         0"])
    _refused(dbf, dbt, "record 1, field 'NOTES'", "block 0", "header block")


def test_a_pointer_that_is_not_a_number_is_refused():
    dbf, dbt = memo_pair(memos=[SHORT], pointers=["  1;DROP  "])
    _refused(dbf, dbt, "record 1, field 'NOTES'", "not a block number")


def test_a_memo_without_its_terminator_runs_past_the_end():
    dbf, dbt = memo_pair(memos=[SHORT])
    _refused(dbf, dbt.replace(b"\x1a\x1a", b"..", 1), "record 1, field 'NOTES'", "offset 512", "runs past the end")


def test_an_oversized_memo_value_is_refused():
    big = "x" * (MEMO_MAX_VALUE_BYTES + 10)
    dbf, dbt = memo_pair(memos=[big])
    _refused(dbf, dbt, "record 1, field 'NOTES'", "offset 512", f"longer than {MEMO_MAX_VALUE_BYTES:,} bytes")
    ok_dbf, ok_dbt = memo_pair(memos=["y" * MEMO_MAX_VALUE_BYTES])  # exactly at the limit
    assert len(parse_dbf(ok_dbf, memo=ok_dbt).records[0]["NOTES"]) == MEMO_MAX_VALUE_BYTES


def test_an_oversized_dbt_is_refused():
    dbf, _ = memo_pair(memos=[SHORT])
    _refused(dbf, bytes(DBT_MAX_BYTES + 1), f"limit is {DBT_MAX_BYTES:,}")


def test_undecodable_memo_bytes_name_row_field_and_offset():
    dbf, dbt = memo_pair(memos=["fine", "Ángel"], encoding="utf-8", lang=0x57)  # declared cp1252; 0x81 is undefined
    _refused(dbf, dbt, "record 2, field 'NOTES'", "memo byte 0x81", "cp1252", ".dbt offset")


@pytest.mark.parametrize("version,needle", [(0x8B, "dBASE IV"), (0xF5, "FoxPro"), (0x30, "Visual FoxPro"), (0x03, "not 0x83")])
def test_other_memo_dialects_are_refused(version, needle):
    dbf, dbt = memo_pair(memos=[SHORT], version=version)
    _refused(dbf, dbt, needle, "dBASE III")


def test_a_dbase4_memo_block_is_refused():
    dbf, dbt = memo_pair(memos=[SHORT])
    dbt = dbt[:512] + b"\xff\xff\x08\x00" + dbt[516:]
    _refused(dbf, dbt, "dBASE IV memo block", "offset 512")


def test_a_dbt_with_no_memo_fields_and_memo_fields_without_a_dbt():
    plain = make_dbf(fields=[{"name": "NAME", "type": "C", "length": 4}], records=[{"NAME": "a"}])
    _refused(plain, bytes(512), "no memo (M) fields")
    dbf, _ = memo_pair(memos=[SHORT])
    with pytest.raises(MemoFieldError):
        parse_dbf(dbf)


# --- API ---------------------------------------------------------------------------

async def test_upload_with_dbt_is_verified_everywhere(pools, superuser_dsn):
    ip, rp = pools
    dbf, dbt = memo_pair()
    async with client() as c:
        r = await c.post("/api/resurrect", files={"file": ("pbt_memo_vestry.dbf", dbf), "dbt": ("PBT_MEMO_VESTRY.DBT", dbt)})
        assert r.status_code == 200, r.text
        body = r.json()
        rid, table = body["resurrection_id"], body["table_name"]
        try:
            v = body["verification"]
            assert v["record_count_ok"] and v["checksum_ok"] and v["round_trip_ok"] and v["round_trip_verified"]
            listing = body["sidecars"][0]
            assert listing == {"kind": "dbt", "filename": "PBT_MEMO_VESTRY.DBT", "sha256": hashlib.sha256(dbt).hexdigest(),
                               "size": len(dbt), "used": True}
            async with rp.acquire() as conn:
                notes = [row["notes"] for row in await conn.fetch(f'SELECT notes FROM resurrected."{table}" ORDER BY _lazarus_row')]
                coltype = await conn.fetchval(
                    "SELECT data_type FROM information_schema.columns WHERE table_schema='resurrected' AND table_name=$1 AND column_name='notes'", table)
            assert notes == MEMOS and coltype == "text"
            proof = (await c.get(f"/api/resurrections/{rid}/proof")).json()
            assert proof["all_match"] is True and all(x["passed"] for x in proof["check_results"])
            assert any(col["column"] == "notes" and col["all_match"] for col in proof["columns"])
            assert proof["sidecars"] == [listing]
            manifest = (await c.get(f"/api/resurrections/{rid}/manifest")).json()
            assert any(g.get("lazarus:sidecarKind") == "dbt" and g["lazarus:sha256"] == listing["sha256"] for g in manifest["@graph"])
            rv = (await c.post(f"/api/resurrections/{rid}/reverify")).json()
            assert rv["ok"] is True
            # Tamper with one memo in the table (superuser, test only): re-verify names the row and column.
            import asyncpg
            su = await asyncpg.connect(superuser_dsn)
            try:
                await su.execute(f'UPDATE resurrected."{table}" SET notes = notes || \'!\' WHERE _lazarus_row = 2')
            finally:
                await su.close()
            rv = (await c.post(f"/api/resurrections/{rid}/reverify")).json()
            assert rv["ok"] is False and rv["mismatch_count"] == 1
            assert (rv["mismatches"][0]["_lazarus_row"], rv["mismatches"][0]["column"]) == (2, "notes")
        finally:
            await drop_resurrection(ip, table, rid)


async def test_other_views_answer_for_a_memo_file(pools):
    ip, _ = pools
    dbf, dbt = memo_pair()
    async with client() as c:
        body = (await c.post("/api/resurrect", files={"file": ("pbt_memo_views.dbf", dbf), "dbt": ("pbt_memo_views.dbt", dbt)})).json()
        rid = body["resurrection_id"]
        try:
            ghost = await c.get(f"/api/resurrections/{rid}/ghost")
            assert ghost.status_code == 200, ghost.text
            notes = [f for rec in ghost.json()["records"] for f in rec["fields"] if f["field"] == "NOTES"]
            assert notes[0]["chips"] == ["memo text from .dbt"] and notes[3]["chips"] == ["no memo → NULL"]
            for path in ("naive", "real-tools", "export.sql"):
                r = await c.get(f"/api/resurrections/{rid}/{path}")
                assert r.status_code == 200, (path, r.status_code, r.text[:300])
            assert "Rang the bell at noon." in (await c.get(f"/api/resurrections/{rid}/export.sql")).text
            # The benchmark gives each tool the .dbt too (fair comparison): dbfread reads the memos.
            tools = {t["tool"]: t for t in (await c.get(f"/api/resurrections/{rid}/real-tools")).json()["tools"]}
            assert tools["dbfread_pandas"]["status"] == "ok", tools["dbfread_pandas"]
        finally:
            await drop_resurrection(ip, body["table_name"], rid)


@pytest.mark.parametrize("name,files,status,needle", [
    ("past end", lambda: memo_pair(memos=[SHORT], pointers=["        42"]), 422, "past the end"),
    ("dBASE IV", lambda: memo_pair(memos=[SHORT], version=0x8B), 422, "dBASE IV"),
])
async def test_broken_memo_files_are_refused_and_recorded(pools, name, files, status, needle):
    _, rp = pools
    dbf, dbt = files()
    async with rp.acquire() as conn:
        before = await conn.fetchval("SELECT count(*) FROM lazarus_audit.security_events WHERE event_type = 'ingest_rejected'")
    async with client() as c:
        r = await c.post("/api/resurrect", files={"file": ("pbt_memo_bad.dbf", dbf), "dbt": ("pbt_memo_bad.dbt", dbt)})
    assert r.status_code == status and needle in r.json()["detail"]
    async with rp.acquire() as conn:
        rows = await conn.fetch("SELECT payload_snippet FROM lazarus_audit.security_events WHERE event_type = 'ingest_rejected' ORDER BY seq DESC LIMIT 1")
        after = await conn.fetchval("SELECT count(*) FROM lazarus_audit.security_events WHERE event_type = 'ingest_rejected'")
    assert after == before + 1
    assert json.loads(rows[0]["payload_snippet"]) == {"kind": "dbt_refused", "size": len(dbt), "source": "upload:pbt_memo_bad.dbt"}


async def test_fpt_oversize_mismatch_and_flag(pools, monkeypatch):
    dbf, dbt = memo_pair(memos=[SHORT])
    async with client() as c:
        r = await c.post("/api/resurrect", files={"file": ("pbt_memo_fox.dbf", dbf), "dbt": ("pbt_memo_fox.fpt", dbt)})
        assert r.status_code == 422 and "FoxPro .fpt" in r.json()["detail"]
        r = await c.post("/api/resurrect", files={"file": ("pbt_memo_a.dbf", dbf), "dbt": ("pbt_memo_b.dbt", dbt)})
        assert r.status_code == 422 and "does not belong" in r.json()["detail"]
        r = await c.post("/api/resurrect", files={"file": ("pbt_memo_big.dbf", dbf), "dbt": ("pbt_memo_big.dbt", bytes(DBT_MAX_BYTES + 1))})
        assert r.status_code == 413
        monkeypatch.setattr(settings, "ingest_memo_dbt", False)
        r = await c.post("/api/resurrect", files={"file": ("pbt_memo_a.dbf", dbf), "dbt": ("pbt_memo_a.dbt", dbt)})
        assert r.status_code == 403 and "INGEST_MEMO_DBT" in r.json()["detail"]
