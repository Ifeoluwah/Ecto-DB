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
is discarded. Results are stored per source SHA-256, Lazarus encoding, tool,
tool version and comparison version; timeouts are not stored, so they are
retried. The stored result also keeps every altered cell (redacted) so the
Ghost Diff record view and its "Next affected record" use the same results;
the API response leaves those out (public()).
"""
from __future__ import annotations

import asyncio
import datetime as _dt
import decimal
import hashlib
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
MAX_CELLS = 100_000          # per tool, stored for the Ghost Diff record view
MAX_AFFECTED_ROWS = 10_000
# Bump when the stored result shape or the comparison changes; older stored rows are then re-run.
COMPARISON_VERSION = 3
SETTINGS_LABEL = "settings: defaults, .dbf only"
TOOL_TIMEOUT_S = 30.0
MAX_ERROR_CHARS = 300

CLASSES = [*({"id": r["id"], "title": r["title"]} for r in RULES),
           # Text that holds a number (e.g. "+41.9158651", "-096.7885168") read as a number and
           # written back: the same number, but the text (sign, zero padding, trailing zeros) changed.
           {"id": "number_format", "title": "Numeric text read as a number"},
           {"id": "other", "title": "Other differences"}]

METHOD = (
    "Each tool reads the stored .dbf alone (no .cpg) with default settings. Its output is "
    "compared with the Lazarus values cell by cell at the meaning level: numbers as decimals, "
    "text exactly, dates as dates. Blank text and null count as the same, because a DBF text "
    "field cannot hold a null. A difference is classified by the rule that reproduces it "
    "(undeclared encoding read as cp1252, digit-only text read as an integer, a number read as "
    "float64); other garbled non-ASCII text counts as encoding; text holding a number that comes "
    "back as the same number written differently counts as numeric text reformatted; any other "
    "number change as precision drift, anything else as other. Deleted records a tool leaves out "
    "count as dropped."
)


# ---------------------------------------------------------------------------
# Tools
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Tool:
    id: str
    name: str
    short: str      # mid-sentence form for the Graveyard headline: "<short> (default settings) silently altered ..."
    call: str
    version: Callable[[], str]
    read: Callable[[Path], Any]       # path -> pandas DataFrame
    encoding: Callable[[Path], str]   # the text encoding the tool says it reads this file with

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


def _gdal_encoding(path: Path) -> str:
    """What pyogrio reports it decodes GDAL's text with.

    "UTF-8" means GDAL itself recoded the text from the code page it took from the
    header (pyogrio does not expose which one); with no code page declared and no
    .cpg, pyogrio reports ISO-8859-1.
    """
    import pyogrio
    encoding = str(pyogrio.read_info(path).get("encoding"))
    return "UTF-8 (recoded by GDAL)" if encoding.upper().replace("_", "-") == "UTF-8" else encoding


def _dbfread_encoding(path: Path) -> str:
    import dbfread
    return str(dbfread.DBF(path, load=False).encoding)


def _csv_encoding(path: Path) -> str:
    # pandas writes and reads CSV as UTF-8 by default; the text was already decoded by GDAL.
    return f"{_gdal_encoding(path)}, then CSV as UTF-8"


def _read_csv_round_trip(path: Path):
    import pandas
    csv = path.with_suffix(".csv")
    _read_gdal(path).to_csv(csv)
    return pandas.read_csv(csv)


TOOLS: list[Tool] = [
    Tool("gdal", "GDAL (pyogrio)", "GDAL", "pyogrio.read_dataframe(path)", _gdal_version, _read_gdal,
         _gdal_encoding),
    Tool("dbfread_pandas", "pandas + dbfread", "pandas with dbfread", "pandas.DataFrame(iter(dbfread.DBF(path)))",
         _dbfread_version, _read_dbfread, _dbfread_encoding),
    Tool("csv_round_trip", "pandas CSV round trip", "a pandas CSV round trip",
         "df = pyogrio.read_dataframe(path); df.to_csv(csv); pandas.read_csv(csv)",
         _gdal_version, _read_csv_round_trip, _csv_encoding),
]


def safe_filename(name: str) -> str:
    base = re.sub(r"[^A-Za-z0-9._-]", "_", Path(name or "source.dbf").name) or "source"
    return base if base.lower().endswith(".dbf") else f"{base}.dbf"


class ToolFailed(Exception):
    """A tool's own exception, with the encoding it reported before it failed."""

    def __init__(self, error: BaseException, encoding: str | None):
        super().__init__(str(error))
        self.error = error
        self.encoding = encoding


