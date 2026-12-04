"""
backend/app/parsers/dbf.py

Own binary DBF parser — byte-offset aware.
Supports dBASE III (0x03) and FoxPro (0x83, 0xF5); other version bytes accepted
with a warning.

dbfread is never imported here — it is a test oracle only.
"""
from __future__ import annotations

import struct
from dataclasses import dataclass, field
from typing import Any

# ---------------------------------------------------------------------------
# Language-driver byte → codec
# ---------------------------------------------------------------------------
LANGUAGE_DRIVER_MAP: dict[int, str] = {
    0x01: "cp437",
    0x02: "cp850",
    0x03: "cp1252",
    0x57: "cp1252",
    0x64: "cp852",
    0x65: "cp866",
    0xC8: "cp1250",
}

# Reverse map for the exporter (0x57 wins for cp1252 — iterate in forward order,
# last write wins; since 0x57 > 0x03 and iterating dict in insertion order,
# reverse() makes 0x57 the first cp1252 key encountered → it stays).
ENCODING_TO_LANG_DRIVER: dict[str, int] = {}
for _byte, _enc in LANGUAGE_DRIVER_MAP.items():
    ENCODING_TO_LANG_DRIVER[_enc] = _byte  # 0x57 written last → wins for cp1252


# ---------------------------------------------------------------------------
# Data structures
# ---------------------------------------------------------------------------

@dataclass
class ByteSpan:
    offset: int
    length: int
    name: str
    value_repr: str


@dataclass
class FieldDescriptor:
    name: str           # original, up to 10 chars
    type: str           # C N F D L
    length: int
    decimal_count: int
    field_offset: int   # byte offset of this descriptor's first byte in the file


@dataclass
class ParseResult:
    header: dict[str, Any]
    fields: list[FieldDescriptor]
    records: list[dict]      # {field_name: decoded_string, '_deleted': bool}
    raw_records: list[dict]  # {field_name: raw_bytes, '_deleted': bool} — for parity tests
    byte_map: list[ByteSpan]
    encoding: str
    encoding_source: str     # 'Header-Extracted' | 'Detected' | 'Assumed' | 'User-Specified' | 'Sidecar-declared (.cpg)'
    deleted_count: int
    warnings: list[str] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------

SUPPORTED_FIELD_TYPES = frozenset("CNFDL")

# Type letters seen in other dBASE / FoxPro dialects, for the refusal message.
DIALECT_HINTS = {
    "M": "memo",
    "G": "general/OLE object, stored in a memo sidecar file",
    "P": "picture, stored in a memo sidecar file",
    "B": "binary: Visual FoxPro double, or a dBASE binary memo",
    "Y": "Visual FoxPro currency",
    "I": "Visual FoxPro integer, 4-byte binary",
    "T": "Visual FoxPro datetime, binary",
    "V": "Visual FoxPro varchar",
    "Q": "Visual FoxPro varbinary",
    "W": "Visual FoxPro blob",
    "0": "Visual FoxPro _NullFlags system field",
    "@": "dBASE 7 timestamp",
    "+": "dBASE 7 autoincrement",
    "O": "dBASE 7 double",
}


class UnsupportedDialectError(ValueError):
    """The file uses field types Lazarus cannot load without losing data.

    `reasons` has one sentence per offending field. The file is refused as a
    whole: binary fields are never decoded as text.
    """

    def __init__(self, reasons: list[str]):
        self.reasons = list(reasons)
        super().__init__("; ".join(self.reasons))


class MemoFieldError(UnsupportedDialectError):
    """Raised when a DBF file contains memo (M) fields, whose text lives in a sidecar file."""


class UnsupportedFieldTypeError(UnsupportedDialectError):
    """Raised when a DBF file contains a field type other than C, N, F, D, L (and no memo)."""


def field_refusal(name: str, ftype: str) -> str:
    if ftype == "M":
        return (
            f"Field {name} is type 'M' (memo): its text lives in a separate .dbt (dBASE) or .fpt (FoxPro) "
            "file. Upload the dBASE III .dbt with the same name alongside the .dbf to load it (FoxPro .fpt is not "
            "supported); without it Lazarus refuses the file rather than lose that text silently"
        )
    hint = DIALECT_HINTS.get(ftype, "unknown dialect")
    shown = ftype if ftype.isprintable() and ftype.strip() else f"0x{ord(ftype):02X}"
    return f"Field {name} is type '{shown}' ({hint}), not supported yet"


