"""
backend/app/tools/guarded_query.py

guarded_query(sql): the one query tool (spec 04 R2). Three rings, in order:

  1. sqlglot SELECT-only check: one SELECT statement, no write or command
     nodes, no denylisted functions, only tables in schema `resurrected`, and
     at least one reference to a resurrected table (so results come from the
     archive, never from literals the query's author typed in).
  2. Execution as lazarus_readonly in a read-only transaction with a
     statement timeout, at most 200 rows returned.
  3. Prompt-injection flagging on returned text (flagged, never followed).

Every call, allowed or blocked, is logged to lazarus_audit.query_audit_log.
"""
from __future__ import annotations

import time
from typing import Any

import asyncpg
import sqlglot
from sqlglot import exp

from ..privacy.pii import redact
from .context import ToolContext, ToolError
from .envelope import redact_rows, untrusted
from .injection import detect, resurrected_tables
from .stats import column_stats, redacted_cell_count

MAX_ROWS = 200
MAX_TIMEOUT_MS = 5000
NO_ARCHIVE_REASON = "answer must come from the archive, not the model"

RING_NAMES = {
    1: "sqlglot SELECT-only check",
    2: "lazarus_readonly execution with timeout",
    3: "prompt-injection flagging",
}

_ROOT_TYPES = tuple(
    t for t in (getattr(exp, n, None) for n in ("Select", "Union", "Intersect", "Except", "Subquery"))
    if t is not None
)
_FORBIDDEN_NODES = tuple(
    t for t in (
        getattr(exp, n, None)
        for n in ("Insert", "Update", "Delete", "Merge", "Create", "Drop", "Alter",
                  "TruncateTable", "Command", "Copy", "Grant", "Set", "Into", "Lock",
                  "Transaction", "Commit", "Rollback")
    )
    if t is not None
)

DENY_EXACT = {
    "pg_read_file", "pg_read_binary_file", "pg_ls_dir", "pg_stat_file", "set_config",
    "pg_terminate_backend", "pg_cancel_backend", "pg_reload_conf", "pg_rotate_logfile",
    "query_to_xml", "query_to_xml_and_xmlschema", "pg_notify", "pg_file_write",
}
DENY_PREFIXES = (
    "pg_sleep", "dblink", "lo_", "pg_read_", "pg_ls_", "pg_advisory", "pg_terminate",
    "pg_cancel", "pg_reload", "pg_rotate", "pg_create", "pg_drop", "pg_logical",
    "pg_replication", "pg_switch", "pg_promote", "pg_file",
)
DENY_SUFFIXES = ("_to_xml", "_to_xmlschema", "_to_xml_and_xmlschema")


class GuardedQueryError(ToolError):
    """A rejection by ring 1 or a failure in ring 2."""

    def __init__(self, ring: int, reason: str, rings: list[dict[str, Any]] | None = None):
        super().__init__(f"Blocked by ring {ring} ({RING_NAMES[ring]}): {reason}")
        self.ring = ring
        self.reason = reason
        self.rings = rings or []
        self.audit_seq: int | None = None


def _ring(n: int, passed: bool, detail: str) -> dict[str, Any]:
    return {"ring": n, "name": RING_NAMES[n], "passed": passed, "detail": detail}


def _nodes(tree: exp.Expression):
    for node in tree.walk():
        yield node[0] if isinstance(node, tuple) else node


def _function_name(node: exp.Func) -> str:
    if isinstance(node, exp.Anonymous):
        return str(node.name).lower()
    return node.sql_name().lower()


def _denied(name: str) -> bool:
    return (
        name in DENY_EXACT
        or name.startswith(DENY_PREFIXES)
        or name.endswith(DENY_SUFFIXES)
    )


