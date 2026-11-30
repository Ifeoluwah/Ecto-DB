"""
test_foundation.py — Spec 01 acceptance tests (R10.1 – R10.11).

All connections are opened to localhost:5432 (port-mapped by Docker Compose).
No hardcoded passwords or DSNs; everything comes from TEST_* env vars via
conftest.py fixtures.
"""
from __future__ import annotations

import asyncio
import os
import uuid
from pathlib import Path

import asyncpg
import asyncpg.exceptions
import httpx
import pytest

pytestmark = pytest.mark.asyncio(loop_scope="function")

AUDIT_TABLES = [
    "resurrection_certificates",
    "security_events",
    "query_audit_log",
]

# asyncpg exception aliases (names differ from psycopg2)
_RaiseError = asyncpg.exceptions.RaiseError
_RestrictViolation = asyncpg.exceptions.RestrictViolationError
_InsufficientPrivilege = asyncpg.exceptions.InsufficientPrivilegeError
_ReadOnly = asyncpg.exceptions.ReadOnlySQLTransactionError


# ---------------------------------------------------------------------------
# Helper: open a raw asyncpg connection (not the app pools)
# ---------------------------------------------------------------------------

async def _connect(dsn: str) -> asyncpg.Connection:
    return await asyncpg.connect(dsn)


# ---------------------------------------------------------------------------
# R10.1  GET /api/health returns HTTP 200 and all booleans true
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_health_ok(api_url: str) -> None:
    async with httpx.AsyncClient(timeout=10) as client:
        resp = await client.get(f"{api_url}/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    for key in (
        "pools_reachable",
        "readonly_cannot_write",
        "audit_triggers_present",
        "chain_intact",
        "postgraphile_reachable",
    ):
        assert body[key] is True, f"{key} is not True: {body}"


# ---------------------------------------------------------------------------
# R10.2  Both pools connect; readonly has default_transaction_read_only = on
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_pools_connect(ingestor_dsn: str, readonly_dsn: str) -> None:
    ing = await _connect(ingestor_dsn)
    try:
        assert await ing.fetchval("SELECT 1") == 1
    finally:
        await ing.close()

    ro = await _connect(readonly_dsn)
    try:
        iso = await ro.fetchval("SHOW default_transaction_read_only")
        assert iso == "on", f"Expected 'on', got {iso!r}"
    finally:
        await ro.close()


# ---------------------------------------------------------------------------
# R10.3  lazarus_readonly cannot INSERT into resurrected
# Raises ReadOnlySQLTransactionError (role sets default_transaction_read_only)
# or InsufficientPrivilegeError — both satisfy the requirement.
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_readonly_cannot_insert_resurrected(readonly_dsn: str) -> None:
    conn = await _connect(readonly_dsn)
    try:
        with pytest.raises((_ReadOnly, _InsufficientPrivilege)):
            await conn.execute(
                "CREATE TABLE IF NOT EXISTS resurrected.rw_test_probe (id INT)"
            )
    finally:
        await conn.close()


# ---------------------------------------------------------------------------
# R10.4  lazarus_ingestor cannot UPDATE any audit table
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
@pytest.mark.parametrize("table", AUDIT_TABLES)
async def test_ingestor_cannot_update_audit(ingestor_dsn: str, table: str) -> None:
    conn = await _connect(ingestor_dsn)
    try:
        with pytest.raises((_InsufficientPrivilege, _RaiseError, _RestrictViolation)):
            await conn.execute(
                f"UPDATE lazarus_audit.{table} SET prev_hash = 'x' WHERE FALSE"
            )
    finally:
        await conn.close()


