"""
backend/tests/helpers/dbf_writer.py

Test DBF generator — builds a syntactically valid DBF byte string from a list
of field specs and records.  Used only in tests; never imported in production code.
"""
from __future__ import annotations

import datetime
import struct
from typing import Any


def make_dbf(
    fields: list[dict],                  # name, type, length, decimal_count
    records: list[dict],                 # {field_name: raw_string_value}
    encoding: str = "cp1252",
    deleted_flags: list[bool] | None = None,
    lang_driver_byte: int = 0x57,
) -> bytes:
    """
    Build a fully valid DBF byte string.

    Parameters
    ----------
    fields:
        List of dicts with keys: name, type, length, decimal_count.
    records:
        List of dicts mapping field names to their raw string values.
        (Strings are encoded in the specified encoding before writing.)
    encoding:
        Character encoding for C fields.
    deleted_flags:
        Optional list of bool (True = deleted) per record.
        If None, all records are non-deleted.
    lang_driver_byte:
        Language-driver byte placed at header offset 29.
    """
    n_fields = len(fields)
    n_records = len(records)
    header_length = 32 + 32 * n_fields + 1
    record_length = 1 + sum(f["length"] for f in fields)

    today = datetime.date.today()
    yy = today.year - 1900
    mm = today.month
    dd = today.day

    # --- 32-byte file header ---
    hdr = bytearray(32)
    packed = struct.pack("<BBBBIHH", 0x03, yy, mm, dd, n_records, header_length, record_length)
    hdr[0:12] = packed[:12]
    hdr[29] = lang_driver_byte

    # --- Field descriptors (32 bytes each) ---
    desc_bytes = bytearray()
    for f in fields:
        desc = bytearray(32)
        name_b = f["name"].encode("ascii", errors="replace")[:11]
        desc[0:len(name_b)] = name_b
        desc[11] = ord(f["type"])
        desc[16] = f["length"]
        desc[17] = f.get("decimal_count", 0)
        desc_bytes.extend(desc)

    # --- Terminator ---
    term = bytes([0x0D])

    # --- Records ---
    rec_bytes = bytearray()
    for i, rec in enumerate(records):
        deleted = (deleted_flags[i] if deleted_flags is not None else False)
        rec_bytes.extend(b"*" if deleted else b" ")
        for f in fields:
            fname = f["name"]
            ftype = f["type"]
            flen = f["length"]
            fdec = f.get("decimal_count", 0)
            raw = rec.get(fname, "")
            field_b = _encode_field(ftype, flen, fdec, raw, encoding)
            rec_bytes.extend(field_b)

    return bytes(hdr) + bytes(desc_bytes) + term + bytes(rec_bytes)


def _encode_field(ftype: str, flen: int, fdec: int, value: Any, encoding: str) -> bytes:
    """Encode one field value to exactly flen bytes."""
    if ftype == "C":
        if value is None:
            value = ""
        encoded = str(value).encode(encoding, errors="replace")
        return (encoded + b" " * flen)[:flen]
    elif ftype in ("N", "F"):
        if value is None or str(value).strip() == "":
            return b" " * flen
        s = str(value).rjust(flen)[-flen:]
        return s.encode("ascii")
    elif ftype == "D":
        if value is None or str(value).strip() == "":
            return b" " * 8
        return str(value).encode("ascii")[:8]
    elif ftype == "L":
        if value in (True, "T", "t", "Y", "y"):
            return b"T"
        elif value in (False, "F", "f", "N", "n"):
            return b"F"
        else:
            return b"?"
    else:
        return b" " * flen
