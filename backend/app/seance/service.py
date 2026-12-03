"""
backend/app/seance/service.py

Runs SQL through spec 04's guarded_query and shapes the result for the Séance
(spec 03 R3). No guardrail logic lives here: the rings, redaction, envelope
and audit logging are all guarded_query's.
"""
from __future__ import annotations

from typing import Any

from ..tools.context import ToolContext
from ..tools.envelope import NOTICE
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
    }


async def run_guarded(ctx: ToolContext, sql: str, prompt: str) -> dict[str, Any]:
    """guarded_query, reshaped. Blocked queries return blocked=True instead of raising."""
    try:
        result = await guarded_query(ctx, sql, prompt=prompt)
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
    }