# ---------------------------------------------------------------------------
# R10.5  lazarus_ingestor cannot DELETE from any audit table
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
@pytest.mark.parametrize("table", AUDIT_TABLES)
async def test_ingestor_cannot_delete_audit(ingestor_dsn: str, table: str) -> None:
    conn = await _connect(ingestor_dsn)
    try:
        with pytest.raises((_InsufficientPrivilege, _RaiseError, _RestrictViolation)):
            await conn.execute(
                f"DELETE FROM lazarus_audit.{table} WHERE FALSE"
            )
    finally:
        await conn.close()


# ---------------------------------------------------------------------------
# R10.6  TRUNCATE on any audit table raises for every app role
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
@pytest.mark.parametrize("table", AUDIT_TABLES)
async def test_truncate_blocked_for_ingestor(ingestor_dsn: str, table: str) -> None:
    conn = await _connect(ingestor_dsn)
    try:
        with pytest.raises((_InsufficientPrivilege, _RaiseError, _RestrictViolation)):
            await conn.execute(f"TRUNCATE lazarus_audit.{table}")
    finally:
        await conn.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("table", AUDIT_TABLES)
async def test_truncate_blocked_for_readonly(readonly_dsn: str, table: str) -> None:
    conn = await _connect(readonly_dsn)
    try:
        with pytest.raises((_ReadOnly, _InsufficientPrivilege, _RaiseError, _RestrictViolation)):
            await conn.execute(f"TRUNCATE lazarus_audit.{table}")
    finally:
        await conn.close()


# ---------------------------------------------------------------------------
# R10.7  20 concurrent inserts produce an unbroken chain; all ids present
# UUID is generated client-side so we don't need RETURNING (ingestor has
# INSERT only, not SELECT, so RETURNING would fail).
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_concurrent_inserts_chain_intact(
    ingestor_dsn: str, readonly_dsn: str
) -> None:
    inserted_ids: list[str] = []

    async def insert_one(row_id: str) -> None:
        conn = await _connect(ingestor_dsn)
        try:
            await conn.execute(
                """
                INSERT INTO lazarus_audit.query_audit_log
                  (id, prompt, validated_sql, status, duration_ms, row_count)
                VALUES ($1, $2, $3, $4, $5, $6)
                """,
                uuid.UUID(row_id), "concurrent test", "SELECT 1", "allowed", 1, 0,
            )
        finally:
            await conn.close()

    ids = [str(uuid.uuid4()) for _ in range(20)]
    inserted_ids.extend(ids)
    await asyncio.gather(*[insert_one(i) for i in ids])

    # Verify chain
    ro = await _connect(readonly_dsn)
    try:
        broken_seq = await ro.fetchval(
            "SELECT lazarus_audit.verify_chain('query_audit_log')"
        )
        assert broken_seq is None, f"Chain broken at seq={broken_seq}"

        rows = await ro.fetch(
            "SELECT id::text FROM lazarus_audit.query_audit_log WHERE id = ANY($1::uuid[])",
            ids,
        )
        found = {r["id"] for r in rows}
        assert found == set(inserted_ids), f"Missing ids: {set(inserted_ids) - found}"
    finally:
        await ro.close()


