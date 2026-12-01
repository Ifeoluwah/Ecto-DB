"""
backend/tests/parsers/test_normalise.py

Unit tests and Hypothesis property for the deterministic normaliser.
"""
from __future__ import annotations

import datetime
import decimal
import sys
import os

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st
from hypothesis.strategies import composite

from app.parsers.dbf import ParseError, parse_dbf
from app.parsers.normalise import normalise
from tests.helpers.dbf_writer import make_dbf


# ---------------------------------------------------------------------------
# Unit tests
# ---------------------------------------------------------------------------

def test_c_strip_trailing_spaces():
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 10}],
        records=[{"F": "hello     "}],
    )
    r = parse_dbf(data)
    n = normalise(r)
    assert n.records[0]["f"] == "hello"


def test_c_strip_trailing_nuls():
    """Trailing NUL bytes in a C field are stripped."""
    import struct, datetime as dt
    today = dt.date.today()
    yy = today.year - 1900
    hdr = bytearray(32)
    packed = struct.pack("<BBBBIHH", 0x03, yy, today.month, today.day, 1, 65, 11)
    hdr[0:12] = packed[:12]
    hdr[29] = 0x57
    desc = bytearray(32)
    desc[0:4] = b"NAME"
    desc[11] = ord("C")
    desc[16] = 10
    term = bytes([0x0D])
    record = b" " + b"hi\x00\x00\x00\x00\x00\x00\x00\x00"
    data = bytes(hdr) + bytes(desc) + term + record
    r = parse_dbf(data)
    n = normalise(r)
    assert n.records[0]["name"] == "hi"


def test_c_embedded_nul_raises():
    """Embedded NUL in C field (from parse_dbf) raises ParseError."""
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 10}],
        records=[{"F": "hi\x00there"}],
        encoding="ascii",
        lang_driver_byte=0x00,
    )
    with pytest.raises(ParseError):
        parse_dbf(data)


def test_n_decimal():
    data = make_dbf(
        fields=[{"name": "PRICE", "type": "N", "length": 10, "decimal_count": 2}],
        records=[{"PRICE": "      9.99"}],
    )
    r = parse_dbf(data)
    n = normalise(r)
    assert n.records[0]["price"] == decimal.Decimal("9.99")


def test_n_blank_is_none():
    data = make_dbf(
        fields=[{"name": "PRICE", "type": "N", "length": 10, "decimal_count": 2}],
        records=[{"PRICE": "          "}],
    )
    r = parse_dbf(data)
    n = normalise(r)
    assert n.records[0]["price"] is None


def test_d_date():
    data = make_dbf(
        fields=[{"name": "DOB", "type": "D", "length": 8}],
        records=[{"DOB": "19901231"}],
    )
    r = parse_dbf(data)
    n = normalise(r)
    assert n.records[0]["dob"] == datetime.date(1990, 12, 31)


def test_d_blank_is_none():
    data = make_dbf(
        fields=[{"name": "DOB", "type": "D", "length": 8}],
        records=[{"DOB": "00000000"}],
    )
    r = parse_dbf(data)
    n = normalise(r)
    assert n.records[0]["dob"] is None


def test_l_bool():
    data = make_dbf(
        fields=[{"name": "ACTIVE", "type": "L", "length": 1}],
        records=[{"ACTIVE": "T"}, {"ACTIVE": "F"}, {"ACTIVE": "?"}],
    )
    r = parse_dbf(data)
    n = normalise(r)
    assert n.records[0]["active"] is True
    assert n.records[1]["active"] is False
    assert n.records[2]["active"] is None


def test_fallback_column():
    """A column with an unparseable value → entire column kept as TEXT (fallback=True)."""
    # N field with a non-numeric value should trigger fallback
    data = make_dbf(
        fields=[{"name": "NUM", "type": "N", "length": 10, "decimal_count": 0}],
        records=[{"NUM": "   HELLO  "}, {"NUM": "         5"}],
    )
    r = parse_dbf(data)
    n = normalise(r)
    num_field = next(f for f in n.fields if f.column_name == "num")
    assert num_field.fallback is True
    # Both values stored as original decoded string, not coerced to None
    assert n.records[0]["num"] == "   HELLO  "
    assert n.records[1]["num"] == "         5"


def test_two_pass_stores_original_string():
    """The fallback path stores the bad value as the original string, not None."""
    data = make_dbf(
        fields=[{"name": "AGE", "type": "N", "length": 5, "decimal_count": 0}],
        records=[{"AGE": " BAD "}],
    )
    r = parse_dbf(data)
    n = normalise(r)
    field = next(f for f in n.fields if f.column_name == "age")
    assert field.fallback is True
    assert n.records[0]["age"] == " BAD "  # original string, not None


# ---------------------------------------------------------------------------
# Hypothesis property (c): DBF round-trip
# ---------------------------------------------------------------------------

from tests.parsers.test_parser import dbf_strategy
from app.parsers.export_dbf import export_dbf


@given(dbf_strategy())
def test_dbf_round_trip(generated):
    """
    Property (c): parse → normalise → export → re-parse → normalise
    produces normalised records identical to the original.
    """
    dbf_bytes, fields_spec, records_spec, deleted_flags, encoding = generated

    result = parse_dbf(dbf_bytes)
    normalised = normalise(result)

    exported = export_dbf(
        fields=result.fields,
        records=normalised.records,
        encoding=result.encoding,
        lang_driver_byte=result.header["language_driver_byte"],
    )
    re_result = parse_dbf(exported, encoding_override=result.encoding)
    re_normalised = normalise(re_result)

    assert len(normalised.records) == len(re_normalised.records)
    for orig, rt in zip(normalised.records, re_normalised.records):
        for col in normalised.column_names:
            assert orig[col] == rt[col], (
                f"Column {col!r}: original={orig[col]!r}, re-exported={rt[col]!r}"
            )