def bench_sha(row: Any) -> str:
    """The key a file's tool runs are stored under: the .dbf's SHA-256, or, with a .dbt
    memo sidecar (spec 11 Task D), the SHA-256 of both hashes, since the tools read both files."""
    from ..tools.catalog import sidecars_of
    dbt = next((s for s in sidecars_of(row) if s.get("kind") == "dbt"), None)
    if dbt is None:
        return row["source_sha256"]
    return hashlib.sha256(f"{row['source_sha256']}:{dbt['sha256']}".encode()).hexdigest()


def _execute(tool: Tool, data: bytes, filename: str, memo: bytes | None = None) -> tuple[list[str], list[dict], str | None]:
    """Runs in a worker thread: write the .dbf (and its .dbt, if any) to a temp dir and read it with the tool."""
    with tempfile.TemporaryDirectory(prefix="lazarus-realtool-") as tmp:
        path = Path(tmp) / filename
        path.write_bytes(data)
        if memo is not None:
            # The tools look for the memo file next to the .dbf, with the same stem.
            path.with_suffix(".dbt").write_bytes(memo)
        try:
            encoding: str | None = tool.encoding(path)
        except Exception:
            encoding = None
        try:
            df = tool.read(path)
        except Exception as exc:
            raise ToolFailed(exc, encoding) from exc
        columns = [str(c) for c in df.columns]
        rows = [{str(k): v for k, v in r.items()} for r in df.to_dict("records")]
    return columns, rows, encoding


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
    if f.type == "M" and not f.fallback:
        # Memo text (spec 11 Task D): NULL means no memo, so a tool's None stays None.
        return None if v is None else str(v)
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
    if f.type == "C" and isinstance(expected, str) and isinstance(actual, str):
        a, b = _decimal(expected), _decimal(actual)
        if a is not None and b is not None and a.is_finite() and b.is_finite():
            return "number_format" if a == b else "float"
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
    cell_count = 0
    cells: list[list[Any]] = []    # [row, column, class, redacted tool value]
    missing_rows: list[int] = []   # records the tool's output leaves out (deleted or not)
    affected: set[int] = set()

    def note(cls: str, example: dict[str, Any]) -> None:
        nonlocal first
        if len(examples[cls]) < MAX_EXAMPLES:
            examples[cls].append(example)
        if first is None:
            first = {"class": cls, **example}

    for d in cell_diffs(normalised.records, list(by_column), others):
        if d.kind == "missing":
            altered += len(fields)
            missing_rows.append(d.row)
            affected.add(d.row)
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
            affected.add(d.row)
            lazarus = str(d.expected) if isinstance(d.expected, decimal.Decimal) else d.expected
            tool = str(d.actual) if isinstance(d.actual, decimal.Decimal) else d.actual
            example = _example(d.row, d.column, lazarus, tool, side="tool", field_type=f.type)
            note(cls, example)
            cell_count += 1
            if len(cells) < MAX_CELLS:
                cells.append([d.row, d.column, cls, example["tool"]])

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
        "affected_rows": sorted(affected)[:MAX_AFFECTED_ROWS],
        "affected_row_count": len(affected),
        # Stored for the Ghost Diff record view; left out of the API response (public()).
        "cells": cells,
        "cells_truncated": cell_count > len(cells),
        "missing_rows": missing_rows,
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


def _error_result(base: dict[str, Any], message: str, timed_out: bool = False) -> dict[str, Any]:
    return {**base, "status": "error", "error": message, "error_type": "Timeout" if timed_out else None,
            "encoding_used": None, "timed_out": timed_out, "total_altered": None,
            "classes": [], "first_example": None, "affected_rows": [], "affected_row_count": 0,
            "cells": [], "cells_truncated": False, "missing_rows": []}


