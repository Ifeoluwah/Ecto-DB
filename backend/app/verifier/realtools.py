"""
backend/app/verifier/realtools.py

Real-tool comparison: run widely used tools on the stored source .dbf exactly
as a typical user would (default settings, the .dbf alone, in a temp dir) and
compare what they return with the Lazarus values cell by cell.

  gdal            pyogrio.read_dataframe(path)
  dbfread_pandas  pandas.DataFrame(iter(dbfread.DBF(path)))
  csv_round_trip  the GDAL DataFrame through df.to_csv(csv) and pandas.read_csv(csv)

dbfread is used here as one of the tools being compared, never as Lazarus's
parse path. The comparison reuses re-verify's cell_diffs and the naive rules
(cell_rules) for classification; examples are PII-redacted like the
simulation's. Each tool runs in a worker thread with a 30 s timeout. A thread
that times out cannot be killed; it finishes in the background and its result
is discarded. Results are stored per source SHA-256, Lazarus encoding, tool
and tool version; timeouts are not stored, so they are retried.
"""
from __future__ import annotations

import asyncio
import datetime as _dt
import decimal
import json
import math
import re
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from ..parsers.dbf import ParseResult
from ..parsers.normalise import _L_MAP, NormalisedField, NormalisedResult
from ..tools.context import ToolContext
from ..tools.envelope import redacted
from .naive import MAX_EXAMPLES, RULES, _example, cell_rules, is_undeclared
from .reverify import cell_diffs
from .source import Source

LABEL = "Real tools, default settings"
SETTINGS_LABEL = "settings: defaults, .dbf only"
TOOL_TIMEOUT_S = 30.0
MAX_ERROR_CHARS = 300

CLASSES = [*({"id": r["id"], "title": r["title"]} for r in RULES),
           {"id": "other", "title": "Other differences"}]

METHOD = (
    "Each tool reads the stored .dbf alone (no .cpg) with default settings. Its output is "
    "compared with the Lazarus values cell by cell at the meaning level: numbers as decimals, "
    "text exactly, dates as dates. Blank text and null count as the same, because a DBF text "
    "field cannot hold a null. A difference is classified by the naive rule that predicts it; "
    "garbled non-ASCII text counts as encoding, any other number change as precision drift, "
    "anything else as other. Deleted records a tool leaves out count as dropped."
)


# ---------------------------------------------------------------------------
# Tools
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Tool:
    id: str
    name: str
    call: str
    version: Callable[[], str]
    read: Callable[[Path], Any]       # path -> pandas DataFrame

    @property
    def settings(self) -> dict[str, Any]:
        return {"call": self.call, "options": "defaults", "files": [".dbf"], "cpg_present": False}


def _gdal_version() -> str:
    import geopandas
    import pandas
    import pyogrio
    return (f"GDAL {pyogrio.__gdal_version_string__} · pyogrio {pyogrio.__version__} · "
            f"geopandas {geopandas.__version__} · pandas {pandas.__version__}")


def _dbfread_version() -> str:
    import dbfread
    import pandas
    return f"dbfread {dbfread.__version__} · pandas {pandas.__version__}"


def _read_gdal(path: Path):
    import pyogrio
    return pyogrio.read_dataframe(path)


def _read_dbfread(path: Path):
    import dbfread
    import pandas
    return pandas.DataFrame(iter(dbfread.DBF(path)))


def _read_csv_round_trip(path: Path):
    import pandas
    csv = path.with_suffix(".csv")
    _read_gdal(path).to_csv(csv)
    return pandas.read_csv(csv)


TOOLS: list[Tool] = [
    Tool("gdal", "GDAL (pyogrio)", "pyogrio.read_dataframe(path)", _gdal_version, _read_gdal),
    Tool("dbfread_pandas", "pandas + dbfread", "pandas.DataFrame(iter(dbfread.DBF(path)))",
         _dbfread_version, _read_dbfread),
    Tool("csv_round_trip", "pandas CSV round trip",
         "df = pyogrio.read_dataframe(path); df.to_csv(csv); pandas.read_csv(csv)",
         _gdal_version, _read_csv_round_trip),
]


def safe_filename(name: str) -> str:
    base = re.sub(r"[^A-Za-z0-9._-]", "_", Path(name or "source.dbf").name) or "source"
    return base if base.lower().endswith(".dbf") else f"{base}.dbf"


def _execute(tool: Tool, data: bytes, filename: str) -> tuple[list[str], list[dict]]:
    """Runs in a worker thread: write the .dbf alone to a temp dir and read it with the tool."""
    with tempfile.TemporaryDirectory(prefix="lazarus-realtool-") as tmp:
        path = Path(tmp) / filename
        path.write_bytes(data)
        df = tool.read(path)
        columns = [str(c) for c in df.columns]
        rows = [{str(k): v for k, v in r.items()} for r in df.to_dict("records")]
    return columns, rows


# ---------------------------------------------------------------------------
# Meaning-level coercion of a tool value into the Lazarus type of its field
# ---------------------------------------------------------------------------

class _Absent:
    def __str__(self) -> str:
        return "(column not returned)"


