"""
backend/app/projects/router.py

Projects API (spec 10 R2):
  POST /api/projects                  {name} -> {id, name, created_at}
  GET  /api/projects/demo             the seeded demo project's id (404 if none)
  GET  /api/projects/{id}             files with per-file status, plus totals
  GET  /api/projects/{id}/summary     {id, name, file_count} for the History drawer
  POST /api/projects/{id}/files       one or more .dbf files, each resurrected and verified
  POST /api/projects/import-zip       a .zip of .dbf files (and their .cpg/.dbt) as a new project (spec 11 Task E)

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
from ..ingest import zipsafe
from ..ingest.cpg import stem
from ..ingest.limits import ZIP_MAX_BYTES
from ..ingest.security import IngestRejected, record_rejection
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


async def add_file(ctx: ToolContext, project_id: str, filename: str, data: bytes,
                   cpg: tuple[str, bytes] | None = None, dbt: tuple[str, bytes] | None = None,
                   provenance: dict | None = None) -> dict:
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
                                     project_id=project_id, cpg=cpg, dbt=dbt, provenance=provenance)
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
        "sidecars": body.get("sidecars", []),
    }


@router.post("/api/projects/import-zip", dependencies=[Depends(rate_limit)])
async def import_zip(file: UploadFile = File(...), ctx: ToolContext = Depends(get_context)) -> JSONResponse:
    """A .zip as a new project: every .dbf resurrected and verified as today, per-file results listed."""
    if not settings.ingest_zip:
        raise HTTPException(status_code=403, detail="Zip import is turned off on this server (INGEST_ZIP)")
    zip_name = file.filename or "archive.zip"
    data = await file.read(ZIP_MAX_BYTES + 1)  # never buffer more than the limit
    try:
        if not zip_name.lower().endswith(".zip"):
            raise IngestRejected(422, "Only a .zip archive can be imported as a project", "zip_wrong_extension",
                                 len(data), f"zip:{zip_name[:120]}")
        body = await import_zip_bytes(ctx, data, zip_name)
    except IngestRejected as exc:
        await record_rejection(ctx.ingestor_pool, exc)
        raise HTTPException(status_code=exc.status, detail=exc.reason) from None
    return JSONResponse(body, status_code=201)


async def import_zip_bytes(ctx: ToolContext, data: bytes, zip_name: str, origin: dict | None = None) -> dict:
    """The zip import itself (also used for a pasted link to a .zip, spec 11 Task F). Raises IngestRejected."""
    with zipsafe.extract(data, zip_name) as ex:
        dbfs = sorted(ex.by_ext(".dbf"), key=lambda e: e.name.casefold())
        if not dbfs:
            raise IngestRejected(422, "The zip contains no .dbf files; nothing was imported", "zip_no_dbf",
                                 len(data), f"zip:{zip_name[:120]}")
        ignored = list(ex.ignored)
        stems = {stem(e.name) for e in dbfs}
        sidecars: dict[tuple[str, str], zipsafe.Entry] = {}
        for ext, flag, label in ((".cpg", settings.ingest_cpg, "INGEST_CPG"), (".dbt", settings.ingest_memo_dbt, "INGEST_MEMO_DBT")):
            for e in ex.by_ext(ext):
                if stem(e.name) not in stems:
                    ignored.append({"name": e.original, "reason": f"no .dbf with the same name for this {ext}"})
                elif not flag:
                    ignored.append({"name": e.original, "reason": f"{ext} sidecars are turned off on this server ({label})"})
                else:
                    sidecars[(stem(e.name), ext)] = e
        sha = hashlib.sha256(data).hexdigest()
        project = await service.create_project(ctx, zipsafe.project_name(zip_name))
        pid = project["id"]
        async with ctx.ingestor_pool.acquire() as conn:
            await service.audit_event(conn, "project_zip_imported",
                                      f"project {pid}: zip {zipsafe.sanitise(zip_name)} sha256 {sha} "
                                      f"with {len(dbfs)} .dbf file(s), {len(ignored)} ignored")
        results = []
        for e in dbfs:
            cpg, dbt = sidecars.get((stem(e.name), ".cpg")), sidecars.get((stem(e.name), ".dbt"))
            provenance = {"kind": "zip", "zip": zipsafe.sanitise(zip_name), "zip_sha256": sha, "entry": e.original}
            if origin:
                provenance["retrieved"] = origin  # the pasted link the zip came from
            results.append(await add_file(
                ctx, pid, e.name, e.path.read_bytes(),
                cpg=(cpg.name, cpg.path.read_bytes()) if cpg else None,
                dbt=(dbt.name, dbt.path.read_bytes()) if dbt else None,
                provenance=provenance,
            ))
    verified = sum(1 for r in results if r["status"] == "resurrected" and r["verification"]["round_trip_verified"])
    return {
        "project_id": pid,
        "name": project["name"],
        "files": len(results),
        "verified": verified,
        "summary": f"{verified} of {len(results)} verified",
        "results": results,
        "ignored": ignored,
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
