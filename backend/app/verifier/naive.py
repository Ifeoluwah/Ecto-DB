"""
backend/app/verifier/naive.py

Naive import simulation (spec 06 R3). Applies four documented rules a naive
importer commonly follows to the same bytes, and counts how many values come
out different from the Lazarus value. This is a simulation: nothing here is
loaded or stored.

  1. Undeclared encoding read as cp1252 (header declares no code page).
  2. Text made only of the digits 0-9 converted to an integer.
  3. N/F numbers converted to float64 and formatted back (shortest repr).
  4. Records flagged deleted dropped.
"""
from __future__ import annotations

import decimal
import re
from typing import Any

from ..parsers.dbf import LANGUAGE_DRIVER_MAP, ParseResult
from ..parsers.normalise import NormalisedResult
from ..tools.envelope import redact_cell

LABEL = "Naive import simulation"
MAX_EXAMPLES = 3
_DIGITS = re.compile(r"[0-9]+")

RULES = [
    {"id": "encoding", "title": "Undeclared encoding read as cp1252",
     "explains": "The header declares no code page, so a naive importer assumes Windows-1252."},
    {"id": "leading_zeros", "title": "Digit-only text converted to integers",
     "explains": "Codes such as FIPS or ZIP codes lose their leading zeros."},
    {"id": "float", "title": "Numbers converted to float64",
     "explains": "Values beyond float64 precision come back different."},
    {"id": "deleted", "title": "Deleted records dropped",
     "explains": "Records flagged deleted in the source are silently discarded."},
]


def _example(row: int, column: str, lazarus: Any, naive: Any) -> dict[str, Any]:
    return {
        "row": row,
        "column": column,
        "lazarus": redact_cell(column, lazarus),
        "naive": redact_cell(column, naive),
    }


def simulate(parse: ParseResult, normalised: NormalisedResult) -> dict[str, Any]:
    fields = normalised.fields
    records = normalised.records
    undeclared = parse.header["language_driver_byte"] not in LANGUAGE_DRIVER_MAP
    counts = {r["id"]: 0 for r in RULES}
    examples: dict[str, list] = {r["id"]: [] for r in RULES}
    altered_cells: set[tuple[int, str]] = set()

    def hit(rule: str, row: int, column: str, lazarus: Any, naive: Any, deleted: bool) -> None:
        counts[rule] += 1
        if len(examples[rule]) < MAX_EXAMPLES:
            examples[rule].append(_example(row, column, lazarus, naive))
        if not deleted:
            altered_cells.add((row, column))

    with decimal.localcontext() as ctx:
        ctx.prec = 1000
        for i, rec in enumerate(records):
            row = rec["_lazarus_row"]
            deleted = rec["_lazarus_deleted"]
            raw = parse.raw_records[i]
            for f in fields:
                value = rec[f.column_name]
                if f.type == "C":
                    if undeclared:
                        naive = raw[f.name].decode("cp1252", errors="replace").rstrip(" \x00")
                        if naive != value:
                            hit("encoding", row, f.column_name, value, naive, deleted)
                    if isinstance(value, str) and _DIGITS.fullmatch(value.strip()):
                        naive = str(int(value.strip()))
                        if naive != value:
                            hit("leading_zeros", row, f.column_name, value, naive, deleted)
                elif f.type in ("N", "F") and not f.fallback and isinstance(value, decimal.Decimal):
                    back = decimal.Decimal(repr(float(value)))
                    if back != value:
                        hit("float", row, f.column_name, str(value), repr(float(value)), deleted)
            if deleted:
                counts["deleted"] += 1
                if len(examples["deleted"]) < MAX_EXAMPLES:
                    examples["deleted"].append(
                        {"row": row, "column": None, "lazarus": "kept, flagged deleted", "naive": "dropped"}
                    )

    dropped_values = counts["deleted"] * len(fields)
    total = len(altered_cells) + dropped_values
    return {
        "label": LABEL,
        "undeclared_encoding": undeclared,
        "lazarus_encoding": parse.encoding,
        "rules": [
            {**r, "count": counts[r["id"]], "unit": "records" if r["id"] == "deleted" else "values",
             "examples": examples[r["id"]]}
            for r in RULES
        ],
        "altered_cells": len(altered_cells),
        "dropped_values": dropped_values,
        "naive_altered_total": total,
        "records": len(records),
        "fields": len(fields),
    }


def headline(total: int, lazarus_altered: int | None) -> str:
    lazarus = "Lazarus altered 0." if lazarus_altered == 0 else "Lazarus: no verified certificate yet."
    if total == 0:
        return (
            "A naive import would not have altered any values in this archive: nothing in it trips the "
            f"four naive-import rules. {lazarus}"
        )
    noun = "value" if total == 1 else "values"
    return f"A naive import would have silently altered {total:,} {noun} in this archive. {lazarus}"


_cache: dict[tuple[str, str], dict[str, Any]] = {}


def simulate_cached(sha256: str, parse: ParseResult, normalised: NormalisedResult) -> dict[str, Any]:
    key = (sha256, parse.encoding)
    if key not in _cache:
        if len(_cache) > 64:
            _cache.clear()
        _cache[key] = simulate(parse, normalised)
    return _cache[key]