class ParseError(ValueError):
    """Raised for fatal parse problems (file too short, undecodable bytes, etc.)."""


# ---------------------------------------------------------------------------
# Main parser
# ---------------------------------------------------------------------------

SIDECAR_SOURCE = "Sidecar-declared (.cpg)"


def parse_dbf(
    data: bytes,
    encoding_override: str | None = None,
    declared_encoding: str | None = None,
    memo: bytes | None = None,
) -> ParseResult:
    """
    Parse raw DBF bytes and return a structured ParseResult.

    Parameters
    ----------
    data:
        Raw bytes of the .dbf file.
    encoding_override:
        If supplied, used as the character encoding regardless of the
        language-driver byte (encoding_source = 'User-Specified').
    declared_encoding:
        The codec a .cpg sidecar declares (already matched against the
        allowlist in app/ingest/cpg.py). Precedence: user override > .cpg >
        header byte > detection. Decoding is strict whichever wins.
    memo:
        The bytes of the file's dBASE III .dbt (spec 11 Task D). Without it a
        file with memo (M) fields is refused, as before. With it, M fields hold
        the memo text, decoded strictly with the resolved encoding.
    """
    warnings: list[str] = []

    # --- Step 1: minimum header size ---
    if len(data) < 32:
        raise ParseError("file too short: need at least 32 bytes for the header")

    # --- Step 2: unpack header scalars ---
    # Offsets per dBASE III spec:
    #   0  version (1 byte)
    #   1  last-update YY (1 byte, years since 1900)
    #   2  last-update MM (1 byte)
    #   3  last-update DD (1 byte)
    #   4  record count (uint32 LE)
    #   8  header length (uint16 LE)
    #  10  record length (uint16 LE)
    #  29  language-driver byte (1 byte)
    (
        version,
        lu_yy, lu_mm, lu_dd,
        record_count,
        header_length,
        record_length,
    ) = struct.unpack_from("<BBBBIHH", data, 0)
    lang_driver_byte: int = data[29]

    if version not in (0x03, 0x83, 0xF5):
        warnings.append(
            f"unrecognised version byte 0x{version:02X}; proceeding anyway"
        )

    # --- Step 3: byte map for header scalars ---
    byte_map: list[ByteSpan] = [
        ByteSpan(0,  1, "version",             f"0x{version:02X}"),
        ByteSpan(1,  1, "last_update_yy",      str(lu_yy)),
        ByteSpan(2,  1, "last_update_mm",      str(lu_mm)),
        ByteSpan(3,  1, "last_update_dd",      str(lu_dd)),
        ByteSpan(4,  4, "record_count",        str(record_count)),
        ByteSpan(8,  2, "header_length",       str(header_length)),
        ByteSpan(10, 2, "record_length",       str(record_length)),
        ByteSpan(29, 1, "language_driver_byte", f"0x{lang_driver_byte:02X}"),
    ]

    # --- Step 4 & 5: read field descriptors ---
    if header_length < 33:
        raise ParseError(
            f"header_length {header_length} is too small to contain any field descriptors"
        )

    fields: list[FieldDescriptor] = []
    unsupported: list[tuple[str, str]] = []
    offset = 32
    while offset < header_length - 1:
        if len(data) <= offset:
            raise ParseError("file truncated inside field descriptors")
        if data[offset] == 0x0D:
            break  # header terminator
        if offset + 32 > len(data):
            raise ParseError("file truncated inside a field descriptor block")

        raw_name = data[offset: offset + 11]
        # Field name is null-terminated within 11 bytes
        name_end = raw_name.find(b"\x00")
        if name_end == -1:
            field_name = raw_name.decode("ascii", errors="replace").strip()
        else:
            field_name = raw_name[:name_end].decode("ascii", errors="replace").strip()

        field_type = chr(data[offset + 11])
        field_length = data[offset + 16]
        field_decimal_count = data[offset + 17]

        if field_type not in SUPPORTED_FIELD_TYPES and not (field_type == "M" and memo is not None):
            unsupported.append((field_name, field_type))

        # Byte map entries for this descriptor
        byte_map.extend([
            ByteSpan(offset,      11, f"field_{field_name}_name",          field_name),
            ByteSpan(offset + 11,  1, f"field_{field_name}_type",          field_type),
            ByteSpan(offset + 16,  1, f"field_{field_name}_length",        str(field_length)),
            ByteSpan(offset + 17,  1, f"field_{field_name}_decimal_count", str(field_decimal_count)),
        ])

        fields.append(FieldDescriptor(
            name=field_name,
            type=field_type,
            length=field_length,
            decimal_count=field_decimal_count,
            field_offset=offset,
        ))

        offset += 32

    # Refuse the whole file, before any record is decoded, if any field type
    # cannot be loaded faithfully. One reason per field.
    if unsupported:
        reasons = [field_refusal(name, ftype) for name, ftype in unsupported]
        if any(ftype == "M" for _, ftype in unsupported):
            raise MemoFieldError(reasons)
        raise UnsupportedFieldTypeError(reasons)

    # Terminator byte map entry
    terminator_offset = header_length - 1
    byte_map.append(ByteSpan(terminator_offset, 1, "header_terminator", "0x0D"))

    # First record offset
    byte_map.append(ByteSpan(header_length, 0, "first_record_offset", str(header_length)))

    # --- Step 9: size validation ---
    expected_size = header_length + record_count * record_length
    if len(data) < expected_size:
        raise ParseError(
            f"file too short: expected at least {expected_size} bytes "
            f"(header_length={header_length} + record_count={record_count} × "
            f"record_length={record_length}), got {len(data)}"
        )

    # Allow one optional 0x1A EOF marker; anything beyond that → warning
    extra_bytes = len(data) - expected_size
    if extra_bytes > 1:
        warnings.append(
            f"file has {extra_bytes} extra trailing bytes; they are ignored"
        )
    # extra_bytes == 1: single optional 0x1A — no warning

    # --- Memo pointers (spec 11 Task D): follow each one, bounds-checked, before decoding ---
    memo_fields = [fd for fd in fields if fd.type == "M"]
    memo_raw: dict[tuple[int, str], bytes | None] = {}
    if memo is not None:
        from ..ingest.dbt import MemoError, check_memo_file, pointer_of, read_memo
        if not memo_fields:
            raise ParseError("a .dbt memo file was given, but the .dbf has no memo (M) fields; nothing was imported")
        try:
            check_memo_file(memo, version)
        except MemoError as exc:
            raise ParseError(str(exc)) from None
        offsets = {fd.name: 1 + sum(f.length for f in fields[:i]) for i, fd in enumerate(fields)}
        for rec_num in range(1, record_count + 1):
            rec_start = header_length + (rec_num - 1) * record_length
            for fd in memo_fields:
                raw = data[rec_start + offsets[fd.name]: rec_start + offsets[fd.name] + fd.length]
                where = f"record {rec_num}, field '{fd.name}'"
                try:
                    block = pointer_of(raw)
                except ValueError as exc:
                    raise ParseError(f"{where}: {exc}") from None
                if block is None:
                    memo_raw[(rec_num, fd.name)] = None
                    continue
                try:
                    memo_raw[(rec_num, fd.name)] = read_memo(memo, block, where)
                except MemoError as exc:
                    raise ParseError(str(exc)) from None
    memo_sample = b"".join(v for v in memo_raw.values() if v)

    # --- Step 10: encoding resolution ---
    if encoding_override is not None:
        encoding = encoding_override
        encoding_source = "User-Specified"
    elif declared_encoding is not None:
        encoding = declared_encoding
        encoding_source = SIDECAR_SOURCE
        if encoding != "utf-8":
            record_area = data[header_length: header_length + record_count * record_length] + memo_sample
            if any(b > 0x7F for b in record_area):
                try:
                    record_area.decode("utf-8", errors="strict")
                    warnings.append(
                        f"the .cpg declares {encoding}, but the record bytes are also valid UTF-8; "
                        "decoded as declared, check the text"
                    )
                except UnicodeDecodeError:
                    pass
    elif lang_driver_byte in LANGUAGE_DRIVER_MAP:
        encoding = LANGUAGE_DRIVER_MAP[lang_driver_byte]
        encoding_source = "Header-Extracted"
    else:
        # Try strict UTF-8 decoding of the record area (and any memo text)
        record_area = data[header_length: header_length + record_count * record_length] + memo_sample
        try:
            record_area.decode("utf-8", errors="strict")
            has_high_bytes = any(b > 0x7F for b in record_area)
            if has_high_bytes:
                encoding = "utf-8"
                encoding_source = "Detected"
            else:
                encoding = "cp1252"
                encoding_source = "Assumed"
        except UnicodeDecodeError:
            encoding = "cp1252"
            encoding_source = "Assumed"

    # --- Step 11: iterate records ---
    records: list[dict] = []
    raw_records: list[dict] = []
    deleted_count = 0

    rec_start = header_length
    for rec_num in range(1, record_count + 1):
        rec_data = data[rec_start: rec_start + record_length]
        flag = rec_data[0:1]
        deleted = flag == b"*"
        if deleted:
            deleted_count += 1

        row: dict = {}
        raw_row: dict = {}
        field_byte_offset = 1  # first byte after the deletion flag
        for fd in fields:
            raw_field = rec_data[field_byte_offset: field_byte_offset + fd.length]
            if fd.type == "M":
                # The memo's own bytes are the raw value (the pointer's spaces when there is no memo).
                text_bytes = memo_raw.get((rec_num, fd.name))
                raw_row[fd.name] = bytes(raw_field) if text_bytes is None else text_bytes
                if text_bytes is None:
                    row[fd.name] = None
                else:
                    try:
                        value = text_bytes.decode(encoding, errors="strict")
                    except UnicodeDecodeError as exc:
                        raise ParseError(
                            f"record {rec_num}, field '{fd.name}': cannot decode memo byte 0x{text_bytes[exc.start]:02X} "
                            f"as {encoding} (memo at .dbt offset {int(raw_field.strip()) * 512 + exc.start:,})"
                        ) from None
                    if "\x00" in value:
                        raise ParseError(f"record {rec_num}, field '{fd.name}': memo text contains a NUL byte, which Postgres text cannot store")
                    row[fd.name] = value
                field_byte_offset += fd.length
                continue
            raw_row[fd.name] = bytes(raw_field)  # always store raw bytes
            try:
                decoded = raw_field.decode(encoding, errors="strict")
            except UnicodeDecodeError as exc:
                # Find the offending byte
                bad_byte = raw_field[exc.start] if exc.start < len(raw_field) else 0
                if encoding_source == SIDECAR_SOURCE:
                    raise ParseError(
                        f"record {rec_num}, field '{fd.name}': cannot decode byte 0x{bad_byte:02X} as "
                        f"{encoding}, the code page the .cpg declares; the .cpg does not match the file. "
                        "Remove the .cpg or choose the right encoding override"
                    ) from None
                raise ParseError(
                    f"record {rec_num}, field '{fd.name}': cannot decode byte "
                    f"0x{bad_byte:02X} as {encoding}; use the encoding override "
                    f"parameter to specify the correct encoding"
                ) from None

            # C fields: strip trailing spaces and trailing NULs
            if fd.type == "C":
                decoded = decoded.rstrip(" \x00")
                # Check for embedded NUL (NUL not at the trailing end)
                if "\x00" in decoded:
                    raise ParseError(
                        f"record {rec_num}, field '{fd.name}': embedded NUL byte in C field"
                    )

            row[fd.name] = decoded
            field_byte_offset += fd.length

        row["_deleted"] = deleted
        raw_row["_deleted"] = deleted
        records.append(row)
        raw_records.append(raw_row)
        rec_start += record_length

    header: dict[str, Any] = {
        "version": version,
        "last_update_yy": lu_yy,
        "last_update_mm": lu_mm,
        "last_update_dd": lu_dd,
        "record_count": record_count,
        "header_length": header_length,
        "record_length": record_length,
        "language_driver_byte": lang_driver_byte,
    }

    return ParseResult(
        header=header,
        fields=fields,
        records=records,
        raw_records=raw_records,
        byte_map=byte_map,
        encoding=encoding,
        encoding_source=encoding_source,
        deleted_count=deleted_count,
        warnings=warnings,
    )