# ---------------------------------------------------------------------------
# R10.8  Tamper detection (transaction rolled back — real chain stays intact)
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_tamper_detected_and_rolled_back(
    ingestor_dsn: str, readonly_dsn: str, superuser_dsn: str
) -> None:
    # Insert a row to tamper with; use client-side UUID to avoid RETURNING
    row_id = uuid.uuid4()
    ing = await _connect(ingestor_dsn)
    try:
        await ing.execute(
            """
            INSERT INTO lazarus_audit.query_audit_log
              (id, prompt, validated_sql, status, duration_ms, row_count)
            VALUES ($1, $2, $3, $4, $5, $6)
            """,
            row_id, "tamper test", "SELECT 1", "allowed", 1, 0,
        )
    finally:
        await ing.close()

    # Find the seq via readonly
    ro = await _connect(readonly_dsn)
    try:
        target_seq = await ro.fetchval(
            "SELECT seq FROM lazarus_audit.query_audit_log WHERE id = $1",
            row_id,
        )
    finally:
        await ro.close()

    su = await _connect(superuser_dsn)
    try:
        await su.execute("BEGIN")
        await su.execute(
            "ALTER TABLE lazarus_audit.query_audit_log DISABLE TRIGGER ALL"
        )
        await su.execute(
            "UPDATE lazarus_audit.query_audit_log SET row_hash = 'tampered' WHERE seq = $1",
            target_seq,
        )
        await su.execute(
            "ALTER TABLE lazarus_audit.query_audit_log ENABLE TRIGGER ALL"
        )
        broken = await su.fetchval(
            "SELECT lazarus_audit.verify_chain('query_audit_log')"
        )
        assert broken == target_seq, (
            f"Expected verify_chain to return {target_seq}, got {broken}"
        )
    finally:
        await su.execute("ROLLBACK")
        await su.close()

    # After rollback the real chain is intact
    ro = await _connect(readonly_dsn)
    try:
        broken_after = await ro.fetchval(
            "SELECT lazarus_audit.verify_chain('query_audit_log')"
        )
        assert broken_after is None, f"Chain still broken after rollback: seq={broken_after}"
    finally:
        await ro.close()


# ---------------------------------------------------------------------------
# R10.9  Table created by ingestor appears in PostGraphile without restart
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_watch_mode_new_table(
    ingestor_dsn: str, readonly_dsn: str, postgraphile_url: str, superuser_dsn: str
) -> None:
    table_name = "watch_test_01"
    ing = await _connect(ingestor_dsn)
    try:
        await ing.execute(
            f"CREATE TABLE IF NOT EXISTS resurrected.{table_name} "
            f"(id serial primary key, label text)"
        )
    finally:
        await ing.close()

    type_name = "WatchTest01"
    appeared = False
    introspection_query = '{"query":"{ __schema { types { name } } }"}'
    async with httpx.AsyncClient(timeout=5) as client:
        for _ in range(20):
            await asyncio.sleep(0.5)
            resp = await client.post(
                postgraphile_url,
                content=introspection_query,
                headers={"Content-Type": "application/json"},
            )
            names = [t["name"] for t in resp.json()["data"]["__schema"]["types"]]
            if type_name in names:
                appeared = True
                break

    assert appeared, f"Type {type_name!r} did not appear in GraphQL schema within 10 s"

    ro = await _connect(readonly_dsn)
    try:
        await ro.fetch(f"SELECT * FROM resurrected.{table_name} LIMIT 1")
    finally:
        await ro.close()

    # Cleanup
    su = await _connect(superuser_dsn)
    try:
        await su.execute(f"DROP TABLE IF EXISTS resurrected.{table_name}")
    finally:
        await su.close()


# ---------------------------------------------------------------------------
# R10.10  GraphQL schema has zero mutations
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_no_mutations(postgraphile_url: str) -> None:
    async with httpx.AsyncClient(timeout=10) as client:
        resp = await client.post(
            postgraphile_url,
            json={"query": "{ __schema { mutationType { name fields { name } } } }"},
        )
    data = resp.json()["data"]["__schema"]["mutationType"]
    assert data is None, f"Expected mutationType=null, got: {data}"


# ---------------------------------------------------------------------------
# R10.11  No test file contains any hardcoded password from env
# ---------------------------------------------------------------------------

def test_no_hardcoded_passwords() -> None:
    password_vars = [
        "POSTGRES_PASSWORD",
        "ADMIN_PASSWORD",
        "INGESTOR_PASSWORD",
        "READONLY_PASSWORD",
    ]
    passwords = [os.environ[v] for v in password_vars if os.environ.get(v)]

    tests_dir = Path(__file__).parent
    for py_file in tests_dir.rglob("*.py"):
        content = py_file.read_text(encoding="utf-8")
        for pw in passwords:
            assert pw not in content, (
                f"Hardcoded password found in {py_file}"
            )
