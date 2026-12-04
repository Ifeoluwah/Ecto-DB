"""
backend/app/ingest/router.py

GET  /api/ingest/features  which spec 11 inputs this server accepts (the flags
                           read at startup), so the UI shows only those.
POST /api/resurrect-url    {url}: fetch an allowlisted https link (app/ingest/fetch.py)
                           and resurrect it: a .dbf as a single file, a .zip as a
                           project. Rate limited per client and globally.
"""
from __future__ import annotations

import asyncio
import math

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from ..config import settings
from ..demo.ratelimit import RateLimiter
from ..demo.router import client_key
from . import fetch as fetcher
from . import limits
from .security import IngestRejected, record_rejection

router = APIRouter()

client_limiter = RateLimiter(limits.URL_RATE_PER_CLIENT, limits.URL_RATE_WINDOW_S)
global_limiter = RateLimiter(limits.URL_RATE_GLOBAL, limits.URL_RATE_WINDOW_S)


def features() -> dict[str, bool]:
    return {
        "cpg": settings.ingest_cpg,
        "zip": settings.ingest_zip,
        "url": settings.ingest_url,
        "memo_dbt": settings.ingest_memo_dbt,
    }


@router.get("/api/ingest/features")
async def get_features() -> JSONResponse:
    return JSONResponse(features())


class UrlBody(BaseModel):
    # Generous here so an over-long link reaches the length rule and is recorded, not rejected by the schema.
    url: str = Field(max_length=limits.URL_MAX_LENGTH * 4)


def _pools():
    from ..db.pools import ingestor_pool, readonly_pool
    return ingestor_pool, readonly_pool


@router.post("/api/resurrect-url")
async def resurrect_url(body: UrlBody, request: Request) -> JSONResponse:
    if not settings.ingest_url:
        raise HTTPException(status_code=403, detail="Pasted links are turned off on this server (INGEST_URL)")
    for limiter, key, who in ((client_limiter, client_key(request), "from this address"), (global_limiter, "global", "on this server")):
        retry = limiter.check(key)
        if retry is not None:
            raise HTTPException(
                status_code=429,
                detail=f"Too many pasted links {who}; try again later.",
                headers={"Retry-After": str(max(1, math.ceil(retry)))},
            )
    ingestor_pool, readonly_pool = _pools()
    url = body.url.strip()
    try:
        got = await asyncio.to_thread(fetcher.fetch, url, fetcher.allowed_hosts(settings.ingest_url_allowed_hosts))
        if got.kind == "zip":
            if not settings.ingest_zip:
                raise IngestRejected(403, "The link is a .zip, and zip import is turned off on this server (INGEST_ZIP)",
                                     "url_zip_disabled", len(got.data), f"url:{url[:300]}")
            from ..projects.router import import_zip_bytes
            from ..tools.router import api_context
            result = await import_zip_bytes(api_context(), got.data, fetcher.filename_for(got.final_url, "zip"), got.provenance())
            return JSONResponse({"kind": "project", "provenance": got.provenance(), **result}, status_code=201)
    except IngestRejected as exc:
        await record_rejection(ingestor_pool, exc)
        raise HTTPException(status_code=exc.status, detail=exc.reason) from None

    from ..parsers.pipeline import PipelineError, resurrect_bytes
    try:
        result = await resurrect_bytes(got.data, fetcher.filename_for(got.final_url, "dbf"), None,
                                       ingestor_pool, readonly_pool, provenance=got.provenance())
    except PipelineError as exc:
        if exc.reasons:
            return JSONResponse(status_code=exc.status, content={"detail": exc.detail, "refused": True, "reasons": exc.reasons})
        raise HTTPException(status_code=exc.status, detail=exc.detail) from None
    return JSONResponse({"kind": "file", "already_resurrected": False, **result})