ABSENT = _Absent()


def _native(v: Any) -> Any:
    if type(v).__module__.startswith("numpy") and hasattr(v, "item"):
        v = v.item()
    if type(v).__name__ in ("NaTType", "NAType"):
        return None
    if isinstance(v, float) and math.isnan(v):
        return None
    if hasattr(v, "to_pydatetime"):
        v = v.to_pydatetime()
    return v


def _decimal(s: str) -> decimal.Decimal | None:
    try:
        return decimal.Decimal(s.strip())
    except decimal.InvalidOperation:
        return None


def coerce(f: NormalisedField, value: Any) -> Any:
    """A tool's value as the Lazarus type of field `f`, or the value itself if it has no such reading."""
    if value is ABSENT:
        return ABSENT
    v = _native(value)
    if f.fallback or f.type == "C":
        if v is None:
            return "" if not f.fallback else None
        if isinstance(v, float):
            return str(int(v)) if v.is_integer() else repr(v)
        return str(v)
    if v is None:
        return None
    if f.type in ("N", "F"):
        if isinstance(v, bool):
            return v
        if isinstance(v, int):
            return decimal.Decimal(v)
        if isinstance(v, float):
            return decimal.Decimal(repr(v))
        if isinstance(v, str):
            return None if not v.strip() else (_decimal(v) if _decimal(v) is not None else v)
        return v
    if f.type == "D":
        if isinstance(v, _dt.datetime):
            return v.date() if v.time() == _dt.time() and v.tzinfo is None else v
        if isinstance(v, str):
            s = v.strip()
            for parse in (_dt.date.fromisoformat, lambda t: _dt.datetime.strptime(t, "%Y%m%d").date()):
                try:
                    return parse(s)
                except ValueError:
                    pass
        return v
    if f.type == "L":
        if isinstance(v, bool):
            return v
        if isinstance(v, str):
            s = v.strip()
            return {"true": True, "false": False}.get(s.lower(), _L_MAP.get(s or " ", v))
        if isinstance(v, int) and v in (0, 1):
            return bool(v)
        return v
    return v


# ---------------------------------------------------------------------------
# Comparison
# ---------------------------------------------------------------------------

def _classify(f: NormalisedField, expected: Any, actual: Any, raw: bytes, undeclared: bool) -> str:
    for rule, naive in cell_rules(f, expected, raw, undeclared):
        if coerce(f, naive) == actual:
            return rule
    if f.type == "C" and isinstance(actual, str) and any(b >= 0x80 for b in raw):
        return "encoding"
    if isinstance(expected, decimal.Decimal) and isinstance(actual, decimal.Decimal):
        return "float"
    return "other"


def _align(records: list[dict], n_rows: int) -> list[int]:
    """The _lazarus_row each tool row stands for, in order.

    A tool returning every record maps 1:1; otherwise its rows are taken as the
    live (not deleted) records in order. Rows beyond those get keys past the end.
    """
    every = [r["_lazarus_row"] for r in records]
    targets = every if n_rows == len(every) else [r["_lazarus_row"] for r in records if not r["_lazarus_deleted"]]
    extra_start = len(every) + 1
    return [targets[i] if i < len(targets) else extra_start + (i - len(targets)) for i in range(n_rows)]


def compare_output(parse: ParseResult, normalised: NormalisedResult,
                   columns: list[str], rows: list[dict]) -> dict[str, Any]:
    fields = normalised.fields
    by_column = {f.column_name: f for f in fields}
    lower = {c.lower(): c for c in columns}
    source_col = {f.column_name: (f.name if f.name in columns else lower.get(f.name.lower())) for f in fields}

    others: dict[int, dict] = {}
    for key, row in zip(_align(normalised.records, len(rows)), rows):
        others[key] = {
            f.column_name: coerce(f, row[source_col[f.column_name]]) if source_col[f.column_name] else ABSENT
            for f in fields
        }

    undeclared = is_undeclared(parse)
    counts = {c["id"]: 0 for c in CLASSES}
    examples: dict[str, list] = {c["id"]: [] for c in CLASSES}
    first: dict[str, Any] | None = None
    altered = 0

    def note(cls: str, example: dict[str, Any]) -> None:
        nonlocal first
        if len(examples[cls]) < MAX_EXAMPLES:
            examples[cls].append(example)
        if first is None:
            first = {"class": cls, **example}

    for d in cell_diffs(normalised.records, list(by_column), others):
        if d.kind == "missing":
            altered += len(fields)
            if d.expected["_lazarus_deleted"]:
                counts["deleted"] += 1
                note("deleted", {"row": d.row, "column": None, "lazarus": "kept, flagged deleted", "tool": "dropped"})
            else:
                counts["other"] += len(fields)
                note("other", {"row": d.row, "column": None, "lazarus": "present", "tool": "row missing"})
        elif d.kind == "extra":
            altered += len(fields)
            counts["other"] += len(fields)
            note("other", {"row": d.row, "column": None, "lazarus": "absent", "tool": "extra row"})
        else:
            f = by_column[d.column]
            cls = _classify(f, d.expected, d.actual, parse.raw_records[d.row - 1][f.name], undeclared)
            altered += 1
            counts[cls] += 1
            lazarus = str(d.expected) if isinstance(d.expected, decimal.Decimal) else d.expected
            tool = str(d.actual) if isinstance(d.actual, decimal.Decimal) else d.actual
            note(cls, _example(d.row, d.column, lazarus, tool, side="tool"))

    return {
        "rows_returned": len(rows),
        "records": len(normalised.records),
        "missing_columns": [f.name for f in fields if not source_col[f.column_name]],
        "total_altered": altered,
        "classes": [
            {**c, "count": counts[c["id"]], "unit": "records" if c["id"] == "deleted" else "values",
             "examples": examples[c["id"]]}
            for c in CLASSES
        ],
        "first_example": first,
    }


