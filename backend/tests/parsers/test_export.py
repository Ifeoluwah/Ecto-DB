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
