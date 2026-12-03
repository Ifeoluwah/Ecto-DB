"""
backend/app/seance/router.py

Séance endpoints (spec 03):

  POST /api/seance/ask                 question -> engine chain -> guarded_query
  POST /api/seance/sql                 typed SQL -> guarded_query (no engine)
  GET  /api/seance/presets             six one-click questions, Ring 1 checked
  POST /api/seance/presets/{id}/run    a preset -> guarded_query (no engine)
  GET  /api/seance/audit               latest query_audit_log rows + verify_chain

Blocked queries return HTTP 200 with blocked: true. Every query is logged to
query_audit_log by guarded_query. Rate-limited per client IP.
"""
from __future__ import annotations

import logging
import math

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from ..config import settings
from ..demo.ratelimit import RateLimiter
from ..demo.router import DEMO_FILES, client_key
from ..engines import AllEnginesUnavailable, EngineChain, build_engine_chain
from ..privacy.pii import redact
from ..tools.context import NotFound, ToolContext
from ..tools.injection import resurrected_tables
from ..tools.router import api_context
from . import presets
from .engine import ask_engine
from .intent import chart_intent, planner_hint
from .schema import project_tables, scope_tables
from .service import run_guarded, schema_only_result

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
    project_id: str | None = None  # spec 10: the engine sees every table in the project; Ring 1 allows only those


class SqlBody(BaseModel):
    sql: str = Field(min_length=1, max_length=5000)
    project_id: str | None = None


async def project_scope(ctx: ToolContext, project_id: str | None) -> list[str] | None:
    """The project's tables for Ring 1, or None for no project scope. 404 for an unknown project."""
    if project_id is None:
        return None
    try:
        return await project_tables(ctx, project_id)
    except NotFound:
        raise HTTPException(status_code=404, detail="Project not found") from None


@router.post("/api/seance/ask", dependencies=[Depends(rate_limit)])
async def ask(
    body: AskBody,
    chain: EngineChain = Depends(get_engine_chain),
    ctx: ToolContext = Depends(get_context),
) -> JSONResponse:
    question = body.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="Question is empty")
    scope = await project_scope(ctx, body.project_id)
    try:
        schema = await scope_tables(ctx, None if scope is not None else body.resurrection_id, body.project_id)
    except NotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    if not schema:
        raise HTTPException(status_code=409, detail="No resurrected tables yet; resurrect a file first")
    async with ctx.readonly_pool.acquire() as conn:
        tables = await resurrected_tables(conn)
    intent = chart_intent(question)
    try:
        # In a project, the engine's reply is pre-checked with the same Ring 1 scope as the query itself.
        answer = await ask_engine(chain, schema, question, tables, planner_hint(intent), scope)
    except AllEnginesUnavailable as exc:
        logger.warning("Séance ask: no engine available: %s", exc)
        raise HTTPException(
            status_code=503,
            detail=f"No answer engine available ({exc}). Try a preset or write SQL.",
        ) from None

    common = {
        "mode": "ask",
        "engine": answer.engine,
        "model": answer.model,
        "fallback_reason": answer.fallback_reason,
        "attempts": answer.attempts,
        "retry_reason": answer.retry_reason,
        "tables_in_scope": [t["table"] for t in schema],
        # The chart the question asked for; the frontend decides from the rows what it can draw.
        "chart_intent": intent,
    }
    if answer.schema_answer is not None:
        # No SQL ran, so nothing goes to query_audit_log and no ring was reached.
        return JSONResponse({
            **schema_only_result(answer.schema_answer),
            **common,
        })

    result = await run_guarded(ctx, answer.sql, audit_prompt("ask", question), scope)
    return JSONResponse({
        **result,
        "mode": "ask",
        "engine": answer.engine,
        "model": answer.model,
        "fallback_reason": answer.fallback_reason,
        "attempts": answer.attempts,
        "retry_reason": answer.retry_reason,
        "tables_in_scope": [t["table"] for t in schema],
        # The chart the question asked for; the frontend decides from the rows what it can draw.
        "chart_intent": intent,
    })


