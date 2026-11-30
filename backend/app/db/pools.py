from __future__ import annotations

import asyncpg

ingestor_pool: asyncpg.Pool | None = None
readonly_pool: asyncpg.Pool | None = None


async def open_pools(ingestor_dsn: str, readonly_dsn: str) -> None:
    global ingestor_pool, readonly_pool
    ingestor_pool = await asyncpg.create_pool(ingestor_dsn, min_size=1, max_size=5)
    readonly_pool = await asyncpg.create_pool(readonly_dsn, min_size=1, max_size=5)


async def close_pools() -> None:
    if ingestor_pool:
        await ingestor_pool.close()
    if readonly_pool:
        await readonly_pool.close()
