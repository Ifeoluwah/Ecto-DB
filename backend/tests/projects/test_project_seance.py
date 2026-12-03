"""
The Séance scoped to a project (spec 10 Task C: R5.3, R5.4, R7.2): the engine sees
every project table, Ring 1 allows only those, and JOINs between them run read-only.
"""
from __future__ import annotations

import json

import httpx
import pytest

from app.demo.ratelimit import RateLimiter
from app.projects import router as projects_router
from app.seance import router as seance
from tests.helpers.dbf_writer import make_dbf
from tests.projects.test_projects import cleanup
from tests.tools.conftest import drop_resurrection, pools  # noqa: F401


@pytest.fixture(autouse=True)
def roomy_limiters(monkeypatch):
    monkeypatch.setattr(projects_router, "limiter", RateLimiter(1000, 60))
    monkeypatch.setattr(seance, "limiter", RateLimiter(1000, 60))


def parish() -> bytes:
    return make_dbf(fields=[{"name": "NAME", "type": "C", "length": 12}, {"name": "CODE", "type": "C", "length": 5}],
                    records=[{"NAME": "Ponce", "CODE": "00716"}, {"NAME": "Arecibo", "CODE": "00612"},
                             {"NAME": "Caguas", "CODE": "00725"}])


def ledger() -> bytes:
    return make_dbf(fields=[{"name": "ITEM", "type": "C", "length": 8},
                            {"name": "COST", "type": "N", "length": 6, "decimal_count": 2}],
                    records=[{"ITEM": "Candles", "COST": "  1.50"}, {"ITEM": "Shroud", "COST": "  9.00"}])


def outside() -> bytes:
    return make_dbf(fields=[{"name": "SECRET", "type": "C", "length": 10}], records=[{"SECRET": "elsewhere"}])


class RecordingModel:
    def __init__(self, *replies: str):
        self.replies = list(replies)
        self.bodies: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.bodies.append(request.content.decode("utf-8"))
        return httpx.Response(200, json={"choices": [{"message": {"content": self.replies.pop(0)}}]})


@pytest.fixture
async def project(pools, monkeypatch):  # noqa: F811
    """A project with two files, plus a single file outside it; yields (client_factory, info)."""
    from app.config import settings
    from app.engines import build_engine_chain
    from app.main import app
    monkeypatch.setattr(settings, "llm_api_key", "gsk-test")
    monkeypatch.setattr(settings, "kiro_engine_enabled", False)
    ip, _ = pools

    def client(model: RecordingModel | None = None) -> httpx.AsyncClient:
        if model is not None:
            app.dependency_overrides[seance.get_engine_chain] = lambda: build_engine_chain(
                settings, transport=httpx.MockTransport(model.handler))
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=120)

    async with client() as c:
        pid = (await c.post("/api/projects", json={"name": "pbt scope"})).json()["id"]
        res = (await c.post(f"/api/projects/{pid}/files", files=[
            ("files", ("pbt_scope_parish.dbf", parish(), "x")),
            ("files", ("pbt_scope_ledger.dbf", ledger(), "x")),
        ])).json()["results"]
        single = (await c.post("/api/resurrect", params={"force": "true"},
                               files={"file": ("pbt_scope_outside.dbf", outside(), "x")})).json()
    info = {"pid": pid, "parish": res[0]["table_name"], "ledger": res[1]["table_name"], "outside": single["table_name"]}
    try:
        yield client, info
    finally:
        app.dependency_overrides.pop(seance.get_engine_chain, None)
        await cleanup(ip, [pid], [(single["table_name"], single["resurrection_id"])])


async def test_a_table_outside_the_project_is_blocked_at_ring_1(project) -> None:
    client, t = project
    sql = f'SELECT secret FROM "{t["outside"]}"'
    async with client() as c:
        scoped = (await c.post("/api/seance/sql", json={"sql": sql, "project_id": t["pid"]})).json()
        unscoped = (await c.post("/api/seance/sql", json={"sql": sql})).json()
        # Hidden in a JOIN with a project table: still blocked
        joined = (await c.post("/api/seance/sql", json={
            "sql": f'SELECT p.name, o.secret FROM "{t["parish"]}" p JOIN "{t["outside"]}" o ON true',
            "project_id": t["pid"]})).json()
    assert scoped["blocked"] is True and scoped["blocked_ring"] == 1
    assert scoped["blocked_reason"] == f"{t['outside']!r} is not in this project"
    assert scoped["rows"] == [] and scoped["rings"][1]["passed"] is None  # Ring 2 never ran
    assert joined["blocked"] is True and joined["blocked_ring"] == 1
    # Without a project the same query is allowed, as before (the single-file Séance is unchanged)
    assert unscoped["blocked"] is False and unscoped["rows"] == [["elsewhere"]]