def validate(sql: str, tables: list[str], scope: list[str] | None = None) -> exp.Expression:
    """Ring 1. Returns the parsed tree or raises GuardedQueryError(ring=1).

    scope (spec 10): when given, only these resurrected tables may be read (a
    project's tables); any other resurrected table is rejected here.
    """
    if not sql or not sql.strip():
        raise GuardedQueryError(1, "empty query")
    try:
        parsed = sqlglot.parse(sql, read="postgres")
    except sqlglot.errors.SqlglotError as exc:
        raise GuardedQueryError(1, f"could not parse SQL: {str(exc).splitlines()[0][:200]}") from None
    trees = [t for t in parsed if t is not None]
    if not trees:
        raise GuardedQueryError(1, "empty query")
    if len(trees) > 1:
        raise GuardedQueryError(1, f"exactly one statement is allowed, got {len(trees)}")
    tree = trees[0]
    if not isinstance(tree, _ROOT_TYPES):
        raise GuardedQueryError(1, f"only SELECT statements are allowed, got {tree.key.upper()}")

    for node in _nodes(tree):
        if isinstance(node, _FORBIDDEN_NODES):
            raise GuardedQueryError(1, f"{type(node).__name__.upper()} is not allowed in a read-only query")
        if isinstance(node, exp.Func):
            name = _function_name(node)
            if _denied(name):
                raise GuardedQueryError(1, f"function {name}() is not allowed")

    cte_names = {cte.alias_or_name.lower() for cte in tree.find_all(exp.CTE)}
    allowed = set(tables)
    archive_refs = 0
    for table in tree.find_all(exp.Table):
        body = table.this
        if not isinstance(body, exp.Identifier):
            raise GuardedQueryError(1, "table functions are not allowed in FROM")
        name = body.this if body.quoted else body.this.lower()
        if table.catalog:
            raise GuardedQueryError(1, f"catalog-qualified table {table.sql()} is not allowed")
        schema = table.db
        if not schema and name.lower() in cte_names:
            continue
        if schema and schema.lower() != "resurrected":
            raise GuardedQueryError(1, f"schema {schema!r} is not allowed; only resurrected tables")
        if name not in allowed:
            raise GuardedQueryError(1, f"{name!r} is not a resurrected table")
        if scope is not None and name not in scope:
            raise GuardedQueryError(1, f"{name!r} is not in this project")
        archive_refs += 1
    if archive_refs == 0:
        # SELECT 1, SELECT * FROM (VALUES ...), or a CTE with no table: every value
        # would be written by whoever wrote the SQL (possibly a model), not read from the archive.
        raise GuardedQueryError(1, NO_ARCHIVE_REASON)
    return tree


def referenced_tables(tree: exp.Expression, tables: list[str]) -> list[str]:
    """The resurrected tables a validated query reads (CTE names excluded), sorted by name."""
    cte_names = {cte.alias_or_name.lower() for cte in tree.find_all(exp.CTE)}
    allowed = set(tables)
    seen: list[str] = []
    for table in tree.find_all(exp.Table):
        body = table.this
        if not isinstance(body, exp.Identifier):
            continue
        name = body.this if body.quoted else body.this.lower()
        if not table.db and name.lower() in cte_names:
            continue
        if name in allowed and name not in seen:
            seen.append(name)
    return sorted(seen)


async def run_readonly_typed(
    ctx: ToolContext, sql: str, timeout_ms: int
) -> tuple[list[str], list[asyncpg.Record], list[str]]:
    """Ring 2. Run `sql` on the read-only pool in a read-only transaction.

    Returns the column names, the rows and each column's Postgres type name
    (e.g. "int8", "numeric", "text", "date"), read from the prepared statement.
    """
    timeout_ms = max(1, min(int(timeout_ms), MAX_TIMEOUT_MS))
    async with ctx.readonly_pool.acquire() as conn:
        async with conn.transaction(readonly=True):
            await conn.execute(f"SET LOCAL statement_timeout = {timeout_ms}")
            await conn.execute("SET LOCAL search_path = resurrected, pg_catalog")
            stmt = await conn.prepare(sql)
            attributes = stmt.get_attributes()
            rows = await stmt.fetch()
    return [a.name for a in attributes], rows, [a.type.name for a in attributes]


async def run_readonly(ctx: ToolContext, sql: str, timeout_ms: int) -> tuple[list[str], list[asyncpg.Record]]:
    """Ring 2 without column types."""
    columns, rows, _ = await run_readonly_typed(ctx, sql, timeout_ms)
    return columns, rows


