from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import asyncpg
import httpx
from fastapi import FastAPI
from fastapi.responses import JSONResponse

from .config import settings
from .db.pools import close_pools, ingestor_pool, open_pools, readonly_pool

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Migrations: every backend/db/migrations/NNN-*.sql, in filename order
# ---------------------------------------------------------------------------

MIGRATIONS_DIR = Path(__file__).parent.parent / "db" / "migrations"


def _migration_files() -> list[Path]:
    return sorted(MIGRATIONS_DIR.glob("[0-9][0-9][0-9]-*.sql"))


async def _apply_migrations() -> None:
    """
    Apply every migration via ingestor_pool. Each file is idempotent, so all
    of them run on every startup. A failure is logged and stops later files
    (they may depend on earlier ones); startup continues so /api/health can
    still report the problem.
    """
    from .db.pools import ingestor_pool as ip
    for path in _migration_files():
        try:
            sql = path.read_text(encoding="utf-8")
            async with ip.acquire() as conn:
                await conn.execute(sql)
            logger.info("Migration %s applied.", path.name)
        except Exception:
            logger.exception("Migration %s failed; skipping later migrations.", path.name)
            return


# ---------------------------------------------------------------------------
# Lifespan: open / close connection pools, apply migrations
# ---------------------------------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI):
    await open_pools(settings.ingestor_database_url, settings.readonly_database_url)
    await _apply_migrations()
    from .seance.presets import startup_check
    from .tools.router import api_context
    await startup_check(api_context())
    from .verifier.source import backfill_sample_sources
    await backfill_sample_sources(api_context())
    seeding = None
    if settings.seed_samples:
        from .seed import seed_on_startup
        seeding = asyncio.create_task(seed_on_startup())  # in the background: /api/health answers meanwhile
    yield
    if seeding is not None and not seeding.done():
        seeding.cancel()
    await close_pools()


from .version import VERSION  # noqa: E402
app = FastAPI(title="Lazarus DB", version=VERSION, lifespan=lifespan)

# Spec 02 router
from .parsers.router import router as parsers_router  # noqa: E402
from .labels.router import router as labels_router  # noqa: E402
from .tools.router import router as tools_router  # noqa: E402
from .demo.router import router as demo_router  # noqa: E402
app.include_router(parsers_router)
app.include_router(labels_router)
app.include_router(tools_router)
app.include_router(demo_router)
from .seance.router import router as seance_router  # noqa: E402
app.include_router(seance_router)
from .verifier.router import router as verifier_router  # noqa: E402
app.include_router(verifier_router)
from .graveyard.router import router as graveyard_router  # noqa: E402
app.include_router(graveyard_router)
from .projects.router import router as projects_router  # noqa: E402
app.include_router(projects_router)
from .ingest.router import router as ingest_router  # noqa: E402
app.include_router(ingest_router)


# ---------------------------------------------------------------------------
# Health check
# ---------------------------------------------------------------------------

AUDIT_TABLES = [
    "resurrection_certificates",
    "security_events",
    "query_audit_log",
]

# Expected trigger names per audit table (set by Tasks 3 & 4)
EXPECTED_TRIGGERS: dict[str, list[str]] = {
    t: [
        f"trg_hash_chain_{t}",
        f"trg_deny_mutation_{t}",
        f"trg_deny_truncate_{t}",
    ]
    for t in AUDIT_TABLES
}


async def _check_pools_reachable() -> bool:
    try:
        from .db.pools import ingestor_pool as ip, readonly_pool as rp
        async with ip.acquire() as conn:
            await conn.fetchval("SELECT 1")
        async with rp.acquire() as conn:
            await conn.fetchval("SELECT 1")
        return True
    except Exception:
        return False


async def _check_readonly_cannot_write() -> bool:
    from .db.pools import readonly_pool as rp
    try:
        async with rp.acquire() as conn:
            await conn.execute(
                "INSERT INTO resurrected._health_probe (id) VALUES (1)"
            )
        return False  # INSERT should have failed
    except (
        asyncpg.ReadOnlySQLTransactionError,
        asyncpg.InsufficientPrivilegeError,
    ):
        return True
    except Exception:
        return False


async def _check_audit_triggers_present() -> bool:
    from .db.pools import readonly_pool as rp
    try:
        async with rp.acquire() as conn:
            rows = await conn.fetch(
                """
                SELECT c.relname AS table_name, t.tgname AS trigger_name
                  FROM pg_trigger t
                  JOIN pg_class  c ON c.oid = t.tgrelid
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'lazarus_audit'
                   AND NOT t.tgisinternal
                """
            )
        found: dict[str, set[str]] = {}
        for row in rows:
            found.setdefault(row["table_name"], set()).add(row["trigger_name"])
        for table, expected in EXPECTED_TRIGGERS.items():
            for trig in expected:
                if trig not in found.get(table, set()):
                    return False
        return True
    except Exception:
        return False


async def _check_chain_intact() -> bool:
    from .db.pools import readonly_pool as rp
    try:
        async with rp.acquire() as conn:
            for table in AUDIT_TABLES:
                result = await conn.fetchval(
                    "SELECT lazarus_audit.verify_chain($1)", table
                )
                if result is not None:
                    return False
        return True
    except Exception:
        return False


async def _check_postgraphile_reachable() -> bool:
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.post(
                settings.postgraphile_url,
                json={"query": "{__typename}"},
            )
        data = resp.json()
        return resp.status_code == 200 and "errors" not in data
    except Exception:
        return False


@app.get("/api/health")
async def health() -> JSONResponse:
    (
        pools_reachable,
        readonly_cannot_write,
        audit_triggers_present,
        chain_intact,
        postgraphile_reachable,
    ) = await asyncio.gather(
        _check_pools_reachable(),
        _check_readonly_cannot_write(),
        _check_audit_triggers_present(),
        _check_chain_intact(),
        _check_postgraphile_reachable(),
    )

    all_ok = all([
        pools_reachable,
        readonly_cannot_write,
        audit_triggers_present,
        chain_intact,
        postgraphile_reachable,
    ])

    body: dict[str, Any] = {
        "status": "ok" if all_ok else "degraded",
        "pools_reachable": pools_reachable,
        "readonly_cannot_write": readonly_cannot_write,
        "audit_triggers_present": audit_triggers_present,
        "chain_intact": chain_intact,
        "postgraphile_reachable": postgraphile_reachable,
    }
    return JSONResponse(content=body, status_code=200 if all_ok else 503)
