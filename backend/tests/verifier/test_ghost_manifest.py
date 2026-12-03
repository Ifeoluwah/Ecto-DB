"""
Ghost Diff rows and the verification manifest (spec 06 R4.1, R4.2).
"""
from __future__ import annotations

import json

import httpx

from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import ctx, loaded, pools  # noqa: F401

FIELDS = [
    {"name": "NAME", "type": "C", "length": 12},
    {"name": "PHONE", "type": "C", "length": 12},
    {"name": "AMOUNT", "type": "N", "length": 8, "decimal_count": 2},
    {"name": "BORN", "type": "D", "length": 8},
    {"name": "OK", "type": "L", "length": 1},
]
RECORDS = [
    {"NAME": "Mayagüez", "PHONE": "205-555-0142", "AMOUNT": "   12.50", "BORN": "19470102", "OK": "T"},
    {"NAME": "Baldwin", "PHONE": "", "AMOUNT": "        ", "BORN": "        ", "OK": "?"},
] + [{"NAME": f"R{i}", "PHONE": "", "AMOUNT": "    1.00", "BORN": "20000101", "OK": "F"} for i in range(3, 26)]


def client():
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def test_ghost_rows_raw_vs_typed_with_chips(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(make_dbf(fields=FIELDS, records=RECORDS, encoding="utf-8", lang_driver_byte=0x00,
                               deleted_flags=[False, True] + [False] * 23))
    async with client() as c:
        body = (await c.get(f"/api/resurrections/{lr.resurrection_id}/ghost")).json()
        page2 = (await c.get(f"/api/resurrections/{lr.resurrection_id}/ghost", params={"row": 21})).json()
        too_many = await c.get(f"/api/resurrections/{lr.resurrection_id}/ghost", params={"limit": 21})
    assert body["total_records"] == 25 and body["start_row"] == 1
    assert len(body["records"]) == 20
    first = {f["field"]: f for f in body["records"][0]["fields"]}
    name = first["NAME"]
    assert name["raw_text"] == "Mayagüez   "  # 12 bytes: 9 UTF-8 bytes + 3 spaces of padding
    assert name["raw_hex"].startswith("4D 61 79 61 67 C3 BC 65 7A 20")
    assert name["typed"] == "Mayagüez" and name["pg_type"] == "TEXT"
    assert name["chips"] == ["padding removed", "detected UTF-8"]
    assert first["AMOUNT"]["typed"] == "12.50" and first["AMOUNT"]["chips"] == ["Decimal", "padding removed"]
    assert first["BORN"]["typed"] == "1947-01-02" and first["BORN"]["chips"] == ["YYYYMMDD → date"]
    assert first["OK"]["typed"] is True and first["OK"]["chips"] == ["T → boolean"]
    # PII: the phone value is withheld on both sides, and its raw bytes are not shown
    assert first["PHONE"]["raw_text"] == first["PHONE"]["typed"] == "[REDACTED:PHONE]"
    assert first["PHONE"]["raw_hex"] is None and first["PHONE"]["pii_withheld"] is True
    assert "205-555-0142" not in json.dumps(body)

    second = {f["field"]: f for f in body["records"][1]["fields"]}
    assert body["records"][1]["deleted"] is True and body["records"][1]["deletion_flag"] == "*"
    assert second["AMOUNT"]["typed"] is None and second["AMOUNT"]["chips"] == ["blank → NULL"]
    assert second["BORN"]["chips"] == ["blank → NULL"]
    assert second["OK"]["chips"] == ["? → NULL"]
    assert [r["row"] for r in page2["records"]] == [21, 22, 23, 24, 25]
    assert too_many.status_code == 422


async def test_manifest_is_unsigned_prov_jsonld(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(make_dbf(fields=FIELDS, records=RECORDS[:3]))
    async with client() as c:
        r = await c.get(f"/api/resurrections/{lr.resurrection_id}/manifest")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/ld+json")
    assert "attachment" in r.headers["content-disposition"] and ".jsonld" in r.headers["content-disposition"]
    m = r.json()
    assert m["@context"]["prov"] == "http://www.w3.org/ns/prov#"
    assert m["lazarus:signed"] is False and "not signed" in m["lazarus:note"]
    graph = {n["@type"] if n["@type"] != "prov:Entity" else n["@id"].split(":")[1]: n for n in m["@graph"]}
    source, activity, table = graph["sha256"], graph["prov:Activity"], graph["lazarus-db"]
    assert activity["prov:used"]["@id"] == source["@id"]
    assert table["prov:wasGeneratedBy"]["@id"] == activity["@id"]
    assert table["prov:wasDerivedFrom"]["@id"] == source["@id"]
    assert table["lazarus:loadedRecordCount"] == 3 and source["lazarus:headerRecordCount"] == 3
    assert table["lazarus:allColumnsMatch"] is True
    assert [p["lazarus:column"] for p in table["lazarus:columnProofs"]] == ["name", "phone", "amount", "born", "ok"]
    assert len(table["lazarus:tableChecksum"]) == 64
    text = json.dumps(m).lower()
    for banned in ("tamper-proof", "immutable", "cryptographic proof"):
        assert banned not in text
