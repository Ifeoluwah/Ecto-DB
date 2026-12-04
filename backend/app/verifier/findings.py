"""
backend/app/verifier/findings.py

X-Ray findings, encoding telemetry and file anatomy for one resurrection, built
only from existing outputs: the stored source re-parsed by the Lazarus parser
(deleted flags, header, warnings, raw field bytes) and the existing
prompt-injection patterns (app/tools/injection.py). Every number comes from
the file. Read-only: nothing is written, not even a security event (the scan
tool and the Séance record those when they run).
"""
from __future__ import annotations

import base64
import re
from typing import Any

from ..tools.envelope import redact_cell, snippet
from ..tools.injection import find
from .source import Source

MAX_ROWS_LISTED = 5          # first deleted row numbers shown
MAX_FLAGGED = 20             # flagged cells listed
MAX_EXAMPLES = 3             # leading-zero examples per column
MAX_WINDOW = 1024            # bytes per hex excerpt
TEXT_TYPES = ("C", "M")
LEADING_ZERO = re.compile(r"0[0-9]+")
TRAILING_WARNING = re.compile(r"file has (\d+) extra trailing bytes")


def _field_offsets(src: Source) -> dict[str, int]:
    out, pos = {}, 1  # byte 0 of a record is the deletion flag
    for f in src.parse.fields:
        out[f.name] = pos
        pos += f.length
    return out


def _cell_offset(src: Source, row: int, field: str, offsets: dict[str, int]) -> int:
    h = src.parse.header
    return h["header_length"] + (row - 1) * h["record_length"] + offsets[field]


def anatomy(src: Source) -> dict[str, Any]:
    """Byte segments that add up to the file size: header, descriptors, records, end marker, trailing."""
    h = src.parse.header
    size = len(src.data)
    hl, rl, rc = h["header_length"], h["record_length"], h["record_count"]
    deleted = src.parse.deleted_count
    records_end = hl + rc * rl
    extra = size - records_end
    has_marker = extra >= 1 and src.data[records_end] == 0x1A
    trailing = extra - (1 if has_marker else 0)
    rows = src.parse.records
    first_active = next((i for i, r in enumerate(rows) if not r["_deleted"]), None)
    first_deleted = next((i for i, r in enumerate(rows) if r["_deleted"]), None)
    segments = [
        {"part": "header", "label": "Header", "offset": 0, "bytes": 32},
        {"part": "descriptors", "label": "Field descriptors", "offset": 32, "bytes": hl - 32, "count": len(src.parse.fields)},
        {"part": "active", "label": "Active records", "offset": hl + (first_active or 0) * rl,
         "bytes": (rc - deleted) * rl, "count": rc - deleted},
    ]
    if deleted:
        segments.append({"part": "deleted", "label": "Deleted records", "offset": hl + first_deleted * rl,
                         "bytes": deleted * rl, "count": deleted})
    if has_marker:
        segments.append({"part": "end_marker", "label": "End marker 0x1A", "offset": records_end, "bytes": 1})
    if trailing > 0:
        segments.append({"part": "trailing", "label": "Trailing bytes", "offset": records_end + (1 if has_marker else 0),
                         "bytes": trailing})
    return {"file_size": size, "segments": [s for s in segments if s["bytes"] > 0]}


def telemetry(src: Source) -> dict[str, Any]:
    """How the text was decoded: counted over every C and M value's raw bytes."""
    codec = src.parse.encoding
    utf8 = codec.lower().replace("-", "").replace("_", "") == "utf8"
    text_fields = [f.name for f in src.parse.fields if f.type in TEXT_TYPES]
    non_ascii = 0
    multibyte = 0
    for rec in src.parse.raw_records:
        for name in text_fields:
            raw = rec[name]
            n = sum(1 for b in raw if b > 0x7F)
            if not n:
                continue
            non_ascii += n
            if utf8:
                multibyte += sum(1 for ch in raw.decode("utf-8") if ord(ch) > 0x7F)
    return {
        "codec": codec,
        "source": src.row["encoding_source"],
        "single_byte": not utf8,
        "non_ascii_bytes": non_ascii,
        "multibyte_sequences": multibyte if utf8 else None,
        # Strict decoding refuses a file with any invalid byte, so a loaded file has none.
        "invalid_bytes": 0,
        "text_fields": len(text_fields),
    }


