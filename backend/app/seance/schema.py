"""
backend/app/seance/schema.py

Schema metadata for the engine prompt (spec 03 R1.2). Only table names,
source filenames, record counts and column names and types leave this
module; no row data is ever read here.
"""
from __future__ import annotations

import uuid
from typing import Any

from ..tools.context import NotFound, ToolContext

MAX_TABLES = 20


async def project_tables(ctx: ToolContext, project_id: str) -> list[str]:
    """Every existing table of a project's files (spec 10 R5.3); NotFound for an unknown project."""
    from ..projects.service import get_project_row
    await get_project_row(ctx, project_id)
    async with ctx.readonly_pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT r.target_table
              FROM lazarus_meta.resurrections r
              JOIN information_schema.tables t
                ON t.table_schema = 'resurrected' AND t.table_name = r.target_table
             WHERE r.project_id = $1
             ORDER BY r.created_at, r.id
            """,
            project_id,
        )
    return [r["target_table"] for r in rows]


async def scope_tables(
    ctx: ToolContext, resurrection_id: str | None, project_id: str | None = None
) -> list[dict[str, Any]]:
    """Tables in scope: every table of a project, one resurrection's, or the latest per distinct single file."""
    async with ctx.readonly_pool.acquire() as conn:
        if project_id is not None:
            rows = await conn.fetch(
                """
                SELECT r.target_table, r.source_filename
                  FROM lazarus_meta.resurrections r
                  JOIN information_schema.tables t
                    ON t.table_schema = 'resurrected' AND t.table_name = r.target_table
                 WHERE r.project_id = $1
                 ORDER BY r.created_at, r.id
                """,
                project_id,
            )
        elif resurrection_id is not None:
            try:
                rid = uuid.UUID(str(resurrection_id).strip())
            except ValueError:
                raise NotFound(f"Resurrection {resurrection_id!r} not found") from None
            rows = await conn.fetch(
                """
                SELECT r.target_table, r.source_filename
                  FROM lazarus_meta.resurrections r
                  JOIN information_schema.tables t
                    ON t.table_schema = 'resurrected' AND t.table_name = r.target_table
                 WHERE r.id = $1
                """,
                rid,
            )
            if not rows:
                raise NotFound(f"Resurrection {resurrection_id!r} not found")
        else:
            rows = await conn.fetch(
                f"""
                SELECT target_table, source_filename FROM (
                    SELECT DISTINCT ON (r.source_sha256) r.target_table, r.source_filename, r.created_at
                      FROM lazarus_meta.resurrections r
                      JOIN information_schema.tables t
                        ON t.table_schema = 'resurrected' AND t.table_name = r.target_table
                     WHERE r.project_id IS NULL  -- single files; a project is queried in its own scope
                     ORDER BY r.source_sha256, r.created_at DESC
                ) latest
                 ORDER BY created_at DESC
                 LIMIT {MAX_TABLES}
                """
            )
        tables = [r["target_table"] for r in rows]
        cols = await conn.fetch(
            """
            SELECT table_name, column_name, data_type
              FROM information_schema.columns
             WHERE table_schema = 'resurrected' AND table_name = ANY($1::text[])
             ORDER BY table_name, ordinal_position
            """,
            tables,
        )
        counts = {
            r["target_table"]: r["loaded_record_count"]
            for r in await conn.fetch(
                """
                SELECT DISTINCT ON (target_table) target_table, loaded_record_count
                  FROM lazarus_audit.resurrection_certificates
                 WHERE target_table = ANY($1::text[])
                 ORDER BY target_table, seq DESC
                """,
                tables,
            )
        }
    by_table: dict[str, list[dict[str, str]]] = {t: [] for t in tables}
    for c in cols:
        by_table[c["table_name"]].append({"name": c["column_name"], "type": c["data_type"]})
    return [
        {
            "table": r["target_table"],
            "source_file": r["source_filename"],
            "record_count": counts.get(r["target_table"]),
            "columns": by_table[r["target_table"]],
        }
        for r in rows
    ]
