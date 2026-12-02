"""
backend/tests/parsers/test_parser.py

Unit tests and Hypothesis property tests for the binary DBF parser.
"""
from __future__ import annotations

import sys
import os

# Ensure the backend directory is importable
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", ))

from hypothesis import given, settings, assume
from hypothesis import strategies as st
import pytest

from app.parsers.dbf import (
    LANGUAGE_DRIVER_MAP,
    ByteSpan,
    FieldDescriptor,
    MemoFieldError,
    ParseError,
    ParseResult,
    parse_dbf,
)
from tests.helpers.dbf_writer import make_dbf

# ---------------------------------------------------------------------------
# Unit tests
# ---------------------------------------------------------------------------

def test_parse_basic_header():
    """Parser extracts correct header scalars from a simple DBF."""
    data = make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 10}],
        records=[{"NAME": "Alice     "}],
    )
    result = parse_dbf(data)
    assert result.header["version"] == 0x03
    assert result.header["record_count"] == 1
    assert result.header["record_length"] == 11  # 1 flag + 10 data
    assert result.encoding_source == "Header-Extracted"
    assert result.encoding == "cp1252"


def test_parse_field_descriptors():
    """Field descriptors are parsed correctly."""
    data = make_dbf(
        fields=[
            {"name": "FNAME", "type": "C", "length": 20},
            {"name": "AGE",   "type": "N", "length": 3, "decimal_count": 0},
        ],
        records=[{"FNAME": "Bob", "AGE": " 42"}],
    )
    result = parse_dbf(data)
    assert len(result.fields) == 2
    assert result.fields[0].name == "FNAME"
    assert result.fields[0].type == "C"
    assert result.fields[1].name == "AGE"
    assert result.fields[1].type == "N"


def test_encoding_header_extracted():
    """Language-driver byte 0x57 → cp1252, encoding_source=Header-Extracted."""
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 5}],
        records=[{"F": "hello"}],
        lang_driver_byte=0x57,
    )
    result = parse_dbf(data)
    assert result.encoding == "cp1252"
    assert result.encoding_source == "Header-Extracted"


def test_encoding_detected_utf8():
    """Language-driver 0x00 with high bytes → encoding=utf-8, source=Detected."""
    # Mayagüez has bytes > 0x7F in UTF-8
    text = "Mayagüez"
    data = make_dbf(
        fields=[{"name": "CITY", "type": "C", "length": 20}],
        records=[{"CITY": text.encode("utf-8").decode("utf-8")}],
        encoding="utf-8",
        lang_driver_byte=0x00,
    )
    result = parse_dbf(data)
    assert result.encoding == "utf-8"
    assert result.encoding_source == "Detected"


def test_encoding_assumed_cp1252():
    """Language-driver 0x00 with ASCII-only content → Assumed cp1252."""
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 5}],
        records=[{"F": "hello"}],
        encoding="ascii",
        lang_driver_byte=0x00,
    )
    result = parse_dbf(data)
    assert result.encoding == "cp1252"
    assert result.encoding_source == "Assumed"


def test_encoding_user_specified():
    """encoding_override → encoding_source=User-Specified."""
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 5}],
        records=[{"F": "hello"}],
        lang_driver_byte=0x57,
    )
    result = parse_dbf(data, encoding_override="cp437")
    assert result.encoding == "cp437"
    assert result.encoding_source == "User-Specified"


def test_deleted_records():
    """Deleted records are included with _deleted=True."""
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 5}],
        records=[{"F": "alive"}, {"F": "dead "}],
        deleted_flags=[False, True],
    )
    result = parse_dbf(data)
    assert len(result.records) == 2
    assert result.records[0]["_deleted"] is False
    assert result.records[1]["_deleted"] is True
    assert result.deleted_count == 1


def test_memo_field_error():
    """Memo fields raise MemoFieldError."""
    import struct, datetime
    # Manually build a DBF with an M field
    fields = [{"name": "MEMO", "type": "M", "length": 10}]
    with pytest.raises(MemoFieldError):
        make_dbf_with_m_field()


def make_dbf_with_m_field() -> None:
    """Helper to build a minimal DBF with an M field."""
    import struct, datetime
    today = datetime.date.today()
    yy = today.year - 1900
    hdr = bytearray(32)
    packed = struct.pack("<BBBBIHH", 0x03, yy, today.month, today.day, 0, 65, 11)
    hdr[0:12] = packed[:12]
    hdr[29] = 0x57
    desc = bytearray(32)
    name_b = b"MEMO"
    desc[0:4] = name_b
    desc[11] = ord("M")
    desc[16] = 10
    term = bytes([0x0D])
    data = bytes(hdr) + bytes(desc) + term
    parse_dbf(data)


