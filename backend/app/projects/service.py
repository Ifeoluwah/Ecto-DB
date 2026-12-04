"""
backend/app/projects/service.py

Projects (spec 10): ids, lookups, per-file status and totals, the background
real-tool comparison, and audit rows. A project is unlisted, not private: its
id is a random 128-bit slug, and its tables are ordinary resurrected tables.
"""
from __future__ import annotations

import asyncio
import datetime as _dt
import json
import logging
import re
import secrets
from typing import Any

from ..tools.context import NotFound, ToolContext

logger = logging.getLogger(__name__)

ID_RE = re.compile(r"^[A-Za-z0-9_-]{22}$")
MAX_NAME = 80
MAX_FILES = 50
DEMO_SEED_KEY = "demo"
# Neutral on purpose: no year or decade is claimed for the demo data (roadmap rule).
DEMO_PROJECT_NAME = "Demo project: heritage archives"


def new_id() -> str:
    """22 URL-safe characters from 16 random bytes (128 bits)."""
    return secrets.token_urlsafe(16)


def valid_id(project_id: str) -> bool:
    return bool(ID_RE.match(project_id or ""))


def clean_name(name: str) -> str:
    """Trimmed, inner whitespace collapsed; ValueError outside 1..80 characters."""
    cleaned = " ".join((name or "").split())
    if not 1 <= len(cleaned) <= MAX_NAME:
        raise ValueError(f"A project name needs 1 to {MAX_NAME} characters")
    return cleaned


async def audit_event(conn, event_type: str, snippet: str) -> None:
    """One row in the append-only, hash-chained audit log (lazarus_audit.security_events)."""
    await conn.execute(
        "INSERT INTO lazarus_audit.security_events (event_type, severity, payload_snippet) "
        "VALUES ($1, 'info', $2)",
        event_type, snippet[:500],
    )


async def create_project(ctx: ToolContext, name: str, seed_key: str | None = None) -> dict[str, Any]:
    """Insert the project and its project_created audit row in one transaction."""
    name = clean_name(name)
    async with ctx.ingestor_pool.acquire() as conn:
        async with conn.transaction():
            for _ in range(5):  # a collision of 128-bit ids is not expected; retry rather than fail
                pid = new_id()
                row = await conn.fetchrow(
                    "INSERT INTO lazarus_meta.projects (id, name, seed_key) VALUES ($1, $2, $3) "
                    "ON CONFLICT (id) DO NOTHING RETURNING id, name, created_at",
                    pid, name, seed_key,
                )
                if row is not None:
                    break
            else:
                raise RuntimeError("could not allocate a project id")
            await audit_event(conn, "project_created", f"project {row['id']}: {row['name']}")
    return {"id": row["id"], "name": row["name"], "created_at": row["created_at"].isoformat()}


async def get_project_row(ctx: ToolContext, project_id: str):
    if not valid_id(project_id):
        raise NotFound("Project not found")
    async with ctx.readonly_pool.acquire() as conn:
        row = await conn.fetchrow(
            "SELECT id, name, seed_key, created_at FROM lazarus_meta.projects WHERE id = $1", project_id
        )
    if row is None:
        raise NotFound("Project not found")
    return row


async def demo_project_id(ctx: ToolContext) -> str | None:
    async with ctx.readonly_pool.acquire() as conn:
        return await conn.fetchval("SELECT id FROM lazarus_meta.projects WHERE seed_key = $1", DEMO_SEED_KEY)


async def file_count(ctx: ToolContext, project_id: str) -> int:
    async with ctx.readonly_pool.acquire() as conn:
        return await conn.fetchval(
            "SELECT count(*) FROM lazarus_meta.resurrections WHERE project_id = $1", project_id
        )


def header_date(byte_map: Any) -> str | None:
    """The header's last-update date (Header-Extracted), from the stored byte map."""
    entries = json.loads(byte_map) if isinstance(byte_map, str) else (byte_map or [])
    values = {e.get("name"): e.get("value_repr") for e in entries}
    try:
        yy, mm, dd = (int(values[k]) for k in ("last_update_yy", "last_update_mm", "last_update_dd"))
        return _dt.date(1900 + yy, mm, dd).isoformat()
    except (KeyError, TypeError, ValueError):
        return None


