#!/usr/bin/env python3
"""
verify.py: check a Lazarus DB verified SQL export against the original .dbf, offline.

    python verify.py <original.dbf> <export.sql>

Standard library only (Python 3.9+). It shares no code with Lazarus DB: it
parses the .dbf and the export's COPY block itself and recomputes the canonical
checksum from the published spec (docs/canonical-form.md). It checks:

  1. the .dbf's SHA-256 against the export header;
  2. the record count: .dbf header, parsed .dbf, export COPY rows, export header;
  3. every value, cell by cell (the first difference is named: row, column,
     expected, actual);
  4. the canonical table checksum, recomputed from the .dbf and from the export,
     against the export header.

Supported: dBASE III / FoxPro 2.x tables with C, N, F, D and L fields and the
deletion flag. Memo fields (M) and other field types are not supported; such a
file is reported as not verifiable. Exit code 0 when every check passes, 1
otherwise (2 for usage errors).
"""
from __future__ import annotations

import datetime
import decimal
import hashlib
import json
import re
import struct
import sys

SUPPORTED_TYPES = "CNFDL"
L_MAP = {"T": True, "t": True, "Y": True, "y": True, "F": False, "f": False, "N": False, "n": False, "?": None, " ": None}


class Refused(Exception):
    """The input cannot be verified (unsupported or malformed)."""


# ---------------------------------------------------------------------------
# The .dbf, parsed independently
# ---------------------------------------------------------------------------

def parse_dbf(data: bytes, encoding: str):
    """(fields, header_record_count, rows) where rows are (deleted, {field name: decoded text})."""
    if len(data) < 32:
        raise Refused("the .dbf is shorter than its 32-byte header")
    _version, _yy, _mm, _dd, record_count, header_length, record_length = struct.unpack_from("<BBBBIHH", data, 0)
    fields = []
    offset = 32
    while offset < header_length - 1 and offset < len(data) and data[offset] != 0x0D:
        if offset + 32 > len(data):
            raise Refused("the .dbf is truncated inside its field descriptors")
        raw_name = data[offset:offset + 11]
        end = raw_name.find(b"\x00")
        name = (raw_name if end == -1 else raw_name[:end]).decode("ascii", errors="replace").strip()
        ftype = chr(data[offset + 11])
        fields.append({"name": name, "type": ftype, "length": data[offset + 16], "decimals": data[offset + 17]})
        offset += 32
    bad = [f"{f['name']} ({f['type']})" for f in fields if f["type"] not in SUPPORTED_TYPES]
    if bad:
        kind = "memo fields are not supported" if any(f["type"] == "M" for f in fields) else "unsupported field types"
        raise Refused(f"{kind}: {', '.join(bad)}")
    if len(data) < header_length + record_count * record_length:
        raise Refused("the .dbf is shorter than its header says")
    rows = []
    for i in range(record_count):
        rec = data[header_length + i * record_length: header_length + (i + 1) * record_length]
        values = {}
        pos = 1
        for f in fields:
            raw = rec[pos:pos + f["length"]]
            pos += f["length"]
            try:
                text = raw.decode(encoding, errors="strict")
            except UnicodeDecodeError:
                raise Refused(f"record {i + 1}, field {f['name']}: not valid {encoding}") from None
            if f["type"] == "C":
                text = text.rstrip(" \x00")
                if "\x00" in text:
                    raise Refused(f"record {i + 1}, field {f['name']}: embedded NUL byte")
            values[f["name"]] = text
        rows.append((rec[0:1] == b"*", values))
    return fields, record_count, rows


def _number(text: str):
    s = text.strip()
    return None if not s else decimal.Decimal(s)


def _date(text: str):
    s = text.strip()
    if not s or s == "00000000":
        return None
    return datetime.date(int(s[0:4]), int(s[4:6]), int(s[6:8]))


def _logical(text: str):
    if text not in L_MAP:
        raise ValueError(text)
    return L_MAP[text]


CONVERT = {"C": lambda t: t, "N": _number, "F": _number, "D": _date, "L": _logical}


def normalise(fields, rows):
    """Typed records per the canonical-form spec. A column with any unconvertible value keeps its decoded text."""
    records = [{"_lazarus_row": i + 1, "_lazarus_deleted": deleted} for i, (deleted, _) in enumerate(rows)]
    for f in fields:
        convert = CONVERT[f["type"]]
        try:
            values = [convert(v[f["name"]]) for _, v in rows]
        except (ValueError, ArithmeticError):
            values = [v[f["name"]] for _, v in rows]  # fallback: the whole column as text
        for rec, value in zip(records, values):
            rec[f["name"].lower()] = value
    return records


