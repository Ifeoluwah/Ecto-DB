"""
backend/app/labels/router.py

POST /api/resurrections/{id}/labels — Inferred field labels (spec 05 R6).

Only field names, types, lengths, decimal counts and up to three redacted
sample values per field are sent to the model. Labels are cached in
lazarus_meta.resurrections and are always shown as Inferred, never mixed with
Header-Extracted facts.
"""
from __future__ import annotations

import json
import logging
import uuid
from collections import Counter

import httpx
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse

from ..config import settings
from ..parsers.loader import _qi
from ..privacy.pii import redact_sample
from .llm import LabelError, request_labels

logger = logging.getLogger(__name__)

router = APIRouter()

MAX_SAMPLES = 3
MAX_SAMPLE_CHARS = 60


def get_llm_transport() -> httpx.AsyncBaseTransport | None:
    """Overridden in tests with an httpx.MockTransport."""
    return None


def _get_pools():
    from ..db.pools import ingestor_pool, readonly_pool
    return ingestor_pool, readonly_pool


def _as_json(value):
    return json.loads(value) if isinstance(value, str) else value


@router.post("/api/resurrections/{resurrection_id}/labels")
async def infer_labels(
    resurrection_id: str,
    refresh: bool = False,
    transport: httpx.AsyncBaseTransport | None = Depends(get_llm_transport),
) -> JSONResponse:
    try:
        rid = uuid.UUID(resurrection_id)
    except ValueError:
        raise HTTPException(status_code=404, detail="Resurrection not found") from None

    ingestor_pool, readonly_pool = _get_pools()

    async with readonly_pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT field_list, target_table, labels, labels_model, labels_created_at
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
            "model": row["labels_model"],
            "created_at": row["labels_created_at"].isoformat() if row["labels_created_at"] else None,
            "cached": True,
            "redaction_count": 0,
        })

    if not settings.llm_base_url.strip() or not settings.llm_model.strip():
        raise HTTPException(status_code=503, detail="LLM not configured")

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
                    redacted, found = redact_sample(f["name"], rec["v"])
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

    # --- Model call ---
    try:
        labels = await request_labels(
            payload,
            base_url=settings.llm_base_url,
            model=settings.llm_model,
            api_key=settings.llm_api_key,
            transport=transport,
        )
    except LabelError as exc:
        logger.warning("Label inference failed: %s", exc)
        raise HTTPException(status_code=503, detail=f"Label inference unavailable: {exc}") from None

    # --- Cache labels and record redactions (one transaction) ---
    redaction_count = sum(sum(c.values()) for c in findings_by_field.values())
    async with ingestor_pool.acquire() as conn:
        async with conn.transaction():
            created_at = await conn.fetchval(
                """
                UPDATE lazarus_meta.resurrections
                   SET labels = $1::jsonb, labels_model = $2, labels_created_at = now()
                 WHERE id = $3
                RETURNING labels_created_at
                """,
                json.dumps(labels, ensure_ascii=False),
                settings.llm_model,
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
                    VALUES ('pii_redacted', 'info', $1, 'PII withheld from LLM payload')
                    """,
                    f"resurrection {rid}: {summary}"[:500],
                )

    return JSONResponse(content={
        "labels": labels,
        "model": settings.llm_model,
        "created_at": created_at.isoformat() if created_at else None,
        "cached": False,
        "redaction_count": redaction_count,
    })
