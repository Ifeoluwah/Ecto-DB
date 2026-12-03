"""
backend/app/seed.py

First-boot seeding for a fresh deployment (spec 08 R4). When SEED_SAMPLES is
true, the backend resurrects the demo sample files once, in the background
after startup:

- the demo allowlist (demo/router.py DEMO_FILES: census, Natural Earth
  countries, the injection fixture), then
- every .dbf directly in sample-data/graveyard/ (e.g. Historic England).

It only runs when no resurrection exists apart from these files, so a
deployment that already holds other work is left alone. A file is skipped if
any resurrection of its bytes (same SHA-256) exists, verified or not, so a
restart never resurrects a file twice. A Postgres advisory lock stops two
backends seeding at once. It uses the normal pipeline as lazarus_ingestor,
so every seeded table gets the same hash-based verification and certificate
as an upload.
"""
from __future__ import annotations

import hashlib
import logging
from dataclasses import dataclass, field
from pathlib import Path

from .config import settings
from .parsers.pipeline import PipelineError, resurrect_bytes

# uvicorn's logger, so seed lines appear in `docker compose logs backend`.
logger = logging.getLogger("uvicorn.error")

SEED_LOCK = 0x4C415A53  # "LAZS": pg_advisory_lock key for seeding


@dataclass
class SeedResult:
    status: str  # "seeded", "skipped" (other work exists), "locked" (another backend is seeding)
    resurrected: list[str]
    already: list[str]
    failed: list[str]
    # The demo project (spec 10 R4.6): its id, and the graveyard files added to it on this run.
    demo_project: str | None = None
    demo_added: list[str] = field(default_factory=list)


def seed_files(sample_dir: Path | None = None) -> list[Path]:
    """The sample files to seed, in order: the demo allowlist, then the graveyard."""
    from .demo.router import DEMO_FILES
    base = Path(sample_dir or settings.sample_data_dir)
    files = [base / name for name in DEMO_FILES.values()]
    graveyard = base / "graveyard"
    if graveyard.is_dir():
        files += sorted((p for p in graveyard.iterdir() if p.is_file() and p.suffix.lower() == ".dbf"),
                        key=lambda p: p.name.lower())
    return [p for p in files if p.is_file()]


async def _other_work_exists(conn, shas: list[str]) -> bool:
    """True if any resurrection exists of a file that is not one of the seed files."""
    return bool(await conn.fetchval(
        "SELECT EXISTS (SELECT 1 FROM lazarus_meta.resurrections "
        "WHERE project_id IS NULL AND NOT (source_sha256 = ANY($1::text[])))",
        shas,
    ))


async def seed_samples(ingestor_pool, readonly_pool, sample_dir: Path | None = None) -> SeedResult:
    files = [(p, p.read_bytes()) for p in seed_files(sample_dir)]
    shas = [hashlib.sha256(data).hexdigest() for _, data in files]
    result = SeedResult("seeded", [], [], [])
    async with readonly_pool.acquire() as lock_conn:  # reads and the session lock only; writes go through the pipeline
        if not await lock_conn.fetchval("SELECT pg_try_advisory_lock($1)", SEED_LOCK):
            result.status = "locked"
            return result
        try:
            if await _other_work_exists(lock_conn, shas):
                result.status = "skipped"
                return result
            for (path, data), sha in zip(files, shas):
                exists = await lock_conn.fetchval(
                    "SELECT EXISTS (SELECT 1 FROM lazarus_meta.resurrections WHERE source_sha256 = $1 AND project_id IS NULL)", sha
                )
                if exists:
                    result.already.append(path.name)
                    continue
                try:
                    body = await resurrect_bytes(data, path.name, None, ingestor_pool, readonly_pool)
                except PipelineError as exc:
                    logger.warning("Seed: %s refused: %s", path.name, exc.detail)
                    result.failed.append(path.name)
                    continue
                except Exception:
                    logger.exception("Seed: %s failed", path.name)
                    result.failed.append(path.name)
                    continue
                verified = bool(body.get("verification", {}).get("round_trip_verified"))
                logger.info("Seed: resurrected %s into %s (%s records, %s).", path.name,
                            body.get("table_name"), body.get("row_count"),
                            "verified" if verified else "NOT verified")
                result.resurrected.append(path.name)
            await _seed_demo_project(ingestor_pool, readonly_pool, sample_dir, result)
        finally:
            await lock_conn.fetchval("SELECT pg_advisory_unlock($1)", SEED_LOCK)
    return result


def graveyard_files(sample_dir: Path | None = None) -> list[Path]:
    graveyard = Path(sample_dir or settings.sample_data_dir) / "graveyard"
    if not graveyard.is_dir():
        return []
    return sorted((p for p in graveyard.iterdir() if p.is_file() and p.suffix.lower() == ".dbf"),
                  key=lambda p: p.name.lower())


async def _seed_demo_project(ingestor_pool, readonly_pool, sample_dir: Path | None, result: SeedResult) -> None:
    """The demo project holds every graveyard file once (found again by its seed_key; idempotent)."""
    from .projects import service as projects
    from .projects.router import add_file
    from .tools.context import ToolContext
    files = graveyard_files(sample_dir)
    if not files:
        return
    ctx = ToolContext(ingestor_pool, readonly_pool, Path(sample_dir or settings.sample_data_dir))
    async with readonly_pool.acquire() as conn:
        pid = await conn.fetchval("SELECT id FROM lazarus_meta.projects WHERE seed_key = $1", projects.DEMO_SEED_KEY)
    if pid is None:
        pid = (await projects.create_project(ctx, projects.DEMO_PROJECT_NAME, seed_key=projects.DEMO_SEED_KEY))["id"]
    result.demo_project = pid
    for path in files:
        data = path.read_bytes()
        sha = hashlib.sha256(data).hexdigest()
        async with readonly_pool.acquire() as conn:
            present = await conn.fetchval(
                "SELECT EXISTS (SELECT 1 FROM lazarus_meta.resurrections WHERE project_id = $1 AND source_sha256 = $2)",
                pid, sha,
            )
        if present:  # verified or not: never a second copy
            continue
        try:
            r = await add_file(ctx, pid, path.name, data)
        except Exception:
            logger.exception("Seed: demo project file %s failed", path.name)
            continue
        if r["status"] == "resurrected":
            result.demo_added.append(path.name)
            logger.info("Seed: added %s to the demo project (%s records).", path.name, r["row_count"])
        else:
            logger.warning("Seed: demo project file %s: %s", path.name, r.get("detail") or r["status"])


async def seed_on_startup() -> None:
    """Background task started by the app lifespan when SEED_SAMPLES is true; never raises."""
    from .db import pools
    try:
        r = await seed_samples(pools.ingestor_pool, pools.readonly_pool)
        if r.status == "seeded" and not r.resurrected and not r.failed and not r.demo_added:
            logger.info("Seed: nothing to do; every sample file is already resurrected (%s).", r.already)
            return
        if r.status == "skipped":
            logger.info("Seed: skipped; the database already holds other resurrections.")
            return
        logger.info("Seed: %s (resurrected %s, already present %s, failed %s; demo project %s added %s).",
                    r.status, r.resurrected, r.already, r.failed, r.demo_project, r.demo_added)
    except Exception:
        logger.exception("Seed: failed")
