"""
backend/app/tools/router.py

POST /api/resurrections/{id}/injection-scan: the scan tool over HTTP, used by
the file-drop CLI (spec 04 R3.5).
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse

from ..config import settings
from .catalog import resurrection_row
from .context import NotFound, ToolContext
from .injection import scan_legacy_prompt_injection

router = APIRouter()


def api_context() -> ToolContext:
    from ..db import pools
    return ToolContext(pools.ingestor_pool, pools.readonly_pool, settings.sample_data_dir)


@router.post("/api/resurrections/{resurrection_id}/injection-scan")
async def injection_scan(resurrection_id: str) -> JSONResponse:
    ctx = api_context()
    try:
        row = await resurrection_row(ctx, resurrection_id)
        result = await scan_legacy_prompt_injection(ctx, row["target_table"])
    except NotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    return JSONResponse(content={"resurrection_id": str(row["id"]), **result})