# ---------------------------------------------------------------------------
# The export, parsed independently
# ---------------------------------------------------------------------------

def header_value(sql: str, label: str):
    m = re.search(rf"^-- {re.escape(label)}:\s*(.*)$", sql, flags=re.M)
    return m.group(1).strip() if m else None


def _unquote(identifier: str) -> str:
    return identifier[1:-1].replace('""', '"') if identifier.startswith('"') else identifier


def column_types(sql: str) -> dict:
    """Column name -> Postgres type, from the export's CREATE TABLE."""
    m = re.search(r"^CREATE TABLE .*? \(\n(.*?)\n\);", sql, flags=re.M | re.S)
    if not m:
        raise Refused("the export has no CREATE TABLE statement")
    types = {}
    for line in m.group(1).split("\n"):
        cm = re.match(r'^\s*("(?:[^"]|"")*"|\w+)\s+(.+?)(?: NOT NULL)?,?$', line)
        if cm:
            types[_unquote(cm.group(1))] = cm.group(2).strip().lower()
    return types


_ESCAPES = {"b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t", "v": "\v", "\\": "\\"}


def copy_unescape(field: str):
    """One field of PostgreSQL's COPY text format: \\N is NULL; backslash escapes decoded."""
    if field == "\\N":
        return None
    out = []
    i = 0
    while i < len(field):
        c = field[i]
        if c != "\\" or i + 1 >= len(field):
            out.append(c)
            i += 1
            continue
        nxt = field[i + 1]
        if nxt in _ESCAPES:
            out.append(_ESCAPES[nxt])
            i += 2
        elif nxt in "01234567":
            j = i + 1
            while j < len(field) and j < i + 4 and field[j] in "01234567":
                j += 1
            out.append(chr(int(field[i + 1:j], 8)))
            i = j
        elif nxt == "x" and i + 2 < len(field) and field[i + 2] in "0123456789abcdefABCDEF":
            j = i + 2
            while j < len(field) and j < i + 4 and field[j] in "0123456789abcdefABCDEF":
                j += 1
            out.append(chr(int(field[i + 2:j], 16)))
            i = j
        else:
            out.append(nxt)
            i += 2
    return "".join(out)


def typed(value, pg_type: str):
    """A COPY text value as the canonical form's Python value for its column type."""
    if value is None:
        return None
    if pg_type.startswith("numeric"):
        return decimal.Decimal(value)
    if pg_type == "date":
        return datetime.date.fromisoformat(value)
    if pg_type == "boolean":
        return {"t": True, "f": False}[value]
    if pg_type in ("integer", "int", "int4", "bigint", "smallint"):
        return int(value)
    return value  # text


def parse_copy(sql: str):
    """(columns, records) from the export's COPY ... FROM stdin block."""
    m = re.search(r"^COPY (?:\"(?:[^\"]|\"\")*\"|\w+) \((.*)\) FROM stdin;\n", sql, flags=re.M)
    if not m:
        raise Refused("the export has no COPY ... FROM stdin block")
    columns = [_unquote(c.strip()) for c in m.group(1).split(",")]
    types = column_types(sql)
    lines = sql[m.end():].split("\n")
    try:
        end = lines.index("\\.")
    except ValueError:
        raise Refused("the COPY block is not ended by \\. on its own line") from None
    records = []
    for n, line in enumerate(lines[:end], start=1):
        parts = line.split("\t")
        if len(parts) != len(columns):
            raise Refused(f"COPY row {n} has {len(parts)} fields, expected {len(columns)}")
        records.append({c: typed(copy_unescape(p), types.get(c, "text")) for c, p in zip(columns, parts)})
    return columns, records


# ---------------------------------------------------------------------------
# The canonical form (docs/canonical-form.md)
# ---------------------------------------------------------------------------

def canonical_value(o):
    if isinstance(o, decimal.Decimal):
        return format(o, "f")
    if isinstance(o, (datetime.date, datetime.datetime)):
        return o.isoformat()
    raise TypeError(f"not serialisable: {type(o)}")


