"""
Tamper detection, the demo tamper script and the rewrite-history refusal
(spec 06 R5, R7.4).
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

import asyncpg
import httpx
import pytest

from app.demo import router as demo
from app.demo.ratelimit import RateLimiter
from app.verifier import router as vrouter
from tests.helpers.dbf_writer import make_dbf
from tests.tools.conftest import SAMPLE_DATA, ctx, loaded, pools  # noqa: F401

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "demo_tamper.py"
spec = importlib.util.spec_from_file_location("demo_tamper", SCRIPT)
demo_tamper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(demo_tamper)


@pytest.fixture(autouse=True)
def fresh_limiters(monkeypatch):
    monkeypatch.setattr(vrouter, "reverify_limiter", RateLimiter(1000, 60))
    monkeypatch.setattr(demo, "limiter", RateLimiter(1000, 60))


def client():
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=300)


async def _events(rp, event_type: str, after: int) -> list[dict]:
    async with rp.acquire() as conn:
        rows = await conn.fetch(
            "SELECT payload_snippet, blocked_reason FROM lazarus_audit.security_events "
            "WHERE event_type = $1 AND seq > $2 ORDER BY seq", event_type, after)
    return [dict(r) for r in rows]


async def _max_seq(rp) -> int:
    async with rp.acquire() as conn:
        return await conn.fetchval("SELECT coalesce(max(seq), 0) FROM lazarus_audit.security_events")


async def test_untouched_table_reverifies(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 12}, {"name": "N", "type": "N", "length": 6, "decimal_count": 2}],
        records=[{"NAME": "Autauga", "N": "  1.50"}, {"NAME": "Baldwin", "N": "      "}],
        deleted_flags=[False, True],
    ))
    async with client() as c:
        body = (await c.post(f"/api/resurrections/{lr.resurrection_id}/reverify")).json()
    assert body["ok"] is True and body["mismatch_count"] == 0 and body["mismatches"] == []
    assert body["source_rows"] == body["table_rows"] == 2
    assert body["compared_cells"] == 6


async def test_changed_deleted_and_extra_rows_are_named(ctx, loaded) -> None:  # noqa: F811
    lr = await loaded(make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 12}, {"name": "PHONE", "type": "C", "length": 14}],
        records=[{"NAME": "Autauga", "PHONE": "205-555-0142"}, {"NAME": "Baldwin", "PHONE": ""},
                 {"NAME": "Barbour", "PHONE": ""}],
    ))
    before = await _max_seq(ctx.readonly_pool)
    async with ctx.ingestor_pool.acquire() as conn:
        t = f'resurrected."{lr.table_name}"'
        await conn.execute(f"UPDATE {t} SET name = 'Autauga!' WHERE _lazarus_row = 1")
        await conn.execute(f"UPDATE {t} SET phone = '205-555-9999' WHERE _lazarus_row = 1")
        await conn.execute(f"DELETE FROM {t} WHERE _lazarus_row = 3")
        await conn.execute(f"INSERT INTO {t} (name, phone, _lazarus_row, _lazarus_deleted) VALUES ('Ghost', '', 99, false)")
    async with client() as c:
        body = (await c.post(f"/api/resurrections/{lr.resurrection_id}/reverify")).json()
    assert body["ok"] is False and body["mismatch_count"] == 4
    assert body["mismatches"] == [
        {"_lazarus_row": 1, "column": "name", "expected": "Autauga", "actual": "Autauga!"},
        {"_lazarus_row": 1, "column": "phone", "expected": "[REDACTED:PHONE]", "actual": "[REDACTED:PHONE]"},
        {"_lazarus_row": 3, "column": "*", "expected": "present in source", "actual": "missing from table"},
        {"_lazarus_row": 99, "column": "*", "expected": "absent from source", "actual": "extra row in table"},
    ]
    assert "205-555" not in json.dumps(body)
    (event,) = await _events(ctx.readonly_pool, "tamper_detected", before)
    assert "_lazarus_row=1 column=name" in event["payload_snippet"]


async def test_demo_tamper_copy_fails_reverify_and_original_passes(ctx, superuser_dsn) -> None:  # noqa: F811
    async with client() as c:
        assert (await c.post("/api/demo/resurrect", params={"name": "census"})).status_code == 200
        conn = await asyncpg.connect(superuser_dsn)
        try:
            result = await demo_tamper.make_tampered_copy(conn, SAMPLE_DATA)
        finally:
            await conn.close()
        try:
            assert result["tampered_table"] == result["original_table"] + "_tampered"
            assert result["after"] == result["before"] + " (tampered)"
            tampered = (await c.post(f"/api/resurrections/{result['resurrection_id']}/reverify")).json()
            sha = hashlib.sha256((SAMPLE_DATA / "tl_2019_us_county.dbf").read_bytes()).hexdigest()
            original = await demo.find_verified(ctx.readonly_pool, sha)
            assert original["table_name"] == result["original_table"]  # the copy is never picked as the demo
            untouched = (await c.post(f"/api/resurrections/{original['resurrection_id']}/reverify")).json()
            detail = (await c.get(f"/api/resurrections/{result['resurrection_id']}")).json()
        finally:
            conn = await asyncpg.connect(superuser_dsn)
            try:
                await conn.execute(f'DROP TABLE IF EXISTS resurrected."{result["tampered_table"]}"')
                await conn.execute("DELETE FROM lazarus_meta.resurrections WHERE target_table = $1", result["tampered_table"])
            finally:
                await conn.close()
    assert tampered["ok"] is False and tampered["mismatch_count"] == 1
    assert tampered["mismatches"] == [{
        "_lazarus_row": 1, "column": "name", "expected": result["before"], "actual": result["after"],
    }]
    assert untouched["ok"] is True and untouched["table_rows"] == 3233
    assert detail["source_filename"].endswith("(tampered demo copy)")


def test_demo_tamper_refuses_without_flag() -> None:
    env = {k: v for k, v in os.environ.items() if k != "DEMO_TAMPER"}
    proc = subprocess.run([sys.executable, str(SCRIPT)], env=env, capture_output=True, text=True, timeout=60)
    assert proc.returncode == 2
    assert "refusing to run" in proc.stderr and "DEMO_TAMPER=1" in proc.stderr


async def test_rewrite_history_is_refused_and_logged(ctx) -> None:  # noqa: F811
    async with ctx.readonly_pool.acquire() as conn:
        latest = await conn.fetchrow(
            "SELECT seq, row_hash, loaded_record_count FROM lazarus_audit.resurrection_certificates ORDER BY seq DESC LIMIT 1")
        chain_before = await conn.fetchval("SELECT lazarus_audit.verify_chain('resurrection_certificates')")
    before = await _max_seq(ctx.readonly_pool)
    async with client() as c:
        body = (await c.post("/api/demo/rewrite-history")).json()
    assert body["refused"] is True
    assert body["role"] == "lazarus_ingestor" and body["seq"] >= latest["seq"]
    assert body["sqlstate"] in ("42501", "P0001")  # missing privilege, or the append-only trigger
    assert body["message"]
    async with ctx.readonly_pool.acquire() as conn:
        after = await conn.fetchrow(
            "SELECT row_hash, loaded_record_count FROM lazarus_audit.resurrection_certificates WHERE seq = $1",
            latest["seq"])
        assert await conn.fetchval("SELECT lazarus_audit.verify_chain('resurrection_certificates')") == chain_before
    assert after["row_hash"] == latest["row_hash"]
    (event,) = await _events(ctx.readonly_pool, "audit_rewrite_attempt", before)
    assert event["blocked_reason"].startswith("Refused: ")
