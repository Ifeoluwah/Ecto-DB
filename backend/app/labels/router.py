"""
backend/app/labels/router.py

POST /api/resurrections/{id}/labels — Inferred field labels (spec 05 R6).

Only field names, types, lengths, decimal counts and up to three PII-redacted
sample values per field are sent, through the answer-engine chain (Kiro, then
the OpenAI-compatible fallback). Labels are cached in lazarus_meta.resurrections
with the engine that produced them, and are always shown as Inferred, never
mixed with Header-Extracted facts.
"""
from __future__ import annotations

import json
import logging
import uuid
from collections import Counter

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse

from ..config import settings
from ..engines import AllEnginesUnavailable, EngineChain, build_engine_chain
from ..parsers.loader import _qi
from ..privacy.pii import redact_sample
from .llm import build_messages, parse_labels

logger = logging.getLogger(__name__)

router = APIRouter()

MAX_SAMPLES = 3
MAX_SAMPLE_CHARS = 60


def get_engine_chain() -> EngineChain:
    """Built per request from current settings. Overridden in tests."""
    return build_engine_chain(settings)


def _get_pools():
    from ..db.pools import ingestor_pool, readonly_pool
    return ingestor_pool, readonly_pool


def _as_json(value):
    return json.loads(value) if isinstance(value, str) else value


@router.post("/api/resurrections/{resurrection_id}/labels")
async def infer_labels(
    resurrection_id: str,
    refresh: bool = False,
    chain: EngineChain = Depends(get_engine_chain),
) -> JSONResponse:
    try:
        rid = uuid.UUID(resurrection_id)
    except ValueError:
        raise HTTPException(status_code=404, detail="Resurrection not found") from None

    ingestor_pool, readonly_pool = _get_pools()

    async with readonly_pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT field_list, target_table, labels, labels_model, labels_engine,
                   labels_fallback_reason, labels_created_at
              FROM lazarus_meta.resurrections
             WHERE id = $1
            """,
            rid,
        )
    if row is None:
        raise HTTPException(status_code=404, detail="Resurrection not found")

    if row["labels"] is not None and not refresh:
        return JSONResponse(content={
            "labels": _as_json(row["labels"]),
            "engine": row["labels_engine"],
            "model": row["labels_model"],
            "fallback_reason": row["labels_fallback_reason"],
            "created_at": row["labels_created_at"].isoformat() if row["labels_created_at"] else None,
            "cached": True,
            "redaction_count": 0,
        })

    fields = _as_json(row["field_list"]) or []
    table = row["target_table"]

    # --- Samples (read-only role), then redaction before anything leaves ---
    payload: list[dict] = []
    findings_by_field: dict[str, Counter] = {}
    async with readonly_pool.acquire() as conn:
        table_exists = await conn.fetchval(
            "SELECT to_regclass($1) IS NOT NULL", f"resurrected.{_qi(table)}"
        )
        for f in fields:
            samples: list[str] = []
            if table_exists:
                col = _qi(f["column_name"])
                values = await conn.fetch(
                    f"""
                    SELECT DISTINCT {col}::text AS v
                      FROM resurrected.{_qi(table)}
                     WHERE {col} IS NOT NULL
                       AND NOT _lazarus_deleted
                       AND btrim({col}::text) <> ''
                     LIMIT {MAX_SAMPLES}
                    """
                )
                for rec in values:
                    # Redact the full value first: truncating first could cut an
                    # identifier so the pattern no longer matches and a fragment leaks.
                    redacted, found = redact_sample(f["name"], rec["v"], numeric=f["type"] in ("N", "F"))
                    redacted = redacted[:MAX_SAMPLE_CHARS]
                    if found:
                        findings_by_field.setdefault(f["name"], Counter()).update(x.kind for x in found)
                    samples.append(redacted)
            payload.append({
                "name": f["name"],
                "type": f["type"],
                "length": f["length"],
                "decimal_count": f["decimal_count"],
                "samples": samples,
            })

    # --- Answer-engine chain (Kiro, then the OpenAI-compatible fallback) ---
    names = [f["name"] for f in payload]
    try:
        result = await chain.complete(
            build_messages(payload),
            validate=lambda text: parse_labels(text, names),
        )
    except AllEnginesUnavailable as exc:
        logger.warning("Label inference unavailable: %s", exc)
        raise HTTPException(status_code=503, detail=f"No answer engine available: {exc}") from None
    labels = parse_labels(result.text, names)

    # --- Cache labels and record redactions (one transaction) ---
    redaction_count = sum(sum(c.values()) for c in findings_by_field.values())
    async with ingestor_pool.acquire() as conn:
        async with conn.transaction():
            created_at = await conn.fetchval(
                """
                UPDATE lazarus_meta.resurrections
                   SET labels = $1::jsonb, labels_model = $2, labels_engine = $3,
                       labels_fallback_reason = $4, labels_created_at = now()
                 WHERE id = $5
                RETURNING labels_created_at
                """,
                json.dumps(labels, ensure_ascii=False),
                result.model,
                result.engine_name,
                result.fallback_reason,
                rid,
            )
            if redaction_count:
                summary = ", ".join(
                    f"{name} " + " ".join(f"{kind} x{n}" for kind, n in sorted(counts.items()))
                    for name, counts in findings_by_field.items()
                )
                await conn.execute(
                    """
                    INSERT INTO lazarus_audit.security_events
                      (event_type, severity, payload_snippet, blocked_reason)
                    VALUES ('pii_redacted', 'info', $1, 'PII withheld from answer-engine payload')
                    """,
                    f"resurrection {rid}: {summary}"[:500],
                )

    return JSONResponse(content={
        "labels": labels,
        "engine": result.engine_name,
        "model": result.model,
        "fallback_reason": result.fallback_reason,
        "created_at": created_at.isoformat() if created_at else None,
        "cached": False,
        "redaction_count": redaction_count,
    })