# ---------------------------------------------------------------------------
# Running
# ---------------------------------------------------------------------------

def _now() -> str:
    return _dt.datetime.now(_dt.timezone.utc).isoformat()


def _error_text(exc: BaseException) -> str:
    text = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
    return redacted(text)[:MAX_ERROR_CHARS]


async def tool_version(tool: Tool) -> str | None:
    try:
        return await asyncio.to_thread(tool.version)
    except Exception:
        return None


async def run_tool(tool: Tool, data: bytes, filename: str, parse: ParseResult,
                   normalised: NormalisedResult, version: str | None) -> dict[str, Any]:
    """One tool's result. Errors and timeouts are results (status "error"), never hidden."""
    base = {"tool": tool.id, "name": tool.name, "version": version, "settings": tool.settings,
            "settings_label": SETTINGS_LABEL, "run_at": _now(), "timed_out": False}
    error = {"status": "error", "total_altered": None, "classes": [], "first_example": None}
    if version is None:
        return {**base, **error, "error": "not installed in this backend image"}
    try:
        columns, rows = await asyncio.wait_for(
            asyncio.to_thread(_execute, tool, data, filename), TOOL_TIMEOUT_S
        )
    except asyncio.TimeoutError:
        return {**base, **error, "timed_out": True, "error": f"timed out after {TOOL_TIMEOUT_S:g} s"}
    except Exception as exc:
        return {**base, **error, "error": _error_text(exc)}
    try:
        compared = compare_output(parse, normalised, columns, rows)
    except Exception as exc:  # a tool returned a shape we could not compare: say so
        return {**base, **error, "error": f"output could not be compared: {_error_text(exc)}"}
    return {**base, "status": "ok", "error": None, **compared}


async def run_all(data: bytes, filename: str, parse: ParseResult,
                  normalised: NormalisedResult) -> list[dict[str, Any]]:
    """Every tool on these bytes, uncached (no database)."""
    out = []
    for tool in TOOLS:
        out.append(await run_tool(tool, data, safe_filename(filename), parse, normalised, await tool_version(tool)))
    return out


_locks: dict[tuple, asyncio.Lock] = {}


async def _cached(ctx: ToolContext, key: tuple) -> dict[str, Any] | None:
    async with ctx.readonly_pool.acquire() as conn:
        raw = await conn.fetchval(
            "SELECT result FROM lazarus_meta.real_tool_runs "
            "WHERE source_sha256 = $1 AND lazarus_encoding = $2 AND tool = $3 AND tool_version = $4",
            *key,
        )
    return None if raw is None else (json.loads(raw) if isinstance(raw, str) else raw)


async def real_tools_for(ctx: ToolContext, src: Source) -> dict[str, Any]:
    """Results for every tool, from the store when this source + encoding + tool version already ran."""
    sha, encoding = src.row["source_sha256"], src.parse.encoding
    filename = safe_filename(src.row["source_filename"])
    results = []
    for tool in TOOLS:
        version = await tool_version(tool)
        key = (sha, encoding, tool.id, version)
        result = await _cached(ctx, key) if version else None
        if result is not None:
            results.append({**result, "cached": True})
            continue
        async with _locks.setdefault(key, asyncio.Lock()):
            result = await _cached(ctx, key) if version else None
            cached = result is not None
            if not cached:
                result = await run_tool(tool, src.data, filename, src.parse, src.normalised, version)
                if version and not result["timed_out"]:
                    async with ctx.ingestor_pool.acquire() as conn:
                        await conn.execute(
                            "INSERT INTO lazarus_meta.real_tool_runs "
                            "(source_sha256, lazarus_encoding, tool, tool_version, settings, result, run_at) "
                            "VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::timestamptz) "
                            "ON CONFLICT (source_sha256, lazarus_encoding, tool, tool_version) DO NOTHING",
                            *key, json.dumps(tool.settings), json.dumps(result, default=str),
                            _dt.datetime.fromisoformat(result["run_at"]),
                        )
        results.append({**result, "cached": cached})
    return {
        "resurrection_id": str(src.row["id"]),
        "source_sha256": sha,
        "label": LABEL,
        "lazarus_encoding": encoding,
        "records": len(src.normalised.records),
        "fields": len(src.normalised.fields),
        "method": METHOD,
        "tools": results,
    }
