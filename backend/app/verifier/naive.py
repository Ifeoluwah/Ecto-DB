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


def _example(row: int, column: str, lazarus: Any, naive: Any, side: str = "naive",
             field_type: str | None = None) -> dict[str, Any]:
    """One redacted example; `side` names the other value ("naive", or "tool" for real tools)."""
    return {
        "row": row,
        "column": column,
        "lazarus": redact_cell(column, lazarus, field_type),
        side: redact_cell(column, naive, field_type),
    }


MAX_AFFECTED_ROWS = 10_000


def cell_rules(f, value: Any, raw: bytes, undeclared: bool) -> list[tuple[str, Any]]:
    """The naive rules (1-3) that would alter one cell, each with the naive value.

    The single definition used by the hero totals and the per-row diff.
    """
    hits: list[tuple[str, Any]] = []
    if f.type == "C":
        if undeclared:
            naive = raw.decode("cp1252", errors="replace").rstrip(" \x00")
            if naive != value:
                hits.append(("encoding", naive))
        if isinstance(value, str) and _DIGITS.fullmatch(value.strip()):
            naive = str(int(value.strip()))
            if naive != value:
                hits.append(("leading_zeros", naive))
    elif f.type in ("N", "F") and not f.fallback and isinstance(value, decimal.Decimal):
        with decimal.localcontext() as ctx:
            ctx.prec = 1000
            if decimal.Decimal(repr(float(value))) != value:
                hits.append(("float", repr(float(value))))
    return hits


def is_undeclared(parse: ParseResult) -> bool:
    return parse.header["language_driver_byte"] not in LANGUAGE_DRIVER_MAP


def simulate(parse: ParseResult, normalised: NormalisedResult) -> dict[str, Any]:
    fields = normalised.fields
    records = normalised.records
    undeclared = is_undeclared(parse)
    counts = {r["id"]: 0 for r in RULES}
    examples: dict[str, list] = {r["id"]: [] for r in RULES}
    altered_cells: set[tuple[int, str]] = set()
    affected_rows: list[int] = []

    for i, rec in enumerate(records):
        row = rec["_lazarus_row"]
        deleted = rec["_lazarus_deleted"]
        raw = parse.raw_records[i]
        row_affected = deleted  # a dropped record loses every value
        for f in fields:
            value = rec[f.column_name]
            for rule, naive in cell_rules(f, value, raw[f.name], undeclared):
                counts[rule] += 1
                if len(examples[rule]) < MAX_EXAMPLES:
                    lazarus = str(value) if rule == "float" else value
                    examples[rule].append(_example(row, f.column_name, lazarus, naive, field_type=f.type))
                if not deleted:
                    altered_cells.add((row, f.column_name))
                row_affected = True
        if deleted:
            counts["deleted"] += 1
            if len(examples["deleted"]) < MAX_EXAMPLES:
                examples["deleted"].append(
                    {"row": row, "column": None, "lazarus": "kept, flagged deleted", "naive": "dropped"}
                )
        if row_affected:
            affected_rows.append(row)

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
        # Rows a naive import would change (any altered cell, or dropped), for "Next affected record".
        "affected_rows": affected_rows[:MAX_AFFECTED_ROWS],
        "affected_row_count": len(affected_rows),
    }


def headline(total: int, lazarus_altered: int | None) -> str:
    lazarus = "Lazarus: 0." if lazarus_altered == 0 else "Lazarus: no verified certificate yet."
    if total == 0:
        return f"Naive import: no values would be altered. {lazarus}"
    noun = "value" if total == 1 else "values"
    return f"Naive import: {total:,} {noun} silently altered. {lazarus}"

_cache: dict[tuple[str, str], dict[str, Any]] = {}


def simulate_cached(sha256: str, parse: ParseResult, normalised: NormalisedResult) -> dict[str, Any]:
    key = (sha256, parse.encoding)
    if key not in _cache:
        if len(_cache) > 64:
            _cache.clear()
        _cache[key] = simulate(parse, normalised)
    return _cache[key]