def findings(src: Source) -> dict[str, Any]:
    offsets = _field_offsets(src)
    rows = src.parse.records

    # Deleted records: the parser's deletion flags.
    deleted_rows = [i + 1 for i, r in enumerate(rows) if r["_deleted"]]
    deleted = None
    if deleted_rows:
        h = src.parse.header
        deleted = {
            "count": len(deleted_rows),
            "first_rows": deleted_rows[:MAX_ROWS_LISTED],
            "offset": h["header_length"] + (deleted_rows[0] - 1) * h["record_length"],
            "length": h["record_length"],
        }

    # Text flagged as possible instructions: the existing scanner's patterns, on the loaded text values.
    flagged: list[dict[str, Any]] = []
    flagged_total = 0
    for nf in src.normalised.fields:
        if nf.type not in TEXT_TYPES:
            continue
        for rec in src.normalised.records:
            value = rec[nf.column_name]
            if not isinstance(value, str) or not value:
                continue
            matches = find(value)
            if not matches:
                continue
            flagged_total += 1
            if len(flagged) >= MAX_FLAGGED:
                continue
            reasons = []
            for reason, _, _ in matches:
                if reason not in reasons:
                    reasons.append(reason)
            _, start, end = matches[0]
            row = rec["_lazarus_row"]
            flagged.append({
                "row": row,
                "column": nf.column_name,
                "field": nf.name,
                "snippet": redact_cell(nf.column_name, snippet(value, start, end)),
                "reasons": reasons,
                "offset": _cell_offset(src, row, nf.name, offsets),
                "length": nf.length,
            })

    # Trailing bytes after the end marker: only when the parser warned about them.
    trailing = None
    warned = next((m for m in (TRAILING_WARNING.search(w) for w in src.parse.warnings) if m), None)
    if warned:
        seg = next((s for s in anatomy(src)["segments"] if s["part"] == "trailing"), None)
        if seg:
            trailing = {"count": seg["bytes"], "offset": seg["offset"], "parser_warning": warned.group(0)}

    # Leading zeros kept: text columns with digit-only values that start with 0.
    leading: list[dict[str, Any]] = []
    for nf in src.normalised.fields:
        if nf.type != "C" or nf.fallback:
            continue
        count = 0
        examples = []
        for rec in src.normalised.records:
            value = rec[nf.column_name]
            if isinstance(value, str) and LEADING_ZERO.fullmatch(value):
                count += 1
                if len(examples) < MAX_EXAMPLES:
                    examples.append({"row": rec["_lazarus_row"], "value": redact_cell(nf.column_name, value)})
        if count:
            first = examples[0]["row"]
            leading.append({
                "column": nf.column_name,
                "field": nf.name,
                "count": count,
                "examples": examples,
                "offset": _cell_offset(src, first, nf.name, offsets),
                "length": nf.length,
            })

    return {
        "deleted": deleted,
        "flagged": flagged,
        "flagged_total": flagged_total,
        "trailing": trailing,
        "leading_zeros": leading,
        "none": not (deleted or flagged or trailing or leading),
    }


def report(src: Source) -> dict[str, Any]:
    return {
        "resurrection_id": str(src.row["id"]),
        "anatomy": anatomy(src),
        "telemetry": telemetry(src),
        "findings": findings(src),
    }


def window(src: Source, offset: int, length: int) -> dict[str, Any]:
    """Up to MAX_WINDOW raw bytes of the stored source, for the X-Ray hex excerpt."""
    size = len(src.data)
    offset = max(0, min(int(offset), size))
    length = max(0, min(int(length), MAX_WINDOW, size - offset))
    return {"offset": offset, "length": length, "file_size": size,
            "bytes": base64.b64encode(src.data[offset:offset + length]).decode()}
