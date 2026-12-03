"""
POST /api/seance/ask and /api/seance/sql (spec 03 R1, R2, R3, R6, R8.2, R8.4, R8.5).
"""
from __future__ import annotations

import json

import httpx
import pytest

from app.demo.ratelimit import RateLimiter
from app.seance import router as seance
from tests.helpers.dbf_writer import make_dbf

CELL_A = "ZZHAUNTEDCELL"
CELL_B = "ZZSECONDCELL"
EMAIL = "jane.doe@example.org"


@pytest.fixture(autouse=True)
def fresh_limiter(monkeypatch):
    monkeypatch.setattr(seance, "limiter", RateLimiter(1000, 60))


@pytest.fixture
async def table(loaded):
    lr = await loaded(make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 40}, {"name": "N", "type": "N", "length": 4}],
        records=[{"NAME": CELL_A, "N": "   1"}, {"NAME": f"{CELL_B} {EMAIL}", "N": "   2"}],
    ), "seance_endpoint.dbf")
    return lr


class RecordingModel:
    """An OpenAI-compatible endpoint that records every request and replies in turn."""

    def __init__(self, *replies: str):
        self.replies = list(replies)
        self.bodies: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.bodies.append(request.content.decode("utf-8"))
        return httpx.Response(200, json={"choices": [{"message": {"content": self.replies.pop(0)}}]})


@pytest.fixture
def app_with(monkeypatch):
    """Returns client(model) with the real engine chain (Kiro off, Groq) on a mock transport."""
    from app.config import settings
    from app.engines import build_engine_chain
    from app.main import app
    monkeypatch.setattr(settings, "llm_base_url", "https://api.groq.com/openai/v1")
    monkeypatch.setattr(settings, "llm_model", "openai/gpt-oss-120b")
    monkeypatch.setattr(settings, "llm_api_key", "gsk-test")
    monkeypatch.setattr(settings, "kiro_engine_enabled", False)

    def _client(model: RecordingModel | None = None, ip: str = "203.0.113.9"):
        if model is not None:
            app.dependency_overrides[seance.get_engine_chain] = lambda: build_engine_chain(
                settings, transport=httpx.MockTransport(model.handler)
            )
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=(ip, 1234)), base_url="http://test")

    yield _client
    app.dependency_overrides.pop(seance.get_engine_chain, None)


async def _max_seq(ctx) -> int:
    async with ctx.readonly_pool.acquire() as conn:
        return await conn.fetchval("SELECT coalesce(max(seq), 0) FROM lazarus_audit.query_audit_log")


async def _audit(ctx, prompt_like: str, after_seq: int = 0) -> list[dict]:
    """Audit rows written after `after_seq` (the log is append-only, so earlier runs persist)."""
    async with ctx.readonly_pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT status, validated_sql, row_count FROM lazarus_audit.query_audit_log "
            "WHERE prompt LIKE $1 AND seq > $2 ORDER BY seq", prompt_like, after_seq,
        )
    return [dict(r) for r in rows]


async def test_ask_runs_through_guarded_query_and_never_sends_rows(ctx, table, app_with) -> None:
    model = RecordingModel(f'```sql\nSELECT name, n FROM "{table.table_name}" ORDER BY n\n```')
    question = f"List every name {table.table_name[-6:]} please"
    before = await _max_seq(ctx)
    async with app_with(model) as c:
        r = await c.post("/api/seance/ask", json={"question": question, "resurrection_id": str(table.resurrection_id)})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["blocked"] is False
    assert body["engine"] == "Groq" and body["fallback_reason"] == "Kiro: disabled"
    assert body["attempts"] == 1
    assert [x["passed"] for x in body["rings"]] == [True, True, True]
    assert body["rows"] == [[CELL_A, "1"], [f"{CELL_B} [REDACTED:EMAIL]", "2"]]
    assert body["tables_in_scope"] == [table.table_name]

    # The engine was called once, with schema metadata and the question only
    assert len(model.bodies) == 1
    sent = model.bodies[0]
    for cell in (CELL_A, CELL_B, EMAIL):
        assert cell not in sent
    payload = json.loads(sent)
    user = payload["messages"][-1]["content"]
    assert table.table_name in user and '"name": "name"' in user and question in user
    assert {m["role"] for m in payload["messages"]} == {"system", "user"}

    (audit,) = await _audit(ctx, f"seance:ask: {question}", before)
    assert audit["status"] == "allowed" and audit["row_count"] == 2


async def test_ask_retry_feeds_back_error_and_still_sends_no_rows(ctx, table, app_with) -> None:
    model = RecordingModel(
        f'DELETE FROM "{table.table_name}"',
        f'SELECT count(*) AS n FROM "{table.table_name}"',
    )
    async with app_with(model) as c:
        r = await c.post("/api/seance/ask", json={"question": "how many?", "resurrection_id": str(table.resurrection_id)})
    body = r.json()
    assert body["attempts"] == 2 and "only SELECT" in body["retry_reason"]
    assert body["rows"] == [[2]]
    assert len(model.bodies) == 2
    second = json.loads(model.bodies[1])["messages"]
    assert second[-1]["role"] == "user" and "rejected by the SQL guard" in second[-1]["content"]
    for sent in model.bodies:
        assert CELL_A not in sent and CELL_B not in sent