async def run_tool(tool: Tool, data: bytes, filename: str, parse: ParseResult,
                   normalised: NormalisedResult, version: str | None, memo: bytes | None = None) -> dict[str, Any]:
    """One tool's result. Errors and timeouts are results (status "error"), never hidden."""
    base = {"tool": tool.id, "name": tool.name, "short": tool.short, "version": version,
            "settings": tool.settings, "settings_label": SETTINGS_LABEL, "run_at": _now(), "timed_out": False}
    if version is None:
        return _error_result(base, "not installed in this backend image")
    try:
        columns, rows, encoding = await asyncio.wait_for(
            asyncio.to_thread(_execute, tool, data, filename, memo), TOOL_TIMEOUT_S
        )
    except asyncio.TimeoutError:
        return _error_result(base, f"timed out after {TOOL_TIMEOUT_S:g} s", timed_out=True)
    except ToolFailed as exc:
        return {**_error_result(base, _error_text(exc.error)), "error_type": type(exc.error).__name__,
                "encoding_used": exc.encoding}
    except Exception as exc:
        return {**_error_result(base, _error_text(exc)), "error_type": type(exc).__name__}
    base["encoding_used"] = encoding
    try:
        compared = compare_output(parse, normalised, columns, rows)
    except Exception as exc:  # a tool returned a shape we could not compare: say so
        return _error_result(base, f"output could not be compared: {_error_text(exc)}")
    return {**base, "status": "ok", "error": None, "error_type": None, **compared}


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
            "WHERE source_sha256 = $1 AND lazarus_encoding = $2 AND tool = $3 AND tool_version = $4 "
            "AND comparison_version = $5",
            *key,
        )
    return None if raw is None else (json.loads(raw) if isinstance(raw, str) else raw)


async def stored_totals(ctx: ToolContext, sha: str, encoding: str) -> list[dict[str, Any]] | None:
    """Each tool's status and total for these bytes, read from the store without its cells.

    None when an installed tool has no stored result yet (the comparison has not
    run). A tool missing from this image is reported as an error, as run_tool does.
    """
    out = []
    async with ctx.readonly_pool.acquire() as conn:
        for tool in TOOLS:
            version = await tool_version(tool)
            if version is None:
                out.append({"tool": tool.id, "name": tool.name, "short": tool.short, "version": None,
                            "status": "error", "error": "not installed in this backend image",
                            "total_altered": None})
                continue
            row = await conn.fetchrow(
                "SELECT result->>'status' AS status, result->>'error' AS error, "
                "(result->>'total_altered')::bigint AS total_altered "
                "FROM lazarus_meta.real_tool_runs "
                "WHERE source_sha256 = $1 AND lazarus_encoding = $2 AND tool = $3 AND tool_version = $4 "
                "AND comparison_version = $5",
                sha, encoding, tool.id, version, COMPARISON_VERSION,
            )
            if row is None:
                return None
            out.append({"tool": tool.id, "name": tool.name, "short": tool.short, "version": version,
                        "status": row["status"], "error": row["error"], "total_altered": row["total_altered"]})
    return out


async def run_cached(ctx: ToolContext, sha: str, filename: str, data: bytes,
                     parse: ParseResult, normalised: NormalisedResult, memo: bytes | None = None) -> list[dict[str, Any]]:
    """Every tool's full result (cells included), from the store when it already ran."""
    filename = safe_filename(filename)
    results = []
    for tool in TOOLS:
        version = await tool_version(tool)
        key = (sha, parse.encoding, tool.id, version, COMPARISON_VERSION)
        result = await _cached(ctx, key) if version else None
        if result is not None:
            results.append({**result, "cached": True})
            continue
        async with _locks.setdefault(key, asyncio.Lock()):
            result = await _cached(ctx, key) if version else None
            cached = result is not None
            if not cached:
                result = await run_tool(tool, data, filename, parse, normalised, version, memo)
                if version and not result["timed_out"]:
                    async with ctx.ingestor_pool.acquire() as conn:
                        await conn.execute(
                            "INSERT INTO lazarus_meta.real_tool_runs "
                            "(source_sha256, lazarus_encoding, tool, tool_version, comparison_version, "
                            " settings, result, run_at) "
                            "VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::timestamptz) "
                            "ON CONFLICT (source_sha256, lazarus_encoding, tool, tool_version, comparison_version) "
                            "DO NOTHING",
                            *key, json.dumps(tool.settings), json.dumps(result, default=str),
                            _dt.datetime.fromisoformat(result["run_at"]),
                        )
        results.append({**result, "cached": cached})
    return results


# ---------------------------------------------------------------------------
# Summary: headline, subline, proof bar, affected rows (all from the results)
# ---------------------------------------------------------------------------

PRIVATE_KEYS = ("cells", "missing_rows")


def public(result: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in result.items() if k not in PRIVATE_KEYS}


def _names(tools: list[dict[str, Any]]) -> str:
    names = [t["short"] for t in tools]
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]


