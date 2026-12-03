"""
backend/app/tools/stats.py

Exact statistics over guarded query results, for the Séance Report. Computed
in code with Python's Decimal from the raw returned values; nothing is
estimated or invented. A cell is left out of the statistics, and counted, when
it is NULL, redacted in what the user sees (PII), or flagged by Ring 3.
"""
from __future__ import annotations

import decimal
from decimal import Decimal
from typing import Any, Sequence

from .envelope import to_jsonable

NUMERIC_PG_TYPES = frozenset({"int2", "int4", "int8", "numeric", "float4", "float8"})
MEAN_DIGITS = 28  # significant digits of the mean (Decimal's default precision)


def _decimal(value: Any) -> Decimal:
    if isinstance(value, Decimal):
        return value
    if isinstance(value, float):
        return Decimal(repr(value))
    return Decimal(value)


def _text(d: Decimal) -> str:
    """Fixed-point text, never exponent form (4E+4 → 40000)."""
    return format(d, "f")


def redacted_cell_count(records: Sequence[Sequence[Any]], shown_rows: Sequence[Sequence[Any]]) -> int:
    """Cells whose shown value differs from the returned one (withheld or partly redacted)."""
    return sum(
        1
        for rec, shown in zip(records, shown_rows)
        for raw, out in zip(rec, shown)
        if raw is not None and to_jsonable(raw) != out
    )


def column_stats(
    columns: Sequence[str],
    types: Sequence[str],
    records: Sequence[Sequence[Any]],
    shown_rows: Sequence[Sequence[Any]],
    flags: Sequence[dict[str, Any]],
) -> list[dict[str, Any]]:
    """min, max, sum and mean per numeric column, exact (Decimal), with what was left out and why."""
    flagged = {(f["row_index"], f["column"]) for f in flags}
    out: list[dict[str, Any]] = []
    for i, (column, pg_type) in enumerate(zip(columns, types)):
        if pg_type not in NUMERIC_PG_TYPES or column.startswith("_lazarus"):
            continue
        values: list[Decimal] = []
        nulls = redacted = flagged_n = 0
        for r, (rec, shown) in enumerate(zip(records, shown_rows)):
            raw = rec[i]
            if raw is None:
                nulls += 1
            elif (r, column) in flagged:
                flagged_n += 1
            elif to_jsonable(raw) != shown[i]:
                redacted += 1
            else:
                values.append(_decimal(raw))
        item: dict[str, Any] = {
            "column": column, "type": pg_type, "count": len(values),
            "nulls": nulls, "redacted": redacted, "flagged": flagged_n,
            "min": None, "max": None, "sum": None, "mean": None,
        }
        if values:
            with decimal.localcontext() as ctx:
                ctx.prec = 1000  # the sum is exact
                total = sum(values, Decimal(0))
            with decimal.localcontext() as ctx:
                ctx.prec = MEAN_DIGITS
                mean = total / len(values)
            item.update(min=_text(min(values)), max=_text(max(values)), sum=_text(total), mean=_text(mean))
        out.append(item)
    return out
