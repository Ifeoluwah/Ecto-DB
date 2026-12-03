"""
backend/app/seance/router.py

Séance endpoints (spec 03):

  POST /api/seance/ask                 question -> engine chain -> guarded_query
  POST /api/seance/sql                 typed SQL -> guarded_query (no engine)

Blocked queries return HTTP 200 with blocked: true. Every query is logged to
query_audit_log by guarded_query. Rate-limited per client IP.
"""
from __future__ import annotations

import logging
import math

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from ..config import settings
from ..demo.ratelimit import RateLimiter
from ..demo.router import client_key
from ..engines import AllEnginesUnavailable, EngineChain, build_engine_chain
from ..privacy.pii import redact
from ..tools.context import NotFound, ToolContext
from ..tools.injection import resurrected_tables
from ..tools.router import api_context
from .engine import ask_engine
from .schema import scope_tables
from .service import run_guarded

logger = logging.getLogger(__name__)

router = APIRouter()

limiter = RateLimiter(settings.seance_rate_limit, settings.seance_rate_window_s)


def get_engine_chain() -> EngineChain:
    """Built per request from current settings. Overridden in tests."""
    return build_engine_chain(settings)


def get_context() -> ToolContext:
    return api_context()


def rate_limit(request: Request) -> None:
    retry = limiter.check(client_key(request))
    if retry is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many Séance requests; try again shortly.",
            headers={"Retry-After": str(max(1, math.ceil(retry)))},
        )


def audit_prompt(kind: str, text: str = "") -> str:
    """The query_audit_log prompt tag. Questions are PII-redacted before logging."""
    return f"seance:{kind}" + (f": {redact(text)[0][:200]}" if text else "")


class AskBody(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    resurrection_id: str | None = None


class SqlBody(BaseModel):
    sql: str = Field(min_length=1, max_length=5000)


@router.post("/api/seance/ask", dependencies=[Depends(rate_limit)])
async def ask(
    body: AskBody,
    chain: EngineChain = Depends(get_engine_chain),
    ctx: ToolContext = Depends(get_context),
) -> JSONResponse:
    question = body.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="Question is empty")
    try:
        schema = await scope_tables(ctx, body.resurrection_id)
    except NotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    if not schema:
        raise HTTPException(status_code=409, detail="No resurrected tables yet; resurrect a file first")

    async with ctx.readonly_pool.acquire() as conn:
        tables = await resurrected_tables(conn)
    try:
        answer = await ask_engine(chain, schema, question, tables)
    except AllEnginesUnavailable as exc:
        logger.warning("Séance ask: no engine available: %s", exc)
        raise HTTPException(
            status_code=503,
            detail=f"No answer engine available ({exc}). Try a preset or write SQL.",
        ) from None

    result = await run_guarded(ctx, answer.sql, audit_prompt("ask", question))
    return JSONResponse({
        **result,
        "mode": "ask",
        "engine": answer.engine,
        "model": answer.model,
        "fallback_reason": answer.fallback_reason,
        "attempts": answer.attempts,
        "retry_reason": answer.retry_reason,
        "tables_in_scope": [t["table"] for t in schema],
    })


@router.post("/api/seance/sql", dependencies=[Depends(rate_limit)])
async def run_sql(body: SqlBody, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    result = await run_guarded(ctx, body.sql, audit_prompt("sql"))
    return JSONResponse({**result, "mode": "sql", "engine": None, "model": None, "fallback_reason": None})