def canonical_checksum(records, data_columns) -> str:
    keys = list(data_columns) + ["_lazarus_row", "_lazarus_deleted"]
    payload = json.dumps(
        [{k: r[k] for k in keys} for r in sorted(records, key=lambda r: r["_lazarus_row"])],
        default=canonical_value, ensure_ascii=False, separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def show(v) -> str:
    return "NULL" if v is None else repr(canonical_value(v) if isinstance(v, (decimal.Decimal, datetime.date)) else v)


# ---------------------------------------------------------------------------
# The report
# ---------------------------------------------------------------------------

def verify(dbf_path: str, sql_path: str, out=sys.stdout) -> bool:
    results = []

    def check(ok: bool, line: str) -> bool:
        results.append(ok)
        print(f"  [{'PASS' if ok else 'FAIL'}] {line}", file=out)
        return ok

    print("Lazarus DB offline verifier (standard library only)", file=out)
    with open(dbf_path, "rb") as fh:
        data = fh.read()
    with open(sql_path, "r", encoding="utf-8", newline="\n") as fh:
        sql = fh.read()
    sha = hashlib.sha256(data).hexdigest()
    print(f"  .dbf:   {dbf_path}  sha256 {sha}", file=out)
    print(f"  export: {sql_path}", file=out)

    claimed_sha = header_value(sql, "Source SHA-256")
    claimed_checksum = (header_value(sql, "Table checksum (canonical, SHA-256 over normalised records)") or "").lower()
    encoding_line = header_value(sql, "Encoding")
    records_line = header_value(sql, "Records")
    if not (claimed_sha and claimed_checksum and encoding_line and records_line):
        print("  [FAIL] the export header is missing a field (Source SHA-256, Encoding, Records or Table checksum)", file=out)
        print("RESULT: FAIL", file=out)
        return False
    encoding = encoding_line.split()[0]

    check(sha == claimed_sha, "source SHA-256 matches the export header" if sha == claimed_sha
          else f"source SHA-256 differs: .dbf {sha}, export header {claimed_sha} (a different file?)")

    try:
        fields, header_count, rows = parse_dbf(data, encoding)
        source = normalise(fields, rows)
        columns, exported = parse_copy(sql)
    except Refused as exc:
        check(False, f"not verifiable: {exc}")
        print("RESULT: FAIL", file=out)
        return False

    data_columns = [f["name"].lower() for f in fields]
    claimed_count = int(records_line.split()[0])
    counts_ok = header_count == len(source) == len(exported) == claimed_count
    check(counts_ok, f"record count: .dbf header {header_count}, parsed {len(source)}, export {len(exported)}, "
                     f"export header {claimed_count}")
    expected_columns = data_columns + ["_lazarus_row", "_lazarus_deleted"]
    if not check(columns == expected_columns,
                 "columns match the .dbf fields" if columns == expected_columns
                 else f"columns differ: .dbf gives {expected_columns}, export has {columns}"):
        print("RESULT: FAIL", file=out)
        return False

    by_row = {r["_lazarus_row"]: r for r in exported}
    mismatch = None
    cells = 0
    for rec in source:
        other = by_row.get(rec["_lazarus_row"])
        if other is None:
            mismatch = (rec["_lazarus_row"], "*", "a record", "no record")
            break
        for c in expected_columns:
            cells += 1
            a, b = rec[c], other[c]
            same = (a is None and b is None) or (
                a is not None and b is not None and type(a) is type(b)
                and (canonical_value(a) == canonical_value(b) if isinstance(a, (decimal.Decimal, datetime.date)) else a == b))
            if not same:
                mismatch = (rec["_lazarus_row"], c, show(a), show(b))
                break
        if mismatch:
            break
    if mismatch:
        row, col, expected, actual = mismatch
        check(False, f"first difference: row {row}, column {col}: expected {expected}, actual {actual}")
    else:
        check(True, f"every value matches: {cells:,} cells")

    from_dbf = canonical_checksum(source, data_columns)
    from_export = canonical_checksum(exported, data_columns)
    ok = from_dbf == from_export == claimed_checksum
    check(ok, f"table checksum: from .dbf {from_dbf}, from export {from_export}, export header {claimed_checksum}")
    passed = all(results)
    print(f"RESULT: {'PASS' if passed else 'FAIL'}", file=out)
    return passed


def main(argv) -> int:
    if len(argv) != 3 or argv[1] in ("-h", "--help"):
        print("usage: python verify.py <original.dbf> <export.sql>   (memo fields are not supported)", file=sys.stderr)
        return 2
    try:
        return 0 if verify(argv[1], argv[2]) else 1
    except OSError as exc:
        print(f"verify.py: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
