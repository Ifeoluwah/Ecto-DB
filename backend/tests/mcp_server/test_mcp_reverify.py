"""
The `reverify` MCP tool: passes on an untouched table, names the row and column
on the tampered demo copy, wraps mismatches in the untrusted-data envelope, and
is rate-limited.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

import asyncpg
import httpx
import pytest

from app.demo import router as demo
from app.demo.ratelimit import RateLimiter
from app.mcp_server import server
from app.tools import reverify_tool
from tests.mcp_server.test_mcp_server import _call, mcp_ctx  # noqa: F401
from tests.tools.conftest import SAMPLE_DATA, drop_resurrection, pools  # noqa: F401

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "demo_tamper.py"
spec = importlib.util.spec_from_file_location("demo_tamper", SCRIPT)
demo_tamper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(demo_tamper)


@pytest.fixture(autouse=True)
def roomy(monkeypatch):
    monkeypatch.setattr(reverify_tool, "limiter", RateLimiter(1000, 60))
    monkeypatch.setattr(demo, "limiter", RateLimiter(1000, 60))


def envelope_mismatches(result: dict) -> list[dict]:
    return result["legacy"]["untrusted_legacy_data"]["content"]["mismatches"]


async def test_passes_on_an_untouched_table_by_name_and_by_id(mcp_ctx):  # noqa: F811
    summary = await _call("resurrect_and_verify", {"path": "injection_fixture.dbf"})
    rid, table = summary["resurrection_id"], summary["table"]
    try:
        by_name = await _call("reverify", {"table": table})
        assert by_name["ok"] is True and by_name["mismatch_count"] == 0 and by_name["resurrection_id"] == rid
        assert by_name["table_rows"] == 2 and envelope_mismatches(by_name) == []
        assert "untrusted_legacy_data" in by_name["legacy"]
        by_id = await _call("reverify", {"table": rid})
        assert by_id["ok"] is True and by_id["table"] == table
        assert (await _call("reverify", {"table": f"resurrected.{table}"}))["ok"] is True
    finally:
        await drop_resurrection(mcp_ctx.ingestor_pool, table, rid)


async def test_names_the_row_and_column_on_the_tampered_demo_copy(mcp_ctx, superuser_dsn):  # noqa: F811
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=300) as c:
        assert (await c.post("/api/demo/resurrect", params={"name": "census"})).status_code == 200
    conn = await asyncpg.connect(superuser_dsn)
    try:
        made = await demo_tamper.make_tampered_copy(conn, SAMPLE_DATA)
    finally:
        await conn.close()
    try:
        result = await _call("reverify", {"table": made["tampered_table"]})
        original = await _call("reverify", {"table": made["original_table"]})
    finally:
        conn = await asyncpg.connect(superuser_dsn)
        try:
            await conn.execute(f'DROP TABLE IF EXISTS resurrected."{made["tampered_table"]}"')
            await conn.execute("DELETE FROM lazarus_meta.resurrections WHERE target_table = $1", made["tampered_table"])
        finally:
            await conn.close()
    assert result["ok"] is False and result["mismatch_count"] == 1 and result["mismatches_shown"] == 1
    assert envelope_mismatches(result) == [{
        "_lazarus_row": made["row"], "column": made["column"], "expected": made["before"], "actual": made["after"],
    }]
    assert original["ok"] is True and original["table_rows"] == 3233


async def test_at_most_20_mismatches_shown(mcp_ctx, superuser_dsn):  # noqa: F811
    summary = await _call("resurrect_and_verify", {"path": "injection_fixture.dbf"})
    rid, table = summary["resurrection_id"], summary["table"]
    try:
        conn = await asyncpg.connect(superuser_dsn)
        try:
            await conn.execute(f'INSERT INTO resurrected."{table}" (_lazarus_row, _lazarus_deleted) '
                               "SELECT g, false FROM generate_series(100, 130) g")
        finally:
            await conn.close()
        result = await _call("reverify", {"table": table})
        assert result["ok"] is False and result["mismatch_count"] == 31
        assert result["mismatches_shown"] == 20 and len(envelope_mismatches(result)) == 20
    finally:
        await drop_resurrection(mcp_ctx.ingestor_pool, table, rid)


async def test_errors_and_rate_limit(mcp_ctx, monkeypatch):  # noqa: F811
    assert "No resurrection for table" in (await _call("reverify", {"table": "no_such_table"}))["error"]
    assert "not found" in (await _call("reverify", {"table": "00000000-0000-0000-0000-000000000000"}))["error"]
    monkeypatch.setattr(reverify_tool, "limiter", RateLimiter(1, 60))
    await _call("reverify", {"table": "no_such_table"})
    assert "Too many re-verify calls" in (await _call("reverify", {"table": "no_such_table"}))["error"]
    tools = {t.name: t for t in await server.mcp.list_tools()}
    assert tools["reverify"].annotations.readOnlyHint is True