def test_byte_map_completeness():
    """Byte map covers all 8 header scalars."""
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 5}],
        records=[{"F": "hello"}],
    )
    result = parse_dbf(data)
    names = {s.name for s in result.byte_map}
    required = {
        "version", "last_update_yy", "last_update_mm", "last_update_dd",
        "record_count", "header_length", "record_length", "language_driver_byte",
        "header_terminator", "first_record_offset",
    }
    assert required.issubset(names), f"Missing: {required - names}"


def test_trailing_0x1a_tolerated():
    """Trailing 0x1A EOF marker is accepted without warnings."""
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 5}],
        records=[{"F": "hello"}],
    )
    data_with_eof = data + b"\x1a"
    result = parse_dbf(data_with_eof)
    assert result.warnings == []
    assert len(result.records) == 1


def test_extra_trailing_bytes_produce_warning():
    """More than one extra trailing byte produces a warning, not an error."""
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 5}],
        records=[{"F": "hello"}],
    )
    data_with_extra = data + b"\x1a\x00\x00"  # 3 extra bytes
    result = parse_dbf(data_with_extra)
    assert any("extra trailing bytes" in w for w in result.warnings)


def test_file_shorter_than_expected_raises():
    """ParseError raised when file is shorter than header+data."""
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 5}],
        records=[{"F": "hello"}],
    )
    with pytest.raises(ParseError, match="too short"):
        parse_dbf(data[:-5])  # truncate last 5 bytes


def test_undecodable_byte_cp1252_raises():
    """Byte 0x81 (invalid in cp1252) raises ParseError naming the field."""
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 5}],
        records=[{"F": "hello"}],
        encoding="cp1252",
        lang_driver_byte=0x57,
    )
    # Inject 0x81 into the first record's F field (after deletion flag)
    import struct
    header_len = struct.unpack_from("<H", data, 8)[0]
    # offset: header_len + 1 (deletion flag) = start of F field
    mutable = bytearray(data)
    mutable[header_len + 1] = 0x81
    with pytest.raises(ParseError, match="0x81"):
        parse_dbf(bytes(mutable))


def test_encoding_override_cp437_succeeds():
    """encoding=cp437 override allows decoding a file that otherwise fails."""
    # Build the same DBF with 0x81 injected; now pass encoding=cp437
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 5}],
        records=[{"F": "hello"}],
        encoding="cp1252",
        lang_driver_byte=0x57,
    )
    import struct
    header_len = struct.unpack_from("<H", data, 8)[0]
    mutable = bytearray(data)
    mutable[header_len + 1] = 0x81  # valid in cp437
    result = parse_dbf(bytes(mutable), encoding_override="cp437")
    assert result.encoding == "cp437"
    assert result.encoding_source == "User-Specified"


def test_embedded_nul_in_c_field_raises():
    """Embedded NUL in a C field (not at trailing end) raises ParseError."""
    data = make_dbf(
        fields=[{"name": "F", "type": "C", "length": 10}],
        records=[{"F": "hi\x00there"}],  # embedded NUL
        encoding="ascii",
        lang_driver_byte=0x00,
    )
    with pytest.raises(ParseError, match="embedded NUL"):
        parse_dbf(data)


def test_trailing_nul_in_c_field_stripped():
    """Trailing NUL bytes in a C field are stripped silently."""
    # Build manually so we can control exact bytes
    import struct, datetime
    today = datetime.date.today()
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
    # Record: space flag + "hi" + NUL padding
    record = b" " + b"hi\x00\x00\x00\x00\x00\x00\x00\x00"  # 10 bytes of data
    data = bytes(hdr) + bytes(desc) + term + record
    result = parse_dbf(data)
    assert result.records[0]["NAME"] == "hi"


# ---------------------------------------------------------------------------
# Hypothesis property (a): parser parity with dbfread (raw bytes, no early returns)
# ---------------------------------------------------------------------------

from hypothesis.strategies import composite


# Allowed encodings for the parity test
_ENCODINGS = [
    ("cp437",  0x01),
    ("cp850",  0x02),
    ("cp1252", 0x57),
    ("utf-8",  0x00),   # lang driver 0x00 for UTF-8 Detected path
]


@composite
def _c_field_value(draw, encoding: str, length: int):
    """
    Generate a C field value as a string encodable in `encoding`, including
    NUL-padded variants (trailing NUL, never embedded NUL).
    """
    # Keep values short so they fit when NUL-padded
    max_text = max(1, length - 2)
    text = draw(st.text(
        alphabet=st.characters(
            whitelist_categories=("L", "N", "P", "Zs"),
            blacklist_characters="\x00",
        ),
        min_size=0,
        max_size=max_text,
    ))
    # Occasionally add a trailing NUL to exercise that strip path
    if draw(st.booleans()):
        text = text + "\x00"
    # Reject if it can't be encoded
    try:
        text.rstrip("\x00").encode(encoding)
    except (UnicodeEncodeError, LookupError):
        assume(False)
    return text