async def file_rows(ctx: ToolContext, project_id: str) -> list[Any]:
    """The project's resurrections, oldest first, each with its latest certificate for these bytes."""
    async with ctx.readonly_pool.acquire() as conn:
        return await conn.fetch(
            """
            SELECT r.id, r.source_filename, r.source_sha256, r.target_table, r.encoding,
                   r.encoding_source, r.byte_map, r.created_at, r.sidecars,
                   c.seq AS cert_seq, c.header_record_count, c.loaded_record_count,
                   c.round_trip_verified, c.source_sha256 AS cert_sha256,
                   EXISTS (SELECT 1 FROM information_schema.tables t
                            WHERE t.table_schema = 'resurrected' AND t.table_name = r.target_table) AS table_exists
              FROM lazarus_meta.resurrections r
              LEFT JOIN LATERAL (
                    SELECT seq, header_record_count, loaded_record_count, round_trip_verified, source_sha256
                      FROM lazarus_audit.resurrection_certificates c
                     WHERE c.target_table = r.target_table
                     ORDER BY (c.source_sha256 = r.source_sha256) DESC, c.seq DESC
                     LIMIT 1
              ) c ON true
             WHERE r.project_id = $1
             ORDER BY r.created_at, r.id
            """,
            project_id,
        )


# Background comparisons in flight, by (sha, encoding): one per file at a time.
_running: set[tuple[str, str]] = set()
_tasks: set[asyncio.Task] = set()


async def _compare_in_background(ctx: ToolContext, resurrection_id: str, key: tuple[str, str]) -> None:
    from ..verifier.realtools import bench_sha, run_cached
    from ..verifier.source import load_source
    try:
        src = await load_source(ctx, resurrection_id)
        await run_cached(ctx, bench_sha(src.row), src.row["source_filename"], src.data,
                         src.parse, src.normalised, memo=src.memo)
    except Exception:
        logger.exception("Project real-tool comparison failed for %s", resurrection_id)
    finally:
        _running.discard(key)


def start_comparison(ctx: ToolContext, resurrection_id: str, sha: str, encoding: str) -> None:
    key = (sha, encoding)
    if key in _running:
        return
    _running.add(key)
    task = asyncio.create_task(_compare_in_background(ctx, resurrection_id, key))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def project_detail(ctx: ToolContext, project_id: str) -> dict[str, Any]:
    from ..verifier.realtools import bench_sha, stored_totals, worst_tool
    project = await get_project_row(ctx, project_id)
    files = []
    for r in await file_rows(ctx, project_id):
        has_cert = r["cert_seq"] is not None
        records_match = has_cert and r["header_record_count"] == r["loaded_record_count"]
        verified = bool(has_cert and r["round_trip_verified"] and records_match
                        and r["cert_sha256"] == r["source_sha256"] and r["table_exists"])
        tools = await stored_totals(ctx, bench_sha(r), r["encoding"])
        if tools is None:
            start_comparison(ctx, str(r["id"]), bench_sha(r), r["encoding"])
        worst = worst_tool(tools) if tools else None
        files.append({
            "resurrection_id": str(r["id"]),
            "filename": r["source_filename"],
            "source_sha256": r["source_sha256"],
            "table": r["target_table"],
            "records": r["loaded_record_count"],
            "encoding": r["encoding"],
            "encoding_source": r["encoding_source"],
            "header_date": header_date(r["byte_map"]),
            "created_at": r["created_at"].isoformat(),
            "certificate": {
                "present": has_cert,
                "seq": r["cert_seq"],
                "records_match": records_match if has_cert else None,
                "verified": verified,
            },
            "real_tools": tools,
            "real_tools_status": "pending" if tools is None else "ready",
            "real_tool_total": worst["total_altered"] if worst else None,
            "worst_tool": worst["tool"] if worst else None,
        })
    async with ctx.readonly_pool.acquire() as conn:
        broken = await conn.fetchval("SELECT lazarus_audit.verify_chain('resurrection_certificates')")
    verified = sum(1 for f in files if f["certificate"]["verified"])
    ready = [f for f in files if f["real_tools_status"] == "ready"]
    return {
        "id": project["id"],
        "name": project["name"],
        "created_at": project["created_at"].isoformat(),
        "is_demo": project["seed_key"] == DEMO_SEED_KEY,
        "files": files,
        "totals": {
            "files": len(files),
            "records": sum(f["records"] or 0 for f in files),
            "verified": verified,
            # Sum over files of the worst tool's total (as in the Graveyard), files with stored results only.
            "tools_altered": sum(f["real_tool_total"] or 0 for f in ready) if ready else None,
            "tools_pending": len(files) - len(ready),
            "lazarus_altered": 0 if files and verified == len(files) else None,
        },
        "certificate_chain_intact": broken is None,
        "max_files": MAX_FILES,
    }
