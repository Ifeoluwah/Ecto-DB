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
# Migration: 001-lazarus-meta.sql
# ---------------------------------------------------------------------------

MIGRATION_PATH = Path(__file__).parent.parent / "db" / "migrations" / "001-lazarus-meta.sql"


async def _apply_migration() -> None:
    """Apply 001-lazarus-meta.sql via ingestor_pool if the table doesn't yet exist."""
    from .db.pools import ingestor_pool as ip
    try:
        # Check whether the table already exists
        async with ip.acquire() as conn:
            exists = await conn.fetchval(
                """
                SELECT 1 FROM information_schema.tables
                 WHERE table_schema = 'lazarus_meta'
                   AND table_name   = 'resurrections'
                """
            )
        if not exists:
            sql = MIGRATION_PATH.read_text(encoding="utf-8")
            async with ip.acquire() as conn:
                await conn.execute(sql)
            logger.info("Migration 001-lazarus-meta.sql applied.")
        else:
            logger.info("Migration 001-lazarus-meta.sql already applied; skipping.")
    except Exception:
        logger.exception("Failed to apply migration 001-lazarus-meta.sql — continuing.")


# ---------------------------------------------------------------------------
# Lifespan: open / close connection pools, apply migrations
# ---------------------------------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI):
    await open_pools(settings.ingestor_database_url, settings.readonly_database_url)
    await _apply_migration()
    yield
    await close_pools()


app = FastAPI(title="Lazarus DB", lifespan=lifespan)

# Spec 02 router
from .parsers.router import router as parsers_router  # noqa: E402
app.include_router(parsers_router)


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
