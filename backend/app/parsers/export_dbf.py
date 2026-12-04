"""
backend/app/parsers/export_dbf.py

Round-trip DBF exporter.  Converts a list of FieldDescriptors and normalised
records back to a valid DBF byte string with the same field definitions and
encoding as the original file.
"""
from __future__ import annotations

import datetime
import decimal
import struct
from typing import Any

from ..ingest.dbt import MemoWriter
from .dbf import ENCODING_TO_LANG_DRIVER, FieldDescriptor, ParseError


def export_dbf(
    fields: list[FieldDescriptor],
    records: list[dict],
    encoding: str,
    lang_driver_byte: int,
    memo_writer: "MemoWriter | None" = None,
) -> bytes:
    """
    Export normalised records to a DBF byte string.

    Parameters
    ----------
    fields:
        Original FieldDescriptor list (preserves names, types, lengths).
    records:
        Normalised record dicts keyed by lowercased column name, plus
        '_lazarus_deleted' for the deletion flag.
    encoding:
        Character encoding to use for C fields (e.g. 'cp1252', 'utf-8').
    lang_driver_byte:
        Language-driver byte to write in the header.
    memo_writer:
        Required when a field is a memo (M): each memo is appended to it and
        the field holds its block number; the file is then written as dBASE III
        with memo (0x83) and the caller writes memo_writer.data() as the .dbt.
    """
    has_memo = any(f.type == "M" for f in fields)
    if has_memo and memo_writer is None:
        raise ParseError("memo fields need a MemoWriter to export their .dbt")
    n = len(fields)
    record_count = len(records)
    header_length = 32 + 32 * n + 1          # 32-byte fixed header + n×32 descriptors + 0x0D
    record_length = 1 + sum(f.length for f in fields)  # deletion flag + data

    today = datetime.date.today()
    yy = today.year - 1900
    mm = today.month
    dd = today.day

    # --- 32-byte file header ---
    header = struct.pack(
        "<BBBBIHH",
        0x83 if has_memo else 0x03,  # version: dBASE III (with memo)
        yy, mm, dd,
        record_count,
        header_length,
        record_length,
    )
    # Pad to 32 bytes; byte 29 is lang_driver_byte
    header_bytes = bytearray(32)
    header_bytes[0:12] = header[:12]
    # bytes 12-28 reserved
    header_bytes[29] = lang_driver_byte
    # bytes 30-31 reserved

    # --- Field descriptors (32 bytes each) ---
    descriptor_bytes = bytearray()
    for fd in fields:
        desc = bytearray(32)
        # Field name: null-padded to 11 bytes
        name_enc = fd.name.encode("ascii", errors="replace")[:11]
        desc[0:len(name_enc)] = name_enc
        desc[11] = ord(fd.type)
        desc[16] = fd.length
        desc[17] = fd.decimal_count
        descriptor_bytes.extend(desc)

    # Header terminator
    terminator = bytes([0x0D])

    # --- Records ---
    record_bytes = bytearray()
    for rec in records:
        # Deletion flag
        deleted = rec.get("_lazarus_deleted", False)
        flag = b"*" if deleted else b" "
        record_bytes.extend(flag)

        for fd in fields:
            col = fd.name.lower()
            value = rec.get(col)
            if fd.type == "M":
                try:
                    field_bytes = memo_writer.add(value, encoding, fd.name)
                except ValueError as exc:
                    raise ParseError(str(exc)) from None
            else:
                field_bytes = _encode_field(fd, value, encoding)
            record_bytes.extend(field_bytes)

    return bytes(header_bytes) + bytes(descriptor_bytes) + terminator + bytes(record_bytes)


def _encode_field(fd: FieldDescriptor, value: Any, encoding: str) -> bytes:
    """Encode a single field value to exactly fd.length bytes."""
    ftype = fd.type
    flen = fd.length

    if ftype == "C":
        if value is None:
            return b" " * flen
        try:
            encoded = value.encode(encoding, errors="strict")
        except UnicodeEncodeError as exc:
            raise ParseError(
                f"field '{fd.name}': cannot encode value as {encoding}: {exc}"
            ) from None
        # Right-pad with spaces, truncate at flen
        return (encoded + b" " * flen)[:flen]

    elif ftype in ("N", "F"):
        if value is None:
            return b" " * flen
        return _format_number(fd, value).rjust(flen).encode("ascii")

    elif ftype == "D":
        if value is None:
            return b" " * 8
        if isinstance(value, (datetime.date, datetime.datetime)):
            return value.strftime("%Y%m%d").encode("ascii")
        # Fallback: treat as string
        return str(value).encode("ascii")[:8]

    elif ftype == "L":
        if value is True:
            return b"T"
        elif value is False:
            return b"F"
        else:
            return b"?"

    else:
        # Unknown type — pad/truncate as spaces
        return b" " * flen


def _format_number(fd: FieldDescriptor, value: Any) -> str:
    """The exact text of a numeric value that fits in fd.length characters.

    Never rounds. The value is written in fixed point, padded with zeros to the
    declared decimal count when that adds no digits it does not have. A source
    value may carry more digits than the declared decimal count (for example
    ESRI-style F fields written in scientific notation, "2.14314221291e-01" in
    an F 19.11 field); fixed point keeps them all. If fixed point is too wide,
    the value is written in scientific notation, as such sources do. If neither
    fits, export fails rather than altering the value.
    """
    if isinstance(value, str):
        # A fallback column (the field held a value that is not a number) keeps
        # the source text; write it back unchanged.
        if len(value) > fd.length:
            raise ParseError(f"field '{fd.name}': value {value!r} does not fit in {fd.length} characters")
        return value
    d = value if isinstance(value, decimal.Decimal) else decimal.Decimal(str(value))
    if not d.is_finite():
        raise ParseError(f"field '{fd.name}': cannot export non-finite value {d!r}")
    with decimal.localcontext() as ctx:
        ctx.prec = 200  # quantize below only appends zeros; never round
        fixed = d
        if d.as_tuple().exponent > -fd.decimal_count:
            fixed = d.quantize(decimal.Decimal(1).scaleb(-fd.decimal_count))
        s = format(fixed, "f")
        if len(s) > fd.length:
            s = format(d, "e")
    if len(s) > fd.length:
        raise ParseError(
            f"field '{fd.name}': value {d} does not fit in {fd.length} characters without rounding"
        )
    return s