async def _audit(ctx: ToolContext, prompt: str, sql: str, status: str, started: float, row_count: int | None) -> int:
    """Append one query_audit_log row; returns its seq (assigned by the chain trigger)."""
    async with ctx.ingestor_pool.acquire() as conn:
        return await conn.fetchval(
            "INSERT INTO lazarus_audit.query_audit_log "
            "(prompt, validated_sql, status, duration_ms, row_count) VALUES ($1, $2, $3, $4, $5) "
            "RETURNING seq",
            prompt, sql, status, int((time.monotonic() - started) * 1000), row_count,
        )


async def guarded_query(
    ctx: ToolContext,
    sql: str,
    timeout_ms: int = MAX_TIMEOUT_MS,
    prompt: str | None = None,
    scope: list[str] | None = None,
) -> dict[str, Any]:
    """Run one read-only SELECT through the three rings (Ring 1 limited to `scope` when given)."""
    started = time.monotonic()
    prompt = prompt or "mcp:guarded_query"

    async with ctx.readonly_pool.acquire() as conn:
        tables = await resurrected_tables(conn)
    try:
        tree = validate(sql, tables, scope)
    except GuardedQueryError as exc:
        exc.rings = [_ring(1, False, exc.reason)]
        exc.audit_seq = await _audit(ctx, prompt, sql or "", "blocked", started, None)
        raise

    validated_sql = tree.sql(dialect="postgres")
    rings = [_ring(1, True, (
        "single SELECT reading this project's tables; no write nodes or denied functions" if scope is not None
        else "single SELECT reading resurrected tables; no write nodes or denied functions"))]
    wrapped = f"SELECT * FROM ({validated_sql}) AS guarded_result LIMIT {MAX_ROWS + 1}"
    timeout_ms = max(1, min(int(timeout_ms), MAX_TIMEOUT_MS))
    executed = time.monotonic()
    try:
        columns, records, column_types = await run_readonly_typed(ctx, wrapped, timeout_ms)
    except (asyncpg.QueryCanceledError, asyncpg.PostgresError) as exc:
        if isinstance(exc, asyncpg.QueryCanceledError):
            reason = f"query timed out after {timeout_ms} ms"
        else:
            reason = f"{type(exc).__name__}: {redact(str(exc))[0][:200]}"
        error = GuardedQueryError(2, reason, rings + [_ring(2, False, reason)])
        error.audit_seq = await _audit(ctx, prompt, validated_sql, "blocked", started, None)
        raise error from None
    # Ring 2 wall time: the read-only transaction, the SELECT and fetching its rows.
    execution_ms = round((time.monotonic() - executed) * 1000, 1)

    truncated = len(records) > MAX_ROWS
    records = records[:MAX_ROWS]
    rings.append(_ring(2, True, f"ran as lazarus_readonly, read-only transaction, statement_timeout {timeout_ms} ms"))

    flags = []
    for i, rec in enumerate(records):
        for col, value in zip(columns, rec):
            if isinstance(value, str):
                reasons = detect(value)
                if reasons:
                    flags.append({"row_index": i, "column": col, "reasons": reasons})
    rings.append(_ring(
        3, True,
        f"{len(flags)} value(s) flagged as possible prompt injection; flagged only, not followed"
        if flags else "no prompt-injection patterns in returned text",
    ))

    audit_seq = await _audit(ctx, prompt, validated_sql, "allowed", started, len(records))
    shown_rows = redact_rows(columns, records)
    return {
        "rings": rings,
        "execution_ms": execution_ms,
        "audit_seq": audit_seq,
        "column_types": column_types,
        "tables": referenced_tables(tree, tables),
        # Exact (Decimal) min/max/sum/mean per numeric column, leaving out NULL, redacted and flagged cells.
        "column_stats": column_stats(columns, column_types, records, shown_rows, flags),
        "redacted_cells": redacted_cell_count(records, shown_rows),
        "validated_sql": validated_sql,
        "row_count": len(records),
        "truncated": truncated,
        "injection_flag_count": len(flags),
        "legacy": untrusted(
            {"columns": columns, "injection_flags": flags},
            # Rows are redacted cell by cell, by column name and type (numbers get no ID patterns).
            redacted_already={"rows": shown_rows},
        ),
    }