@router.get("/api/seance/presets")
async def get_presets(project_id: str | None = None, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    if project_id is not None:
        await project_scope(ctx, project_id)
        return JSONResponse({"presets": await presets.list_project_presets(ctx, project_id)})
    return JSONResponse({"presets": await presets.list_presets(ctx)})


@router.post("/api/seance/presets/{preset_id}/run", dependencies=[Depends(rate_limit)])
async def run_preset(preset_id: str, project_id: str | None = None,
                     ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    scope = await project_scope(ctx, project_id)
    if preset_id == presets.PROJECT_COUNTS.id:
        if scope is None:
            raise HTTPException(status_code=409, detail="This preset needs a project")
        preset = presets.PROJECT_COUNTS
        sql = await presets.project_counts_sql(ctx, project_id)
        if sql is None:
            raise HTTPException(status_code=409, detail="This project has no files yet")
    else:
        preset = presets.BY_ID.get(preset_id)
        if preset is None:
            raise HTTPException(status_code=404, detail=f"Unknown preset {preset_id!r}")
        sql = presets.render(preset, await presets.demo_tables(ctx))
        if sql is None:
            raise HTTPException(
                status_code=409,
                detail=f"Demo archive sample-data/{DEMO_FILES[preset.demo]} has not been resurrected yet",
            )
    result = await run_guarded(ctx, sql, audit_prompt("preset", preset.id), scope)
    return JSONResponse({
        **result,
        "mode": "preset",
        "preset": {"id": preset.id, "title": preset.title, "expect": preset.expect, "explains": preset.explains},
        # The project preset is a comparison across files: always offered as bars.
        "chart_intent": "bar" if preset is presets.PROJECT_COUNTS else chart_intent(preset.title),
        "engine": None,
        "model": None,
        "fallback_reason": None,
    })


SNIPPET_CHARS = 160
CHAIN_NOTE = (
    "Hash-based verification of the append-only, hash-chained audit log: "
    "chain_intact is true when every row's hash links to the previous one."
)


def _source(prompt: str | None) -> str:
    """The tag of an audit prompt ("seance:ask", "mcp:guarded_query", ...), never the question."""
    if not prompt:
        return "unknown"
    parts = prompt.split(":", 2)
    return ":".join(parts[:2]).strip()


@router.get("/api/seance/audit")
async def audit(limit: int = Query(default=5, ge=1, le=50), ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    async with ctx.readonly_pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT seq, created_at, status, prompt, left(validated_sql, $2) AS sql,
                   length(validated_sql) AS sql_length, duration_ms, row_count
              FROM lazarus_audit.query_audit_log
             ORDER BY seq DESC
             LIMIT $1
            """,
            limit, SNIPPET_CHARS,
        )
        broken_at = await conn.fetchval("SELECT lazarus_audit.verify_chain('query_audit_log')")
    return JSONResponse({
        "entries": [
            {
                "seq": r["seq"],
                "created_at": r["created_at"].isoformat(),
                "status": r["status"],
                "source": _source(r["prompt"]),
                "sql_snippet": redact(r["sql"] or "")[0] + ("…" if (r["sql_length"] or 0) > SNIPPET_CHARS else ""),
                "duration_ms": r["duration_ms"],
                "row_count": r["row_count"],
            }
            for r in rows
        ],
        "chain_intact": broken_at is None,
        "first_broken_seq": broken_at,
        "note": CHAIN_NOTE,
    })


@router.post("/api/seance/sql", dependencies=[Depends(rate_limit)])
async def run_sql(body: SqlBody, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    scope = await project_scope(ctx, body.project_id)
    result = await run_guarded(ctx, body.sql, audit_prompt("sql"), scope)
    return JSONResponse({**result, "mode": "sql", "engine": None, "model": None, "fallback_reason": None,
                         "chart_intent": None})
