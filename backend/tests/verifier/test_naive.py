"""
Naive import simulation on a hand-built DBF with known answers (spec 06 R3, R7.3).
"""
from __future__ import annotations

import hashlib

import httpx

from app.parsers.dbf import parse_dbf
from app.parsers.normalise import normalise
from app.verifier.naive import headline, simulate
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import SAMPLE_DATA, ctx, loaded, pools  # noqa: F401

FIELDS = [
    {"name": "NAME", "type": "C", "length": 20},
    {"name": "CODE", "type": "C", "length": 5},
    {"name": "BIG", "type": "N", "length": 20},
    {"name": "PRICE", "type": "N", "length": 8, "decimal_count": 2},
]
RECORDS = [
    {"NAME": "Mayagüez", "CODE": "01001", "BIG": "12345678901234567", "PRICE": "    9.99"},
    {"NAME": "Plain", "CODE": "12345", "BIG": "1", "PRICE": "   10.00"},
    {"NAME": "Café", "CODE": "007", "BIG": "2", "PRICE": "    1.10"},
]


def known() -> bytes:
    # Language-driver byte 0x00: no code page declared; Lazarus detects UTF-8.
    return make_dbf(fields=FIELDS, records=RECORDS, encoding="utf-8",
                    deleted_flags=[False, False, True], lang_driver_byte=0x00)


def _rules(result) -> dict:
    return {r["id"]: r for r in result["rules"]}


def test_known_answers_per_rule() -> None:
    parsed = parse_dbf(known())
    assert parsed.encoding == "utf-8" and parsed.encoding_source == "Detected"
    result = simulate(parsed, normalise(parsed))
    assert result["label"] == "Naive import simulation"
    rules = _rules(result)

    # 1. cp1252 mojibake: both non-ASCII names
    assert rules["encoding"]["count"] == 2
    assert rules["encoding"]["examples"][0] == {"row": 1, "column": "name", "lazarus": "Mayagüez", "naive": "MayagÃ¼ez"}
    assert rules["encoding"]["examples"][1]["naive"] == "CafÃ©"
    # 2. leading zeros
    assert rules["leading_zeros"]["count"] == 2
    assert rules["leading_zeros"]["examples"][0] == {"row": 1, "column": "code", "lazarus": "01001", "naive": "1001"}
    assert rules["leading_zeros"]["examples"][1]["naive"] == "7"
    # 3. float64 precision: only the 17-digit value; 9.99, 10.00 and 1.10 survive
    assert rules["float"]["count"] == 1
    assert rules["float"]["examples"][0]["lazarus"] == "12345678901234567"
    assert rules["float"]["examples"][0]["naive"] == "1.2345678901234568e+16"
    # 4. one deleted record dropped
    assert rules["deleted"]["count"] == 1 and rules["deleted"]["unit"] == "records"
    assert rules["deleted"]["examples"][0]["row"] == 3

    # Total: 3 altered cells in live row 1, plus the 4 values of the dropped record
    assert result["altered_cells"] == 3
    assert result["dropped_values"] == 4
    assert result["naive_altered_total"] == 7
    # Row 1 has altered cells, row 2 none, row 3 is dropped
    assert result["affected_rows"] == [1, 3] and result["affected_row_count"] == 2


def test_declared_encoding_and_nothing_to_break() -> None:
    data = make_dbf(fields=[{"name": "NAME", "type": "C", "length": 10}, FIELDS[3]],
                    records=[{"NAME": "Autauga", "PRICE": "    9.99"}], lang_driver_byte=0x57)
    parsed = parse_dbf(data)
    result = simulate(parsed, normalise(parsed))
    assert result["undeclared_encoding"] is False
    assert result["naive_altered_total"] == 0
    assert all(r["count"] == 0 for r in result["rules"])
    assert headline(0, 0) == "Naive import: no values would be altered. Lazarus: 0."
    assert result["affected_rows"] == [] and result["affected_row_count"] == 0


def test_headline_wording() -> None:
    assert headline(7, 0) == "Naive import: 7 values silently altered. Lazarus: 0."
    assert headline(1, 0) == "Naive import: 1 value silently altered. Lazarus: 0."
    assert headline(12345, None) == "Naive import: 12,345 values silently altered. Lazarus: no verified certificate yet."


def test_pii_redacted_in_examples() -> None:
    data = make_dbf(fields=[{"name": "PHONE", "type": "C", "length": 12}],
                    records=[{"NAME": "", "PHONE": "02055550142"}], lang_driver_byte=0x57)
    parsed = parse_dbf(data)
    ex = _rules(simulate(parsed, normalise(parsed)))["leading_zeros"]["examples"][0]
    assert ex["lazarus"] == ex["naive"] == "[REDACTED:PHONE]"


async def test_endpoint_on_census(ctx) -> None:  # noqa: F811
    from app.demo.router import find_verified
    from app.main import app
    sha = hashlib.sha256((SAMPLE_DATA / "tl_2019_us_county.dbf").read_bytes()).hexdigest()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=300) as c:
        found = await find_verified(ctx.readonly_pool, sha)
        if found is None:
            await c.post("/api/demo/resurrect", params={"name": "census"})
            found = await find_verified(ctx.readonly_pool, sha)
        body = (await c.get(f"/api/resurrections/{found['resurrection_id']}/naive")).json()
    rules = _rules(body)
    assert body["label"] == "Naive import simulation"
    assert body["undeclared_encoding"] is True and body["lazarus_encoding"] == "utf-8"
    assert rules["encoding"]["count"] > 0  # UTF-8 names such as Mayagüez
    assert rules["leading_zeros"]["count"] > 0  # FIPS codes such as 01
    for ex in rules["leading_zeros"]["examples"]:
        assert ex["naive"] == str(int(ex["lazarus"])) and ex["naive"] != ex["lazarus"]
    assert body["lazarus_altered"] == 0
    assert body["headline"] == (
        f"Naive import: {body['naive_altered_total']:,} values silently altered. Lazarus: 0."
    )


async def test_endpoint_without_certificate(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(known())
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        body = (await c.get(f"/api/resurrections/{lr.resurrection_id}/naive")).json()
    assert body["naive_altered_total"] == 7
    assert body["lazarus_altered"] is None
    assert body["headline"].endswith("Lazarus: no verified certificate yet.")
