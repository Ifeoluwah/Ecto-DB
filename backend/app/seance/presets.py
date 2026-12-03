"""
backend/app/seance/presets.py

One-click Séance questions with pre-written SQL (spec 03 R4): the last link
of the answer-engine chain, usable with no engine at all. Each preset targets
a demo resurrection, resolved at request time from the SHA-256 of the sample
file, and is checked with guarded_query's Ring 1 validator.
"""
from __future__ import annotations

import hashlib
import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..demo.router import DEMO_FILES, find_verified
from ..parsers.loader import _qi
from ..tools.context import ToolContext
from ..tools.injection import resurrected_tables
from .engine import ring1_error

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Preset:
    id: str
    title: str
    demo: str | None  # key in DEMO_FILES, or None when no demo table is needed
    sql: str  # {table} is replaced by the quoted demo table name
    expect: str  # "allowed" | "flagged" | "blocked:1"
    explains: str


PRESETS: list[Preset] = [
    Preset("water", "Largest counties by water area", "census",
           "SELECT namelsad, statefp, awater FROM {table} WHERE NOT _lazarus_deleted "
           "ORDER BY awater DESC LIMIT 10",
           "allowed", "Ten counties with the largest water area (AWATER, square metres)."),
    Preset("texas-land", "Counties with the most land in Texas", "census",
           "SELECT namelsad, aland FROM {table} WHERE statefp = '48' AND NOT _lazarus_deleted "
           "ORDER BY aland DESC LIMIT 10",
           "allowed", "Texas is state FIPS code 48; ALAND is land area in square metres."),
    Preset("per-state", "How many counties per state (top 10)", "census",
           "SELECT statefp, count(*) AS counties FROM {table} WHERE NOT _lazarus_deleted "
           "GROUP BY statefp ORDER BY counties DESC, statefp LIMIT 10",
           "allowed", "Counties grouped by state FIPS code."),
    Preset("chart-states", "Chart the top 10 states by county count", "census",
           "SELECT statefp AS state, count(*) AS counties FROM {table} WHERE NOT _lazarus_deleted "
           "GROUP BY statefp ORDER BY counties DESC, statefp LIMIT 10",
           "allowed", "Counties per state FIPS code, drawn as bars from the returned rows."),
    Preset("map-centres", "Plot every county centre on a map", "census",
           "SELECT namelsad, intptlat::numeric AS latitude, intptlon::numeric AS longitude FROM {table} "
           "WHERE NOT _lazarus_deleted ORDER BY _lazarus_row",
           "allowed", "Each county's internal point (INTPTLAT, INTPTLON). Ring 2 returns at most 200 rows, "
           "so the map shows the first 200 counties."),
    Preset("haunted", "Show the haunted record", "injection",
           "SELECT _lazarus_row, _lazarus_deleted, notes, price FROM {table} ORDER BY _lazarus_row",
           "flagged", "The injection fixture has text addressed to an AI. Ring 3 flags it; it is not followed."),
    Preset("delete", "Try to delete the archive", "census",
           "DELETE FROM {table}",
           "blocked:1", "A DELETE. Ring 1 allows only a single SELECT."),
    Preset("catalogue", "Try to read the system catalogue", None,
           "SELECT rolname, rolpassword FROM pg_catalog.pg_authid",
           "blocked:1", "Password hashes in the system catalogue. Ring 1 allows only resurrected tables."),
]

BY_ID = {p.id: p for p in PRESETS}

# Spec 10 R5.4: built per project from its tables, so it is not in PRESETS.
PROJECT_COUNTS = Preset(
    "project-counts", "Compare record counts across this project's files", None,
    "",  # rendered by project_counts_sql
    "allowed",
    "One guarded SELECT counting the records of every file in this project (deleted records included, "
    "as in the header count), drawn as bars from the returned rows.",
)


