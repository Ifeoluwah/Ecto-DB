"""
backend/app/parsers/normalise.py

Deterministic normaliser: converts raw decoded-string records from ParseResult
into typed Python values ready for Postgres COPY.

Rules (R2):
  C  → rstrip(' \\x00'); embedded NUL → ParseError
  N/F → decimal.Decimal; blank → None
  D  → datetime.date from YYYYMMDD; blank / 00000000 → None
  L  → T/t/Y/y → True; F/f/N/n → False; ?/space → None
  Any column-level parse failure → entire column kept as TEXT (original
  decoded string), fallback=True, never coerced to None.
"""
from __future__ import annotations

import decimal
import datetime
from dataclasses import dataclass, field

from .dbf import FieldDescriptor, ParseError, ParseResult


# ---------------------------------------------------------------------------
# Data structures
# ---------------------------------------------------------------------------

@dataclass
class NormalisedField:
    name: str           # original DBF field name (e.g. "STATEFP")
    column_name: str    # lowercased (e.g. "statefp")
    type: str           # C N F D L
    length: int
    decimal_count: int
    fallback: bool = False


@dataclass
class NormalisedResult:
    records: list[dict]           # {column_name: Python value | None}
    fields: list[NormalisedField]
    column_names: list[str]       # lowercased, in declaration order


# ---------------------------------------------------------------------------
# Per-type converters
# ---------------------------------------------------------------------------

def _convert_c(value: str) -> str:
    """Strip trailing spaces and NULs; raise ParseError on embedded NUL."""
    stripped = value.rstrip(" \x00")
    if "\x00" in stripped:
        raise ParseError("embedded NUL byte in C field")
    return stripped


def _convert_n(value: str) -> decimal.Decimal | None:
    s = value.strip()
    if not s:
        return None
    return decimal.Decimal(s)


_convert_f = _convert_n  # same logic


def _convert_d(value: str) -> datetime.date | None:
    s = value.strip()
    if not s or s == "00000000":
        return None
    return datetime.date(int(s[0:4]), int(s[4:6]), int(s[6:8]))


_L_MAP: dict[str, bool | None] = {
    "T": True,  "t": True,  "Y": True,  "y": True,
    "F": False, "f": False, "N": False, "n": False,
    "?": None,  " ": None,
}


def _convert_l(value: str) -> bool | None:
    if value not in _L_MAP:
        raise ParseError(f"unrecognised logical value: {value!r}")
    return _L_MAP[value]


def _convert_m(value: str | None) -> str | None:
    """Memo text (spec 11 Task D) exactly as decoded from the .dbt: no stripping; None when there is no memo."""
    return value


_CONVERTERS = {
    "M": _convert_m,
    "C": _convert_c,
    "N": _convert_n,
    "F": _convert_f,
    "D": _convert_d,
    "L": _convert_l,
}


# ---------------------------------------------------------------------------
# Main normaliser
# ---------------------------------------------------------------------------

def normalise(parse_result: ParseResult) -> NormalisedResult:
    """
    Convert ParseResult into a NormalisedResult with typed Python values.

    Two-pass safe fallback (R2.5): if any value in a column fails to convert,
    every value in that column is kept as the original decoded string and the
    column is flagged fallback=True.  Bad values are NEVER coerced to None.
    """
    n_fields: list[NormalisedField] = []
    for fd in parse_result.fields:
        n_fields.append(NormalisedField(
            name=fd.name,
            column_name=fd.name.lower(),
            type=fd.type,
            length=fd.length,
            decimal_count=fd.decimal_count,
            fallback=False,
        ))

    # Initialise output records with the two Lazarus columns
    normalised_records: list[dict] = []
    for i, raw_rec in enumerate(parse_result.records):
        normalised_records.append({
            "_lazarus_row": i + 1,
            "_lazarus_deleted": raw_rec["_deleted"],
        })

    column_names: list[str] = [nf.column_name for nf in n_fields]

    # Two-pass per-column normalisation
    for nf in n_fields:
        raw_col = [rec[nf.name] for rec in parse_result.records]
        converter = _CONVERTERS.get(nf.type)

        if converter is None:
            # Unknown field type — treat as text fallback
            nf.fallback = True
            for i, raw_val in enumerate(raw_col):
                normalised_records[i][nf.column_name] = raw_val
            continue

        converted: list = []
        failed = False

        for raw_val in raw_col:
            try:
                converted.append(converter(raw_val))
            except Exception:
                failed = True
                break

        if failed:
            # Keep every value in this column as the original decoded string
            nf.fallback = True
            for i, raw_val in enumerate(raw_col):
                normalised_records[i][nf.column_name] = raw_val
        else:
            for i, val in enumerate(converted):
                normalised_records[i][nf.column_name] = val

    return NormalisedResult(
        records=normalised_records,
        fields=n_fields,
        column_names=column_names,
    )