async def test_ask_blocked_twice_returns_200_with_ring(ctx, table, app_with) -> None:
    model = RecordingModel("DROP TABLE x", "SELECT * FROM pg_catalog.pg_authid")
    before = await _max_seq(ctx)
    async with app_with(model) as c:
        r = await c.post("/api/seance/ask", json={"question": "delete it all", "resurrection_id": str(table.resurrection_id)})
    assert r.status_code == 200
    body = r.json()
    assert body["blocked"] is True and body["blocked_ring"] == 1
    assert "schema 'pg_catalog' is not allowed" in body["blocked_reason"]
    assert body["attempts"] == 2
    assert body["rows"] == []
    (audit,) = await _audit(ctx, "seance:ask: delete it all", before)
    assert audit["status"] == "blocked"


async def test_ask_without_engine_is_503(ctx, table, app_with, monkeypatch) -> None:
    from app.config import settings
    monkeypatch.setattr(settings, "llm_api_key", "")
    async with app_with() as c:
        r = await c.post("/api/seance/ask", json={"question": "anything"})
    assert r.status_code == 503
    assert "Try a preset" in r.json()["detail"]
    assert "LLM_API_KEY not set" in r.json()["detail"]


@pytest.mark.parametrize("body, status", [
    ({"question": "q", "resurrection_id": "nope"}, 404),
    ({"question": ""}, 422),
    ({"question": "x" * 501}, 422),
    ({}, 422),
])
async def test_ask_validation(ctx, app_with, body, status) -> None:
    async with app_with(RecordingModel("SELECT 1")) as c:
        r = await c.post("/api/seance/ask", json=body)
    assert r.status_code == status


async def test_sql_endpoint_allowed_and_blocked_are_logged(ctx, table, app_with) -> None:
    before = await _max_seq(ctx)
    async with app_with() as c:
        ok = await c.post("/api/seance/sql", json={"sql": f'SELECT name FROM "{table.table_name}" -- {table.table_name}'})
        bad = await c.post("/api/seance/sql", json={"sql": f'UPDATE "{table.table_name}" SET name = \'x\''})
    a, b = ok.json(), bad.json()
    assert a["blocked"] is False and a["engine"] is None and a["row_count"] == 2
    assert b["blocked"] is True and b["blocked_ring"] == 1
    assert [x["passed"] for x in b["rings"]] == [False, None, None]
    assert a["execution_ms"] >= 0 and b["execution_ms"] is None
    assert b["audit_seq"] > a["audit_seq"] > before
    rows = await _audit(ctx, "seance:sql", before)
    assert [r["status"] for r in rows] == ["allowed", "blocked"]


async def test_rate_limit(ctx, app_with, monkeypatch) -> None:
    monkeypatch.setattr(seance, "limiter", RateLimiter(2, 60))
    async with app_with(ip="198.51.100.20") as c:
        codes = [(await c.post("/api/seance/sql", json={"sql": "SELECT 1"})).status_code for _ in range(3)]
        limited = await c.post("/api/seance/ask", json={"question": "q"})
    assert codes == [200, 200, 429]
    assert limited.status_code == 429 and int(limited.headers["Retry-After"]) >= 1


async def test_ask_meta_question_answers_from_schema_without_a_query(ctx, table, app_with) -> None:
    model = RecordingModel("SCHEMA: A small test archive with a name and a number per record.")
    before = await _max_seq(ctx)
    async with app_with(model) as c:
        r = await c.post("/api/seance/ask", json={"question": "what is this file for?",
                                                  "resurrection_id": str(table.resurrection_id)})
    body = r.json()
    assert r.status_code == 200
    assert body["answer_kind"] == "schema"
    assert body["schema_answer"] == "A small test archive with a name and a number per record."
    assert body["schema_answer_label"] == "from schema, no query run"
    assert body["sql"] is None and body["rows"] == [] and body["columns"] == []
    assert [x["passed"] for x in body["rings"]] == [None, None, None]
    assert body["engine"] == "Groq"
    assert body["execution_ms"] is None and body["audit_seq"] is None
    # No query ran, so nothing was logged as one
    assert await _max_seq(ctx) == before
    assert CELL_A not in model.bodies[0]


async def test_sql_mode_refuses_model_free_literals_too(ctx, app_with) -> None:
    async with app_with() as c:
        r = await c.post("/api/seance/sql", json={"sql": "SELECT * FROM (VALUES (1, 'made up')) v(a, b)"})
    body = r.json()
    assert body["blocked"] is True and body["blocked_ring"] == 1
    assert body["blocked_reason"] == "answer must come from the archive, not the model"