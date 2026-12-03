"""
Unsupported dBASE / FoxPro dialects are refused loudly (spec 02 follow-up).

Each fixture is hand-built: the binary fields hold real binary values (a
Visual FoxPro currency is a little-endian int64 scaled by 10,000; an integer is
a little-endian int32), including bytes that are not valid text.
"""
from __future__ import annotations

import struct

import httpx
import pytest

from app.parsers.dbf import MemoFieldError, ParseError, UnsupportedFieldTypeError, parse_dbf
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import pools  # noqa: F401


def with_binary(fields: list[dict], name: str, value: bytes) -> bytes:
    """A one-record DBF whose field `name` holds the raw bytes `value`."""
    data = bytearray(make_dbf(fields=fields, records=[{f["name"]: "" for f in fields}], lang_driver_byte=0x03))
    header_length = struct.unpack_from("<H", data, 8)[0]
    offset = header_length + 1  # after the deletion flag
    for f in fields:
        if f["name"] == name:
            data[offset: offset + f["length"]] = value
            break
        offset += f["length"]
    return bytes(data)


def currency_dbf() -> bytes:
    fields = [{"name": "ITEM", "type": "C", "length": 8}, {"name": "AMOUNT", "type": "Y", "length": 8, "decimal_count": 4}]
    return with_binary(fields, "AMOUNT", struct.pack("<q", -12_345_6789))  # contains 0xFF bytes


def integer_dbf() -> bytes:
    fields = [{"name": "ID", "type": "I", "length": 4}, {"name": "NAME", "type": "C", "length": 8}]
    return with_binary(fields, "ID", struct.pack("<i", -2))  # FE FF FF FF


def memo_dbf() -> bytes:
    fields = [{"name": "NAME", "type": "C", "length": 8}, {"name": "NOTES", "type": "M", "length": 10}]
    return make_dbf(fields=fields, records=[{"NAME": "Autauga", "NOTES": ""}])


def test_currency_field_refused() -> None:
    with pytest.raises(UnsupportedFieldTypeError) as info:
        parse_dbf(currency_dbf())
    assert info.value.reasons == ["Field AMOUNT is type 'Y' (Visual FoxPro currency), not supported yet"]
    assert isinstance(info.value, ParseError) is False  # its own class, not a generic parse error
    assert str(info.value) == "Field AMOUNT is type 'Y' (Visual FoxPro currency), not supported yet"


def test_integer_field_refused() -> None:
    with pytest.raises(UnsupportedFieldTypeError) as info:
        parse_dbf(integer_dbf())
    assert info.value.reasons == ["Field ID is type 'I' (Visual FoxPro integer, 4-byte binary), not supported yet"]


def test_memo_field_refused_with_sidecar_explanation() -> None:
    with pytest.raises(MemoFieldError) as info:
        parse_dbf(memo_dbf())
    (reason,) = info.value.reasons
    assert reason.startswith("Field NOTES is type 'M' (memo)")
    assert ".dbt" in reason and ".fpt" in reason
    assert "refuses the file rather than lose that text silently" in reason


def test_every_offending_field_is_listed_and_memo_wins() -> None:
    fields = [
        {"name": "AMOUNT", "type": "Y", "length": 8},
        {"name": "NOTES", "type": "M", "length": 10},
        {"name": "STAMP", "type": "T", "length": 8},
        {"name": "ODD", "type": "Z", "length": 2},
    ]
    with pytest.raises(MemoFieldError) as info:
        parse_dbf(make_dbf(fields=fields, records=[{}]))
    assert [r.split(" is type")[0] for r in info.value.reasons] == ["Field AMOUNT", "Field NOTES", "Field STAMP", "Field ODD"]
    assert info.value.reasons[2] == "Field STAMP is type 'T' (Visual FoxPro datetime, binary), not supported yet"
    assert info.value.reasons[3] == "Field ODD is type 'Z' (unknown dialect), not supported yet"


@pytest.mark.parametrize("make, kind, fragment", [
    (currency_dbf, "UnsupportedFieldTypeError", "'Y' (Visual FoxPro currency)"),
    (integer_dbf, "UnsupportedFieldTypeError", "'I' (Visual FoxPro integer"),
    (memo_dbf, "MemoFieldError", ".dbt (dBASE) or .fpt (FoxPro)"),
])
async def test_upload_is_refused_with_reasons_and_nothing_is_created(pools, make, kind, fragment) -> None:  # noqa: F811
    _, rp = pools
    from app.main import app
    async with rp.acquire() as conn:
        before = await conn.fetchval("SELECT count(*) FROM lazarus_meta.resurrections")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.post("/api/resurrect", files={"file": ("dialect.dbf", make(), "application/octet-stream")})
    assert r.status_code == 422
    body = r.json()
    assert body["refused"] is True
    assert body["detail"].startswith(f"{kind}: ")
    assert len(body["reasons"]) == 1 and fragment in body["reasons"][0]
    async with rp.acquire() as conn:
        assert await conn.fetchval("SELECT count(*) FROM lazarus_meta.resurrections") == before
