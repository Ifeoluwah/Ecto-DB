"""
backend/app/seance/service.py

Runs SQL through spec 04's guarded_query and shapes the result for the Séance
(spec 03 R3). No guardrail logic lives here: the rings, redaction, envelope
and audit logging are all guarded_query's.
"""
from __future__ import annotations

import datetime as _dt
from typing import Any

from ..tools.context import ToolContext
from ..tools.envelope import NOTICE, redacted
from ..tools.guarded_query import GuardedQueryError, guarded_query

RING_DISPLAY = {
    1: "Ring 1: sqlglot SELECT-only",
    2: "Ring 2: lazarus_readonly + timeout + LIMIT",
    3: "Ring 3: injection scan of result cells",
}


def _rings(raw: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_ring = {r["ring"]: r for r in raw}
    out = []
    for n in (1, 2, 3):
        r = by_ring.get(n)
        out.append({
            "ring": n,
            "name": RING_DISPLAY[n],
            "passed": r["passed"] if r else None,
            "detail": r["detail"] if r else "not reached",
        })
    return out


async def provenance(ctx: ToolContext, tables: list[str]) -> list[dict[str, Any]]:
    """For each table a query read: its source file and its latest certificate, from the real records."""
    out = []
    async with ctx.readonly_pool.acquire() as conn:
        for table in tables:
            src = await conn.fetchrow(
                "SELECT id, source_filename, source_sha256 FROM lazarus_meta.resurrections "
                "WHERE target_table = $1 ORDER BY created_at DESC LIMIT 1",
                table,
            )
            cert = await conn.fetchrow(
                "SELECT seq, source_sha256, header_record_count, loaded_record_count, round_trip_verified, "
                "created_at FROM lazarus_audit.resurrection_certificates "
                "WHERE target_table = $1 ORDER BY seq DESC LIMIT 1",
                table,
            )
            certificate = None
            if cert is not None:
                same_source = src is not None and cert["source_sha256"] == src["source_sha256"]
                counts_match = cert["header_record_count"] == cert["loaded_record_count"]
                certificate = {
                    "seq": cert["seq"],
                    "round_trip_verified": cert["round_trip_verified"],
                    "records": cert["loaded_record_count"],
                    "records_match": counts_match,
                    "same_source": same_source,
                    "verified": bool(cert["round_trip_verified"]) and counts_match and same_source,
                    "issued_at": cert["created_at"].isoformat(),
                }
            out.append({
                "table": table,
                "resurrection_id": str(src["id"]) if src else None,
                "source_filename": redacted(src["source_filename"]) if src else None,
                "source_sha256": src["source_sha256"] if src else None,
                "certificate": certificate,
            })
    return out


async def chain_status(ctx: ToolContext) -> dict[str, Any]:
    """Hash-based verification of the query audit log's chain, checked now."""
    async with ctx.readonly_pool.acquire() as conn:
        broken = await conn.fetchval("SELECT lazarus_audit.verify_chain('query_audit_log')")
    return {"chain_intact": broken is None, "first_broken_seq": broken}


def _now() -> str:
    return _dt.datetime.now(_dt.timezone.utc).isoformat()


def schema_only_result(text: str) -> dict[str, Any]:
    """A meta-question answered from schema metadata: no SQL, no rows, no ring reached."""
    from .engine import SCHEMA_LABEL
    return {
        "sql": None,
        "blocked": False,
        "blocked_ring": None,
        "blocked_reason": None,
        "rings": _rings([]),
        "columns": [],
        "rows": [],
        "row_count": 0,
        "truncated": False,
        "flagged_cells": [],
        "notice": NOTICE,
        "answer_kind": "schema",
        "schema_answer": text,
        "schema_answer_label": SCHEMA_LABEL,
        "execution_ms": None,
        "audit_seq": None,
        "column_types": [],
        "column_stats": [],
        "redacted_cells": 0,
        "provenance": [],
        "executed_at": _now(),
    }


async def run_guarded(ctx: ToolContext, sql: str, prompt: str, scope: list[str] | None = None) -> dict[str, Any]:
    """guarded_query, reshaped. Blocked queries return blocked=True instead of raising."""
    try:
        # Unscoped calls are exactly as before; a project adds its Ring 1 scope.
        extra = {"scope": scope} if scope is not None else {}
        result = await guarded_query(ctx, sql, prompt=prompt, **extra)
    except GuardedQueryError as exc:
        return {
            "sql": sql,
            "blocked": True,
            "blocked_ring": exc.ring,
            "blocked_reason": exc.reason,
            "rings": _rings(exc.rings),
            "columns": [],
            "rows": [],
            "row_count": 0,
            "truncated": False,
            "flagged_cells": [],
            "notice": NOTICE,
            "answer_kind": "rows",
            "schema_answer": None,
            "schema_answer_label": None,
            "execution_ms": None,
            "audit_seq": exc.audit_seq,
            "column_types": [],
            "column_stats": [],
            "redacted_cells": 0,
            "provenance": [],
            "executed_at": _now(),
            **(await chain_status(ctx)),
        }
    content = result["legacy"]["untrusted_legacy_data"]["content"]
    return {
        "sql": result["validated_sql"],
        "blocked": False,
        "blocked_ring": None,
        "blocked_reason": None,
        "rings": _rings(result["rings"]),
        "columns": content["columns"],
        "rows": content["rows"],
        "row_count": result["row_count"],
        "truncated": result["truncated"],
        "flagged_cells": content["injection_flags"],
        "notice": result["legacy"]["untrusted_legacy_data"]["notice"],
        "answer_kind": "rows",
        "schema_answer": None,
        "schema_answer_label": None,
        "execution_ms": result["execution_ms"],
        "audit_seq": result["audit_seq"],
        "column_types": result["column_types"],
        "column_stats": result["column_stats"],
        "redacted_cells": result["redacted_cells"],
        "provenance": await provenance(ctx, result["tables"]),
        "executed_at": _now(),
        **(await chain_status(ctx)),
    }
