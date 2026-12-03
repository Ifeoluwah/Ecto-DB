"""
backend/tests/parsers/test_export.py

Unit tests and Hypothesis property for the DBF exporter.
"""
from __future__ import annotations

import sys
import os

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from hypothesis import given, settings
from hypothesis import strategies as st

from app.parsers.dbf import parse_dbf
from app.parsers.export_dbf import export_dbf
from app.parsers.normalise import normalise
from tests.helpers.dbf_writer import make_dbf
from tests.parsers.test_parser import dbf_strategy


def test_export_round_trip_raw_strings():
    """export → parse gives identical raw string values."""
    data = make_dbf(
        fields=[
            {"name": "NAME",  "type": "C", "length": 10},
            {"name": "SCORE", "type": "N", "length": 6, "decimal_count": 2},
        ],
        records=[
            {"NAME": "Alice     ", "SCORE": "  9.50"},
            {"NAME": "Bob       ", "SCORE": " 12.00"},
        ],
    )
    result = parse_dbf(data)
    normalised = normalise(result)
    exported = export_dbf(
        fields=result.fields,
        records=normalised.records,
        encoding=result.encoding,
        lang_driver_byte=result.header["language_driver_byte"],
    )
    re_result = parse_dbf(exported, encoding_override=result.encoding)

    assert len(result.records) == len(re_result.records)
    for orig, re_rec in zip(result.records, re_result.records):
        for f in result.fields:
            assert orig[f.name].rstrip(" \x00") == re_rec[f.name].rstrip(" \x00"), (
                f"Field {f.name}: {orig[f.name]!r} != {re_rec[f.name]!r}"
            )


def test_reserved_word_column():
    """A DBF field named after a Postgres reserved word (e.g. ORDER) works."""
    data = make_dbf(
        fields=[{"name": "ORDER", "type": "C", "length": 10}],
        records=[{"ORDER": "first     "}],
    )
    result = parse_dbf(data)
    assert result.fields[0].name == "ORDER"
    n = normalise(result)
    assert "order" in n.column_names


# ---------------------------------------------------------------------------
# Hypothesis property (d): record count always reconciles
# ---------------------------------------------------------------------------

@given(dbf_strategy())
def test_record_count_reconciles(generated):
    """
    Property (d): number of records returned by own parser (including deleted)
    always equals header.record_count.
    """
    dbf_bytes, fields_spec, records_spec, deleted_flags, encoding = generated
    result = parse_dbf(dbf_bytes)
    assert len(result.records) == result.header["record_count"]


# ---------------------------------------------------------------------------
# Numeric export never rounds (found on the Historic England Scheduled
# Monuments file: F 19.11 fields written as "2.14314221291e-01", 12 significant
# digits, which a fixed 11-decimal export rounded to 0.21431422129).
# ---------------------------------------------------------------------------
import decimal

import pytest

from app.parsers.dbf import ParseError
from app.parsers.export_dbf import _format_number


def _round_trip_values(fields, records):
    data = make_dbf(fields=fields, records=records)
    result = parse_dbf(data)
    normalised = normalise(result)
    exported = export_dbf(
        fields=result.fields,
        records=normalised.records,
        encoding=result.encoding,
        lang_driver_byte=result.header["language_driver_byte"],
    )
    return normalised.records, normalise(parse_dbf(exported, encoding_override=result.encoding)).records


def test_scientific_f_values_with_more_digits_than_the_decimal_count_survive():
    fields = [{"name": "AREA_HA", "type": "F", "length": 19, "decimal_count": 11},
              {"name": "EASTING", "type": "F", "length": 19, "decimal_count": 11}]
    records = [
        {"AREA_HA": "  2.14314221291e-01", "EASTING": "  3.30447000000e+05"},
        {"AREA_HA": "  2.03866889028e-03", "EASTING": " -1.23456789012e+10"},
        {"AREA_HA": "  8.89979613781e-02", "EASTING": "                   "},
    ]
    orig, rt = _round_trip_values(fields, records)
    assert orig[0]["area_ha"] == decimal.Decimal("0.214314221291")
    assert [r["area_ha"] for r in rt] == [r["area_ha"] for r in orig]
    assert [r["easting"] for r in rt] == [r["easting"] for r in orig]


def test_fixed_point_keeps_the_declared_decimal_layout():
    fd = parse_dbf(make_dbf(fields=[{"name": "S", "type": "N", "length": 6, "decimal_count": 2}],
                            records=[{"S": "  9.50"}])).fields[0]
    assert _format_number(fd, decimal.Decimal("9.5")) == "9.50"
    assert _format_number(fd, decimal.Decimal("1.125")) == "1.125"  # extra digit kept, not rounded


def test_a_value_that_cannot_fit_fails_instead_of_being_altered():
    fd = parse_dbf(make_dbf(fields=[{"name": "S", "type": "N", "length": 4, "decimal_count": 0}],
                            records=[{"S": "   1"}])).fields[0]
    with pytest.raises(ParseError):
        _format_number(fd, decimal.Decimal("1.23456789"))


@settings(max_examples=200)
@given(
    st.decimals(allow_nan=False, allow_infinity=False, places=None,
                min_value=decimal.Decimal("-1e12"), max_value=decimal.Decimal("1e12")),
    st.integers(min_value=0, max_value=11),
)
def test_numeric_export_is_exact_or_refuses(value, decimal_count):
    """Property: an exported N/F value re-parses to the same value, or export refuses."""
    fd = parse_dbf(make_dbf(fields=[{"name": "V", "type": "F", "length": 19, "decimal_count": decimal_count}],
                            records=[{"V": "0"}])).fields[0]
    try:
        s = _format_number(fd, value)
    except ParseError:
        return
    assert len(s) <= 19
    assert decimal.Decimal(s) == value