async def test_a_join_across_project_tables_works_and_stays_read_only(project) -> None:
    client, t = project
    sql = (f'SELECT p.name, l.item FROM "{t["parish"]}" p JOIN "{t["ledger"]}" l '
           f'ON p._lazarus_row = l._lazarus_row ORDER BY p._lazarus_row')
    async with client() as c:
        r = (await c.post("/api/seance/sql", json={"sql": sql, "project_id": t["pid"]})).json()
        write = (await c.post("/api/seance/sql", json={"sql": f'DELETE FROM "{t["parish"]}"',
                                                       "project_id": t["pid"]})).json()
        cte_write = (await c.post("/api/seance/sql", json={
            "sql": f'WITH x AS (DELETE FROM "{t["ledger"]}" RETURNING *) SELECT * FROM x', "project_id": t["pid"]})).json()
        count = (await c.post("/api/seance/sql", json={"sql": f'SELECT count(*) AS n FROM "{t["parish"]}"',
                                                       "project_id": t["pid"]})).json()
    assert r["blocked"] is False
    assert r["columns"] == ["name", "item"]
    assert r["rows"] == [["Ponce", "Candles"], ["Arecibo", "Shroud"]]
    assert [ring["passed"] for ring in r["rings"]] == [True, True, True]
    assert "this project's tables" in r["rings"][0]["detail"]
    assert "lazarus_readonly" in r["rings"][1]["detail"] and "read-only transaction" in r["rings"][1]["detail"]
    assert sorted(p["table"] for p in r["provenance"]) == sorted([t["parish"], t["ledger"]])
    assert write["blocked"] is True and write["blocked_ring"] == 1
    assert cte_write["blocked"] is True and cte_write["blocked_ring"] == 1
    assert count["rows"] == [[3]]  # nothing was deleted


async def test_the_engine_sees_every_project_table_and_nothing_else(project) -> None:
    client, t = project
    model = RecordingModel(f'SELECT item FROM "{t["ledger"]}" ORDER BY item')
    async with client(model) as c:
        r = (await c.post("/api/seance/ask", json={"question": "what items?", "project_id": t["pid"]})).json()
    prompt = json.loads(model.bodies[0])["messages"]
    text = " ".join(m["content"] for m in prompt)
    assert t["parish"] in text and t["ledger"] in text and t["outside"] not in text
    assert sorted(r["tables_in_scope"]) == sorted([t["parish"], t["ledger"]])
    assert r["blocked"] is False and r["rows"] == [["Candles"], ["Shroud"]]


async def test_an_engine_reply_reading_outside_the_project_is_blocked(project) -> None:
    client, t = project
    bad = f'SELECT secret FROM "{t["outside"]}"'
    model = RecordingModel(bad, bad)  # the retry repeats it
    async with client(model) as c:
        r = (await c.post("/api/seance/ask", json={"question": "show me secrets", "project_id": t["pid"]})).json()
    assert r["attempts"] == 2 and r["retry_reason"] == f"{t['outside']!r} is not in this project"
    assert r["blocked"] is True and r["blocked_ring"] == 1


async def test_the_project_preset_compares_record_counts(project) -> None:
    client, t = project
    async with client() as c:
        listed = (await c.get("/api/seance/presets", params={"project_id": t["pid"]})).json()["presets"]
        ran = (await c.post("/api/seance/presets/project-counts/run", params={"project_id": t["pid"]})).json()
        without = await c.post("/api/seance/presets/project-counts/run")
        unknown = await c.post("/api/seance/presets/project-counts/run", params={"project_id": "x" * 22})
    first = listed[0]
    assert first["id"] == "project-counts" and first["title"] == "Compare record counts across this project's files"
    assert first["available"] and first["check_ok"] and first["ring1"]["passed"]
    assert listed[1]["id"] == "catalogue" and listed[1]["check_ok"] and not listed[1]["ring1"]["passed"]
    assert ran["blocked"] is False
    assert ran["columns"] == ["file", "records"]
    assert ran["rows"] == [["pbt_scope_parish.dbf", 3], ["pbt_scope_ledger.dbf", 2]]
    assert ran["chart_intent"] == "bar"  # "Compare ..." asks for a chart; the Report draws it from the rows
    assert without.status_code == 409 and unknown.status_code == 404


async def test_a_quote_in_a_filename_cannot_break_the_preset_sql(pools) -> None:  # noqa: F811
    ip, _ = pools
    from app.main import app
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=120) as c:
        pid = (await c.post("/api/projects", json={"name": "pbt quotes"})).json()["id"]
        try:
            await c.post(f"/api/projects/{pid}/files",
                         files=[("files", ("pbt_o'neil; DROP TABLE x.dbf", ledger(), "x"))])
            ran = (await c.post("/api/seance/presets/project-counts/run", params={"project_id": pid})).json()
        finally:
            await cleanup(ip, [pid])
    assert ran["blocked"] is False
    assert ran["rows"] == [["pbt_o'neil; DROP TABLE x.dbf", 2]]