def worst_tool(tools: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The tool that ran and altered the most values; the first in TOOLS order on a tie."""
    ok = [t for t in tools if t["status"] == "ok"]
    return max(ok, key=lambda t: t["total_altered"]) if ok else None


def headline_parts(tools: list[dict[str, Any]], lazarus_altered: int | None) -> tuple[str, str]:
    """The hero headline in two parts: what the tools did, then what Lazarus did (shown two-tone)."""
    worst = worst_tool(tools)
    failed = [t for t in tools if t["status"] != "ok"]
    lazarus = "Lazarus altered 0." if lazarus_altered == 0 else "Lazarus: no verified certificate yet."
    if worst is not None and worst["total_altered"] > 0:
        n = worst["total_altered"]
        return f"Standard tools silently altered up to {n:,} {'value' if n == 1 else 'values'}.", lazarus
    if worst is None:
        return "No standard tool could read this file with default settings.", lazarus
    if failed:
        return f"No tool that read this file altered a value, but {_names(failed)} failed to read it.", lazarus
    if lazarus_altered == 0:
        return "Standard tools read this file correctly.", "Lazarus agrees: 0 altered."
    return "Standard tools read this file correctly.", lazarus


def headline(tools: list[dict[str, Any]], lazarus_altered: int | None) -> str:
    return " ".join(headline_parts(tools, lazarus_altered))


def subline(tools: list[dict[str, Any]]) -> str:
    if any(t["settings"].get("cpg_present") for t in tools):
        return "Given the .dbf with its .cpg sidecar."
    return "Given the .dbf alone, as files often travel without their .cpg sidecar."


def proof(tools: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The first real affected value of the headline's tool (the worst), for the proof bar."""
    worst = worst_tool(tools)
    if worst is None or not worst["first_example"]:
        return None
    return {"tool": worst["tool"], "name": worst["name"], "example": worst["first_example"]}


def affected_rows(tools: list[dict[str, Any]]) -> list[int]:
    rows: set[int] = set()
    for t in tools:
        rows.update(t.get("affected_rows") or [])
    return sorted(rows)[:MAX_AFFECTED_ROWS]


async def real_tools_for(ctx: ToolContext, src: Source, lazarus_altered: int | None) -> dict[str, Any]:
    """The /real-tools response: every tool's result plus the headline built from them."""
    results = await run_cached(ctx, bench_sha(src.row), src.row["source_filename"], src.data,
                               src.parse, src.normalised, memo=src.memo)
    rows = affected_rows(results)
    return {
        "resurrection_id": str(src.row["id"]),
        "source_sha256": src.row["source_sha256"],
        "label": LABEL,
        "lazarus_encoding": src.parse.encoding,
        "records": len(src.normalised.records),
        "fields": len(src.normalised.fields),
        "method": METHOD,
        "lazarus_altered": lazarus_altered,
        "headline": headline(results, lazarus_altered),
        "headline_parts": list(headline_parts(results, lazarus_altered)),
        "subline": subline(results),
        "worst_tool": (worst_tool(results) or {}).get("tool"),
        "proof": proof(results),
        "affected_rows": rows,
        "affected_row_count": len(rows),
        "tools": [public(t) for t in results],
    }


# ---------------------------------------------------------------------------
# Per-record view for the Ghost Diff
# ---------------------------------------------------------------------------

@dataclass
class CellIndex:
    cells: dict[tuple[int, str], list[dict[str, Any]]]   # (row, column) -> [{tool, name, class, value}]
    missing: dict[int, list[str]]                        # row -> names of tools whose output left it out


_index_cache: dict[tuple, CellIndex] = {}


def build_index(results: list[dict[str, Any]]) -> CellIndex:
    cells: dict[tuple[int, str], list[dict[str, Any]]] = {}
    missing: dict[int, list[str]] = {}
    for t in results:
        if t["status"] != "ok":
            continue
        for row, column, cls, value in t.get("cells") or []:
            cells.setdefault((row, column), []).append(
                {"tool": t["tool"], "name": t["name"], "class": cls, "value": value})
        for row in t.get("missing_rows") or []:
            missing.setdefault(row, []).append(t["name"])
    return CellIndex(cells, missing)


async def cell_index(ctx: ToolContext, src: Source) -> CellIndex:
    results = await run_cached(ctx, bench_sha(src.row), src.row["source_filename"], src.data,
                               src.parse, src.normalised, memo=src.memo)
    key = (src.row["source_sha256"], src.parse.encoding, tuple((t["tool"], t["version"], t["run_at"]) for t in results))
    if key not in _index_cache:
        if len(_index_cache) > 16:
            _index_cache.clear()
        _index_cache[key] = build_index(results)
    return _index_cache[key]
