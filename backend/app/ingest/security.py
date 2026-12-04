"""
backend/app/ingest/security.py

One security_events row per rejected suspicious input (spec 11 P5): the event
type, the reason, the input's size and where it came from. Never the input's
contents. The row lands in the append-only, hash-chained audit log.
"""
from __future__ import annotations

import json
import logging
from typing import Any

logger = logging.getLogger(__name__)

EVENT_TYPE = "ingest_rejected"


class IngestRejected(Exception):
    """A refused input: HTTP status, a clear reason, and what to record."""

    def __init__(self, status: int, reason: str, kind: str, size: int | None = None, source: str | None = None) -> None:
        super().__init__(reason)
        self.status = status
        self.reason = reason
        self.kind = kind      # e.g. "cpg_unknown_codepage", "zip_slip"
        self.size = size
        self.source = source  # e.g. "upload:parish.cpg"; a name or URL, never contents


def _clip(text: str | None, n: int = 300) -> str | None:
    if text is None:
        return None
    text = "".join(ch if ch.isprintable() else "?" for ch in str(text))
    return text[:n]


async def record_rejection(pool: Any, exc: IngestRejected) -> None:
    """Write the security event. A failure to log never turns a refusal into an import."""
    payload = json.dumps({"kind": exc.kind, "size": exc.size, "source": _clip(exc.source)}, sort_keys=True)
    try:
        async with pool.acquire() as conn:
            await conn.execute(
                "INSERT INTO lazarus_audit.security_events (event_type, severity, payload_snippet, blocked_reason) "
                "VALUES ($1, 'warning', $2, $3)",
                EVENT_TYPE, payload, _clip(exc.reason, 500),
            )
    except Exception:
        logger.exception("Could not record an ingest rejection")