@composite
def dbf_strategy(draw):
    """Generate a valid DBF as bytes with a mix of fields and records."""
    enc_choice = draw(st.sampled_from(_ENCODINGS))
    encoding, lang_driver = enc_choice

    n_fields = draw(st.integers(min_value=1, max_value=4))
    fields = []
    for i in range(n_fields):
        ftype = draw(st.sampled_from(["C", "N"]))
        if ftype == "C":
            length = draw(st.integers(min_value=4, max_value=30))
            fields.append({"name": f"F{i+1}", "type": "C", "length": length})
        else:
            length = draw(st.integers(min_value=4, max_value=12))
            fields.append({"name": f"F{i+1}", "type": "N", "length": length, "decimal_count": 0})

    n_records = draw(st.integers(min_value=0, max_value=20))
    records = []
    deleted_flags = []
    for _ in range(n_records):
        rec = {}
        for f in fields:
            if f["type"] == "C":
                val = draw(_c_field_value(encoding=encoding, length=f["length"]))
                # Encode to bytes then decode back — ensures the string round-trips
                # exactly through the writer (which uses errors='replace')
                val_b = val.encode(encoding, errors="replace")
                val_b = (val_b + b" " * f["length"])[:f["length"]]
                # Decode strictly; if that fails, replace with spaces
                try:
                    rec[f["name"]] = val_b.decode(encoding, errors="strict")
                except UnicodeDecodeError:
                    rec[f["name"]] = " " * f["length"]
            else:
                n = draw(st.integers(min_value=0, max_value=99))
                rec[f["name"]] = str(n).rjust(f["length"])
        records.append(rec)
        deleted_flags.append(draw(st.booleans()))

    dbf_bytes = make_dbf(
        fields=fields,
        records=records,
        encoding=encoding,
        deleted_flags=deleted_flags,
        lang_driver_byte=lang_driver,
    )
    return dbf_bytes, fields, records, deleted_flags, encoding


@given(dbf_strategy())
def test_parser_parity(generated):
    """
    Property (a): own parser raw field bytes == dbfread raw field bytes for every
    field of every record (including deleted).

    Alignment:
    - own active records  (file order, _deleted=False) == list(dbf.records)
    - own deleted records (file order, _deleted=True)  == list(dbf.deleted)

    Both group counts must be equal. No early returns. If dbfread raises, the
    test fails (we expect both parsers to handle any generated file).
    """
    from dbfread import DBF
    import io

    dbf_bytes, fields, records, deleted_flags, encoding = generated

    # --- Own parser ---
    # May raise MemoFieldError or ParseError for edge cases; that's a test failure.
    own_result = parse_dbf(dbf_bytes)

    # Split own records into active and deleted, preserving file order
    own_active  = [r for r in own_result.raw_records if not r["_deleted"]]
    own_deleted = [r for r in own_result.raw_records if     r["_deleted"]]

    # --- dbfread oracle (must not raise) ---
    import tempfile, pathlib
    with tempfile.NamedTemporaryFile(suffix=".dbf", delete=False) as tmp:
        tmp.write(dbf_bytes)
        tmp_path = tmp.name
    try:
        dbf = DBF(tmp_path, raw=True, ignore_missing_memofile=True)
        oracle_active  = list(dbf)
        oracle_deleted = list(dbf.deleted)
    finally:
        pathlib.Path(tmp_path).unlink(missing_ok=True)

    # --- Assert equal counts for both groups ---
    assert len(own_active) == len(oracle_active), (
        f"Active record count mismatch: own={len(own_active)} oracle={len(oracle_active)}"
    )
    assert len(own_deleted) == len(oracle_deleted), (
        f"Deleted record count mismatch: own={len(own_deleted)} oracle={len(oracle_deleted)}"
    )

    # --- Compare raw field bytes for every field in every record ---
    for group_name, own_group, oracle_group in [
        ("active",  own_active,  oracle_active),
        ("deleted", own_deleted, oracle_deleted),
    ]:
        for rec_idx, (own_rec, oracle_rec) in enumerate(zip(own_group, oracle_group)):
            for fd in own_result.fields:
                fname = fd.name
                assert fname in oracle_rec, (
                    f"{group_name} record {rec_idx}: field {fname!r} missing from dbfread"
                )
                own_raw    = own_rec[fname]           # bytes from our parser
                oracle_raw = oracle_rec[fname]        # bytes from dbfread (raw=True)
                assert isinstance(own_raw, bytes), (
                    f"{group_name} record {rec_idx}, field {fname!r}: "
                    f"own raw_records should be bytes, got {type(own_raw)}"
                )
                assert isinstance(oracle_raw, bytes), (
                    f"{group_name} record {rec_idx}, field {fname!r}: "
                    f"dbfread raw should be bytes, got {type(oracle_raw)}"
                )
                assert own_raw == oracle_raw, (
                    f"{group_name} record {rec_idx}, field {fname!r}: "
                    f"own={own_raw!r} oracle={oracle_raw!r}"
                )
