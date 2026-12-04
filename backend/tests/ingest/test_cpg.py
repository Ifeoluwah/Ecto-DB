"""
Spec 11 Task B: .cpg sidecar pairing (R2). Units for the allowlist and the
encoding precedence, then the API: stored SHA-256 on the certificate and the
manifest, and refusals (unknown code page, oversized, lying .cpg) with a
security event that never holds the file's contents.
"""
from __future__ import annotations

import hashlib
import json

import httpx
import pytest

from app.config import settings
from app.ingest.cpg import ALLOWLIST, SOURCE_LABEL, check_pair, parse_cpg
from app.ingest.limits import CPG_MAX_BYTES
from app.ingest.security import IngestRejected
from app.parsers.dbf import ParseError, parse_dbf
from app.tools.catalog import read_certificate
from app.tools.context import ToolContext
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import drop_resurrection, pools  # noqa: F401

NAME = [{"name": "NAME", "type": "C", "length": 12}]


def client() -> httpx.AsyncClient:
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=180)


def cp437_file(lang: int = 0x00) -> bytes:
    # "Düsseldorf" in cp437 (0x81 is ü); not valid UTF-8, so detection alone would assume cp1252 ("Ã¼"-style errors).
    return make_dbf(fields=NAME, records=[{"NAME": "Düsseldorf"}, {"NAME": "Köln"}], encoding="cp437", lang_driver_byte=lang)


# --- allowlist ---------------------------------------------------------------

@pytest.mark.parametrize("text,codec", [
    (b"UTF-8", "utf-8"), (b"utf8\n", "utf-8"), (b"65001", "utf-8"),
    (b"1252", "cp1252"), (b" Windows-1252 \r\n", "cp1252"), (b"ANSI 1252", "cp1252"),
    (b"437", "cp437"), (b"OEM 850", "cp850"), (b"852", "cp852"), (b"cp866", "cp866"), (b"1250", "cp1250"),
    (b"ISO-8859-1", "latin-1"), (b"latin1", "latin-1"), (b"\xef\xbb\xbf88591", "latin-1"),
])
def test_allowlisted_code_pages(text, codec):
    assert parse_cpg(text) == codec


def test_allowlist_values_are_exactly_the_spec_codecs():
    assert set(ALLOWLIST.values()) == {"utf-8", "cp1252", "cp437", "cp850", "cp852", "cp866", "cp1250", "latin-1"}


@pytest.mark.parametrize("text", [b"cp1251", b"UTF-16", b"big5", b"rot13", b"../../etc/passwd", b"mbcs", b"", b"  \n"])
def test_unknown_code_pages_are_refused_without_a_codec_lookup(text, monkeypatch):
    import codecs
    looked_up = []
    monkeypatch.setattr(codecs, "lookup", lambda name: looked_up.append(name))
    with pytest.raises(IngestRejected) as exc:
        parse_cpg(text)
    assert exc.value.status == 422
    assert looked_up == []
    assert text.decode(errors="ignore").strip() == "" or text.decode(errors="ignore") not in exc.value.reason


def test_oversized_and_binary_cpg_are_refused():
    with pytest.raises(IngestRejected) as big:
        parse_cpg(b"1" * (CPG_MAX_BYTES + 1))
    assert big.value.status == 413 and big.value.kind == "cpg_oversized"
    assert parse_cpg(b" " * (CPG_MAX_BYTES - 4) + b"1252") == "cp1252"  # exactly at the limit
    with pytest.raises(IngestRejected) as binary:
        parse_cpg(b"12\x0052")
    assert binary.value.kind == "cpg_not_text"


def test_pairing_is_by_stem_case_insensitive():
    check_pair("parish.dbf", "PARISH.CPG", ".cpg")
    check_pair("Parish.DBF", "parish.cpg", ".cpg")
    for other in ("ledger.cpg", "parish.dbf.cpg", "parish.txt"):
        with pytest.raises(IngestRejected):
            check_pair("parish.dbf", other, ".cpg")