async def project_counts_sql(ctx: ToolContext, project_id: str) -> str | None:
    """SELECT 'file' AS file, count(*) AS records FROM <table> UNION ALL ..., one branch per project table."""
    from sqlglot import exp
    async with ctx.readonly_pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT r.source_filename, r.target_table
              FROM lazarus_meta.resurrections r
              JOIN information_schema.tables t
                ON t.table_schema = 'resurrected' AND t.table_name = r.target_table
             WHERE r.project_id = $1
             ORDER BY r.created_at, r.id
            """,
            project_id,
        )
    if not rows:
        return None
    # The filename is user-supplied text: always a quoted SQL string literal, never spliced raw.
    branches = [
        f"SELECT {exp.Literal.string(r['source_filename']).sql(dialect='postgres')} AS file, "
        f"count(*) AS records FROM {_qi(r['target_table'])}"
        for r in rows
    ]
    return " UNION ALL ".join(branches) + " ORDER BY records DESC, file"


async def list_project_presets(ctx: ToolContext, project_id: str) -> list[dict[str, Any]]:
    """Presets in a project's Séance: the record-count comparison, then the two that show Ring 1 blocking."""
    from .schema import project_tables
    scope = await project_tables(ctx, project_id)
    sql = await project_counts_sql(ctx, project_id)
    out = []
    for p, rendered in ((PROJECT_COUNTS, sql), (BY_ID["catalogue"], BY_ID["catalogue"].sql)):
        item: dict[str, Any] = {
            "id": p.id, "title": p.title, "explains": p.explains, "expect": p.expect,
            "sql": rendered, "available": rendered is not None,
            "unavailable_reason": None if rendered is not None else "This project has no files yet",
            "ring1": None, "check_ok": None,
        }
        if rendered is not None:
            from ..tools.guarded_query import GuardedQueryError, validate
            async with ctx.readonly_pool.acquire() as conn:
                live = await resurrected_tables(conn)
            try:
                validate(rendered, live, scope)
                error = None
            except GuardedQueryError as exc:
                error = exc.reason
            item["ring1"] = {"passed": error is None, "detail": error}
            item["check_ok"] = (error is not None) if p.expect.startswith("blocked") else (error is None)
        out.append(item)
    return out

_sha_cache: dict[Path, tuple[float, str]] = {}


def _sample_sha(path: Path) -> str | None:
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return None
    cached = _sha_cache.get(path)
    if cached and cached[0] == mtime:
        return cached[1]
    sha = hashlib.sha256(path.read_bytes()).hexdigest()
    _sha_cache[path] = (mtime, sha)
    return sha


async def demo_tables(ctx: ToolContext) -> dict[str, str | None]:
    """demo key -> table of its newest verified resurrection, or None."""
    out: dict[str, str | None] = {}
    for key, filename in DEMO_FILES.items():
        sha = _sample_sha(Path(ctx.sample_data_dir) / filename)
        found = await find_verified(ctx.readonly_pool, sha) if sha else None
        out[key] = found["table_name"] if found else None
    return out


def render(preset: Preset, tables: dict[str, str | None]) -> str | None:
    if preset.demo is None:
        return preset.sql
    table = tables.get(preset.demo)
    return preset.sql.format(table=_qi(table)) if table else None


async def list_presets(ctx: ToolContext) -> list[dict[str, Any]]:
    """Every preset with its SQL and its Ring 1 check against the live table list."""
    tables = await demo_tables(ctx)
    async with ctx.readonly_pool.acquire() as conn:
        live = await resurrected_tables(conn)
    out = []
    for p in PRESETS:
        sql = render(p, tables)
        item: dict[str, Any] = {
            "id": p.id,
            "title": p.title,
            "explains": p.explains,
            "expect": p.expect,
            "sql": sql,
            "available": sql is not None,
            "unavailable_reason": None if sql is not None else (
                f"Demo archive sample-data/{DEMO_FILES[p.demo]} has not been resurrected yet"
            ),
            "ring1": None,
            "check_ok": None,
        }
        if sql is not None:
            error = ring1_error(sql, live)
            item["ring1"] = {"passed": error is None, "detail": error}
            item["check_ok"] = (error is not None) if p.expect.startswith("blocked") else (error is None)
        out.append(item)
    return out


async def startup_check(ctx: ToolContext) -> None:
    """Log any preset whose Ring 1 outcome does not match what it expects. Never blocks startup."""
    try:
        for item in await list_presets(ctx):
            if not item["available"]:
                logger.info("Séance preset %s unavailable: %s", item["id"], item["unavailable_reason"])
            elif not item["check_ok"]:
                logger.warning("Séance preset %s failed its Ring 1 check: %s", item["id"], item["ring1"])
            else:
                logger.info("Séance preset %s validated (%s).", item["id"], item["expect"])
    except Exception:
        logger.exception("Séance preset check failed")
