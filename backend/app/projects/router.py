"""
backend/app/projects/router.py

Projects API (spec 10 R2):
  POST /api/projects                  {name} -> {id, name, created_at}
  GET  /api/projects/demo             the seeded demo project's id (404 if none)
  GET  /api/projects/{id}             files with per-file status, plus totals
  GET  /api/projects/{id}/summary     {id, name, file_count} for the History drawer
  POST /api/projects/{id}/files       one or more .dbf files, each resurrected and verified

No listing of all projects (they are unlisted) and no deletion. Writes are
rate-limited per client IP and logged in the append-only, hash-chained audit log.
"""
from __future__ import annotations

import hashlib
import math

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from ..config import settings
from ..demo.ratelimit import RateLimiter
from ..demo.router import client_key, find_verified
from ..parsers.pipeline import MAX_UPLOAD_BYTES, PipelineError, resurrect_bytes
from ..tools.context import NotFound, ToolContext
from ..tools.router import api_context
from . import service

router = APIRouter()
limiter = RateLimiter(settings.project_rate_limit, settings.project_rate_window_s)


def get_context() -> ToolContext:
    return api_context()


def rate_limit(request: Request) -> None:
    retry = limiter.check(client_key(request))
    if retry is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many project requests; try again shortly.",
            headers={"Retry-After": str(max(1, math.ceil(retry)))},
        )


async def _project(ctx: ToolContext, project_id: str):
    try:
        return await service.get_project_row(ctx, project_id)
    except NotFound:
        raise HTTPException(status_code=404, detail="Project not found") from None


class CreateBody(BaseModel):
    name: str = Field(max_length=500)


@router.post("/api/projects", dependencies=[Depends(rate_limit)])
async def create(body: CreateBody, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    try:
        project = await service.create_project(ctx, body.name)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    return JSONResponse(project, status_code=201)


@router.get("/api/projects/demo")
async def demo(ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    pid = await service.demo_project_id(ctx)
    if pid is None:
        raise HTTPException(status_code=404, detail="No demo project yet")
    return JSONResponse({"id": pid, "name": service.DEMO_PROJECT_NAME})


@router.get("/api/projects/{project_id}")
async def detail(project_id: str, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    await _project(ctx, project_id)
    return JSONResponse(await service.project_detail(ctx, project_id))


@router.get("/api/projects/{project_id}/summary")
async def summary(project_id: str, ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    row = await _project(ctx, project_id)
    return JSONResponse({"id": row["id"], "name": row["name"],
                         "file_count": await service.file_count(ctx, project_id)})


async def add_file(ctx: ToolContext, project_id: str, filename: str, data: bytes) -> dict:
    """One file into the project: the single-file pipeline, with the project id in its transaction."""
    if len(data) > MAX_UPLOAD_BYTES:
        return {"filename": filename, "status": "refused", "http_status": 413,
                "detail": "File exceeds 50 MB limit", "reasons": None}
    sha = hashlib.sha256(data).hexdigest()
    found = await find_verified(ctx.readonly_pool, sha, project_id)
    if found is not None:
        return {"filename": filename, "status": "already_in_project", **found}
    try:
        body = await resurrect_bytes(data, filename, None, ctx.ingestor_pool, ctx.readonly_pool,
                                     project_id=project_id)
    except PipelineError as exc:
        async with ctx.ingestor_pool.acquire() as conn:
            await service.audit_event(conn, "project_file_refused",
                                      f"project {project_id}: {filename} refused: {exc.detail}")
        return {"filename": filename, "status": "refused", "http_status": exc.status,
                "detail": exc.detail, "reasons": exc.reasons}
    verified = bool(body["verification"]["round_trip_verified"])
    async with ctx.ingestor_pool.acquire() as conn:
        await service.audit_event(
            conn, "project_file_added",
            f"project {project_id}: {filename} -> {body['table_name']} "
            f"({body['row_count']} records, verified={str(verified).lower()})",
        )
    return {
        "filename": filename,
        "status": "resurrected",
        "resurrection_id": str(body["resurrection_id"]),
        "table_name": body["table_name"],
        "row_count": body["row_count"],
        "encoding": body["encoding"],
        "encoding_source": body["encoding_source"],
        "verification": {k: body["verification"][k]
                         for k in ("record_count_ok", "checksum_ok", "round_trip_ok", "round_trip_verified")},
        "certificate_id": str(body["certificate_id"]) if body["certificate_id"] else None,
    }


@router.post("/api/projects/{project_id}/files", dependencies=[Depends(rate_limit)])
async def upload(project_id: str, files: list[UploadFile] = File(...),
                 ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    await _project(ctx, project_id)
    count = await service.file_count(ctx, project_id)
    results = []
    for f in files:
        name = f.filename or "upload.dbf"
        if count >= service.MAX_FILES:
            results.append({"filename": name, "status": "refused", "http_status": 409,
                            "detail": f"A project holds at most {service.MAX_FILES} files", "reasons": None})
            continue
        result = await add_file(ctx, project_id, name, await f.read())
        if result["status"] == "resurrected":
            count += 1
        results.append(result)
    return JSONResponse({"project_id": project_id, "results": results})