# --- precedence: user override > .cpg > header byte > detection ---------------

def test_precedence():
    data = cp437_file(lang=0x02)  # header says cp850 (which also decodes these bytes)
    assert (parse_dbf(data).encoding, parse_dbf(data).encoding_source) == ("cp850", "Header-Extracted")
    sidecar = parse_dbf(data, declared_encoding="cp437")
    assert (sidecar.encoding, sidecar.encoding_source) == ("cp437", SOURCE_LABEL)
    assert sidecar.records[0]["NAME"] == "Düsseldorf"
    user = parse_dbf(data, encoding_override="cp850", declared_encoding="cp437")
    assert (user.encoding, user.encoding_source) == ("cp850", "User-Specified")
    undeclared = parse_dbf(make_dbf(fields=NAME, records=[{"NAME": "Ångström"}], encoding="utf-8", lang_driver_byte=0))
    assert undeclared.encoding_source == "Detected"


def test_a_lying_cpg_fails_strictly_naming_row_and_field():
    utf8 = make_dbf(fields=NAME, records=[{"NAME": "Paris"}, {"NAME": "Ángel"}], encoding="utf-8", lang_driver_byte=0)
    with pytest.raises(ParseError) as exc:
        parse_dbf(utf8, declared_encoding="cp1252")  # "Á" is C3 81 in UTF-8; 0x81 is undefined in cp1252
    msg = str(exc.value)
    assert "record 2, field 'NAME'" in msg and "cp1252" in msg and ".cpg" in msg


# --- API ---------------------------------------------------------------------

async def latest_events(rp, n=5):
    async with rp.acquire() as conn:
        return await conn.fetch(
            "SELECT event_type, payload_snippet, blocked_reason FROM lazarus_audit.security_events "
            "WHERE event_type = 'ingest_rejected' ORDER BY seq DESC LIMIT $1", n,
        )


async def test_upload_with_cpg_is_declared_stored_and_listed(pools):
    ip, rp = pools
    data, cpg = cp437_file(), b"437\r\n"
    async with client() as c:
        r = await c.post("/api/resurrect", files={"file": ("pbt_cpg_parish.dbf", data), "cpg": ("PBT_CPG_PARISH.CPG", cpg)})
        assert r.status_code == 200, r.text
        body = r.json()
        rid = body["resurrection_id"]
        try:
            assert (body["encoding"], body["encoding_source"]) == ("cp437", "Sidecar-declared (.cpg)")
            assert body["verification"]["round_trip_verified"] is True
            listing = {"kind": "cpg", "filename": "PBT_CPG_PARISH.CPG", "sha256": hashlib.sha256(cpg).hexdigest(),
                       "size": len(cpg), "used": True, "declares": "cp437"}
            assert body["sidecars"] == [listing]
            detail = (await c.get(f"/api/resurrections/{rid}")).json()
            assert detail["sidecars"] == [listing]
            ctx = ToolContext(ip, rp, settings.sample_data_dir)
            assert (await read_certificate(ctx, rid))["sidecars"] == [listing]
            proof = (await c.get(f"/api/resurrections/{rid}/proof")).json()
            assert proof["sidecars"] == [listing] and proof["all_match"] is True
            manifest = (await c.get(f"/api/resurrections/{rid}/manifest")).json()
            ent = [g for g in manifest["@graph"] if g.get("lazarus:sidecarKind") == "cpg"]
            assert ent and ent[0]["lazarus:sha256"] == listing["sha256"] and ent[0]["lazarus:declares"] == "cp437"
            activity = next(g for g in manifest["@graph"] if g["@type"] == "prov:Activity")
            assert {"@id": f"urn:sha256:{listing['sha256']}"} in activity["prov:used"]
            async with rp.acquire() as conn:
                stored = await conn.fetchval("SELECT bytes FROM lazarus_meta.sidecar_files WHERE sha256 = $1", listing["sha256"])
            assert bytes(stored) == cpg
            # Re-verify re-reads the stored source with the resolved encoding.
            rv = await c.post(f"/api/resurrections/{rid}/reverify")
            assert rv.status_code == 200 and rv.json()["ok"] is True, rv.text
        finally:
            await drop_resurrection(ip, body["table_name"], rid)


