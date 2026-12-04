"""
backend/app/ingest/router.py

GET /api/ingest/features: which spec 11 inputs this server accepts (the flags
read at startup), so the UI shows only those.
"""
from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from ..config import settings

router = APIRouter()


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