async def test_user_override_outranks_the_cpg_which_is_still_listed(pools):
    ip, _ = pools
    async with client() as c:
        r = await c.post("/api/resurrect", data={"encoding": "cp850"},
                         files={"file": ("pbt_cpg_over.dbf", cp437_file()), "cpg": ("pbt_cpg_over.cpg", b"437")})
        body = r.json()
        try:
            assert r.status_code == 200, r.text
            assert (body["encoding"], body["encoding_source"]) == ("cp850", "User-Specified")
            assert body["sidecars"][0]["used"] is False
        finally:
            await drop_resurrection(ip, body["table_name"], body["resurrection_id"])


@pytest.mark.parametrize("cpg,status,kind", [
    (b"cp1251", 422, "cpg_unknown_codepage"),
    (b"1252" + b" " * CPG_MAX_BYTES, 413, "cpg_oversized"),
])
async def test_bad_cpg_is_refused_with_a_security_event_without_contents(pools, cpg, status, kind):
    ip, rp = pools
    async with rp.acquire() as conn:
        before = await conn.fetchval("SELECT count(*) FROM lazarus_audit.security_events")
        n_res = await conn.fetchval("SELECT count(*) FROM lazarus_meta.resurrections")
    async with client() as c:
        r = await c.post("/api/resurrect", files={"file": ("pbt_cpg_bad.dbf", cp437_file()), "cpg": ("pbt_cpg_bad.cpg", cpg)})
    assert r.status_code == status, r.text
    async with rp.acquire() as conn:
        assert await conn.fetchval("SELECT count(*) FROM lazarus_audit.security_events") == before + 1
        assert await conn.fetchval("SELECT count(*) FROM lazarus_meta.resurrections") == n_res  # nothing imported
    ev = (await latest_events(rp, 1))[0]
    payload = json.loads(ev["payload_snippet"])
    # The API reads at most one byte past the limit, so that is the size it can report.
    assert payload == {"kind": kind, "size": min(len(cpg), CPG_MAX_BYTES + 1), "source": "upload:pbt_cpg_bad.cpg"}
    assert "cp1251" not in ev["payload_snippet"] + (ev["blocked_reason"] or "")


async def test_lying_cpg_is_refused_with_a_clear_message(pools):
    utf8 = make_dbf(fields=NAME, records=[{"NAME": "Ángel"}], encoding="utf-8", lang_driver_byte=0)
    async with client() as c:
        r = await c.post("/api/resurrect", files={"file": ("pbt_cpg_lie.dbf", utf8), "cpg": ("pbt_cpg_lie.cpg", b"1252")})
    assert r.status_code == 422
    detail = r.json()["detail"]
    assert "record 1, field 'NAME'" in detail and "the .cpg does not match the file" in detail


async def test_mismatched_stem_and_disabled_flag_are_refused(pools, monkeypatch):
    async with client() as c:
        r = await c.post("/api/resurrect", files={"file": ("pbt_cpg_a.dbf", cp437_file()), "cpg": ("pbt_cpg_b.cpg", b"437")})
        assert r.status_code == 422 and "does not belong" in r.json()["detail"]
        monkeypatch.setattr(settings, "ingest_cpg", False)
        r = await c.post("/api/resurrect", files={"file": ("pbt_cpg_a.dbf", cp437_file()), "cpg": ("pbt_cpg_a.cpg", b"437")})
        assert r.status_code == 403 and "INGEST_CPG" in r.json()["detail"]
        assert (await c.get("/api/ingest/features")).json()["cpg"] is False
